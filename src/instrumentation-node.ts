// Node-only boot work for the instrumentation hook. Kept in a SEPARATE module
// (not inlined in instrumentation.ts) so it is reached ONLY through the
// inline-guarded `await import("./instrumentation-node")` in register() — Next
// prunes that import from the edge/client builds, so webpack never traces the
// Postgres driver (pg → fs/path/pg-native) or `crypto` into a non-node bundle.
// (A top-level definition in instrumentation.ts is NOT pruned and 500s every
// route in dev; see the matching migrations import for the pattern.)

// Pure constants module (no pg/crypto), so a static import here is safe — it
// doesn't defeat the edge/client prune this file's header guards against.
import { DEFAULT_GRACE_MIN, DEFAULT_ABANDON_MIN } from "./lib/billing/timing";
// Also pure (no pg/crypto) — same reasoning.
import { numEnv } from "./lib/env-flags";
import { DEFAULT_PRIVACY_PASS_INTERVAL_MS } from "./lib/privacy/pass-config";

// Distinct from the migration lock — coordinates the reconcile sweep across a
// fleet so only one instance sweeps per tick.
const RECONCILE_LOCK_KEY = 4915_2027;

// The in-process sweep runs ON by default (audit #23): it's the backstop for
// both a leaked reserve (a config throw before settle) and the fire-and-forget
// settle (a post-stream DB hiccup that bills nothing). 5 min pairs with the
// 15-min grace window — a leak clears within ~grace+5min. Explicit
// CHAR_RECONCILE_INTERVAL_MS=0 opts out (e.g. when running billing:reconcile
// from external cron instead); any positive value overrides the cadence.
const DEFAULT_RECONCILE_INTERVAL_MS = 300_000;

/** `withFleetLock` returned this: another instance holds the key this tick. */
export const LOCK_HELD: unique symbol = Symbol("lock-held");

/**
 * Run `fn` under a fleet-wide Postgres try-advisory-lock: exactly one instance
 * runs it per tick, the others get `LOCK_HELD`. Checks out one pool client,
 * takes the lock, runs, unlocks, releases — the ONE copy of the block every
 * advisory-locked sweep below used to hand-roll.
 *
 * It THROWS on a failed checkout (a stalled DB, a 10 s connect timeout). The
 * caller's tick must therefore hold its `running` reset in a `finally` that
 * encloses this call — which is the bug this helper exists to make structural:
 * five sweeps had `pgPool.connect()` BEFORE their `try`, so one connect timeout
 * during a Colima stall was an unhandledRejection AND left `running = true`
 * forever, silently killing money reconcile, payment watch, host health, margin
 * and provider snapshots until the next restart (2026-10-16). Guard:
 * `instrumentation-node.test.ts`.
 */
