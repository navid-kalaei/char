// Iteration-4 /admin/prompts data-layer tests (prompt-management-build-plan.md
// iteration 4). Covers the invariants the admin surface depends on, all against
// the authoritative Postgres store (zero external spend):
//   • append-only — saveDraftVersion inserts a NEW version, never mutates a prior
//     row; activation flips a flag and touches no template.
//   • save validation — undeclared {{placeholder}}, unknown/duplicate/self models,
//     over-long fallback chain, empty template all 400 at the edge.
//   • activation uniqueness — exactly one active row; a hand-forced second active
//     violates the partial unique index (the DB, not app code, is the guard).
//   • activate vs rollback — the audit trail (R16) records who + when + which kind.
//   • R17 activation-time compat — an incompatible template can't be activated.
//   • R15 access log — revealing raw runs writes a view_runs audit row.
//   • lineDiff — the dependency-free version diff.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/prompt-admin-tests.ts

import { readFileSync } from "fs";
import { newPublicId } from "../src/lib/short-id.ts";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();
// The managed catalog stores its credentials block encrypted; reading model ids
// (catalogModelChoices) decrypts it, which needs the secret key. CI sets it in the
// job env; locally, lift it from .env.local (mirrors ensureDatabaseUrl).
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
// TTL 0 → getActivePrompt re-probes every call, so the reload-after-activate
// effect is deterministically observable.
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
async function throws(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

const TASK = "enhance_description" as const; // keep the TaskName literal, not `string`
const ACTOR = "prompt-admin-test-admin";
const DECLARED_TEMPLATE = "Name: {{name}}\nDesc:\n{{description}}";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  const admin = await import("../src/lib/prompts/admin-prompts.ts");
  const playground = await import("../src/lib/prompts/playground.ts");
  const store = await import("../src/lib/prompts/prompt-store.ts");
  const catalog = await import("../src/lib/billing/char-catalog.ts");
  const { lineDiff } = await import("../src/lib/prompts/line-diff.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  // The model dropdowns + save validation read the managed catalog; seed it from
  // the YAML if the DB has none, then confirm the ids the tests use exist.
  await catalog.seedCatalogIfAbsent().catch(() => {});
  const choices = await admin.catalogModelChoices();
  const ids = new Set(choices.map((c) => c.id));
  if (!ids.has("char-prime") || !ids.has("char-rp")) {
    console.log(
      `  \x1b[33m⊘ SKIP\x1b[0m catalog missing char-prime/char-rp (have: ${[...ids].join(", ") || "none"})`,
    );
    return;
  }
  const PRIMARY = "char-prime";
  const FALLBACK = "char-rp";

  async function wipe(): Promise<void> {
    await pgPool.query(`DELETE FROM llm_prompt_audit WHERE task = $1`, [TASK]);
    await pgPool.query(`DELETE FROM llm_task_run WHERE task = $1`, [TASK]);
    await pgPool.query(`DELETE FROM llm_prompt_test_run WHERE task = $1`, [TASK]);
    await pgPool.query(`DELETE FROM llm_prompt WHERE task = $1`, [TASK]);
    store.reloadPrompts();
    // Re-seed v1 (active) so every block starts from a known baseline.
    await store.seedPromptsIfAbsent();
  }

  async function versionRows(): Promise<{ id: string; version: number; active: boolean; template: string }[]> {
    const { rows } = await pgPool.query(
      `SELECT id, version, active, template FROM llm_prompt WHERE task = $1 ORDER BY version`,
      [TASK],
    );
    return rows as { id: string; version: number; active: boolean; template: string }[];
  }
  async function auditRows(): Promise<{ action: string; actor_user_id: string; detail: Record<string, unknown> }[]> {
    const { rows } = await pgPool.query(
      `SELECT action, actor_user_id, detail FROM llm_prompt_audit WHERE task = $1 ORDER BY created_at`,
      [TASK],
    );
    return rows as { action: string; actor_user_id: string; detail: Record<string, unknown> }[];
  }

  // ── Append-only save ────────────────────────────────────────────────────
  console.log("\n  append-only save:");
  await wipe();
  const base = await versionRows();
  check("baseline is one active v1", base.length === 1 && base[0]?.version === 1 && base[0]?.active === true);
  const v1Template = base[0]?.template ?? "";

  await admin.saveDraftVersion({
    task: TASK,
    template: DECLARED_TEMPLATE,
    model: PRIMARY,
    fallbackModels: [FALLBACK],
    notes: "second version",
    actorUserId: ACTOR,
  });
  const afterSave = await versionRows();
  check("save appended a v2 row", afterSave.length === 2 && afterSave[1]?.version === 2);
  check("v2 is an inactive draft (D9b)", afterSave[1]?.active === false);
  check("v1 stays active + its template is byte-unchanged (append-only)", afterSave[0]?.active === true && afterSave[0]?.template === v1Template);
  const detailAfterSave = await admin.getPromptDetailView(TASK);
  check("v2 records createdBy = the admin actor", detailAfterSave.versions.find((v) => v.version === 2)?.createdBy === ACTOR);

  // ── Save validation ─────────────────────────────────────────────────────
  console.log("\n  save validation (rejections):");
  const good = { task: TASK, model: PRIMARY, fallbackModels: [] as string[], notes: "", actorUserId: ACTOR };
  check(
    "undeclared {{placeholder}} rejected (R17)",
    await throws(() => admin.saveDraftVersion({ ...good, template: "Hi {{bogus_var}}" })),
  );
  // Chat-time CARD macros are the one placeholder class that is CORRECT while
  // undeclared — the renderer leaves them literal for the model to emit. R17
  // flagging them locked admins out of re-saving the seeded voice/story (and
  // wand) templates entirely.
  check(
    "literal {{user}}/{{char}} card macros are NOT flagged (R17 exemption)",
    admin.incompatiblePlaceholders(TASK, "Address the reader as {{user}}, speak as {{char}}.").length === 0,
  );
  check(
    "a real undeclared placeholder beside a card macro is still flagged",
    admin.incompatiblePlaceholders(TASK, "{{user}} meets {{bogus_var}}").join(",") === "bogus_var",
  );
  check(
    "unknown model rejected",
    await throws(() => admin.saveDraftVersion({ ...good, template: DECLARED_TEMPLATE, model: "no-such-model" })),
  );
  check(
    "over-long fallback chain rejected (cap)",
    await throws(() =>
      admin.saveDraftVersion({ ...good, template: DECLARED_TEMPLATE, fallbackModels: [FALLBACK, FALLBACK, FALLBACK, FALLBACK] }),
    ),
  );
  check(
    "fallback == primary rejected",
    await throws(() => admin.saveDraftVersion({ ...good, template: DECLARED_TEMPLATE, fallbackModels: [PRIMARY] })),
  );
  check(
    "duplicate fallbacks rejected",
    await throws(() => admin.saveDraftVersion({ ...good, template: DECLARED_TEMPLATE, fallbackModels: [FALLBACK, FALLBACK] })),
  );
  check("empty template rejected", await throws(() => admin.saveDraftVersion({ ...good, template: "   " })));
  check("no extra rows landed from the rejected saves", (await versionRows()).length === 2);

  // ── Activate + audit + reload ───────────────────────────────────────────
  console.log("\n  activate + audit + reload:");
  const v2 = (await versionRows()).find((v) => v.version === 2);
  // Playground gate: an admin-authored, never-live version needs one PASSED
  // test of its exact template+model first (full coverage: prompt-playground-tests).
  check(
    "activating an UNTESTED admin version is refused (playground gate)",
    await throws(() => admin.activateVersion({ task: TASK, promptId: v2?.id ?? "", actorUserId: ACTOR })),
  );
  await pgPool.query(
    `INSERT INTO llm_prompt_test_run (task, template_sha256, model, variables, passed, created_by)
     VALUES ($1, $2, $3, '{}'::jsonb, true, $4)`,
    [TASK, playground.templateSha256(DECLARED_TEMPLATE), PRIMARY, ACTOR],
  );
  await admin.activateVersion({ task: TASK, promptId: v2?.id ?? "", actorUserId: ACTOR });
  const afterActivate = await versionRows();
  const activeRows = afterActivate.filter((v) => v.active);
  check("exactly one active row after activate", activeRows.length === 1);
  check("the active row is v2", activeRows[0]?.version === 2);
  check("append-only: no rows deleted, v1 template intact", afterActivate.length === 2 && afterActivate[0]?.template === v1Template);
  const resolved = await store.getActivePrompt(TASK);
  check("resolver serves the newly-activated v2 (reload effect)", resolved.version === 2);
  const auditA = await auditRows();
  const activateEntry = auditA.find((a) => a.action === "activate");
  check("audit row: action=activate, actor + version recorded (R16)", activateEntry?.actor_user_id === ACTOR && activateEntry?.detail?.version === 2);

  // ── Rollback ────────────────────────────────────────────────────────────
  console.log("\n  rollback:");
  const v1 = (await versionRows()).find((v) => v.version === 1);
  await admin.activateVersion({ task: TASK, promptId: v1?.id ?? "", actorUserId: ACTOR });
  const active2 = (await versionRows()).filter((v) => v.active);
  check("rollback re-activated v1 (exactly one active)", active2.length === 1 && active2[0]?.version === 1);
  const rb = (await auditRows()).find((a) => a.action === "rollback");
  check("audit row: action=rollback, previousVersion=2 (R16)", rb?.detail?.version === 1 && rb?.detail?.previousVersion === 2);

  // Re-activating the already-active version is a no-op (no audit spam).
  const auditCountBefore = (await auditRows()).length;
  await admin.activateVersion({ task: TASK, promptId: v1?.id ?? "", actorUserId: ACTOR });
  check("re-activating the active version writes no audit row", (await auditRows()).length === auditCountBefore);

  // ── Activation uniqueness is a DB constraint ────────────────────────────
  console.log("\n  activation uniqueness (partial unique index):");
  const forced = await throws(() =>
    pgPool.query(`UPDATE llm_prompt SET active = true WHERE task = $1 AND version = 2`, [TASK]),
  );
  check("a hand-forced second active row violates the index", forced);

  // ── R17 activation-time compatibility ───────────────────────────────────
  console.log("\n  R17 activation-time compatibility:");
  await pgPool.query(
    `INSERT INTO llm_prompt (task, variant, version, template, model, fallback_models, description, active)
     VALUES ($1, 'default', 99, '{{ghost_variable}} here', $2, '[]'::jsonb, '', false)`,
    [TASK, PRIMARY],
  );
  const { rows: ghostRows } = await pgPool.query(`SELECT id FROM llm_prompt WHERE task = $1 AND version = 99`, [TASK]);
  const ghostId = (ghostRows[0] as { id: string } | undefined)?.id ?? "";
  check(
    "activating a template with an undeclared variable is refused",
    await throws(() => admin.activateVersion({ task: TASK, promptId: ghostId, actorUserId: ACTOR })),
  );

  // ── R15 raw-run access log + getPromptRuns ──────────────────────────────
  console.log("\n  R15 run access log:");
  const activeId = (await versionRows()).find((v) => v.active)?.id ?? "";
  await pgPool.query(
    `INSERT INTO llm_task_run (short_id, user_id, task, prompt_id, model, group_id, attempt, input, output, outcome)
     VALUES ($4, 'run-owner', $1, $2, $3, gen_random_uuid(), 1, 'raw user input', 'raw model output', 'accepted')`,
    [TASK, activeId, PRIMARY, newPublicId()],
  );
  const runs = await admin.getPromptRuns(TASK, 25);
  check("getPromptRuns returns the raw run joined to its version", runs.length === 1 && runs[0]?.input === "raw user input" && runs[0]?.version != null);
  await admin.recordRunsAccess({ task: TASK, actorUserId: ACTOR, runCount: runs.length });
  const viewEntry = (await auditRows()).find((a) => a.action === "view_runs");
  check("revealing raw runs writes a view_runs audit row (R15)", viewEntry?.actor_user_id === ACTOR && viewEntry?.detail?.runCount === 1);

  // ── lineDiff ────────────────────────────────────────────────────────────
  console.log("\n  lineDiff:");
  const diff = lineDiff("a\nb\nc", "a\nx\nc");
  check(
    "line diff marks the changed middle line (equal/del/add/equal)",
    diff.length === 4 &&
      diff[0]?.op === "equal" &&
      diff[1]?.op === "del" &&
      diff[1]?.text === "b" &&
      diff[2]?.op === "add" &&
      diff[2]?.text === "x" &&
      diff[3]?.op === "equal",
    JSON.stringify(diff),
  );
  // Pathological input (past MAX_DIFF_CELLS) → coarse whole-block replace, not OOM.
  const big = Array.from({ length: 1500 }, (_, i) => `line ${i}`).join("\n");
  const other = Array.from({ length: 1500 }, (_, i) => `LINE ${i}`).join("\n");
  const coarse = lineDiff(big, other);
  check(
    "oversized diff falls back to whole-block replace (all del then all add)",
    coarse.length === 3000 &&
      coarse.slice(0, 1500).every((r) => r.op === "del") &&
      coarse.slice(1500).every((r) => r.op === "add"),
    `len=${coarse.length}`,
  );

  await wipe();
  await pgPool.end();
}

main()
  .then(() => {
    console.log(`\n  ${pass} passed, ${fail} failed`);
    process.exit(fail > 0 ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
