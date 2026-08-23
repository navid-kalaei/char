// Iteration-3 outcome-instrumentation tests (prompt-management-build-plan.md
// iteration 3). The wand's three controls ARE the run-log outcome (R5/D6); this
// suite pins the enum mapping + the cross-user isolation of the outcome write:
//   • accepted     — outcome set, final_text stays NULL (output kept as-is)
//   • edited       — outcome set + final_text = the kept text
//   • regenerated  — outcome set, final_text NULL (even if a stray value is passed)
//   • rejected     — outcome set (abandoned/dismissed, V1)
//   • re-patch clears a prior edited's final_text (the edit diff stays well-defined)
//   • cross-user isolation — user B can NEVER write user A's run row (ok:false, unchanged)
//   • unknown runRef — a no-op (ok:false), never an error
//
// recordTaskOutcome is the authoritative Postgres write; runs against the real DB.
//   Run: node --import ./scripts/ts-register.mjs scripts/task-outcome-tests.ts

import { ensureDatabaseUrl } from "./test-support.ts";
import { randomUUID } from "node:crypto";
import { newPublicId } from "../src/lib/short-id.ts";

ensureDatabaseUrl();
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
const UA = "task-outcome-user-A";
const UB = "task-outcome-user-B";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  const store = await import("../src/lib/prompts/prompt-store.ts");
  const exec = await import("../src/lib/prompts/task-executor.ts");
  const platformMod = await import("../src/lib/prompts/platform.ts");
  // A score-recording FakePlatform so the best-effort outcome→score mirror is assertable.
  const platform = new platformMod.FakePlatform();
  platformMod.setPromptPlatform(platform);
  const { TASK_OUTCOMES } = await import("../src/lib/prompts/tasks.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  async function wipe(): Promise<void> {
    await pgPool.query(`DELETE FROM llm_task_run WHERE user_id = ANY($1)`, [[UA, UB]]);
  }
  // Reads by short_id: the ref is the id currency the outcome write speaks, so
  // asserting through the same key is what proves the write landed on the row
  // the caller named — not merely on some row.
  async function row(runRef: string): Promise<{ outcome: string | null; final_text: string | null; outcome_at: string | null } | undefined> {
    const { rows } = await pgPool.query(
      `SELECT outcome, final_text, outcome_at FROM llm_task_run WHERE short_id = $1`,
      [runRef],
    );
    return rows[0];
  }

  // Seed the active enhance_description prompt so run rows have a valid prompt_id FK.
  await pgPool.query(`DELETE FROM llm_prompt WHERE task = $1`, [TASK]);
  store.reloadPrompts();
  await store.seedPromptsIfAbsent();
  const { rows: promptRows } = await pgPool.query<{ id: string }>(
    `SELECT id FROM llm_prompt WHERE task = $1 AND active`,
    [TASK],
  );
  const promptId = promptRows[0]?.id;
  if (!promptId) {
    console.log("  \x1b[31m✗ no active prompt seeded\x1b[0m");
    process.exit(1);
  }

  // Insert a bare run row (no billing needed — outcome write is a separate
  // concern) and hand back its humane REF, the only id a client ever holds.
  let seq = 0;
  async function seedRun(userId: string): Promise<string> {
    const ref = newPublicId();
    await pgPool.query(
      `INSERT INTO llm_task_run (id, short_id, user_id, task, prompt_id, model, group_id, attempt, input, output)
       VALUES ($1,$2,$3,$4,$5,'char-prime',$6,1,'in','out')`,
      [randomUUID(), ref, userId, TASK, promptId, randomUUID()],
    );
    seq++;
    return ref;
  }

  await wipe();

  // ── Outcome enum mapping ────────────────────────────────────────────────────
  console.log("\n  outcome enum mapping (each control → correct row):");

  const rAccept = await seedRun(UA);
  const okA = await exec.recordTaskOutcome({ userId: UA, runRef: rAccept, outcome: "accepted" });
  const rowA = await row(rAccept);
  check("accepted: ok", okA.ok === true);
  check("accepted: outcome='accepted'", rowA?.outcome === "accepted", String(rowA?.outcome));
  check("accepted: final_text stays NULL", rowA?.final_text === null, String(rowA?.final_text));
  check("accepted: outcome_at stamped", rowA?.outcome_at != null);
  // The platform mirror: one categorical `outcome` score on the run's trace id
  // (= the row uuid), so accept-vs-regenerate rates are queryable per prompt version.
  await new Promise((r) => setImmediate(r)); // flush the fire-and-forget score
  {
    const { rows: pkA } = await pgPool.query<{ id: string }>(
      `SELECT id FROM llm_task_run WHERE short_id = $1`,
      [rAccept],
    );
    const sc = platform.recordedScores().find((x) => x.traceId === pkA[0]?.id);
    check(
      "outcome mirrored as a platform score (name=outcome, value=accepted)",
      sc?.name === "outcome" && sc?.value === "accepted",
      JSON.stringify(sc),
    );
  }

  const rEdit = await seedRun(UA);
  await exec.recordTaskOutcome({ userId: UA, runRef: rEdit, outcome: "edited", finalText: "the kept text" });
  const rowE = await row(rEdit);
  check("edited: outcome='edited'", rowE?.outcome === "edited", String(rowE?.outcome));
  check("edited: final_text = the kept text", rowE?.final_text === "the kept text", String(rowE?.final_text));

  const rRegen = await seedRun(UA);
  // A stray finalText on a non-edited outcome must NOT be stored (diff stays clean).
  await exec.recordTaskOutcome({ userId: UA, runRef: rRegen, outcome: "regenerated", finalText: "ignore me" });
  const rowR = await row(rRegen);
  check("regenerated: outcome='regenerated'", rowR?.outcome === "regenerated", String(rowR?.outcome));
  check("regenerated: final_text NULL (stray value dropped)", rowR?.final_text === null, String(rowR?.final_text));

  const rReject = await seedRun(UA);
  await exec.recordTaskOutcome({ userId: UA, runRef: rReject, outcome: "rejected" });
  check("rejected: outcome='rejected'", (await row(rReject))?.outcome === "rejected");

  // ── Re-patch clears a prior edited's final_text ─────────────────────────────
  console.log("\n  re-patch clears stale final_text:");
  await exec.recordTaskOutcome({ userId: UA, runRef: rEdit, outcome: "accepted" });
  const rowE2 = await row(rEdit);
  check("edited→accepted: outcome updated", rowE2?.outcome === "accepted", String(rowE2?.outcome));
  check("edited→accepted: final_text cleared", rowE2?.final_text === null, String(rowE2?.final_text));

  // ── Cross-user isolation (C1) ───────────────────────────────────────────────
  console.log("\n  cross-user isolation on the outcome write:");
  const aRow = await seedRun(UA);
  const scoresBefore = platform.recordedScores().length;
  const foreign = await exec.recordTaskOutcome({ userId: UB, runRef: aRow, outcome: "accepted" });
  check("B writing A's runRef → ok:false", foreign.ok === false, JSON.stringify(foreign));
  await new Promise((r) => setImmediate(r));
  check("no platform score written for the refused foreign patch", platform.recordedScores().length === scoresBefore);
  check("A's row is untouched (outcome still NULL)", (await row(aRow))?.outcome === null, String((await row(aRow))?.outcome));
  const own = await exec.recordTaskOutcome({ userId: UA, runRef: aRow, outcome: "accepted" });
  check("A writing A's own runRef → ok:true", own.ok === true);

  // ── Unknown runRef is a no-op, not an error ─────────────────────────────────
  console.log("\n  unknown runRef:");
  const unknown = await exec.recordTaskOutcome({
    userId: UA,
    runRef: newPublicId(),
    outcome: "accepted",
  });
  check("unknown runRef → ok:false (no throw)", unknown.ok === false);
  // §10 A2: the uuid PK is NOT an accepted id currency. Handing over a REAL
  // run's internal id must be refused exactly like a ref that never existed —
  // otherwise the old currency quietly still works and the collapse is a lie.
  const uuidRow = await seedRun(UA);
  const { rows: pk } = await pgPool.query<{ id: string }>(
    `SELECT id FROM llm_task_run WHERE short_id = $1`,
    [uuidRow],
  );
  const byUuid = await exec.recordTaskOutcome({
    userId: UA,
    runRef: pk[0]?.id ?? "",
    outcome: "accepted",
  });
  check("a run's own uuid PK is refused where a ref belongs", byUuid.ok === false);
  check("…and that run is untouched", (await row(uuidRow))?.outcome === null);

  // ── Drift guard: every TASK_OUTCOMES value is accepted by the live DB CHECK ──
  // (fragility rule 5) — the outcome enum is single-sourced in tasks.ts and the
  // drizzle column + CHECK derive from it. Iterating the const here means adding a
  // value that the CHECK doesn't permit fails LOUD (the write is rejected) rather
  // than silently drifting.
  console.log("\n  outcome-set drift guard (TASK_OUTCOMES ↔ DB CHECK):");
  for (const o of TASK_OUTCOMES) {
    const rid = await seedRun(UA);
    const res = await exec.recordTaskOutcome({ userId: UA, runRef: rid, outcome: o });
    check(`CHECK accepts '${o}'`, res.ok === true && (await row(rid))?.outcome === o);
  }

  // Cleanup.
  await wipe();
  await pgPool.query(`DELETE FROM llm_prompt WHERE task = $1`, [TASK]);
  await store.seedPromptsIfAbsent(); // leave the seed for other suites
  await pgPool.end();

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