export async function withFleetLock<T>(
  key: number,
  fn: (client: import("pg").PoolClient) => Promise<T>
): Promise<T | typeof LOCK_HELD> {
  const { pgPool } = await import("./lib/auth/db");
  const client = await pgPool.connect();
  try {
    // try-lock (non-blocking): if another instance holds it, skip this tick.
    const { rows } = await client.query<{ got: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS got",
      [key]
    );
    if (!rows[0]?.got) return LOCK_HELD;
    try {
      return await fn(client);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [key]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

/**
 * In-process wallet-settle reconciliation. ON by default; set
 * CHAR_RECONCILE_INTERVAL_MS=0 to disable (prod can instead run
 * `npm run billing:reconcile` from external cron). Sweeps on the configured
 * cadence; a Postgres try-advisory-lock makes exactly one instance in a fleet
 * do the work each tick (others skip). Safe to run alongside the normal settle:
 * settleTurn is idempotent (ledger unique (source, ref_id) + held/expired status
 * guard) and the sweep only touches reserves older than the grace window.
 */
export function startReconcileLoop() {
  const raw = process.env.CHAR_RECONCILE_INTERVAL_MS;
  const intervalMs =
    raw === undefined || raw === "" ? DEFAULT_RECONCILE_INTERVAL_MS : Number(raw);
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return; // explicit 0/invalid = off
  // Defaults from the shared timing module (audit #9a); reconcileUnsettledReserves
  // re-clamps so grace can never drop below RESERVE_TTL even via a bad env value.
  // `Number(x) || fallback` is NaN-safe here (0 isn't a meaningful minute/limit),
  // so numEnv would only differ by letting a literal "0" through — audit #20
  // deliberately left these three; see docs/archive/code-quality/code-fragility-audit.md #20.
  /* eslint-disable no-restricted-syntax -- see the note above (audit #20 exception) */
  const graceMinutes = Number(process.env.CHAR_RECONCILE_GRACE_MIN) || DEFAULT_GRACE_MIN;
  const abandonMinutes = Number(process.env.CHAR_RECONCILE_ABANDON_MIN) || DEFAULT_ABANDON_MIN;
  const limit = Number(process.env.CHAR_RECONCILE_LIMIT) || 500;
  /* eslint-enable no-restricted-syntax */
  let running = false; // skip a tick if the previous sweep is still in flight

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await withFleetLock(RECONCILE_LOCK_KEY, async () => {
        const { reconcileUnsettledReserves } = await import("./lib/billing/wallet");
        const r = await reconcileUnsettledReserves({ graceMinutes, abandonMinutes, limit });
        if (r.reconciled || r.abandoned) {
          console.warn(
            `[reconcile-loop] reconciled=${r.reconciled} abandoned=${r.abandoned} debited=${r.debitedMicro}µUSD`
          );
        }
        // Promo backstop rides the SAME money-backstop tick + lock (not
        // payment-watch, which is contractually observability-only): lands
        // redemption credits lost in the tx→credit gap, heals missed top-up
        // bonuses, expires lapsed grants. All idempotent.
        const { sweepPromoGrants } = await import("./lib/billing/promo/promo");
        const p = await sweepPromoGrants();
        if (p.recredited || p.expired) {
          console.warn(
            `[reconcile-loop] promo recredited=${p.recredited} expired=${p.expired} bonusChecked=${p.bonusChecked}`
          );
        }
        // Image-failure spike alert (screen outages burn COGS silently — the
        // user side is fully refunded, so only this notices). Never throws.
        const { sweepImageFailureSpike } = await import("./lib/images/failure-watch");
        await sweepImageFailureSpike();
        // Durable render tasks used to ride this 5-minute tick. They don't any
        // more (startImageTaskLoop): a `pending` row is a USER staring at a
        // skeleton tile, and up to five minutes of that is indistinguishable
        // from a broken one.
      });
    } catch (err) {
      console.error("[reconcile-loop] sweep failed (will retry next tick):", err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.(); // never keep the process alive just for the sweep
  console.log(`[reconcile-loop] enabled — every ${Math.round(intervalMs / 1000)}s`);
}

// Distinct from the reconcile/migration locks — the daily integrity scan and the
// 5-min settle sweep coordinate independently, so one instance can hold one lock
// while a different instance holds the other. Exported so a test can hold the same
// key and prove a concurrent scan skips (billing-invariants-tests.ts Sweep E).
export const INTEGRITY_LOCK_KEY = 4915_2028;

// The wallet ledger-integrity backstop runs ON by default (audit §11.4): it is
// the periodic check that every wallet's cached `balance_micro` (what the credit
// gate spends against) still equals SUM(its ledger rows) (the append-only truth).
// applyLedger writes both in one transaction, so drift means a balance write
// escaped that path — money mis-stated, silently, until someone looks. Every
// debit is already row-locked, so this is trust-but-verify, not the primary
// defense: a DAILY cadence, NOT the 5-min reconcile tick, and it's an O(ledger
// rows) scan. Explicit CHAR_INTEGRITY_INTERVAL_MS=0 opts out (e.g. when running
// `npm run billing:integrity` from external cron instead); any positive value
// overrides the cadence.
const DEFAULT_INTEGRITY_INTERVAL_MS = 86_400_000; // 24h
// First scan fires shortly after boot, not a full day later, so a box that
// restarts more than once a day is still checked at least once per boot.
const INTEGRITY_WARMUP_MS = 60_000;

/**
 * One wallet ledger-integrity scan — the tick body, exported so it can be driven
 * directly by a test against real Postgres (see billing-invariants-tests.ts
 * Sweep E) rather than only through the 24h scheduler. Read-only: it reads
 * balances and ledger sums; a drifted wallet fires a `wallet-balance-drift`
 * payment anomaly (container log + Sentry/GlitchTip), the same channel as
 * scripts/billing-integrity.ts and wallet.ts' 'wallet-went-negative'.
 *
 * A Postgres try-advisory-lock makes exactly one instance in a fleet run the scan
 * each tick; when another instance holds it this returns `{ skipped: true }` and
 * does nothing. On success returns the scan result; on error it logs and returns
 * `{ error: true }` so the loop keeps ticking.
 */
export async function runBalanceIntegrityScan(): Promise<
  { skipped: true } | { error: true } | { checked: number; drifted: number }
> {
  try {
    const r = await withFleetLock(INTEGRITY_LOCK_KEY, async () => {
      const { verifyAllBalanceInvariants } = await import("./lib/billing/wallet");
      const { checked, drifted } = await verifyAllBalanceInvariants();
      if (drifted.length > 0) {
        // Alert per drifted wallet, not once for the batch: each is its own money
        // anomaly and needs its own trace. Lazy import so the Sentry SDK only
        // loads on the path that actually reports (matching wallet.ts).
        const { alertPaymentAnomaly } = await import("./lib/report-error");
        for (const d of drifted) {
          alertPaymentAnomaly("wallet-balance-drift", {
            userId: d.userId,
            cached: d.cached,
            summed: d.summed,
            deltaMicro: d.cached - d.summed,
          });
        }
        console.error(
          `[integrity-loop] DRIFT — ${drifted.length} of ${checked} wallet(s) disagree with their ledger`
        );
      }
      return { checked, drifted: drifted.length };
    });
    return r === LOCK_HELD ? { skipped: true } : r;
  } catch (err) {
    console.error("[integrity-loop] scan failed (will retry next tick):", err);
    return { error: true };
  }
}

/**
 * In-process wallet ledger-integrity backstop. ON by default; set
 * CHAR_INTEGRITY_INTERVAL_MS=0 to disable (prod can instead run
 * `npm run billing:integrity` from external cron). Runs `runBalanceIntegrityScan`
 * daily by default with an initial run ~1 min after boot; the scan's advisory
 * lock makes exactly one instance in a fleet do the work each tick.
 */
export function startBalanceIntegrityLoop() {
  const intervalMs = numEnv(process.env.CHAR_INTEGRITY_INTERVAL_MS, DEFAULT_INTEGRITY_INTERVAL_MS);
  if (intervalMs <= 0) return; // explicit 0 (or garbage → default, never here) = off
  let running = false; // never overlap a slow scan with the next tick

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runBalanceIntegrityScan();
    } finally {
      running = false;
    }
  };

  const warmup = setTimeout(() => void tick(), INTEGRITY_WARMUP_MS);
  warmup.unref?.(); // the first scan must never keep the process alive
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(
    `[integrity-loop] enabled — every ${Math.round(intervalMs / 1000)}s (first scan in ${INTEGRITY_WARMUP_MS / 1000}s)`
  );
}

// The memory-backfill worker (chat import). Imported histories are embedded — and,
// if the user opts in, summarised/extracted — by draining chat_memory_job in BOUNDED
// slices, so a 1000-message import never runs inline in a request and never hogs the
// process. See src/lib/memory/memory-jobs.ts.
//
// Unlike the reconcile sweep this does NOT take a fleet-wide advisory lock: the queue
// leases rows with FOR UPDATE SKIP LOCKED, so every replica can drain it concurrently
// without colliding. That's the point of a queue over a sweep.
const DEFAULT_MEMORY_JOB_INTERVAL_MS = 5_000;

/**
 * Drain the memory-backfill queue on a cadence. ON by default; set
 * CHAR_MEMORY_JOB_INTERVAL_MS=0 to disable (e.g. to run the drain from an external
 * worker instead). One job per tick keeps the footprint predictable — a big backlog
 * takes more ticks, not more memory.
 */
export function startMemoryBackfillLoop() {
  const intervalMs = numEnv(process.env.CHAR_MEMORY_JOB_INTERVAL_MS, DEFAULT_MEMORY_JOB_INTERVAL_MS);
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false; // never overlap ticks — a slow slice must not stack up

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { leaseNextJob } = await import("./lib/memory/memory-jobs");
      const { runMemoryJob } = await import("./lib/memory/memory-job-runner");
      const job = await leaseNextJob();
      if (job) await runMemoryJob(job);
    } catch (err) {
      console.error("[memory-jobs] tick failed (will retry):", err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(`[memory-jobs] worker enabled — every ${Math.round(intervalMs / 1000)}s`);
}

// Studio zero-balance queue (lib/studio/queue.ts): drains queued studio turns
// once credit lands. Leasing is FOR UPDATE SKIP LOCKED on the turn rows
// themselves, so no fleet advisory lock is needed — instances just never
// collide on a row. The stale-turn reaper rides the same loop (~every
// STUDIO_REAP_EVERY ticks) instead of a second timer.
const DEFAULT_STUDIO_QUEUE_INTERVAL_MS = 5_000;
const STUDIO_REAP_EVERY = 60; // ≈ every 5 min at the default tick

export function startStudioQueueLoop() {
  const intervalMs = numEnv(process.env.CHAR_STUDIO_QUEUE_INTERVAL_MS, DEFAULT_STUDIO_QUEUE_INTERVAL_MS);
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false; // never overlap ticks — one slow turn must not stack up
  let ticks = 0;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { leaseDueStudioTurn, runQueuedStudioTurn, expireStaleStudioTurns } = await import(
        "./lib/studio/queue"
      );
      ticks += 1;
      if (ticks % STUDIO_REAP_EVERY === 1) await expireStaleStudioTurns();
      const turn = await leaseDueStudioTurn();
      if (turn) await runQueuedStudioTurn(turn);
    } catch (err) {
      console.error("[studio-queue] tick failed (will retry):", err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(`[studio-queue] worker enabled — every ${Math.round(intervalMs / 1000)}s`);
}

// Durable image render tasks (§6.2 reclaim): finish provider jobs that outlived
// their request — deliver + settle, or release the hold.
//
// Its own loop, not the 5-minute reconcile tick it used to ride: every open row
// is a client polling `GET /api/images/tasks/[ref]` with a skeleton tile on
// screen, and a tile that sits there for five minutes reads as broken rather
// than late. The rows lease themselves FOR UPDATE SKIP LOCKED (render-tasks.ts),
// so a fleet needs no advisory lock here — the same reasoning as the studio
// queue above. A still-pending row re-arms itself for POLL_INTERVAL_MS
// (render-tasks.ts), so this tick is the poll cadence end to end.
const DEFAULT_IMAGE_TASK_INTERVAL_MS = 5_000;

export function startImageTaskLoop() {
  const intervalMs = numEnv(process.env.CHAR_IMAGE_TASK_INTERVAL_MS, DEFAULT_IMAGE_TASK_INTERVAL_MS);
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false; // a sweep includes the delivery tail — never overlap ticks

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { sweepImageRenderTasks } = await import("./lib/images/render-tasks");
      const tasks = await sweepImageRenderTasks();
      if (tasks.delivered || tasks.failed || tasks.expired) {
        console.warn(
          `[image-tasks] polled=${tasks.polled} delivered=${tasks.delivered} failed=${tasks.failed} expired=${tasks.expired}`
        );
      }
    } catch (err) {
      console.error("[image-tasks] tick failed (will retry):", err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(`[image-tasks] worker enabled — every ${Math.round(intervalMs / 1000)}s`);
}

// Character Creator v2: drains queued suggestion deals. Same shape and same
// reasoning as the studio queue above — the deal row IS the queue, leased FOR
// UPDATE SKIP LOCKED, so no fleet advisory lock is needed. This loop is the
// DURABILITY half only: the deal route fires a drain itself so the first card
// starts immediately, and the tick is what picks a batch back up after a restart
// (and what runs the reaper that frees an idea's live-deal slot).
const DEFAULT_CREATOR_DEAL_INTERVAL_MS = 5_000;
const CREATOR_REAP_EVERY = 60; // ≈ every 5 min at the default tick

export function startCreatorDealLoop() {
  const intervalMs = numEnv(
    process.env.CHAR_CREATOR_DEAL_INTERVAL_MS,
    DEFAULT_CREATOR_DEAL_INTERVAL_MS,
  );
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false; // never overlap ticks — one slow batch must not stack up
  let ticks = 0;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { runDueCreatorDeals, expireStaleDeals } = await import(
        "./lib/characters/creator-deal"
      );
      ticks += 1;
      if (ticks % CREATOR_REAP_EVERY === 1) await expireStaleDeals();
      await runDueCreatorDeals();
    } catch (err) {
      console.error("[creator-deal] tick failed (will retry):", err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(`[creator-deal] worker enabled — every ${Math.round(intervalMs / 1000)}s`);
}

// Creator v2 slice 3: drains queued character BUILDS and portrait batches.
// Same shape again — both rows ARE their queues, leased FOR UPDATE SKIP
// LOCKED. Durability half only: the build/portrait routes kick their own
// drains inline; this tick resumes work after a restart (a crashed pass
// re-leases at its lease expiry and continues from the sections map) and runs
// the batch reaper that frees a character's one-live-batch slot.
const DEFAULT_CREATOR_BUILD_INTERVAL_MS = 5_000;
const BUILD_REAP_EVERY = 60; // ≈ every 5 min at the default tick

export function startCreatorBuildLoop() {
  const intervalMs = numEnv(
    process.env.CHAR_CREATOR_BUILD_INTERVAL_MS,
    DEFAULT_CREATOR_BUILD_INTERVAL_MS,
  );
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false;
  let ticks = 0;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { runDueCreatorBuilds, runDuePortraitBatches, expireStalePortraitBatches } =
        await import("./lib/characters/creator-build");
      ticks += 1;
      if (ticks % BUILD_REAP_EVERY === 1) await expireStalePortraitBatches();
      await runDueCreatorBuilds();
      await runDuePortraitBatches();
    } catch (err) {
      console.error("[creator-build] tick failed (will retry):", err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(`[creator-build] worker enabled — every ${Math.round(intervalMs / 1000)}s`);
}

// The daily billing watch (ONE tick, ONE lock): the realized-margin sweep over
// what we ACTUALLY billed vs ACTUALLY paid per (product, model), then the
// platform-COGS daily cap, then — on Mondays — a one-line heartbeat, because a
// channel that only ever speaks on failure is indistinguishable from a dead
// channel. The daily cadence IS the "re-alert while still underwater"
// mechanism; the per-debit alerts in wallet.ts remain the instant detector.
// ── Host-health sweep (provider-selection.md §10; plan 2026-09-06 Phase 3) ────
// Nightly: per (model, backend, serving host) over 7 days of usage_event, find
// the hosts that are outliers against their peers (empties, refusals, cut-offs,
// retries, p90 TTFT) and QUARANTINE them — out of routing for QUARANTINE_DAYS —
// under the guardrails in host-health-watch.ts. Fleet-locked like the margin
// sweep. ON by default; CHAR_HOST_HEALTH_INTERVAL_MS=0 opts out.
export const HOST_HEALTH_LOCK_KEY = 4915_2036;
const DEFAULT_HOST_HEALTH_INTERVAL_MS = 86_400_000; // 24h
const HOST_HEALTH_WARMUP_MS = 600_000; // first sweep ~10 min after boot

export function startHostHealthLoop() {
  const intervalMs = numEnv(process.env.CHAR_HOST_HEALTH_INTERVAL_MS, DEFAULT_HOST_HEALTH_INTERVAL_MS);
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await withFleetLock(HOST_HEALTH_LOCK_KEY, async () => {
        // The estimate tracks the market FIRST (cost-auto.ts): a refreshed
        // ceiling is what the sweep's ≥2-eligible guardrail then judges against.
        const { autoCostEnabled, refreshAutoCosts } = await import("./lib/inference/cost-auto");
        if (autoCostEnabled()) {
          const c = await refreshAutoCosts();
          console.log(
            `[cost-auto] ${c.ok ? "refreshed" : "FAILED"} ${c.backends} backend(s) — ${c.changes.length} change(s) [${c.changes.map((x) => `${x.model}:${x.action}`).join(", ")}], ${c.skipped.length} skipped`
          );
          // Same switch, same rules, the image roster (image-cost-auto.ts).
          const { refreshImageAutoCosts } = await import("./lib/images/image-cost-auto");
          const i = await refreshImageAutoCosts();
          console.log(
            `[cost-auto] images ${i.ok ? "refreshed" : "FAILED"} ${i.models} model(s) — ${i.changes.length} change(s) [${i.changes.map((x) => `${x.model}:${x.action}`).join(", ")}], ${i.missing.length} unpriced`
          );
        }
        const { runHostHealthSweep } = await import("./lib/inference/host-health-watch");
        const res = await runHostHealthSweep();
        console.log(
          `[host-health] ${res.ok ? "swept" : "FAILED"} ${res.hosts} host row(s) — ${res.outliers.length} outlier(s), ${res.quarantined.length} quarantined, ${res.skipped.length} skipped`
        );
      });
    } catch (err) {
      console.error("[host-health] tick failed (will retry next tick):", err);
    } finally {
      running = false;
    }
  };

  const warmup = setTimeout(() => void tick(), HOST_HEALTH_WARMUP_MS);
  warmup.unref?.();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(`[host-health] loop started (every ${intervalMs}ms, first in ${HOST_HEALTH_WARMUP_MS}ms)`);
}

export const REALIZED_MARGIN_LOCK_KEY = 4915_2034;
const DEFAULT_REALIZED_MARGIN_INTERVAL_MS = 86_400_000; // 24h
const REALIZED_MARGIN_WARMUP_MS = 360_000; // first sweep ~6 min after boot

/**
 * In-process daily billing watch. ON by default; set
 * CHAR_REALIZED_MARGIN_INTERVAL_MS=0 to disable. A try-advisory-lock makes
 * exactly one instance in a fleet run each tick. The sweeps are read-only and
 * never throw.
 */
export function startRealizedMarginLoop() {
  const intervalMs = numEnv(
    process.env.CHAR_REALIZED_MARGIN_INTERVAL_MS,
    DEFAULT_REALIZED_MARGIN_INTERVAL_MS
  );
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await withFleetLock(REALIZED_MARGIN_LOCK_KEY, async () => {
        const { runRealizedMarginSweep, billingHeartbeatMessage } = await import(
          "./lib/billing/realized-margin-watch"
        );
        const res = await runRealizedMarginSweep();
        console.log(`[realized-margin] swept ${res.groups} group(s) — ${res.risks.length} below policy`);
        const { runPlatformCogsSweep } = await import("./lib/billing/platform-cogs-watch");
        const cogs = await runPlatformCogsSweep();
        console.log(
          `[platform-cogs] 24h COGS ` +
            (cogs.cogs24hMicro == null ? "unavailable" : `${cogs.cogs24hMicro}µ`)
        );
        // Stateless weekly heartbeat: the daily tick that lands on a Monday
        // posts it. A short dev interval or a Monday restart posts extras —
        // the cheap direction to be wrong in (a duplicate is noise; a missed
        // heartbeat is the failure mode this exists to catch).
        if (new Date().getUTCDay() === 1) {
          const { postDiscordBilling } = await import("./lib/report-error");
          postDiscordBilling(billingHeartbeatMessage(res, cogs.cogs24hMicro));
        }
      });
    } catch (err) {
      console.error("[realized-margin] tick failed (will retry next tick):", err);
    } finally {
      running = false;
    }
  };

  const warmup = setTimeout(() => void tick(), REALIZED_MARGIN_WARMUP_MS);
  warmup.unref?.();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(
    `[realized-margin] enabled — every ${Math.round(intervalMs / 1000)}s (first sweep in ${REALIZED_MARGIN_WARMUP_MS / 1000}s)`
  );
}

// Provider snapshots (billing/provider-snapshots.ts): the daily data-survival
// export — pull each rail's own records into provider_snapshot and diff them
// against our topup mirror (provider-drift alerts). Distinct advisory-lock key;
// same fleet coordination as the other sweeps.
export const SNAPSHOT_LOCK_KEY = 4915_2033;
const DEFAULT_SNAPSHOT_INTERVAL_MS = 86_400_000; // 24h
const SNAPSHOT_WARMUP_MS = 300_000; // first export ~5 min after boot

/**
 * In-process provider-snapshot export + drift reconcile. ON by default; set
 * CHAR_SNAPSHOT_INTERVAL_MS=0 to disable. Daily by default with a first run
 * ~5 min after boot; a try-advisory-lock makes exactly one instance in a fleet
 * run each tick. Unconfigured rails are skipped (the sweep idles cheaply).
 */
export function startProviderSnapshotLoop() {
  const intervalMs = numEnv(process.env.CHAR_SNAPSHOT_INTERVAL_MS, DEFAULT_SNAPSHOT_INTERVAL_MS);
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await withFleetLock(SNAPSHOT_LOCK_KEY, async () => {
        const { runProviderSnapshotSweep } = await import("./lib/billing/provider-snapshots");
        const r = await runProviderSnapshotSweep();
        const total = r.exported.reduce((n, e) => n + e.upserted, 0);
        if (total > 0 || r.drifts.length > 0) {
          console.warn(
            `[provider-snapshots] upserted=${total} drifts=${r.drifts.length} skipped=[${r.skipped.join(",")}]`
          );
        }
      });
    } catch (err) {
      console.error("[provider-snapshots] tick failed (will retry next tick):", err);
    } finally {
      running = false;
    }
  };

  const warmup = setTimeout(() => void tick(), SNAPSHOT_WARMUP_MS);
  warmup.unref?.();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(
    `[provider-snapshots] enabled — every ${Math.round(intervalMs / 1000)}s (first export in ${SNAPSHOT_WARMUP_MS / 1000}s)`
  );
}

// Payment-pattern watch (billing/payment-watch.ts): stuck top-ups, top-up
// velocity, clawback rate — the smells no single event carries. Distinct
// advisory-lock key; same fleet coordination as the other sweeps.
export const PAYMENT_WATCH_LOCK_KEY = 4915_2031;
const DEFAULT_PAYMENT_WATCH_INTERVAL_MS = 3_600_000; // 1h
const PAYMENT_WATCH_WARMUP_MS = 240_000; // first sweep ~4 min after boot

/**
 * In-process payment-pattern watch. ON by default; set
 * CHAR_PAYMENT_WATCH_INTERVAL_MS=0 to disable. Hourly by default with a first
 * sweep ~4 min after boot; a try-advisory-lock makes exactly one instance in a
 * fleet run each tick. The sweep (runPaymentWatchSweep) is read-only and
 * alert-deduped — a failure only skips the tick, never touches billing.
 */
export function startPaymentWatchLoop() {
  const intervalMs = numEnv(process.env.CHAR_PAYMENT_WATCH_INTERVAL_MS, DEFAULT_PAYMENT_WATCH_INTERVAL_MS);
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await withFleetLock(PAYMENT_WATCH_LOCK_KEY, async () => {
        const { runPaymentWatchSweep } = await import("./lib/billing/payment-watch");
        await runPaymentWatchSweep();
      });
    } catch (err) {
      console.error("[payment-watch] tick failed (will retry next tick):", err);
    } finally {
      running = false;
    }
  };

  const warmup = setTimeout(() => void tick(), PAYMENT_WATCH_WARMUP_MS);
  warmup.unref?.();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(
    `[payment-watch] enabled — every ${Math.round(intervalMs / 1000)}s (first sweep in ${PAYMENT_WATCH_WARMUP_MS / 1000}s)`
  );
}

