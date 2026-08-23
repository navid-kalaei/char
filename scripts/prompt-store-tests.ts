// Iteration-1 prompt-store foundation tests (docs/archive/prompt-management/prompt-store.md).
// Covers: seed idempotency, the activation-uniqueness constraint (partial unique
// index), task validation at all three boundaries (API / DB-readback / boot), and
// the getActivePrompt resolver's cache / freshness / fail-loud behavior — plus the
// FakePlatform writeTrace mirror. Runs entirely against the authoritative Postgres
// store with ZERO external spend (FakePlatform).
//
//   Run: node --import ./scripts/ts-register.mjs scripts/prompt-store-tests.ts
//   (needs DATABASE_URL / .env.local + a migrated DB with llm_prompt / llm_task_run)

import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();
// TTL 0 → every resolve re-probes the DB token (deterministic freshness); the
// token-match short-circuit still proves the cache (no redundant full fetch).
process.env.CHAR_PROMPT_RELOAD_TTL_MS = "0";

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
// A second REAL task for the per-task-isolation test (must be later than TASK in
// LLM_TASKS order so it proves a failing earlier task doesn't block it).
const TASK2 = "generate_personality";
const GHOST = "ghost_task_not_in_registry";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  const store = await import("../src/lib/prompts/prompt-store.ts");
  const tasks = await import("../src/lib/prompts/tasks.ts");
  const platformMod = await import("../src/lib/prompts/platform.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  async function wipe(): Promise<void> {
    // Scoped to this suite's tasks — an unscoped DELETE here once wiped the
    // whole dev table (docs/operations/test-db-hygiene.md).
    await pgPool.query(`DELETE FROM llm_task_run WHERE task IN ($1, $2, $3)`, [TASK, TASK2, GHOST]);
    // Sync activations write audit rows whose prompt_id FKs the version rows.
    await pgPool.query(`DELETE FROM llm_prompt_audit WHERE task IN ($1, $2, $3)`, [TASK, TASK2, GHOST]);
    await pgPool.query(`DELETE FROM llm_prompt WHERE task IN ($1, $2, $3)`, [TASK, TASK2, GHOST]);
    store.reloadPrompts();
  }

  await wipe();

  // ── Seed idempotency ──────────────────────────────────────────────────────
  console.log("\n  seed idempotency:");
  const s1 = await store.seedPromptsIfAbsent();
  check("first seed reports enhance_description seeded", s1.seeded.includes(TASK), JSON.stringify(s1));
  const { rows: after1 } = await pgPool.query<{ n: string }>(
    `SELECT count(*) n FROM llm_prompt WHERE task = $1`,
    [TASK],
  );
  check("exactly one row after first seed", after1[0]?.n === "1", after1[0]?.n);
  const s2 = await store.seedPromptsIfAbsent();
  check("second seed is a no-op (nothing re-seeded)", s2.seeded.length === 0, JSON.stringify(s2));
  const { rows: after2 } = await pgPool.query<{ n: string; active: boolean; version: number }>(
    `SELECT count(*) n, bool_and(active) active, max(version) version FROM llm_prompt WHERE task = $1`,
    [TASK],
  );
  check(
    "still exactly one active version-1 row (idempotent)",
    after2[0]?.n === "1" && after2[0]?.active === true && after2[0]?.version === 1,
    JSON.stringify(after2[0]),
  );
  // Concurrent double-seed on a wiped task: the advisory lock must serialize the
  // two transactions so exactly one inserts (the other sees the row + no-ops) —
  // never two rows, never a crash. Same-process/same-pool, so it exercises the
  // lock path (a true 2-replica race is left to the fork-based store suites).
  await wipe();
  const [cs1, cs2] = await Promise.all([store.seedPromptsIfAbsent(), store.seedPromptsIfAbsent()]);
  const { rows: afterConc } = await pgPool.query<{ n: string }>(
    `SELECT count(*) n FROM llm_prompt WHERE task = $1`,
    [TASK],
  );
  check(
    "concurrent double-seed inserts exactly one row (advisory lock serializes)",
    afterConc[0]?.n === "1" &&
      Number(cs1.seeded.includes(TASK)) + Number(cs2.seeded.includes(TASK)) === 1,
    `${afterConc[0]?.n} rows; seeded ${cs1.seeded.length}+${cs2.seeded.length}`,
  );

  // ── Activation-uniqueness constraint (partial unique index) ───────────────
  console.log("\n  activation-uniqueness constraint:");
  const { rows: activeRow } = await pgPool.query<{ id: string }>(
    `SELECT id FROM llm_prompt WHERE task = $1 AND active`,
    [TASK],
  );
  const v1Id = activeRow[0]?.id;
  check("v1 is active", !!v1Id);

  let dupActiveRejected = false;
  try {
    await pgPool.query(
      `INSERT INTO llm_prompt (task, variant, version, template, model, active)
       VALUES ($1, 'default', 2, 'dup', 'char-prime', true)`,
      [TASK],
    );
  } catch (err) {
    dupActiveRejected = (err as { code?: string }).code === "23505";
  }
  check("a second ACTIVE row for (task, default) is rejected (23505)", dupActiveRejected);

  // An inactive v2 is fine; flipping it active while v1 is active is rejected.
  await pgPool.query(
    `INSERT INTO llm_prompt (task, variant, version, template, model, active)
     VALUES ($1, 'default', 2, 'v2-template', 'char-prime', false)`,
    [TASK],
  );
  let flipRejected = false;
  try {
    await pgPool.query(`UPDATE llm_prompt SET active = true WHERE task = $1 AND version = 2`, [TASK]);
  } catch (err) {
    flipRejected = (err as { code?: string }).code === "23505";
  }
  check("activating v2 while v1 is active is rejected (23505)", flipRejected);

  // A proper activation (deactivate v1, activate v2 atomically) succeeds.
  await pgPool.query("BEGIN");
  await pgPool.query(`UPDATE llm_prompt SET active = false WHERE task = $1 AND version = 1`, [TASK]);
  await pgPool.query(`UPDATE llm_prompt SET active = true WHERE task = $1 AND version = 2`, [TASK]);
  await pgPool.query("COMMIT");
  const { rows: activeNow } = await pgPool.query<{ version: number }>(
    `SELECT version FROM llm_prompt WHERE task = $1 AND active`,
    [TASK],
  );
  check("atomic swap leaves exactly v2 active", activeNow.length === 1 && activeNow[0]?.version === 2);

  // ── Task validation at all three boundaries ───────────────────────────────
  console.log("\n  task validation boundaries:");
  // API boundary (llmTaskSchema on request bodies).
  check("API: known task parses", tasks.llmTaskSchema.safeParse(TASK).success === true);
  check("API: unknown task rejected", tasks.llmTaskSchema.safeParse("bogus").success === false);
  // DB-readback boundary (assertLlmTask + fallbackModelsSchema inside getActive).
  let readbackThrew = false;
  try {
    tasks.assertLlmTask(GHOST, "db");
  } catch {
    readbackThrew = true;
  }
  check("DB-readback: assertLlmTask throws on an unknown task", readbackThrew);
  check("DB-readback: assertLlmTask returns a known task", tasks.assertLlmTask(TASK, "db") === TASK);
  check(
    "DB-readback: fallbackModelsSchema rejects a non-string-array",
    tasks.fallbackModelsSchema.safeParse(["ok", 5]).success === false,
  );
  // DB-readback (real getActive path): a stored row with malformed fallback_models
  // must make getActive THROW at the boundary, not leak an unvalidated value.
  await pgPool.query(
    `UPDATE llm_prompt SET fallback_models = '["ok", 5]'::jsonb WHERE task = $1 AND active`,
    [TASK],
  );
  let getActiveThrew = false;
  try {
    await new platformMod.FakePlatform().getActive(TASK);
  } catch {
    getActiveThrew = true;
  }
  check("DB-readback: getActive throws on a malformed fallback_models row", getActiveThrew);
  await pgPool.query(
    `UPDATE llm_prompt SET fallback_models = '[]'::jsonb WHERE task = $1 AND active`,
    [TASK],
  );
  // Boot boundary (seed reports drift): a stray unknown-task row is surfaced, and a
  // known task keeps its active row.
  await pgPool.query(
    `INSERT INTO llm_prompt (task, variant, version, template, model, active)
     VALUES ($1, 'default', 1, 'ghost', 'x', true)`,
    [GHOST],
  );
  const drift = await store.seedPromptsIfAbsent();
  check("boot: unknown-task row surfaced in unknownTasks", drift.unknownTasks.includes(GHOST), JSON.stringify(drift));
  check("boot: no known task missing an active version", drift.missingActive.length === 0, JSON.stringify(drift));
  await pgPool.query(`DELETE FROM llm_prompt WHERE task = $1`, [GHOST]);
  // Boot boundary (positive missingActive path): a known task with rows but NONE
  // active is a health problem — surfaced, not silently treated as healthy.
  await pgPool.query(`UPDATE llm_prompt SET active = false WHERE task = $1`, [TASK]);
  const noActive = await store.seedPromptsIfAbsent();
  check(
    "boot: known task with rows but no active version surfaced in missingActive",
    noActive.missingActive.includes(TASK),
    JSON.stringify(noActive),
  );
  check("boot: seed did not resurrect a version (rows already exist)", noActive.seeded.length === 0);
  await pgPool.query(`UPDATE llm_prompt SET active = true WHERE task = $1 AND version = 2`, [TASK]);
  store.reloadPrompts();

  // ── Resolver: cache / freshness / fail-loud ───────────────────────────────
  console.log("\n  resolver cache / freshness / fail-loud:");
  // Count getActive calls to prove the token short-circuit (cache) and the
  // token-change refetch (freshness).
  let getActiveCalls = 0;
  const backing = new platformMod.FakePlatform();
  platformMod.setPromptPlatform({
    getActive: (t, v) => {
      getActiveCalls++;
      return backing.getActive(t, v);
    },
    writeTrace: (r) => backing.writeTrace(r),
    writeScore: (s) => backing.writeScore(s),
    // Delegate the rest of the contract — a partial double silently drops the
    // methods a later slice added (deleteTraces/pruneTracesOlderThan).
    deleteTraces: (u) => backing.deleteTraces(u),
    pruneTracesOlderThan: (c) => backing.pruneTracesOlderThan(c),
  });
  store.reloadPrompts();

  const r1 = await store.getActivePrompt(TASK);
  check("resolver returns the active (v2) template", r1.version === 2 && r1.template === "v2-template", JSON.stringify(r1));
  check("first resolve fetched the full row once", getActiveCalls === 1, String(getActiveCalls));

  await store.getActivePrompt(TASK);
  check("second resolve serves cache on an unchanged token (no refetch)", getActiveCalls === 1, String(getActiveCalls));

  // Activate a fresh v3 — the active row id changes, so the token probe forces a refetch.
  await pgPool.query("BEGIN");
  await pgPool.query(`UPDATE llm_prompt SET active = false WHERE task = $1 AND version = 2`, [TASK]);
  await pgPool.query(
    `INSERT INTO llm_prompt (task, variant, version, template, model, active)
     VALUES ($1, 'default', 3, 'v3-template', 'char-prime', true)`,
    [TASK],
  );
  await pgPool.query("COMMIT");
  const r3 = await store.getActivePrompt(TASK);
  check("resolver picks up the newly-activated v3 (cross-replica freshness)", r3.version === 3 && r3.template === "v3-template", JSON.stringify(r3));
  check("token change triggered a refetch", getActiveCalls === 2, String(getActiveCalls));

  // Fail-loud: no active row → throw (never a silent stale/hardcoded prompt, C6).
  await pgPool.query(`UPDATE llm_prompt SET active = false WHERE task = $1`, [TASK]);
  store.reloadPrompts();
  let failLoud = false;
  try {
    await store.getActivePrompt(TASK);
  } catch (err) {
    failLoud = /No active prompt/.test(String(err));
  }
  check("fail-loud: no active row → throws (no silent fallback)", failLoud);

  // ── FakePlatform writeTrace mirror (zero spend) ───────────────────────────
  console.log("\n  FakePlatform writeTrace:");
  const fp = new platformMod.FakePlatform();
  await fp.writeTrace({
    id: "run-1",
    userId: "u1",
    task: TASK,
    promptId: v1Id ?? "p",
    model: "char-prime",
    groupId: "g1",
    attempt: 1,
    input: "in",
    output: "out",
    costMicro: 1234,
    durationMs: 42,
    outcome: null,
    finalText: null,
    createdAt: new Date(0).toISOString(),
  });
  const recorded = fp.recordedTraces();
  check("writeTrace records the trace in-process (derived mirror)", recorded.length === 1 && recorded[0]?.id === "run-1");
  fp.reset();
  check("reset clears recorded traces", fp.recordedTraces().length === 0);

  // ── syncPrompts: code-seed propagation (the prompt "migration") ───────────
  console.log("\n  syncPrompts (code-seed propagation):");
  const seedA = { template: "sync-A", model: "char-prime", fallbackModels: [], description: "d" };
  const seedB = { template: "sync-B", model: "char-prime", fallbackModels: [], description: "d" };
  const seedC = { template: "sync-C", model: "char-prime", fallbackModels: [], description: "d" };
  const taskRows = async () =>
    (
      await pgPool.query<{ version: number; template: string; active: boolean; created_by: string | null }>(
        `SELECT version, template, active, created_by FROM llm_prompt WHERE task = $1 ORDER BY version`,
        [TASK],
      )
    ).rows;

  await wipe();
  const y1 = await store.syncPrompts({ [TASK]: seedA });
  let rows = await taskRows();
  check(
    "fresh task → sync seeds v1 active, code-authored",
    y1.seeded.includes(TASK) && rows.length === 1 && rows[0]?.active === true && rows[0]?.created_by === null,
    JSON.stringify(rows),
  );
  const y2 = await store.syncPrompts({ [TASK]: seedA });
  check(
    "re-run with an unchanged seed is a full no-op",
    y2.seeded.length === 0 && y2.synced.length === 0 && y2.held.length === 0 && (await taskRows()).length === 1,
    JSON.stringify(y2),
  );

  const y3 = await store.syncPrompts({ [TASK]: seedB });
  rows = await taskRows();
  check(
    "a CHANGED code seed appends v2 and activates it (code-authored active)",
    y3.synced.includes(TASK) &&
      rows.length === 2 &&
      rows[1]?.version === 2 &&
      rows[1]?.active === true &&
      rows[1]?.template === "sync-B" &&
      rows[0]?.active === false,
    JSON.stringify(rows),
  );
  const { rows: auditRows } = await pgPool.query<{ actor_user_id: string; detail: { sync?: boolean } }>(
    `SELECT actor_user_id, detail FROM llm_prompt_audit WHERE task = $1 AND action = 'activate' ORDER BY created_at DESC LIMIT 1`,
    [TASK],
  );
  check(
    "the sync activation is audited with the system actor",
    auditRows[0]?.actor_user_id === "system:prompt-sync" && auditRows[0]?.detail?.sync === true,
    JSON.stringify(auditRows[0]),
  );
  const y4 = await store.syncPrompts({ [TASK]: seedB });
  check(
    "sync is idempotent after propagating (no churn)",
    y4.synced.length === 0 && (await taskRows()).length === 2,
    JSON.stringify(y4),
  );

  // Admin-authored active + a different code seed → HELD: draft saved, active
  // untouched, and re-runs append nothing.
  await pgPool.query("BEGIN");
  await pgPool.query(`UPDATE llm_prompt SET active = false WHERE task = $1 AND active`, [TASK]);
  await pgPool.query(
    `INSERT INTO llm_prompt (task, variant, version, template, model, active, created_by)
     VALUES ($1, 'default', 3, 'admin-tuned', 'char-prime', true, 'admin-user-1')`,
    [TASK],
  );
  await pgPool.query("COMMIT");
  const y5 = await store.syncPrompts({ [TASK]: seedC });
  rows = await taskRows();
  check(
    "admin-authored active + code change → HELD: draft v4 saved inactive, active unchanged",
    y5.held.length === 1 &&
      y5.held[0]?.task === TASK &&
      y5.held[0]?.draftVersion === 4 &&
      rows.length === 4 &&
      rows[3]?.active === false &&
      rows[3]?.created_by === null &&
      rows.find((r) => r.active)?.template === "admin-tuned",
    JSON.stringify({ y5, rows }),
  );
  const y6 = await store.syncPrompts({ [TASK]: seedC });
  check(
    "held re-run appends NOTHING (idempotent, same draft re-reported)",
    y6.held[0]?.draftVersion === 4 && (await taskRows()).length === 4,
    JSON.stringify(y6),
  );
  const y7 = await store.syncPrompts({
    [TASK]: { template: "admin-tuned", model: "char-prime", fallbackModels: [], description: "d" },
  });
  check(
    "an admin edit that MATCHES the code seed → no-op (not held)",
    y7.held.length === 0 && y7.synced.length === 0 && (await taskRows()).length === 4,
    JSON.stringify(y7),
  );

  // Dry-run: reports, writes nothing.
  await wipe();
  const y8 = await store.syncPrompts({ [TASK]: seedA }, { dryRun: true });
  check(
    "dry-run reports the would-be seed but writes nothing",
    y8.seeded.includes(TASK) && (await taskRows()).length === 0,
    JSON.stringify(y8),
  );

  // A non-default-variant row must not abort the sync: UNIQUE(task, version)
  // spans ALL variants, so the next version is computed across them (the old
  // per-variant max collided with the variant row and aborted the whole sync).
  await wipe();
  await store.syncPrompts({ [TASK]: seedA });
  await pgPool.query(
    `INSERT INTO llm_prompt (task, variant, version, template, model, active)
     VALUES ($1, 'exp', 2, 'variant-row', 'char-prime', false)`,
    [TASK],
  );
  const y9 = await store.syncPrompts({ [TASK]: seedB });
  rows = await taskRows();
  check(
    "non-default-variant row: sync still propagates, next version spans variants",
    y9.errors.length === 0 &&
      y9.synced.includes(TASK) &&
      rows.find((r) => r.active)?.version === 3 &&
      rows.find((r) => r.active)?.template === "sync-B",
    JSON.stringify({ y9, rows }),
  );

  // Per-task isolation: a task whose sync tx throws (NOT NULL violation via a
  // poisoned seed) is reported in `errors` and must not block later tasks.
  await wipe();
  const y10 = await store.syncPrompts({
    [TASK]: { ...seedA, template: null as unknown as string },
    [TASK2]: seedB,
  });
  const { rows: t2Rows } = await pgPool.query<{ active: boolean; template: string }>(
    `SELECT active, template FROM llm_prompt WHERE task = $1`,
    [TASK2],
  );
  check(
    "a failing task is isolated: reported in errors, later tasks still seed",
    y10.errors.length === 1 &&
      y10.errors[0]?.task === TASK &&
      y10.seeded.includes(TASK2) &&
      t2Rows.length === 1 &&
      t2Rows[0]?.active === true &&
      y10.missingActive.includes(TASK),
    JSON.stringify({ y10, t2Rows }),
  );

  // Restore the real platform for anything downstream, and clean up.
  platformMod.setPromptPlatform(new platformMod.FakePlatform());
  await wipe();
  await pgPool.end();

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
