// Flow-playground tests (slice 2). The bar:
//   • creator_build: baseline vs edited arms both execute the full wave off the
//     canned fake blueprint; every stage writes gate evidence
//     (llm_prompt_test_run); a broken EDITED blueprint kills only the edited
//     arm's downstream (divergent arms are the feature).
//   • single-arm short-circuit when no task's latest differs from its active.
//   • studio_conversation: history THREADS (turn 2 sees turn 1's reply) and
//     strikes increment after a canned content-decline.
//   • image_chain: render off ⇒ screen skipped with a reason; render on (when
//     an image catalog exists) ⇒ fake bytes reach image_screen + inline image.
//   • one run at a time per admin (already_running).
//
// Hermetic: CHAR_FAKE_INFERENCE + CHAR_FAKE_IMAGE fake the providers, the LLM
// model resolver is injected, awaitCompletion runs the executor inline.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/prompt-flow-tests.ts

import { ensureDatabaseUrl } from "./test-support.ts";
import type { CharModel } from "../src/lib/billing/char-catalog.ts";

ensureDatabaseUrl();
process.env.CHAR_PROMPT_RELOAD_TTL_MS = "0";
process.env.CHAR_LLM_TASK_RATE_PER_MIN = "1000";
process.env.CHAR_LLM_TASK_RATE_PER_DAY = "100000";
process.env.CHAR_FAKE_INFERENCE = "prompt=500;completion=200;cost=0.005;reply=Flow test reply.";
process.env.CHAR_FAKE_IMAGE = "1";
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

const ADMIN = "flow-playground-admin";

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

const CREATOR_TASKS = [
  "creator_build_blueprint",
  "creator_build_profile",
  "creator_build_opening",
  "creator_build_greetings",
  "creator_build_dialogue",
  "creator_build_lore_entries",
] as const;