// NOWPayments reconcile (billing/nowpayments.ts): their IPN retries are finite
// and store-configured, so a lost `finished` would strand a paid crypto top-up
// — the sweep polls pending rows and settles through the same idempotent
// credit path as the webhook. 5-min cadence: crypto confirms in minutes, and
// the hourly pattern watch is too slow for "user paid, IPN lost".
export const NOWPAYMENTS_RECONCILE_LOCK_KEY = 4915_2032;
const DEFAULT_NOWPAYMENTS_RECONCILE_INTERVAL_MS = 300_000; // 5 min
const NOWPAYMENTS_RECONCILE_WARMUP_MS = 90_000; // first poll ~90 s after boot

/**
 * In-process NOWPayments reconcile loop. ON by default; set
 * CHAR_NOWPAYMENTS_RECONCILE_INTERVAL_MS=0 to disable. Each tick no-ops
 * unless the rail is configured (checked lazily so this module stays free of
 * app imports), and a sweep with zero pending rows makes zero provider calls,
 * so an unconfigured instance idles. Fleet advisory-locked like the others; a
 * failure only skips the tick, never touches billing.
 */
export function startNowpaymentsReconcileLoop() {
  const intervalMs = numEnv(
    process.env.CHAR_NOWPAYMENTS_RECONCILE_INTERVAL_MS,
    DEFAULT_NOWPAYMENTS_RECONCILE_INTERVAL_MS
  );
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { isNowpaymentsConfigured, runNowpaymentsReconcileSweep } = await import(
        "./lib/billing/nowpayments"
      );
      if (!isNowpaymentsConfigured()) return;
      await withFleetLock(NOWPAYMENTS_RECONCILE_LOCK_KEY, () => runNowpaymentsReconcileSweep());
    } catch (err) {
      console.error("[nowpayments-reconcile] tick failed (will retry next tick):", err);
    } finally {
      running = false;
    }
  };

  const warmup = setTimeout(() => void tick(), NOWPAYMENTS_RECONCILE_WARMUP_MS);
  warmup.unref?.();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(
    `[nowpayments-reconcile] enabled — every ${Math.round(intervalMs / 1000)}s (idles unless NOWPayments is configured)`
  );
}

