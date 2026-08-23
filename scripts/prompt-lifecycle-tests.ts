// Iteration-5 lifecycle + analytics tests (prompt-management-build-plan.md
// iteration 5). All against the authoritative Postgres store, zero external spend:
//   • cascade-delete — deleteUserTaskRuns removes the user's llm_task_run rows
//     (authoritative PG delete) AND best-effort clears the platform trace copy.
//   • retention prune — pruneRawTaskBodies scrubs raw bodies past the window while
//     KEEPING aggregate columns; batched (partition-friendly); idempotent.
//   • drift guard — RAW_BODY_RETENTION_DAYS single-sources the window; the boundary
//     is exercised so a hardcoded number in the query would fail.
//   • analytics SQL — promptVersionStats (outcome distribution, mean cost, p95 by
//     model, GROUP BY prompt_id) + promptFunnel on seeded rows.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/prompt-lifecycle-tests.ts

import { readFileSync } from "fs";
import { newPublicId } from "../src/lib/short-id.ts";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();
function loadEnvVar(key: string): void {
  if (process.env[key]) return;
  try {
    const m = readFileSync(".env.local", "utf8").match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, "m"));
    if (m?.[1]) process.env[key] = m[1].trim().replace(/^["']|["']$/g, "");
  } catch {
    /* no .env.local */
  }
}
loadEnvVar("BETTER_AUTH_SECRET");
loadEnvVar("CHAR_SECRETS_KEY");

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const TASK = "enhance_description";
const UA = "lifecycle-test-user-a";
const UB = "lifecycle-test-user-b";
const uuid = () => (globalThis as { crypto: Crypto }).crypto.randomUUID();
const DAY_MS = 86_400_000;

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  const store = await import("../src/lib/prompts/prompt-store.ts");
  const lifecycle = await import("../src/lib/prompts/run-lifecycle.ts");
  const platformMod = await import("../src/lib/prompts/platform.ts");
  const analytics = await import("../src/lib/analytics/prompt-analytics.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  const ALL_RANGE = { from: null, to: null };

  async function wipeRuns(): Promise<void> {
    await pgPool.query(`DELETE FROM llm_task_run WHERE user_id = ANY($1)`, [[UA, UB]]);
  }

  // Wipe our run rows FIRST — they FK-reference llm_prompt, so the prompt delete
  // below would violate the FK if a prior (aborted) run left rows behind.
  await wipeRuns();
  // Two prompt versions so per-version (GROUP BY prompt_id) analytics has ≥2 groups.
  await pgPool.query(`DELETE FROM llm_prompt WHERE task = $1`, [TASK]);
  store.reloadPrompts();
  await store.seedPromptsIfAbsent(); // version 1, active
  // A second (inactive) version, so GROUP BY prompt_id yields two distinct rows.
  const v2Id = uuid();
  await pgPool.query(
    `INSERT INTO llm_prompt (id, task, variant, version, template, model, active)
     VALUES ($1,$2,'default',2,'v2 template','char-prime',false)`,
    [v2Id, TASK],
  );
  const { rows: pr } = await pgPool.query<{ id: string; version: number }>(
    `SELECT id, version FROM llm_prompt WHERE task = $1 ORDER BY version`,
    [TASK],
  );
  const v1Id = pr.find((r) => r.version === 1)!.id;

  // Insert a run row with full control over the analytics-relevant columns.
  async function seedRun(opts: {
    userId: string;
    promptId: string;
    model: string;
    outcome: string | null;
    costMicro: number | null;
    durationMs: number | null;
    ageDays?: number; // created_at = now - ageDays
    input?: string;
    output?: string | null;
    finalText?: string | null;
    failureCode?: string | null;
    failureDetail?: string | null;
  }): Promise<string> {
    const id = uuid();
    const createdAt = new Date(Date.now() - (opts.ageDays ?? 0) * DAY_MS).toISOString();
    await pgPool.query(
      `INSERT INTO llm_task_run
         (id, short_id, user_id, task, prompt_id, model, group_id, attempt, input, output,
          cost_micro, duration_ms, outcome, final_text, created_at, failure_code, failure_detail)
       VALUES ($1,$16,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        id, opts.userId, TASK, opts.promptId, opts.model, uuid(),
        opts.input ?? "raw input", opts.output ?? "raw output",
        opts.costMicro, opts.durationMs, opts.outcome, opts.finalText ?? null, createdAt,
        opts.failureCode ?? null, opts.failureDetail ?? null,
        // $16 — the run's humane ref (NOT NULL since 0064); the suite addresses
        // rows by their uuid PK, so this only has to exist and be unique.
        newPublicId(),
      ],
    );
    return id;
  }

  // ── Retention prune: scrub old, keep new, keep aggregates, batched ──────────
  console.log("\n  retention prune (tiered D10c):");
  await wipeRuns();
  const RD = lifecycle.RAW_BODY_RETENTION_DAYS;
  // Old rows (past the window) — should be scrubbed. Give aggregate values to
  // confirm they SURVIVE the scrub (stats are forever).
  const oldIds: string[] = [];
  for (let i = 0; i < 5; i++) {
    oldIds.push(
      await seedRun({
        userId: UA, promptId: v1Id, model: "char-prime", outcome: "accepted",
        costMicro: 1000, durationMs: 250, ageDays: RD + 3,
        input: "old raw in", output: "old raw out", finalText: "kept",
      }),
    );
  }
  // A recent row (inside the window) — must NOT be scrubbed.
  const freshId = await seedRun({
    userId: UA, promptId: v1Id, model: "char-prime", outcome: "accepted",
    costMicro: 2000, durationMs: 300, ageDays: RD - 3,
    input: "fresh raw in", output: "fresh raw out", finalText: "fresh kept",
  });

  // batchSize=2 over 5 old rows ⇒ multiple passes (batches=true proves partitioning).
  const res = await lifecycle.pruneRawTaskBodies({ batchSize: 2 });
  check("prune scrubbed all 5 old rows", res.scrubbed === 5, `scrubbed=${res.scrubbed}`);
  check("prune ran multiple batches (partition-friendly)", res.batches === true);

  const scrubbed = await pgPool.query<{
    input: string; output: string | null; final_text: string | null;
    cost_micro: string | null; duration_ms: number | null; outcome: string | null; model: string;
  }>(`SELECT input, output, final_text, cost_micro, duration_ms, outcome, model FROM llm_task_run WHERE id = $1`, [oldIds[0]]);
  const s = scrubbed.rows[0]!;
  check("scrubbed: input cleared to ''", s.input === "", JSON.stringify(s.input));
  check("scrubbed: output NULL", s.output === null);
  check("scrubbed: final_text NULL", s.final_text === null);
  check("scrubbed: cost_micro KEPT (aggregate forever)", Number(s.cost_micro) === 1000);
  check("scrubbed: duration_ms KEPT", s.duration_ms === 250);
  check("scrubbed: outcome KEPT", s.outcome === "accepted");
  check("scrubbed: model KEPT", s.model === "char-prime");

  const fresh = await pgPool.query<{ input: string; output: string | null }>(
    `SELECT input, output FROM llm_task_run WHERE id = $1`, [freshId],
  );
  check("fresh row NOT scrubbed (input intact)", fresh.rows[0]?.input === "fresh raw in");
  check("fresh row NOT scrubbed (output intact)", fresh.rows[0]?.output === "fresh raw out");

  // Idempotent: re-running scrubs nothing new.
  const res2 = await lifecycle.pruneRawTaskBodies({ batchSize: 2 });
  check("prune idempotent (re-run scrubs 0)", res2.scrubbed === 0, `scrubbed=${res2.scrubbed}`);

  // ── Drift guard for the retention constant ──────────────────────────────────
  // Exercise the exact boundary: a row just OUTSIDE the window is scrubbed, one
  // just INSIDE is not. If the query hardcoded a different number than
  // RAW_BODY_RETENTION_DAYS, one of these flips and the test fails.
  console.log("\n  retention-days drift guard:");
  check("RAW_BODY_RETENTION_DAYS === 30 (documented policy)", RD === 30, String(RD));
  await wipeRuns();
  const justOld = await seedRun({
    userId: UA, promptId: v1Id, model: "char-prime", outcome: null,
    costMicro: null, durationMs: null, ageDays: RD + 1, input: "just-old", output: "o",
  });
  const justNew = await seedRun({
    userId: UA, promptId: v1Id, model: "char-prime", outcome: null,
    costMicro: null, durationMs: null, ageDays: RD - 1, input: "just-new", output: "o",
  });
  await lifecycle.pruneRawTaskBodies({ batchSize: 100 });
  const jo = await pgPool.query<{ input: string }>(`SELECT input FROM llm_task_run WHERE id=$1`, [justOld]);
  const jn = await pgPool.query<{ input: string }>(`SELECT input FROM llm_task_run WHERE id=$1`, [justNew]);
  check("row at window+1 day → scrubbed", jo.rows[0]?.input === "", JSON.stringify(jo.rows[0]?.input));
  check("row at window−1 day → kept", jn.rows[0]?.input === "just-new", JSON.stringify(jn.rows[0]?.input));

  // ── Cascade-delete: authoritative PG delete + best-effort platform clear ─────
  console.log("\n  cascade-delete (R15b):");
  await wipeRuns();
  const fake = new platformMod.FakePlatform();
  platformMod.setPromptPlatform(fake);
  await seedRun({ userId: UA, promptId: v1Id, model: "char-prime", outcome: "accepted", costMicro: 1, durationMs: 1 });
  await seedRun({ userId: UA, promptId: v1Id, model: "char-prime", outcome: "rejected", costMicro: 1, durationMs: 1 });
  const bRow = await seedRun({ userId: UB, promptId: v1Id, model: "char-prime", outcome: "accepted", costMicro: 1, durationMs: 1 });
  // Mirror a trace for each user into the platform so the best-effort clear is observable.
  const trace = (userId: string) => ({
    id: uuid(), userId, task: TASK as "enhance_description", promptId: v1Id, model: "char-prime",
    groupId: uuid(), attempt: 1, input: "x", output: "y", costMicro: 1, durationMs: 1,
    outcome: "accepted" as const, finalText: null, createdAt: new Date().toISOString(),
  });
  await fake.writeTrace(trace(UA));
  await fake.writeTrace(trace(UA));
  await fake.writeTrace(trace(UB));

  const deleted = await lifecycle.deleteUserTaskRuns(UA);
  check("deleteUserTaskRuns returns count (2)", deleted === 2, String(deleted));
  const remainA = await pgPool.query(`SELECT count(*)::int AS n FROM llm_task_run WHERE user_id=$1`, [UA]);
  check("A's PG rows gone (authoritative delete)", remainA.rows[0]?.n === 0, JSON.stringify(remainA.rows[0]));
  const remainB = await pgPool.query(`SELECT count(*)::int AS n FROM llm_task_run WHERE user_id=$1`, [UB]);
  check("B's PG rows untouched (per-user isolation)", remainB.rows[0]?.n === 1);
  check("platform: A's traces cleared (best-effort)", fake.recordedTraces().every((t) => t.userId !== UA));
  check("platform: B's trace retained", fake.recordedTraces().some((t) => t.userId === UB));

  // ── Erasure re-drive (sweep #11) ────────────────────────────────────────────
  // The privacy control: the derived-copy erasure is an obligation that OUTLIVES
  // the account, so it is recorded before the first attempt and cleared only when a
  // pass proves the copy empty. Every failure path below must keep the row.
  console.log("\n  erasure re-drive (R15b, #11):");

  const pendingRow = async (u: string) =>
    (
      await pgPool.query<{ attempts: number }>(
        `SELECT attempts FROM pending_trace_erasure WHERE user_id = $1`,
        [u],
      )
    ).rows[0] ?? null;

  // The pass above ENUMERATED two of A's traces (found=2), so completion is not yet
  // proven — the obligation must still be on the books.
  check("pending row written by the delete hook (before any attempt)", (await pendingRow(UA)) !== null);
  check("no pending row for B (untouched account)", (await pendingRow(UB)) === null);

  // A stub platform drives ANY user id in the queue, so it must not be let loose on
  // a real outstanding erasure. Refuse to run the drive tests if one exists.
  const foreign = await pgPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pending_trace_erasure WHERE user_id <> ALL($1)`,
    [[UA, UB]],
  );
  const queueIsOurs = foreign.rows[0]?.n === 0;
  if (!queueIsOurs) {
    console.log(
      `  \x1b[33m⊘ SKIP\x1b[0m drive tests — ${foreign.rows[0]?.n} real pending erasure(s) in the queue (a stub platform must not touch them)`,
    );
  }

  /** Platform double returning a scripted sequence of pass outcomes ("throw" = outage). */
  type Outcome = { complete: boolean; found: number } | "throw";
  function stubPlatform(script: Outcome[]) {
    let i = 0;
    const stub = {
      calls: 0,
      async getActive() {
        return null;
      },
      async writeTrace() {},
      async writeScore() {},
      async pruneTracesOlderThan() {},
      async deleteTraces() {
        stub.calls++;
        // Last entry repeats — a permanently-broken platform.
        const next = script[Math.min(i++, script.length - 1)] ?? { complete: true, found: 0 };
        if (next === "throw") throw new Error("langfuse unreachable");
        return next;
      },
    };
    return stub;
  }

  if (queueIsOurs) {
    // 1. Happy path — the next tick enumerates zero traces ⇒ verified ⇒ row cleared.
    //    (`fake` already dropped A's traces above, so it reports found=0.)
    const drive1 = await lifecycle.drivePendingErasures();
    check("verified-complete pass clears the pending row", (await pendingRow(UA)) === null);
    check("drive reports it cleared 1", drive1.cleared === 1, JSON.stringify(drive1));

    // 2. Idempotency — re-driving an empty queue is a no-op, no re-delete loop.
    const beforeCalls = fake.recordedTraces().length;
    const drive2 = await lifecycle.drivePendingErasures();
    check(
      "empty queue → no-op (no re-delete loop)",
      drive2.cleared === 0 && drive2.pending === 0 && drive2.stuck === 0,
      JSON.stringify(drive2),
    );
    check("no traces disturbed by the no-op drive", fake.recordedTraces().length === beforeCalls);

    // 3. BUDGET EXCEEDED — the #11 failure: pass stops short, so the row must survive
    //    and a LATER tick must finish the job.
    const budget = stubPlatform([{ complete: false, found: 5 }, { complete: true, found: 0 }]);
    platformMod.setPromptPlatform(budget);
    await lifecycle.markErasurePending(UA);
    const overrun = await lifecycle.drivePendingErasures();
    const afterOverrun = await pendingRow(UA);
    check("budget-exceeded pass keeps the pending row", afterOverrun !== null);
    check("…and counts the attempt", afterOverrun?.attempts === 1, JSON.stringify(afterOverrun));
    check("…and reports it still pending", overrun.pending === 1 && overrun.cleared === 0, JSON.stringify(overrun));
    const later = await lifecycle.drivePendingErasures();
    check("a LATER tick completes the erasure", (await pendingRow(UA)) === null);
    check("…and reports it cleared", later.cleared === 1, JSON.stringify(later));

    // 4. PLATFORM UNREACHABLE — a throw must be retried, never dropped.
    const outage = stubPlatform(["throw"]);
    platformMod.setPromptPlatform(outage);
    await lifecycle.markErasurePending(UA);
    let driveThrew = false;
    try {
      await lifecycle.drivePendingErasures();
    } catch {
      driveThrew = true;
    }
    check("platform outage does not throw into the retention sweep", !driveThrew);
    const afterOutage = await pendingRow(UA);
    check("outage keeps the pending row (retried next tick)", afterOutage !== null);
    check("…and counts the attempt", afterOutage?.attempts === 1, JSON.stringify(afterOutage));

    // 5. NEVER COMPLETES — past the attempt cap it must get LOUD, and still retry.
    //    (Report is asserted via the returned `stuck` count — no Sentry spy needed.)
    platformMod.setPromptPlatform(stubPlatform([{ complete: false, found: 3 }]));
    await pgPool.query(`UPDATE pending_trace_erasure SET attempts = $1 WHERE user_id = $2`, [
      lifecycle.MAX_ERASURE_ATTEMPTS - 1,
      UA,
    ]);
    const stuckDrive = await lifecycle.drivePendingErasures();
    check("past MAX_ERASURE_ATTEMPTS → reported stuck", stuckDrive.stuck === 1, JSON.stringify(stuckDrive));
    const afterStuck = await pendingRow(UA);
    check("stuck erasure is NEVER dropped (row survives)", afterStuck !== null);
    check(
      "…and keeps retrying past the cap",
      (afterStuck?.attempts ?? 0) === lifecycle.MAX_ERASURE_ATTEMPTS,
      JSON.stringify(afterStuck),
    );

    // 6. Idempotent erasure of an already-clean user: found=0 ⇒ cleared, no loop.
    platformMod.setPromptPlatform(stubPlatform([{ complete: true, found: 0 }]));
    const cleanDrive = await lifecycle.drivePendingErasures();
    check("already-clean user → erasure verified, row cleared", (await pendingRow(UA)) === null);
    check("…reported as cleared, not stuck", cleanDrive.cleared === 1 && cleanDrive.stuck === 0);

    // 7. SINK ATTRIBUTION — an obligation belongs to the sink that holds the copy.
    //    A drain on a DIFFERENT sink must never discharge it: FakePlatform reports
    //    "nothing found" for everyone, so certifying here would silently declare a
    //    Langfuse copy erased that still exists (the langfuse→fake flip hazard).
    await lifecycle.markErasurePending(UA);
    const stamped = await pgPool.query<{ platform: string }>(
      `SELECT platform FROM pending_trace_erasure WHERE user_id = $1`,
      [UA],
    );
    check("mark stamps the current platform ('fake' here)", stamped.rows[0]?.platform === "fake", JSON.stringify(stamped.rows[0]));
    // Re-attribute the row to the OTHER sink, then drive: it must be untouched.
    await pgPool.query(`UPDATE pending_trace_erasure SET platform = 'langfuse', attempts = 0 WHERE user_id = $1`, [UA]);
    const foreignStub = stubPlatform([{ complete: true, found: 0 }]);
    platformMod.setPromptPlatform(foreignStub);
    const orphanDrive = await lifecycle.drivePendingErasures();
    check("obligation for another sink is NOT certified", (await pendingRow(UA)) !== null);
    check("…not even attempted (attempts stays 0)", (await pendingRow(UA))?.attempts === 0);
    check("…platform never asked to delete", foreignStub.calls === 0, `calls=${foreignStub.calls}`);
    check("…and it is reported as orphaned", orphanDrive.orphaned === 1, JSON.stringify(orphanDrive));
  }

  await pgPool.query(`DELETE FROM pending_trace_erasure WHERE user_id = ANY($1)`, [[UA, UB]]);
  platformMod.setPromptPlatform(new platformMod.FakePlatform()); // restore a clean default
  await pgPool.query(`DELETE FROM llm_task_run WHERE id=$1`, [bRow]);

  // ── Analytics sink failure reporting (sweep #14) ────────────────────────────
  // Best-effort must not mean invisible: failures now reach report-error, throttled
  // so a persistent DB fault can't flood the error backend.
  console.log("\n  analytics sink-failure throttle (#14):");
  const events = await import("../src/lib/analytics/analytics-events.ts");
  const T0 = 1_000_000_000_000;
  check("first failure reports", events.shouldReportSinkFailure(T0) === true);
  check("immediate repeat is suppressed", events.shouldReportSinkFailure(T0 + 1) === false);
  check("still suppressed just inside the window", events.shouldReportSinkFailure(T0 + 4 * 60_000) === false);
  check("reports again after the window", events.shouldReportSinkFailure(T0 + 5 * 60_000) === true);

  // ── Analytics SQL: per-version outcome dist, mean cost, p95 by model ─────────
  console.log("\n  analytics — promptVersionStats:");
  await wipeRuns();
  // v1: 2 accepted, 1 edited, 1 rejected, 1 unresolved (outcome null). Costs 100/200
  // (mean 150 over the two with cost). Durations on char-prime: 100,200,300,400 → p95≈385.
  await seedRun({ userId: UA, promptId: v1Id, model: "char-prime", outcome: "accepted", costMicro: 100, durationMs: 100 });
  await seedRun({ userId: UA, promptId: v1Id, model: "char-prime", outcome: "accepted", costMicro: 200, durationMs: 200 });
  await seedRun({ userId: UA, promptId: v1Id, model: "char-prime", outcome: "edited", costMicro: null, durationMs: 300 });
  await seedRun({ userId: UA, promptId: v1Id, model: "char-prime", outcome: "rejected", costMicro: null, durationMs: 400 });
  await seedRun({ userId: UA, promptId: v1Id, model: "char-prime", outcome: null, costMicro: null, durationMs: null });
  // A fallback model answered one v1 run — must show as its own latency row.
  await seedRun({ userId: UA, promptId: v1Id, model: "char-rp", outcome: "accepted", costMicro: 50, durationMs: 999 });
  // v2: 1 accepted only.
  await seedRun({ userId: UB, promptId: v2Id, model: "char-prime", outcome: "accepted", costMicro: 300, durationMs: 500 });

  // Two FAILED v1 runs (no output, no outcome — and never able to get one).
  // Before failure_code existed these were indistinguishable from the abandoned
  // run above, so a dead model read as an unpopular prompt.
  await seedRun({
    userId: UA, promptId: v1Id, model: "char-prime", outcome: null, costMicro: null,
    durationMs: 60_000, output: null, failureCode: "timeout",
    failureDetail: "char-prime: timeout after 60.0s",
  });
  await seedRun({
    userId: UA, promptId: v1Id, model: "char-prime", outcome: null, costMicro: null,
    durationMs: 900, output: null, failureCode: "provider_down",
    failureDetail: "char-prime: provider_down after 0.9s",
  });

  const stats = await analytics.promptVersionStats(ALL_RANGE);
  const sv1 = stats.find((v) => v.promptId === v1Id);
  const sv2 = stats.find((v) => v.promptId === v2Id);
  // Scoped to the two versions THIS test seeded, not a global count: the dev DB
  // is lived-in, and one real run of any other task made a global `length === 2`
  // fail for a reason that has nothing to do with the aggregation being tested.
  check(
    "two prompt-version groups for this task",
    stats.filter((v) => v.task === TASK).length === 2,
    `len=${stats.filter((v) => v.task === TASK).length} of ${stats.length}`,
  );
  check("v1 runs = 8", sv1?.runs === 8, String(sv1?.runs));
  check("v1 outcomes.failed = 2", sv1?.outcomes.failed === 2, JSON.stringify(sv1?.outcomes));
  check(
    "a failed run is NOT counted as unresolved/abandoned",
    sv1?.outcomes.unresolved === 1,
    JSON.stringify(sv1?.outcomes),
  );
  check(
    "failure reasons are broken out, biggest bucket first",
    sv1?.failures.length === 2 &&
      sv1.failures.every((f) => f.runs === 1) &&
      sv1.failures.some((f) => f.code === "timeout") &&
      sv1.failures.some((f) => f.code === "provider_down"),
    JSON.stringify(sv1?.failures),
  );
  check(
    "acceptance rate ignores failed runs (they had no chance to be accepted)",
    sv1?.acceptanceRate === 0.6,
    String(sv1?.acceptanceRate),
  );
  check("v1 outcomes.accepted = 3", sv1?.outcomes.accepted === 3, JSON.stringify(sv1?.outcomes));
  check("v1 outcomes.edited = 1", sv1?.outcomes.edited === 1);
  check("v1 outcomes.rejected = 1", sv1?.outcomes.rejected === 1);
  check("v1 outcomes.unresolved = 1", sv1?.outcomes.unresolved === 1);
  // acceptanceRate = accepted / resolved = 3 / (3+0+1+1) = 0.6
  check("v1 acceptanceRate = 0.6", Math.abs((sv1?.acceptanceRate ?? 0) - 0.6) < 1e-9, String(sv1?.acceptanceRate));
  // mean cost over the 3 non-null: (100+200+50)/3 ≈ 116.67
  check("v1 meanCostMicro ≈ 116.67", Math.abs((sv1?.meanCostMicro ?? 0) - 350 / 3) < 1e-6, String(sv1?.meanCostMicro));
  const primeLat = sv1?.latency.find((l) => l.model === "char-prime");
  const rpLat = sv1?.latency.find((l) => l.model === "char-rp");
  check("v1 latency split by model: char-prime present", !!primeLat);
  check("v1 latency split by model: char-rp (fallback) present", !!rpLat, JSON.stringify(sv1?.latency));
  check("char-prime mean = 250 (100,200,300,400)", primeLat?.meanMs === 250, String(primeLat?.meanMs));
  // percentile_cont(0.95) over [100,200,300,400] = 385
  check("char-prime p95 = 385", Math.abs((primeLat?.p95Ms ?? 0) - 385) < 1e-6, String(primeLat?.p95Ms));
  check("char-rp p95 = 999 (single sample)", rpLat?.p95Ms === 999, String(rpLat?.p95Ms));
  check("v2 runs = 1, accepted = 1", sv2?.runs === 1 && sv2?.outcomes.accepted === 1);
  check("v2 marked active=false, v1 active=true", sv2?.active === false && sv1?.active === true);

  // ── Analytics SQL: funnel over analytics_event ──────────────────────────────
  console.log("\n  analytics — promptFunnel (R22):");
  await pgPool.query(`DELETE FROM analytics_event WHERE user_id = ANY($1)`, [[UA, UB]]);
  const ev = async (name: string, n: number) => {
    for (let i = 0; i < n; i++) {
      await pgPool.query(
        `INSERT INTO analytics_event (id, user_id, name, props) VALUES ($1,$2,$3,$4)`,
        [uuid(), UA, name, JSON.stringify({ task: TASK })],
      );
    }
  };
  // promptFunnel is global (admin analytics — no user filter), and a lived-in dev
  // DB carries REAL wand events from app usage. Assert the DELTA our seeded rows
  // add, not absolute totals, so the suite passes outside a scratch DB.
  const base = await analytics.promptFunnel(ALL_RANGE);
  await ev("prompt_wand_shown", 10);
  await ev("prompt_wand_clicked", 6);
  await ev("prompt_generation_shown", 5);
  await ev("prompt_generation_accepted", 3);
  await ev("prompt_generation_abandoned", 2);
  const funnel = await analytics.promptFunnel(ALL_RANGE);
  check("funnel.shown +10", funnel.shown - base.shown === 10, `${base.shown} -> ${funnel.shown}`);
  check("funnel.clicked +6", funnel.clicked - base.clicked === 6, `${base.clicked} -> ${funnel.clicked}`);
  check("funnel.generationShown +5", funnel.generationShown - base.generationShown === 5);
  check("funnel.accepted +3", funnel.accepted - base.accepted === 3);
  check("funnel.abandoned +2", funnel.abandoned - base.abandoned === 2);

  // cleanup
  await wipeRuns();
  await pgPool.query(`DELETE FROM analytics_event WHERE user_id = ANY($1)`, [[UA, UB]]);
  await pgPool.query(`DELETE FROM llm_prompt WHERE task = $1`, [TASK]);
  store.reloadPrompts();
  await store.seedPromptsIfAbsent(); // leave the seed as other suites expect

  console.log(`\n  ${pass} passed, ${fail} failed`);
  await pgPool.end();
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