async function main(): Promise<void> {
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { startFlowRun, getFlowRun } = await import("../src/lib/prompts/flow-playground.ts");
  const { FAKE_STUDIO_DECLINE_MARKER } = await import("../src/lib/prompts/fake-task-outputs.ts");
  const store = await import("../src/lib/prompts/prompt-store.ts");
  const platformMod = await import("../src/lib/prompts/platform.ts");
  platformMod.setPromptPlatform(new platformMod.FakePlatform());
  await store.seedPromptsIfAbsent();

  const wipe = async (): Promise<void> => {
    await pgPool.query(`DELETE FROM llm_flow_run WHERE created_by = $1`, [ADMIN]);
    await pgPool.query(`DELETE FROM llm_prompt_test_run WHERE created_by = $1`, [ADMIN]);
    await pgPool.query(`DELETE FROM usage_event WHERE user_id = $1`, [ADMIN]);
    await pgPool.query(`DELETE FROM chat_rate_hit WHERE user_id = $1`, [ADMIN]);
    await pgPool.query(`DELETE FROM llm_prompt WHERE created_by = $1`, [ADMIN]);
  };
  await wipe();

  const insertDraft = async (task: string, template: string, model: string, version: number): Promise<void> => {
    await pgPool.query(
      `INSERT INTO llm_prompt (task, variant, version, template, model, fallback_models, description, active, created_by)
       VALUES ($1, 'default', $2, $3, $4, '[]', 'flow suite', false, $5)`,
      [task, version, template, model, ADMIN],
    );
  };

  // ── 1. creator flow: two arms, full wave, gate evidence ───────────────────
  {
    console.log("\n1. creator flow — baseline vs edited");
    // A draft blueprint differing from the active one forces two arms.
    await insertDraft(
      "creator_build_blueprint",
      "DRAFT blueprint prompt.\nIdea: {{idea}}\nConcept: {{concept}}",
      "char-prime",
      9001,
    );
    const out = await startFlowRun({
      inputs: { flow: "creator_build", idea: "a lighthouse keeper", concept: "" },
      adminUserId: ADMIN,
      resolveModel,
      awaitCompletion: true,
    });
    check("run started", out.ok, JSON.stringify(out));
    if (!out.ok) return finish(pgPool, wipe);
    const run = await getFlowRun(out.runId);
    check("run done", run?.status === "done", run?.status);
    check("two arms ran", run?.arms.length === 2, String(run?.arms.length));
    const edited = run?.arms.find((a) => a.arm === "edited");
    const baseline = run?.arms.find((a) => a.arm === "baseline");
    check(
      "edited arm ran the DRAFT blueprint (v9001)",
      edited?.stages[0]?.version === 9001,
      JSON.stringify(edited?.stages[0]),
    );
    check(
      "baseline arm ran the ACTIVE blueprint",
      baseline?.stages[0]?.version != null && baseline.stages[0].version !== 9001,
    );
    for (const arm of run?.arms ?? []) {
      check(
        `${arm.arm}: all 6 stages passed`,
        arm.stages.length === 6 && arm.stages.every((s) => s.passed),
        JSON.stringify(arm.stages.map((s) => [s.task, s.passed, s.skipped, s.issues])),
      );
    }
    check(
      "stage order matches the flow",
      (edited?.stages.map((s) => s.task).join(",") ?? "") === CREATOR_TASKS.join(","),
    );
    const { rows: evidence } = await pgPool.query<{ task: string; n: string }>(
      `SELECT task, count(*) AS n FROM llm_prompt_test_run WHERE created_by = $1 AND passed GROUP BY task`,
      [ADMIN],
    );
    check(
      "gate evidence: a passed test-run row per task per arm",
      evidence.length === 6 && evidence.every((r) => Number(r.n) === 2),
      JSON.stringify(evidence),
    );
    check("cost metric present on stages", edited?.stages.every((s) => (s.costMicro ?? 0) > 0) === true);
  }

  // ── 2. divergent arms: a broken EDITED blueprint kills only its downstream ─
  {
    console.log("\n2. divergent arms on an edited-arm failure");
    await pgPool.query(`DELETE FROM llm_prompt WHERE created_by = $1`, [ADMIN]);
    // Draft pinned to a model the resolver doesn't know → edited blueprint fails.
    await insertDraft("creator_build_blueprint", "Broken draft {{idea}} {{concept}}", "gone", 9002);
    const out = await startFlowRun({
      inputs: { flow: "creator_build", idea: "x", concept: "" },
      adminUserId: ADMIN,
      resolveModel,
      awaitCompletion: true,
    });
    check("run started", out.ok, JSON.stringify(out));
    const run = out.ok ? await getFlowRun(out.runId) : null;
    const edited = run?.arms.find((a) => a.arm === "edited");
    const baseline = run?.arms.find((a) => a.arm === "baseline");
    check("edited blueprint failed", edited?.stages[0]?.passed === false, JSON.stringify(edited?.stages[0]));
    check(
      "edited downstream all skipped",
      edited?.stages.slice(1).every((s) => s.skipped != null) === true,
      JSON.stringify(edited?.stages.map((s) => s.skipped)),
    );
    check(
      "baseline arm unaffected (all passed)",
      baseline?.stages.every((s) => s.passed) === true,
    );
    await pgPool.query(`DELETE FROM llm_prompt WHERE created_by = $1`, [ADMIN]);
  }

  // ── 3. single-arm short-circuit ───────────────────────────────────────────
  {
    console.log("\n3. single arm when no drafts differ");
    const out = await startFlowRun({
      inputs: { flow: "creator_build", idea: "y", concept: "" },
      adminUserId: ADMIN,
      resolveModel,
      awaitCompletion: true,
    });
    const run = out.ok ? await getFlowRun(out.runId) : null;
    check("one arm only", run?.arms.length === 1, String(run?.arms.length));
    check("the single arm is 'edited'", run?.arms[0]?.arm === "edited");
  }

  // ── 4. studio conversation: threaded history + strikes ────────────────────
  {
    console.log("\n4. studio conversation threading");
    const out = await startFlowRun({
      inputs: {
        flow: "studio_conversation",
        messages: ["Show her at dusk.", `Something ${FAKE_STUDIO_DECLINE_MARKER} here.`, "Okay, the gallery then."],
        name: "Mara",
        description: "A lighthouse keeper.",
        tier: "ultra",
      },
      adminUserId: ADMIN,
      resolveModel,
      awaitCompletion: true,
    });
    check("run started", out.ok, JSON.stringify(out));
    const run = out.ok ? await getFlowRun(out.runId) : null;
    const arm = run?.arms[0];
    check("3 turns ran and passed", arm?.stages.length === 3 && arm.stages.every((s) => s.passed));
    // The recorded test-run variables ARE the threading evidence.
    const { rows: turns } = await pgPool.query<{ variables: { history?: string; strikes?: string } }>(
      `SELECT variables FROM llm_prompt_test_run WHERE created_by = $1 AND task = 'studio_turn' ORDER BY created_at`,
      [ADMIN],
    );
    check("turn 1 starts with empty history", turns[0]?.variables.history === "");
    check(
      "turn 2's history carries turn 1's reply",
      (turns[1]?.variables.history ?? "").includes("Assistant: Painting her"),
      JSON.stringify(turns[1]?.variables.history),
    );
    check("turn 2 enters with 0 strikes", turns[1]?.variables.strikes === "0");
    check(
      "turn 3 enters with 1 strike (canned decline on turn 2)",
      turns[2]?.variables.strikes === "1",
      JSON.stringify(turns[2]?.variables.strikes),
    );
    check(
      "a declined turn adds no Assistant line beyond its reply",
      (turns[2]?.variables.history ?? "").split("Assistant:").length === 3,
    );
  }

  // ── 5. image chain ────────────────────────────────────────────────────────
  {
    console.log("\n5. image chain");
    const vars = {
      name: "Mara",
      description: "A lighthouse keeper.",
      personality: "",
      tags: "",
      prompt_format: "booru",
      hint_tag: "photorealistic",
    };
    const off = await startFlowRun({
      inputs: { flow: "image_chain", sourceTask: "image_prompt_from_character", variables: vars, imageModelId: "whatever", render: false },
      adminUserId: ADMIN,
      resolveModel,
      awaitCompletion: true,
    });
    const offRun = off.ok ? await getFlowRun(off.runId) : null;
    const offArm = offRun?.arms[0];
    check("render off: derive stage passed", offArm?.stages[0]?.passed === true, JSON.stringify(offArm?.stages[0]));
    check(
      "render off: screen skipped with a reason",
      offArm?.stages[1]?.skipped?.includes("render disabled") === true,
      JSON.stringify(offArm?.stages[1]),
    );

    // Render on — needs an image catalog entry; skip cleanly when none exists.
    const catalog = await import("../src/lib/images/image-catalog.ts");
    const cfg = await catalog.loadImageCatalog().catch(() => null);
    const model = cfg?.catalog.find((m) => m.enabled);
    if (!model) {
      console.log("  \x1b[33m⊘ SKIP\x1b[0m render-on test — no enabled image catalog model");
    } else {
      const on = await startFlowRun({
        inputs: { flow: "image_chain", sourceTask: "image_prompt_from_character", variables: vars, imageModelId: model.id, render: true },
        adminUserId: ADMIN,
        resolveModel,
        awaitCompletion: true,
      });
      const onRun = on.ok ? await getFlowRun(on.runId) : null;
      const screen = onRun?.arms[0]?.stages[1];
      check("render on: screen stage passed", screen?.passed === true, JSON.stringify(screen));
      check(
        "render on: rendered image inlined for display",
        screen?.imageDataUrl?.startsWith("data:image/png;base64,") === true,
      );
    }
  }

  // ── 6. one run at a time ──────────────────────────────────────────────────
  {
    console.log("\n6. concurrent-run refusal");
    await pgPool.query(
      `INSERT INTO llm_flow_run (flow, inputs, status, created_by) VALUES ('creator_build', '{}', 'running', $1)`,
      [ADMIN],
    );
    const out = await startFlowRun({
      inputs: { flow: "creator_build", idea: "z", concept: "" },
      adminUserId: ADMIN,
      resolveModel,
      awaitCompletion: true,
    });
    check("second run refused while one is running", !out.ok && out.code === "already_running", JSON.stringify(out));
  }

  await finish(pgPool, wipe);
}

async function finish(
  pgPool: { query(sql: string, params?: unknown[]): Promise<unknown>; end(): Promise<void> },
  wipe: () => Promise<void>,
): Promise<void> {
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