// Privacy Pass sweep (lib/privacy/pass.ts, private-encrypted-chats.md §11.1):
// renews passes whose period ended, runs grace (one retry a day), lapses, and
// sends the once-per-period reminders. Hourly: a period end is a day-scale
// event, and a top-up during grace renews at once through the credit hook.
export const PRIVACY_PASS_LOCK_KEY = 4915_2037;
const PRIVACY_PASS_WARMUP_MS = 150_000; // first sweep ~2.5 min after boot

/**
 * In-process Privacy Pass loop. ON by default (1 h); set
 * CHAR_PRIVACY_PASS_INTERVAL_MS=0 to disable — then no pass renews and no
 * reminder goes out, but state is derived from the clock, so passes still go to
 * (silent) grace and then lapse.
 * Fleet advisory-locked; the sweep itself never throws (per-user failures are
 * reported and retried next tick), and the switch-off check is inside it.
 */
export function startPrivacyPassLoop() {
  const intervalMs = numEnv(process.env.CHAR_PRIVACY_PASS_INTERVAL_MS, DEFAULT_PRIVACY_PASS_INTERVAL_MS);
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { runPrivacyPassSweep } = await import("./lib/privacy/pass");
      const r = await withFleetLock(PRIVACY_PASS_LOCK_KEY, () => runPrivacyPassSweep());
      if (r !== LOCK_HELD && (r.renewed || r.grace || r.lapsed || r.warned || r.failed)) {
        console.log(
          `[privacy-pass] renewed=${r.renewed} grace=${r.grace} lapsed=${r.lapsed} warned=${r.warned} failed=${r.failed}`
        );
      }
    } catch (err) {
      console.error("[privacy-pass] tick failed (will retry next tick):", err);
    } finally {
      running = false;
    }
  };

  const warmup = setTimeout(() => void tick(), PRIVACY_PASS_WARMUP_MS);
  warmup.unref?.();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(`[privacy-pass] enabled — every ${Math.round(intervalMs / 1000)}s`);
}

