// Prompt-playground + activation-gate tests. The bar:
//   • runPlaygroundTest (fake seam) records the test-run row + the marked
//     usage_event (task 'prompt_playground'), and validates output for real —
//     a template whose canned reply can't satisfy a JSON contract FAILS.
//   • invalid variables / missing image / missing test key are typed refusals
//     that write NOTHING and never reach a provider.
//   • The activation gate: an admin-authored, never-live version cannot
//     activate without a PASSED test of its exact template+model; a hash or
//     model mismatch re-blocks; a previously-live version (rollback) and the
//     code-shipped seed are exempt.
//
// Hermetic: CHAR_FAKE_INFERENCE fakes the provider HTTP, the model resolver is
// injected (no catalog file), FakePlatform absorbs traces. Zero external spend.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/prompt-playground-tests.ts

import { ensureDatabaseUrl } from "./test-support.ts";
import { randomUUID } from "node:crypto";
import type { CharModel } from "../src/lib/billing/char-catalog.ts";

ensureDatabaseUrl();
process.env.CHAR_PROMPT_RELOAD_TTL_MS = "0";
process.env.CHAR_LLM_TASK_RATE_PER_MIN = "1000";
process.env.CHAR_LLM_TASK_RATE_PER_DAY = "100000";
process.env.CHAR_FAKE_INFERENCE = "prompt=1000;completion=300;cost=0.01;reply=Enhanced description.";
delete process.env.CHAR_PROMPT_TEST_API_KEY;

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

const ADMIN = "playground-admin-A";
const TASK = "enhance_description";
const TEMPLATE = "Improve the description of {{name}}.\n\n{{description}}";

function fakeModel(id: string): CharModel {
  return {
    id,
    name: id,
    description: "",
    enabled: true,
    showToUsers: true,
    price: { inputPerMillion: 1, outputPerMillion: 1 },
    contextWindow: 8192,
    backends: [{ credential: "cred", model: `real-${id}`, priority: 1 }],
  };
}
const resolveModel = async (id: string): Promise<CharModel | null> =>
  id === "gone" ? null : fakeModel(id);

