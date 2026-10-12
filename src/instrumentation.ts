// Next.js instrumentation hook. Loads the right Sentry/GlitchTip init for the
// active runtime at server startup. Enabled via experimental.instrumentationHook
// in next.config.mjs (required on Next 14). All inits no-op without a DSN.
import * as Sentry from "@sentry/nextjs";
// Pure, dependency-free leaf — safe to static-import here (won't pull node-only
// code into the edge bundle). Route boolean flags through it so `=true`/`=on`
// work, not just the literal `=1` (an incident-time footgun otherwise).
import { truthyEnv } from "./lib/env-flags";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Observability gate (FAIL FAST, before anything else): SENTRY_DSN must be
    // present, well-formed, AND answer a live ingest probe — in EVERY
    // environment, dev included. A missing/broken error backend once let six
    // image-generation failures pass with zero notifications (2026-08-22).
    // Explicit opt-out: CHAR_ALLOW_NO_OBSERVABILITY=1 (CI / emergency only).
    // Success is cached on globalThis so dev HMR doesn't re-probe every reload.
    const og = globalThis as typeof globalThis & { __charObservabilityOk?: boolean };
    if (!og.__charObservabilityOk) {
      const { verifyObservabilityAtBoot, verifyTracePlatformAtBoot } = await import(
        "./lib/observability-gate"
      );
      await verifyObservabilityAtBoot(); // throws → boot refused
      // Same posture for the trace platform: with CHAR_PROMPT_PLATFORM=langfuse
      // an invalid/unreachable config would otherwise silently no-op every
      // trace (the adapter's never-throw contract). Inert when the platform is
      // off/fake.
      await verifyTracePlatformAtBoot(); // throws → boot refused
      og.__charObservabilityOk = true;
    }
    // Moderation config gate (same posture, NO opt-out): every screen switch,
    // the policy path and the chat screen budget must be explicitly set — a
    // moderation posture is never implied by an absent var (owner rule,
    // 2026-09-19). Runs after observability so a disarmed screen can be
    // reported, not just logged.
    const mg = globalThis as typeof globalThis & { __charModerationOk?: boolean };
    if (!mg.__charModerationOk) {
      const { verifyModerationConfigAtBoot } = await import("./lib/moderation-config");
      await verifyModerationConfigAtBoot(); // throws → boot refused
      mg.__charModerationOk = true;
    }
    await import("../sentry.server.config");
    // Apply pending Drizzle migrations at boot. This is the in-process schema
    // mechanism for dev and a safety net in prod (the deploy can also run
    // `npm run db:migrate` as a one-off before boot). Idempotent + advisory-locked
    // (src/db/migrate.ts), so concurrent boots apply exactly once. Replaces the
    // former ensureUserColumns() band-aid — those columns are now migration 0001.
    try {
      const { runMigrations } = await import("./db/migrate");
      await runMigrations();
    } catch (err) {
      // FAIL FAST: never serve traffic against an unmigrated/partial schema (a
      // half-applied migration, or a fresh DB not yet bootstrapped). Crash the
      // boot so the orchestrator restarts — recovering a transient DB hiccup, and
      // keeping a genuinely-broken migration visibly DOWN instead of silently
      // serving a broken schema. The clean prod path is `npm run db:setup` (or
      // db:migrate) as a one-off BEFORE boot. Escape hatch: CHAR_MIGRATE_NONFATAL.
      console.error("[instrumentation] migrations failed at boot — refusing to start:", err);
      if (truthyEnv(process.env.CHAR_MIGRATE_NONFATAL)) {
        console.error("[instrumentation] CHAR_MIGRATE_NONFATAL set — booting anyway (unsafe).");
      } else {
        throw err;
      }
    }
    // Item #17 — seed the managed catalog into Postgres (source of truth) from
    // the YAML seed file IF the char_catalog doc is absent. Best-effort + logged:
    // the loader falls back to the YAML file until the doc exists, so a seed hiccup
    // (or a malformed seed, which surfaces LOUD on first managed use) must not crash
    // boot. Absent-only + advisory-locked → one replica seeds, admin edits survive.
    try {
      const { seedCatalogIfAbsent } = await import("./lib/billing/char-catalog");
      const r = await seedCatalogIfAbsent();
      if (r.seeded) console.log("[instrumentation] managed catalog seeded to Postgres from YAML.");
    } catch (err) {
      console.warn("[instrumentation] catalog seed skipped (YAML fallback stays active):", err);
    }
    // Slice 2b — seed the image-generation catalog (image_catalog doc) from its
    // YAML seed file IF absent. Same posture as the char catalog above: best-
    // effort, absent-only, advisory-locked; the loader falls back to the YAML
    // until the doc exists.
    try {
      const { seedImageCatalogIfAbsent } = await import("./lib/images/image-catalog");
      const r = await seedImageCatalogIfAbsent();
      if (r.seeded) console.log("[instrumentation] image catalog seeded to Postgres from YAML.");
    } catch (err) {
      console.warn("[instrumentation] image catalog seed skipped (YAML fallback stays active):", err);
    }
    // Managed prompt store — SYNC each registered task to its code seed
    // (docs/architecture/prompts.md §sync): fresh tasks seed v1 active; a changed
    // code template propagates as an appended, audited version; a task whose
    // ACTIVE version is admin-authored is HELD (draft saved, warned, never
    // clobbered). Idempotent + advisory-locked → safe under concurrent replicas.
    // Best-effort — the resolver is the loud gate on use.
    try {
      const { syncPrompts } = await import("./lib/prompts/prompt-store");
      const { reportError } = await import("./lib/report-error");
      const r = await syncPrompts();
      if (r.seeded.length) console.log(`[instrumentation] prompt store seeded: ${r.seeded.join(", ")}.`);
      if (r.synced.length)
        console.log(`[instrumentation] prompt store synced to code seeds: ${r.synced.join(", ")}.`);
      if (r.errors.length) {
        const tasks = r.errors.map((e) => e.task);
        console.error(`[instrumentation] prompt store sync FAILED for: ${tasks.join(", ")}.`, r.errors[0]?.error);
        reportError("prompt-sync", r.errors[0]?.error, { failedTasks: tasks });
      }
      for (const h of r.held)
        console.warn(
          `[instrumentation] prompt "${h.task}" drifted from the code seed but its active version is admin-authored — draft v${h.draftVersion} already saved; activate or ignore it in /admin/prompts.`,
        );
      if (r.held.length)
        reportError("prompt-sync", new Error(`prompt sync HELD (admin-authored active differs from code seed): ${r.held.map((h) => h.task).join(", ")}`), { held: r.held });
      if (r.unknownTasks.length)
        console.warn(`[instrumentation] prompt store has rows for unknown tasks: ${r.unknownTasks.join(", ")}.`);
      if (r.missingActive.length) {
        // The "deployed env serves with no prompts" signal — every task feature
        // 503s on use until this is fixed, so it must reach GlitchTip, not only logs.
        console.warn(`[instrumentation] prompt store tasks with NO active version: ${r.missingActive.join(", ")}.`);
        reportError("prompt-sync", new Error(`prompt store tasks with NO active version: ${r.missingActive.join(", ")}`), { missingActive: r.missingActive });
      }
    } catch (err) {
      console.warn("[instrumentation] prompt store sync skipped:", err);
      const { reportError } = await import("./lib/report-error");
      reportError("prompt-sync", err);
    }
    // Catalog reasoning-reserve gate (FAIL FAST). A managed catalog model flagged
    // `reasoning: true` but lacking `reasoningReserveMultiplier > 1` under-reserves
    // the pre-flight HOLD (reasoning tokens are billed as completion beyond
    // max_tokens); a low-balance wallet can dip negative for a turn (the settle is
    // still exact). Refuse to boot. Item 13: this gate keys off the EXPLICIT
    // `reasoning` flag, NOT a name-sniffing regex — so a rename is covered iff the
    // operator flags it, and a regex typo can never refuse startup. `npm run
    // check:catalog` (authoritative OpenRouter API + the sole regex copy) is the
    // pre-deploy gate that also detects an unflagged reasoning model. BYOK-only
    // deploys (no catalog) are unaffected. Escape hatch: CHAR_ALLOW_UNRESERVED_REASONING.
    let charCfg = null;
    try {
      const { loadCharConfig } = await import("./lib/billing/char-catalog");
      charCfg = await loadCharConfig();
    } catch (err) {
      // A malformed catalog is surfaced by loadCharConfig's own validation on first
      // managed use — don't turn an unrelated parse hiccup into a boot crash here.
      console.warn("[instrumentation] catalog load failed; reasoning gate skipped:", err);
    }
    if (charCfg) {
      const { findUnreservedReasoningModels } = await import("./lib/billing/char-catalog");
      const offenders = findUnreservedReasoningModels(charCfg);
      if (offenders.length) {
        const list = offenders.map((o) => `${o.model} (${o.backend})`).join(", ");
        const msg = `[instrumentation] catalog reasoning model(s) missing reasoningReserveMultiplier: ${list}. Set it (e.g. 3) — see docs/architecture/billing-reserve-and-reasoning.md.`;
        if (truthyEnv(process.env.CHAR_ALLOW_UNRESERVED_REASONING)) {
          console.error(`${msg} CHAR_ALLOW_UNRESERVED_REASONING set — booting anyway (unsafe).`);
        } else {
          console.error(`${msg} Refusing to start.`);
          throw new Error("unreserved reasoning model(s) in catalog — see logs");
        }
      }
    }
    // Item #16 — backfill on-disk avatar blobs into Postgres bytea. Fire-and-
    // forget + best-effort: the read path falls back to disk until the row exists
    // (character-store.getAvatar / personas.readAvatar), so a slow/failed backfill
    // must NOT delay readiness or crash boot. Instant no-op once the on-disk avatar
    // trees are empty/removed (the documented post-cutover cleanup). The controlled
    // path is `npm run avatars:backfill` as a one-off before/during a deploy.
    void import("./lib/characters/avatar-backfill")
      .then(({ backfillAvatarsIfNeeded }) => backfillAvatarsIfNeeded())
      .then((r) => {
        if (r && !("skipped" in r)) {
          console.log(
            `[instrumentation] avatar backfill — character: ${r.characterInserted} inserted, persona: ${r.personaUpdated} updated.`,
          );
        }
      })
      .catch((err) => console.warn("[instrumentation] avatar backfill skipped:", err));

    // 0089 — `character_card.body_hash` for rows written before the column
    // existed. Same posture as the avatar backfill: best-effort, idempotent
    // (only NULL rows), never delays readiness. Until it lands, the publish
    // duplicate gate still refuses an exact-card clone (its card_id floor).
    // The controlled path is `npm run cards:backfill-body-hash`.
    void import("./lib/characters/body-hash-backfill")
      .then(({ backfillBodyHashes }) => backfillBodyHashes())
      .then((r) => {
        if (r.updated > 0) {
          console.log(`[instrumentation] body-hash backfill — ${r.updated} card(s) hashed.`);
        }
      })
      .catch((err) => console.warn("[instrumentation] body-hash backfill skipped:", err));

    // 0101 — `published_character.search_text` for rows published before the
    // column existed. Same posture as the body-hash backfill: best-effort,
    // idempotent (only '' rows), never delays readiness. Until it lands those
    // rows are simply absent from Discover's search (the grid still shows
    // them). The controlled path is `npm run discover:backfill-search-text`.
    void import("./lib/discover/search-text")
      .then(({ backfillSearchText }) => backfillSearchText())
      .then((r) => {
        if (r.updated > 0) {
          console.log(`[instrumentation] search-text backfill — ${r.updated} publication(s) indexed.`);
        }
      })
      .catch((err) => console.warn("[instrumentation] search-text backfill skipped:", err));

    // In-process wallet-settle reconciliation — the backstop for leaked reserves
    // and lost fire-and-forget settles. ON by default (CHAR_RECONCILE_INTERVAL_MS=0
    // opts out; prod can run `npm run billing:reconcile` from external cron instead).
    // Lives in a separate node-only module imported INLINE here so webpack prunes it
    // (and its pg/crypto deps) from the edge/client builds — see instrumentation-node.ts.
    const {
      startReconcileLoop,
      startMemoryBackfillLoop,
      startStudioQueueLoop,
      startImageTaskLoop,
      startCreatorDealLoop,
      startCreatorBuildLoop,
      startBalanceIntegrityLoop,
      startRetentionPruneLoop,
      startRealizedMarginLoop,
      startHostHealthLoop,
      startPaymentWatchLoop,
      startNowpaymentsReconcileLoop,
      startProviderSnapshotLoop,
      startObservabilityHeartbeatLoop,
    } = await import("./instrumentation-node");

    // Guard against `next dev` HMR re-invoking register(): module-level state
    // in instrumentation-node resets on reload, so without this flag (which
    // survives on globalThis) each reload would stack another set of intervals.
    const g = globalThis as typeof globalThis & { __charLoopsStarted?: boolean };
    if (g.__charLoopsStarted) return;
    g.__charLoopsStarted = true;

    startReconcileLoop();

    // Drains chat_memory_job: embeds imported chat history (local/free) and runs an
    // opted-in "Build memory from this history" backfill, in bounded slices with
    // retry/backoff. ON by default; CHAR_MEMORY_JOB_INTERVAL_MS=0 opts out.
    startMemoryBackfillLoop();

    // Drains the Studio's zero-balance queued turns once credit lands (webhook
    // kick or balance re-check) and reaps 24h-stale ones. ON by default;
    // CHAR_STUDIO_QUEUE_INTERVAL_MS=0 opts out.
    startStudioQueueLoop();

    // Finishes provider image jobs that outlived their request (the 202
    // `pending` handoff). Its own fast tick, not the 5-min reconcile one: an
    // open row is a live skeleton tile someone is watching. ON by default;
    // CHAR_IMAGE_TASK_INTERVAL_MS=0 opts out.
    startImageTaskLoop();

    // Picks up Character Creator suggestion deals after a restart and reaps
    // stale ones (the deal route drains inline for the normal case). ON by
    // default; CHAR_CREATOR_DEAL_INTERVAL_MS=0 opts out.
    startCreatorDealLoop();

    // Creator v2 builds + portrait batches: resumes crashed passes after a
    // restart and reaps stale batches (routes kick their own drains inline).
    // ON by default; CHAR_CREATOR_BUILD_INTERVAL_MS=0 opts out.
    startCreatorBuildLoop();

    // Daily wallet ledger-integrity backstop: does every wallet's cached balance
    // still equal SUM(its ledger)? Trust-but-verify — every debit is already
    // row-locked — so DAILY (fleet advisory-locked), not the 5-min reconcile
    // cadence. ON by default; CHAR_INTEGRITY_INTERVAL_MS=0 opts out (or run
    // `npm run billing:integrity` from external cron instead).
    startBalanceIntegrityLoop();

    // Daily tiered-retention prune: scrubs raw llm_task_run bodies past the
    // retention window (D10c) while keeping per-version aggregate stats forever.
    // Fleet advisory-locked; ON by default, CHAR_RETENTION_INTERVAL_MS=0 opts out.
    startRetentionPruneLoop();

    // Daily billing watch: the realized-margin sweep (what we actually billed
    // vs actually paid, per (product, model), 7-day window), the platform-COGS
    // daily cap, and a Monday heartbeat line — one tick, one advisory lock.
    // ON by default; CHAR_REALIZED_MARGIN_INTERVAL_MS=0 opts out.
    startRealizedMarginLoop();

    // Nightly host-health sweep: quarantines OpenRouter hosts that are outliers
    // against their peers on the same model (empties, refusals, cut-offs, p90
    // TTFT), under the guardrails in lib/inference/host-health-watch.ts. ON by
    // default; CHAR_HOST_HEALTH_INTERVAL_MS=0 opts out.
    startHostHealthLoop();

    // Hourly payment-pattern watch: stuck top-ups (webhook never arrived),
    // top-up velocity (card-testing), clawback rate (the account-termination
    // ratio) — provider-agnostic over the payment registry. ON by default;
    // CHAR_PAYMENT_WATCH_INTERVAL_MS=0 opts out.
    startPaymentWatchLoop();

    // 5-min NOWPayments reconcile: polls pending crypto top-ups and settles
    // lost-IPN payments through the same idempotent credit path as the
    // webhook. Idles unless the rail is configured. ON by default;
    // CHAR_NOWPAYMENTS_RECONCILE_INTERVAL_MS=0 opts out.
    startNowpaymentsReconcileLoop();

    // Daily provider snapshots: pull each configured rail's own records
    // (charges/sessions/refunds/disputes/payouts, crypto payments) into
    // provider_snapshot and diff against the topup mirror — provider-loss data
    // survival + drift alerts. ON by default; CHAR_SNAPSHOT_INTERVAL_MS=0 opts out.
    startProviderSnapshotLoop();

    // Hourly observability heartbeat: a canary through the REAL SDK path,
    // verified STORED via the GlitchTip API — the mid-run outage detector the
    // boot gate can't be (a backend that dies AFTER boot drops events
    // silently). Misses scream via log + Discord. ON by default;
    // CHAR_OBS_HEARTBEAT_INTERVAL_MS=0 opts out.
    startObservabilityHeartbeatLoop();
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }
}

// Captures errors thrown inside the React Server Components / route render
// pipeline (these never reach our try/catch + logUpstreamError path).
export const onRequestError = Sentry.captureRequestError;