// Tiered-retention prune for llm_task_run raw bodies (D10c). Distinct advisory-lock
// key from the reconcile/integrity sweeps so the fleet coordinates independently.
export const RETENTION_LOCK_KEY = 4915_2029;
const DEFAULT_RETENTION_INTERVAL_MS = 86_400_000; // 24h
const RETENTION_WARMUP_MS = 120_000; // first prune ~2 min after boot

/**
 * One retention-prune sweep — the tick body, exported so a test can drive it
 * directly against real Postgres. A fleet-wide try-advisory-lock makes exactly one
 * instance prune each tick; another instance holding it returns `{ skipped: true }`.
 * The prune itself is already batched (pruneRawTaskBodies), so this only adds the
 * fleet lock + logging.
 */
export async function runRetentionPrune(): Promise<
  { skipped: true } | { error: true } | { scrubbed: number }
> {
  try {
    const r = await withFleetLock(RETENTION_LOCK_KEY, async (client) => {
      const { pruneRawTaskBodies, prunePlatformTraces, drivePendingErasures } = await import(
        "./lib/prompts/run-lifecycle"
      );
      const { scrubbed } = await pruneRawTaskBodies();
      if (scrubbed > 0) console.warn(`[retention] scrubbed raw bodies from ${scrubbed} llm_task_run row(s)`);
      // Prune the DERIVED platform copy (R15c) on the SAME window. Best-effort by
      // contract (no-op on the fake path); the outer try/catch below is the backstop.
      await prunePlatformTraces();
      // Re-drive per-user erasures that didn't complete (R15b, sweep #11) — the only
      // thing that can, since the account row is already gone. Shares this sweep's
      // advisory lock, so exactly one instance drains the queue per tick.
      // Deferred content erasure for accounts deleted past their retention window
      // (sweep #3). Same lock, same tick; never throws.
      const { eraseExpiredDeletedAccounts } = await import("./lib/auth/account-erasure");
      const acct = await eraseExpiredDeletedAccounts();
      if (acct.scanned > 0) {
        console.warn(
          `[retention] deleted-account content — erased ${acct.erased} of ${acct.scanned} due, ${acct.failed} failed`
        );
      }
      const { cleared, pending, stuck, orphaned } = await drivePendingErasures();
      if (cleared > 0 || pending > 0 || orphaned > 0) {
        console.warn(
          `[retention] trace erasures — cleared ${cleared}, still pending ${pending}, stuck ${stuck}, orphaned ${orphaned}`
        );
      }
      // Webhook-archive PII scrub: NULL raw payloads past the window, keep the
      // structured row (event id/type/outcome) forever — the accounting facts
      // survive provider loss, the customer PII doesn't outlive its purpose.
      // <= 0 = keep raw bodies forever (deliberate resilience-over-privacy call).
      const archiveDays = numEnv(process.env.CHAR_WEBHOOK_ARCHIVE_RETENTION_DAYS, 180);
      if (archiveDays > 0) {
        const res = await client.query(
          `UPDATE webhook_event SET raw_body = NULL, payload = NULL
            WHERE received_at < now() - make_interval(days => $1)
              AND (raw_body IS NOT NULL OR payload IS NOT NULL)`,
          [archiveDays]
        );
        if ((res.rowCount ?? 0) > 0) {
          console.warn(`[retention] scrubbed raw payloads from ${res.rowCount} webhook_event row(s)`);
        }
      }
      // Re-scrub provider snapshots of erased accounts: the daily export can
      // re-fill a scrubbed row while the provider object is inside the snapshot
      // window (account-erasure runs once; this keeps its guarantee daily).
      const snapRescrub = await client.query(
        `UPDATE provider_snapshot ps SET payload = '{}'::jsonb
          WHERE ps.user_id IN (SELECT id FROM deleted_account_audit)
            AND ps.payload <> '{}'::jsonb`
      );
      if ((snapRescrub.rowCount ?? 0) > 0) {
        console.warn(`[retention] re-scrubbed ${snapRescrub.rowCount} provider_snapshot row(s) for erased accounts`);
      }
      return { scrubbed };
    });
    return r === LOCK_HELD ? { skipped: true } : r;
  } catch (err) {
    console.error("[retention] prune failed (will retry next tick):", err);
    return { error: true };
  }
}