async function main(): Promise<void> {
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { runPlaygroundTest, templateSha256, hasPassingTestRun } = await import(
    "../src/lib/prompts/playground.ts"
  );
  const { activateVersion } = await import("../src/lib/prompts/admin-prompts.ts");
  const platformMod = await import("../src/lib/prompts/platform.ts");
  platformMod.setPromptPlatform(new platformMod.FakePlatform());

  const wipe = async (): Promise<void> => {
    await pgPool.query(`DELETE FROM llm_prompt_test_run WHERE created_by = $1`, [ADMIN]);
    await pgPool.query(`DELETE FROM usage_event WHERE user_id = $1`, [ADMIN]);
    await pgPool.query(`DELETE FROM chat_rate_hit WHERE user_id = $1`, [ADMIN]);
    await pgPool.query(
      `DELETE FROM llm_prompt_audit WHERE actor_user_id = $1 OR prompt_id IN (SELECT id FROM llm_prompt WHERE created_by = $1)`,
      [ADMIN],
    );
    await pgPool.query(`DELETE FROM llm_prompt WHERE created_by = $1`, [ADMIN]);
    // The fake "seed" fixture (created_by NULL, sentinel version range) — a
    // created_by wipe misses it and a rerun collides on (task, version).
    await pgPool.query(`DELETE FROM llm_prompt WHERE task = $1 AND version >= 9001`, [TASK]);
  };
  await wipe();

  const testRows = async (): Promise<
    { task: string; template_sha256: string; model: string; passed: boolean; output: string | null; cost_micro: string | null; duration_ms: number | null; provider: string | null }[]
  > => {
    const { rows } = await pgPool.query(
      `SELECT task, template_sha256, model, passed, output, cost_micro, duration_ms, provider
         FROM llm_prompt_test_run WHERE created_by = $1 ORDER BY created_at`,
      [ADMIN],
    );
    return rows as never;
  };

  // ── 1. A passing playground run: row + marked usage_event ─────────────────
  {
    console.log("\n1. passing playground run");
    const out = await runPlaygroundTest({
      task: TASK,
      template: TEMPLATE,
      model: "char-test",
      variables: { name: "Mara", description: "A lighthouse keeper." },
      adminUserId: ADMIN,
      resolveModel,
    });
    check("run ok", out.ok, JSON.stringify(out));
    if (out.ok) {
      check("output passed the task contract", out.result.passed, JSON.stringify(out.result));
      check("output is the fake reply", out.result.output === "Enhanced description.");
      check("cost metric present", out.result.costMicro != null && out.result.costMicro > 0);
      check("latency metric present", out.result.durationMs != null);
      check("fake provider surfaced", out.result.provider === "fake");
    }
    const rows = await testRows();
    check("one test-run row recorded", rows.length === 1, JSON.stringify(rows));
    check(
      "row keyed by template hash + model, passed",
      rows[0]?.template_sha256 === templateSha256(TEMPLATE) &&
        rows[0]?.model === "char-test" &&
        rows[0]?.passed === true,
    );
    // recordUsage is fire-and-forget — poll briefly.
    let usage: { task: string | null; kind: string }[] = [];
    for (let i = 0; i < 20 && usage.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      usage = (
        await pgPool.query(`SELECT task, kind FROM usage_event WHERE user_id = $1`, [ADMIN])
      ).rows as never;
    }
    check(
      "usage_event marked task=prompt_playground, kind=task",
      usage.length === 1 && usage[0]?.task === "prompt_playground" && usage[0]?.kind === "task",
      JSON.stringify(usage),
    );
  }

  // ── 2. A JSON-contract task whose reply can't parse FAILS validation ──────
  // creator_suggestion on purpose: it is the one JSON task WITHOUT a canned
  // fake output (CANNED_FAKE_OUTPUTS), so the generic fake reply reaches the
  // real output contract and fails it — keeping this path testable.
  {
    console.log("\n2. output-contract failure is a recorded FAILED test");
    const out = await runPlaygroundTest({
      task: "creator_suggestion",
      template: "Pitch a concept for {{idea}} from the angle {{angle}}. Avoid: {{avoid}}",
      model: "char-test",
      variables: { idea: "a lighthouse keeper", angle: "the rescuer", avoid: "" },
      adminUserId: ADMIN,
      resolveModel,
    });
    check("run ok (the CALL worked)", out.ok, JSON.stringify(out));
    if (out.ok) {
      check("but the output FAILED the suggestion JSON contract", !out.result.passed);
      check("zod issue surfaced", out.result.issues.length > 0, JSON.stringify(out.result.issues));
    }
    check(
      "no passing evidence for that pairing",
      !(await hasPassingTestRun(
        "creator_suggestion",
        "Pitch a concept for {{idea}} from the angle {{angle}}. Avoid: {{avoid}}",
        "char-test",
      )),
    );
  }

  // ── 3. Typed refusals write nothing ───────────────────────────────────────
  {
    console.log("\n3. typed refusals");
    const before = (await testRows()).length;
    const bad = await runPlaygroundTest({
      task: TASK,
      template: TEMPLATE,
      model: "char-test",
      variables: { name: "x" }, // description missing (required)
      adminUserId: ADMIN,
      resolveModel,
    });
    check("invalid variables → invalid_variables", !bad.ok && bad.code === "invalid_variables");
    const noImg = await runPlaygroundTest({
      task: "image_screen",
      template: "Screen {{prompt}} with {{hint_tag}}.",
      model: "char-test",
      variables: { prompt: "portrait", hint_tag: "" },
      adminUserId: ADMIN,
      resolveModel,
    });
    check("image_screen without image → image_required", !noImg.ok && noImg.code === "image_required");
    const gone = await runPlaygroundTest({
      task: TASK,
      template: TEMPLATE,
      model: "gone",
      variables: { name: "x", description: "y" },
      adminUserId: ADMIN,
      resolveModel,
    });
    check("unknown model → no_model", !gone.ok && gone.code === "no_model");
    check("no rows written by refusals", (await testRows()).length === before);

    // Real path with no test key: flip the fake seam off for one call.
    delete process.env.CHAR_FAKE_INFERENCE;
    const noKey = await runPlaygroundTest({
      task: TASK,
      template: TEMPLATE,
      model: "char-test",
      variables: { name: "x", description: "y" },
      adminUserId: ADMIN,
      resolveModel,
    });
    check(
      "real path without CHAR_PROMPT_TEST_API_KEY → no_test_key (prod key never a fallback)",
      !noKey.ok && noKey.code === "no_test_key",
      JSON.stringify(noKey),
    );
    check("still no rows", (await testRows()).length === before);
    process.env.CHAR_FAKE_INFERENCE = "prompt=1000;completion=300;cost=0.01;reply=Enhanced description.";
  }

  // ── 4. The activation gate ────────────────────────────────────────────────
  {
    console.log("\n4. activation gate");
    // Two admin-authored drafts + a fake "seed" row, inserted directly (the gate
    // is activateVersion's, not saveDraftVersion's). High version numbers keep
    // clear of the real chain; original active version is restored afterwards.
    const { rows: activeBefore } = await pgPool.query(
      `SELECT id FROM llm_prompt WHERE task = $1 AND active`,
      [TASK],
    );
    const originalActiveId: string | undefined = (activeBefore as { id: string }[])[0]?.id;

    const vTested = randomUUID();
    const vUntested = randomUUID();
    const vSeed = randomUUID();
    await pgPool.query(
      `INSERT INTO llm_prompt (id, task, variant, version, template, model, fallback_models, description, active, created_by)
       VALUES ($1, $2, 'default', 9001, $3, 'char-test', '[]', 'suite', false, $4),
              ($5, $2, 'default', 9002, $6, 'char-test', '[]', 'suite', false, $4),
              ($7, $2, 'default', 9003, $8, 'other-model', '[]', 'suite', false, NULL)`,
      [
        vTested,
        TASK,
        TEMPLATE,
        ADMIN,
        vUntested,
        `${TEMPLATE}\n\nEDITED.`,
        vSeed,
        "Seed template for {{name}}: {{description}}",
      ],
    );

    // Untested version → blocked.
    let blocked = "";
    await activateVersion({ task: TASK, promptId: vUntested, actorUserId: ADMIN }).catch((e: unknown) => {
      blocked = e instanceof Error ? e.message : String(e);
    });
    check("untested version is blocked", /untested/i.test(blocked), blocked);

    // A FAILED test of the same pairing does not unlock it.
    await pgPool.query(
      `INSERT INTO llm_prompt_test_run (task, template_sha256, model, variables, passed, created_by)
       VALUES ($1, $2, 'char-test', '{}', false, $3)`,
      [TASK, templateSha256(`${TEMPLATE}\n\nEDITED.`), ADMIN],
    );
    blocked = "";
    await activateVersion({ task: TASK, promptId: vUntested, actorUserId: ADMIN }).catch((e: unknown) => {
      blocked = e instanceof Error ? e.message : String(e);
    });
    check("a FAILED test does not unlock activation", /untested/i.test(blocked), blocked);

    // The passing run from section 1 matches vTested's template+model → activates.
    const view = await activateVersion({ task: TASK, promptId: vTested, actorUserId: ADMIN });
    check(
      "tested version activates",
      view.versions.find((v) => v.id === vTested)?.active === true,
    );

    // Wrong MODEL with a passing test for another model stays blocked: give
    // vUntested a passing test for a DIFFERENT model.
    await pgPool.query(
      `INSERT INTO llm_prompt_test_run (task, template_sha256, model, variables, passed, created_by)
       VALUES ($1, $2, 'char-other', '{}', true, $3)`,
      [TASK, templateSha256(`${TEMPLATE}\n\nEDITED.`), ADMIN],
    );
    blocked = "";
    await activateVersion({ task: TASK, promptId: vUntested, actorUserId: ADMIN }).catch((e: unknown) => {
      blocked = e instanceof Error ? e.message : String(e);
    });
    check("passing test on a DIFFERENT model does not count", /untested/i.test(blocked), blocked);

    // Seed exemption (created_by NULL) — activates with zero tests.
    const seedView = await activateVersion({ task: TASK, promptId: vSeed, actorUserId: ADMIN });
    check(
      "code-shipped seed (created_by NULL) is exempt",
      seedView.versions.find((v) => v.id === vSeed)?.active === true,
    );

    // Rollback exemption: vTested was live (audit entry) — re-activating it
    // needs no fresh test even though the ROW's test could be deleted.
    await pgPool.query(`DELETE FROM llm_prompt_test_run WHERE created_by = $1`, [ADMIN]);
    const rollbackView = await activateVersion({ task: TASK, promptId: vTested, actorUserId: ADMIN });
    check(
      "previously-live version re-activates with no test (rollback exemption)",
      rollbackView.versions.find((v) => v.id === vTested)?.active === true,
    );

    // Restore the original active version and remove the suite's prompt rows.
    if (originalActiveId) {
      await pgPool.query(`UPDATE llm_prompt SET active = false WHERE task = $1`, [TASK]);
      await pgPool.query(`UPDATE llm_prompt SET active = true WHERE id = $1`, [originalActiveId]);
    }
  }

  // Let fire-and-forget usage writes land before the wipe (db-residue hygiene).
  await new Promise((r) => setTimeout(r, 500));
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