/**
 * In-process raw-body retention prune. ON by default; set CHAR_RETENTION_INTERVAL_MS=0
 * to disable (e.g. to run the prune from external cron instead). Daily by default with
 * a first sweep ~2 min after boot; the sweep's advisory lock makes exactly one instance
 * in a fleet do the work each tick.
 */
export function startRetentionPruneLoop() {
  const intervalMs = numEnv(process.env.CHAR_RETENTION_INTERVAL_MS, DEFAULT_RETENTION_INTERVAL_MS);
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runRetentionPrune();
    } finally {
      running = false;
    }
  };

  const warmup = setTimeout(() => void tick(), RETENTION_WARMUP_MS);
  warmup.unref?.();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(
    `[retention] prune loop enabled — every ${Math.round(intervalMs / 1000)}s (first sweep in ${RETENTION_WARMUP_MS / 1000}s)`
  );
}

// ── Observability heartbeat ──────────────────────────────────────────────────
// Distinct lock: one instance per fleet sends + verifies the canary per tick
// (a per-replica heartbeat would multiply the Discord alert on an outage).
export const OBS_HEARTBEAT_LOCK_KEY = 4915_2035;

const DEFAULT_OBS_HEARTBEAT_INTERVAL_MS = 3_600_000; // hourly
const OBS_HEARTBEAT_WARMUP_MS = 600_000; // first beat ~10 min after boot

/**
 * Observability heartbeat loop — the mid-run outage detector: sends a canary
 * through the REAL Sentry SDK path and verifies GlitchTip actually STORED it
 * (src/lib/observability-heartbeat.ts); a miss screams via container log +
 * Discord, the channels that don't depend on the broken backend. ON by default;
 * CHAR_OBS_HEARTBEAT_INTERVAL_MS=0 opts out. Advisory-locked → one instance in
 * a fleet beats per tick.
 */
export function startObservabilityHeartbeatLoop() {
  const intervalMs = numEnv(
    process.env.CHAR_OBS_HEARTBEAT_INTERVAL_MS,
    DEFAULT_OBS_HEARTBEAT_INTERVAL_MS,
  );
  if (intervalMs <= 0) return; // explicit 0 = off
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await withFleetLock(OBS_HEARTBEAT_LOCK_KEY, async () => {
        const { runObservabilityHeartbeat } = await import("./lib/observability-heartbeat");
        const r = await runObservabilityHeartbeat();
        if (r.status === "ok") {
          console.log(`[observability-heartbeat] ✓ canary stored (${r.eventId})`);
        }
        // "failed" already screamed inside the runner; "skipped"/"sent-only" are quiet.
      });
    } catch (err) {
      console.error("[observability-heartbeat] tick failed (will retry next tick):", err);
    } finally {
      running = false;
    }
  };

  const warmup = setTimeout(() => void tick(), OBS_HEARTBEAT_WARMUP_MS);
  warmup.unref?.();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  console.log(
    `[observability-heartbeat] loop enabled — every ${Math.round(intervalMs / 1000)}s (first beat in ${OBS_HEARTBEAT_WARMUP_MS / 1000}s)`,
  );
}
