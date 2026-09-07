// Iteration-2 task-execution spine tests (docs/archive/prompt-management/prompt-store.md,
// prompt-management-build-plan.md iteration 2). The R21 bar for the headless path:
//   • cross-user isolation on llm_task_run
//   • entitlement no-bypass (a BYOK user is rejected tier_restricted, zero calls)
//   • metered debit actually happens (real wallet debit via the fake-inference seam)
//   • insufficient balance blocks (both the entitlement floor and the reserve gate)
//   • idempotency — a double-submit makes ZERO duplicate metered rows/debits
//   • R18 input-budget clamp — an oversized variable is clamped, never dropped
//   • R23 kill switch — off ⇒ feature_disabled with zero provider calls
//
// Everything runs against the AUTHORITATIVE Postgres store with ZERO external spend:
// CHAR_FAKE_INFERENCE fakes only the provider HTTP response (known usage/cost) so the
// REAL reserve/settle/debit math runs, and an injected model resolver keeps the
// catalog out of it. FakePlatform mirrors the derived trace in-process.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/task-exec-tests.ts

import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDatabaseUrl } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { randomUUID } from "node:crypto";
import type { RunTaskArgs } from "../src/lib/prompts/task-executor.ts";
import type { CharModel } from "../src/lib/billing/char-catalog.ts";
import { DEFAULT_SETTINGS, type AppSettings } from "../src/lib/settings/settings-schema.ts";

ensureDatabaseUrl();
// Fresh prompt reads every resolve (deterministic), high rate cap (the shared
// limiter is tested by the chat suite; here it must not trip our multi-run tests),
// and the fake-inference seam with known usage + a known reply.
process.env.CHAR_PROMPT_RELOAD_TTL_MS = "0";
// The BYOK binding tests write/read a user_secret row; the store needs an
// at-rest key. Same-process write+read, so any stable value works — but never
// clobber a real one from .env.local.
process.env.CHAR_SECRETS_KEY ??= "task-exec-suite-at-rest-key";
process.env.CHAR_LLM_TASK_RATE_PER_MIN = "1000";
process.env.CHAR_LLM_TASK_RATE_PER_DAY = "100000";
process.env.CHAR_FAKE_INFERENCE = "prompt=1000;completion=300;cost=0.01;reply=Enhanced description.";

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
const UA = "task-exec-user-A";
const UB = "task-exec-user-B";

// A priced managed model (the injected resolver's product). 1 µUSD/token in+out.
type TaskRunRow = {
  id: string;
  output: string | null;
  cost_micro: string | null;
  input: string;
  model: string;
  group_id: string;
  attempt: number;
  failure_code: string | null;
  failure_detail: string | null;
};

function fakeModel(id: string, contextWindow = 8192): CharModel {
  return {
    id,
    name: id,
    description: "",
    enabled: true,
    showToUsers: true,
    price: { inputPerMillion: 1, outputPerMillion: 1 },
    contextWindow,
    backends: [{ credential: "cred", model: `real-${id}`, priority: 1 }],
  };
}

// Managed vs BYOK settings — only `connection.source` is read by entitlement, and
// the fake-inference seam never touches the rest of the connection.
// Derived from DEFAULT_SETTINGS so the fixture can never fall behind AppSettings.
const managedSettings: AppSettings = {
  ...DEFAULT_SETTINGS,
  connection: { ...DEFAULT_SETTINGS.connection, source: "char", model: "char-prime", maxTokens: 512 },
};
const byokSettings: AppSettings = {
  ...DEFAULT_SETTINGS,
  connection: { ...DEFAULT_SETTINGS.connection, source: "openai", model: "gpt-4o", maxTokens: 512 },
};

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }

  // #8 hang harness: a local upstream that ACCEPTS the connection and never
  // responds, plus a file-only Char catalog whose credential reverse-proxies to
  // it — so the REAL (non-fake) provider path runs against a hung socket with
  // zero egress. Env must be set BEFORE the dynamic imports below: char-catalog
  // reads CHAR_MODELS_CONFIG / CHAR_CATALOG_SOURCE at module load.
  const hangServer = createServer(() => {
    /* never respond — the abort budget is the only way out */
  });
  await new Promise<void>((resolve) => hangServer.listen(0, "127.0.0.1", resolve));
  const hangAddr = hangServer.address();
  const hangPort = typeof hangAddr === "object" && hangAddr ? hangAddr.port : 0;
  const catalogPath = join(mkdtempSync(join(tmpdir(), "task-exec-hang-")), "char-models.yaml");
  writeFileSync(
    catalogPath,
    [
      "credentials:",
      "  hang:",
      "    provider: openai",
      "    apiKey: test-key",
      `    reverseProxy: http://127.0.0.1:${hangPort}/v1`,
      "catalog:",
      "  - id: hang-model",
      "    name: Hang Model",
      "    price: { inputPerMillion: 1, outputPerMillion: 1 }",
      "    backends:",
      "      - credential: hang",
      "        model: hang-upstream",
      "        priority: 1",
    ].join("\n"),
  );
  process.env.CHAR_MODELS_CONFIG = catalogPath;
  process.env.CHAR_CATALOG_SOURCE = "file";

  const { TASK_DEFS } = await import("../src/lib/prompts/tasks.ts");
  /** The probe task's SHIPPED pin, read from the registry — never spelled out
   *  here. Hardcoding it meant repinning `enhance_description` (char-prime →
   *  char-flash, 2026-09-07) broke 35 checks that had nothing to do with the
   *  model: the fake resolver stopped recognising the id and every managed run
   *  came back `prompt_unavailable`. */
  const PIN = TASK_DEFS[TASK].model;

  const store = await import("../src/lib/prompts/prompt-store.ts");
  const exec = await import("../src/lib/prompts/task-executor.ts");
  const wallet = await import("../src/lib/billing/wallet.ts");
  const platformMod = await import("../src/lib/prompts/platform.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  const resolveModel = async (id: string) =>
    id === PIN || id === "fallback-a" ? fakeModel(id) : null;

  let creditSeq = 0;
  async function giveBalance(userId: string, micro: number): Promise<void> {
    await wallet.credit({ userId, amountMicro: micro, source: "admin", refId: `seed-${userId}-${creditSeq++}` });
  }
  async function available(userId: string): Promise<number> {
    return (await wallet.getBalance(userId)).availableMicro;
  }
  async function runRows(userId: string): Promise<TaskRunRow[]> {
    const { rows } = await pgPool.query<TaskRunRow>(
      `SELECT id, output, cost_micro, input, model, group_id, attempt, failure_code, failure_detail
         FROM llm_task_run WHERE user_id = $1 ORDER BY created_at`,
      [userId],
    );
    return rows;
  }
  async function debitCount(userId: string): Promise<number> {
    const { rows } = await pgPool.query<{ n: string }>(
      `SELECT count(*) n FROM wallet_ledger WHERE user_id = $1 AND kind = 'debit'`,
      [userId],
    );
    return Number(rows[0]?.n ?? 0);
  }
  async function wipe(): Promise<void> {
    await pgPool.query(`DELETE FROM llm_task_run WHERE user_id = ANY($1)`, [[UA, UB]]);
    await pgPool.query(`DELETE FROM usage_event WHERE user_id = ANY($1)`, [[UA, UB]]);
    await pgPool.query(`DELETE FROM wallet_ledger WHERE user_id = ANY($1)`, [[UA, UB]]);
    await pgPool.query(`DELETE FROM wallet_reserve WHERE user_id = ANY($1)`, [[UA, UB]]);
    await pgPool.query(`DELETE FROM wallet WHERE user_id = ANY($1)`, [[UA, UB]]);
    await pgPool.query(`DELETE FROM chat_rate_hit WHERE user_id = ANY($1)`, [[UA, UB]]);
  }

  // Deterministic prompt state WITHOUT deleting rows: on a lived-in dev DB, real
  // llm_task_run rows reference llm_prompt (prompt_id FK), so the old
  // DELETE-then-reseed setup broke with an FK violation. Seed absent tasks, then
  // force every active row back to the current code seed — same determinism
  // (template/model the assertions rely on), zero destroyed history.
  const tasksMod = await import("../src/lib/prompts/tasks.ts");
  await store.seedPromptsIfAbsent();
  for (const t of tasksMod.LLM_TASKS) {
    const seed = tasksMod.TASK_SEEDS[t];
    await pgPool.query(
      `UPDATE llm_prompt SET template = $2, model = $3, fallback_models = $4::jsonb
       WHERE task = $1 AND active`,
      [t, seed.template, seed.model, JSON.stringify(seed.fallbackModels)],
    );
  }
  store.reloadPrompts();

  // A trace-recording FakePlatform so we can assert the derived mirror is written.
  const platform = new platformMod.FakePlatform();
  platformMod.setPromptPlatform(platform);

  const run = (userId: string, opts: Partial<RunTaskArgs> = {}) =>
    exec.runTask({
      userId,
      task: TASK,
      variables: { name: "Nyx", description: "a wandering bard" },
      groupId: randomUUID(),
      attempt: 1,
      resolveModel,
      settings: managedSettings,
      ...opts,
    });

  await wipe();

  // ── Happy path + metered debit ────────────────────────────────────────────
  console.log("\n  happy path + metered debit:");
  await giveBalance(UA, 1_000_000); // $1
  const before = await available(UA);
  platform.reset();
  const r1 = await run(UA);
  check("managed+funded run succeeds", r1.ok === true, JSON.stringify(r1));
  check("output is the (fake) generated text", r1.ok && r1.output === "Enhanced description.", r1.ok ? r1.output : "");
  const rowsA = await runRows(UA);
  check("exactly one llm_task_run row appended", rowsA.length === 1, String(rowsA.length));
  check("row records model that actually answered + cost", rowsA[0]?.model === PIN && Number(rowsA[0]?.cost_micro) > 0, JSON.stringify(rowsA[0]));
  // A run that WORKED must carry no failure reason, or every failure count in
  // /admin/analytics is inflated by every successful run.
  check(
    "successful run leaves failure_code/detail NULL",
    rowsA[0]?.failure_code === null && rowsA[0]?.failure_detail === null,
    JSON.stringify({ code: rowsA[0]?.failure_code, detail: rowsA[0]?.failure_detail }),
  );
  const afterMicro = await available(UA);
  check("wallet was debited (balance dropped)", afterMicro < before, `${before} -> ${afterMicro}`);
  check("exactly one debit ledger row", (await debitCount(UA)) === 1);
  // Drift guard (audit F3): the task settle must carry its COGS base in the
  // ledger meta, or llm_task debits fall back out of margin analytics and the
  // negative-margin anomaly silently stops covering wand tasks.
  const debitMeta = (
    await pgPool.query<{ meta: Record<string, unknown> }>(
      `SELECT meta FROM wallet_ledger WHERE user_id = $1 AND kind = 'debit'`,
      [UA],
    )
  ).rows[0]?.meta;
  check(
    "task debit meta carries baseCostMicro + baseCostEstimated (margin analytics)",
    typeof debitMeta?.baseCostMicro === "number" && typeof debitMeta?.baseCostEstimated === "boolean",
    JSON.stringify(debitMeta),
  );
  // G3: wand-task inference must land in usage_event (kind=task) with the COGS
  // cost, so platform Analytics stops undercounting task inference.
  const usageRow = (
    await pgPool.query<{ kind: string; model: string; cost_usd: string; token_source: string }>(
      `SELECT kind, model, cost_usd, token_source FROM usage_event WHERE user_id = $1`,
      [UA],
    )
  ).rows;
  check("exactly one usage_event row for the run", usageRow.length === 1, JSON.stringify(usageRow));
  check(
    "usage row is kind=task on the branded model with a positive COGS cost",
    usageRow[0]?.kind === "task" && usageRow[0]?.model === PIN && Number(usageRow[0]?.cost_usd) > 0,
    JSON.stringify(usageRow[0]),
  );
  check("input is fenced (untrusted vars are DATA)", rowsA[0]?.input.includes("<var_description") === true, rowsA[0]?.input.slice(0, 80));
  check("derived trace mirrored to the platform", platform.recordedTraces().length === 1 && platform.recordedTraces()[0]?.id === rowsA[0]?.id);
  {
    const mirrored = platform.recordedTraces()[0];
    check(
      "mirror carries prompt version + variant (per-version dashboards)",
      typeof mirrored?.promptVersion === "number" && mirrored?.variant === "default",
      JSON.stringify({ v: mirrored?.promptVersion, variant: mirrored?.variant }),
    );
  }


  // ── Cross-user isolation ──────────────────────────────────────────────────
  console.log("\n  cross-user isolation on llm_task_run:");
  check("A's run row is scoped to A", (await runRows(UA)).length === 1);
  check("B sees NONE of A's run rows", (await runRows(UB)).length === 0);

  // sessionId pass-through: a caller-supplied flow id rides onto the mirror.
  {
    const before = platform.recordedTraces().length;
    const sess = await run(UA, { sessionId: "studio:sess-1", groupId: randomUUID() });
    await new Promise((r) => setImmediate(r));
    check("sessionId run succeeds", sess.ok === true);
    const t = platform.recordedTraces()[before];
    check("caller sessionId rides onto the mirrored trace", t?.sessionId === "studio:sess-1", JSON.stringify(t?.sessionId));
  }

  // ── Entitlement no-bypass (BYOK → 403 tier_restricted, zero calls) ─────────
  console.log("\n  entitlement no-bypass (BYOK):");
  await wipe();
  await giveBalance(UB, 1_000_000); // funded, but BYOK — still not entitled
  const rb = await run(UB, { settings: byokSettings });
  check("BYOK user is rejected", rb.ok === false, JSON.stringify(rb));
  check("...with code tier_restricted", rb.ok === false && rb.code === "tier_restricted", rb.ok ? "" : rb.code);
  check("BYOK: no run row written (zero provider calls)", (await runRows(UB)).length === 0);
  check("BYOK: no debit", (await debitCount(UB)) === 0);

  // ── Insufficient balance blocks ───────────────────────────────────────────
  console.log("\n  insufficient balance blocks:");
  await wipe(); // UA now has a zero balance (no wallet row)
  const zeroBal = await run(UA);
  check("zero-balance managed user blocked", zeroBal.ok === false && zeroBal.code === "insufficient_balance", JSON.stringify(zeroBal));
  check("zero-balance: no run row (blocked before claim)", (await runRows(UA)).length === 0);
  check("zero-balance: no debit", (await debitCount(UA)) === 0);
  // A positive but sub-reserve balance passes the entitlement floor yet fails the
  // reserve gate — same distinct error, so the UI top-up path fires either way.
  await giveBalance(UA, 10); // 10 µUSD, well under a ~1300 µUSD call
  const tinyBal = await run(UA);
  check("sub-reserve balance blocked at the reserve gate", tinyBal.ok === false && tinyBal.code === "insufficient_balance", JSON.stringify(tinyBal));
  check("sub-reserve: still no run row", (await runRows(UA)).length === 0);

  // ── Idempotency: double-submit ⇒ no duplicate metered row/debit ────────────
  console.log("\n  idempotency (double-submit):");
  await wipe();
  await giveBalance(UA, 1_000_000);
  const sharedGroup = randomUUID();
  const [d1, d2] = await Promise.all([
    run(UA, { groupId: sharedGroup, attempt: 1 }),
    run(UA, { groupId: sharedGroup, attempt: 1 }),
  ]);
  const oks = [d1, d2].filter((r) => r.ok).length;
  const dups = [d1, d2].filter((r) => !r.ok && r.code === "duplicate").length;
  check("exactly one submit succeeds, one is duplicate", oks === 1 && dups === 1, `ok=${oks} dup=${dups} :: ${JSON.stringify([d1, d2])}`);
  check("exactly ONE run row for the (group, attempt)", (await runRows(UA)).length === 1);
  check("exactly ONE metered debit (no double-charge)", (await debitCount(UA)) === 1);

  // ── R18 input-budget clamp (clamp, never drop) ────────────────────────────
  console.log("\n  input-budget clamp (R18):");
  await wipe();
  await giveBalance(UA, 1_000_000);
  const bigDesc = "x".repeat(40_000); // passes the 50k-char cap, blows a small window
  const clampResolve = async (id: string) => (id === PIN ? fakeModel(id, 500) : null);
  const rc = await exec.runTask({
    userId: UA,
    task: TASK,
    variables: { name: "Nyx", description: bigDesc },
    groupId: randomUUID(),
    attempt: 1,
    resolveModel: clampResolve,
    settings: managedSettings,
  });
  check("clamped run still succeeds (never dropped)", rc.ok === true, JSON.stringify(rc));
  const clampedRow = (await runRows(UA))[0];
  check("stored input is far smaller than the raw variable (clamped)", (clampedRow?.input.length ?? 0) < 5_000, String(clampedRow?.input.length));
  check("stored input carries the truncation marker", clampedRow?.input.includes("[…]") === true);

  // ── R23 kill switch ───────────────────────────────────────────────────────
  console.log("\n  kill switch (R23):");
  await wipe();
  await giveBalance(UA, 1_000_000);
  process.env.CHAR_LLM_TASKS = "off";
  const killed = await run(UA);
  check("kill switch off ⇒ feature_disabled", killed.ok === false && killed.code === "feature_disabled", JSON.stringify(killed));
  check("kill switch: no run row (zero provider calls)", (await runRows(UA)).length === 0);
  check("kill switch: no debit", (await debitCount(UA)) === 0);
  delete process.env.CHAR_LLM_TASKS;

  // ── Character-field task family (interdependent-field wands) ──────────────
  // Each family task must render + execute + bill through the shared spine, and
  // every one REQUIRES a description (the dependency root) — an empty description
  // is invalid_variables, never a provider call. Context vars default to "".
  console.log("\n  character-field task family:");
  await wipe();
  await giveBalance(UA, 5_000_000);
  // Family tasks have small output caps (256–512); the default fake usage
  // (1000+300) would exceed their reserves and spam settle-exceeds-reserve
  // anomaly logs. Real calls can't do that (maxTokens = the cap) — keep the
  // synthetic usage inside the smallest cap so anomaly logs stay meaningful.
  const prevFake = process.env.CHAR_FAKE_INFERENCE;
  process.env.CHAR_FAKE_INFERENCE = "prompt=100;completion=50;cost=0.001;reply=Generated text.";
  const FAMILY = [
    "generate_personality",
    "generate_scenario",
    "generate_dialogue_examples",
    "generate_first_message",
    "generate_alternate_greeting",
  ] as const;
  for (const t of FAMILY) {
    const okRun = await run(UA, { task: t, variables: { name: "Nyx", description: "a wandering bard" } });
    check(`${t}: managed+funded run succeeds`, okRun.ok === true, JSON.stringify(okRun));
    const bad = await run(UA, { task: t, variables: { name: "Nyx", description: "" } });
    check(
      `${t}: empty description rejected (dependency gate)`,
      bad.ok === false && bad.code === "invalid_variables",
      JSON.stringify(bad),
    );
  }
  check(
    "one run row + one metered debit per family task",
    (await runRows(UA)).length === FAMILY.length && (await debitCount(UA)) === FAMILY.length,
    `rows=${(await runRows(UA)).length} debits=${await debitCount(UA)}`,
  );
  // The greeting task must carry the existing greetings into the prompt, fenced,
  // so the model can produce a DISTINCT variant.
  const gr = await run(UA, {
    task: "generate_alternate_greeting",
    variables: {
      name: "Nyx",
      description: "a wandering bard",
      existingGreetings: "GREET-ONE\n---\nGREET-TWO",
    },
  });
  check("alternate-greeting succeeds with existing greetings", gr.ok === true, JSON.stringify(gr));
  const grRow = (await runRows(UA)).at(-1);
  check(
    "existing greetings rendered (fenced) into the input",
    grRow?.input.includes("GREET-ONE") === true && grRow?.input.includes("<var_existingGreetings") === true,
    grRow?.input.slice(-200),
  );
  process.env.CHAR_FAKE_INFERENCE = prevFake;

  // ── #8: hung provider aborts within budget; reserve released, claim failed ─
  // The one path fake-inference can't exercise: the REAL provider branch of
  // callModel against a socket that never answers. Proves the abort→settle
  // ordering, not just the timeout: the aborted call must release the wallet
  // hold and leave the claim row as a failed attempt (output NULL, no debit).
  {
    console.log("\n  hung provider abort (#8):");
    const prevHangFake = process.env.CHAR_FAKE_INFERENCE;
    delete process.env.CHAR_FAKE_INFERENCE;
    await wipe();
    await giveBalance(UA, 1_000_000);
    const hangModel = fakeModel("hang-model");
    hangModel.backends = [{ credential: "hang", model: "hang-upstream", priority: 1 }];
    const t0 = Date.now();
    const hung = await run(UA, {
      resolveModel: async () => hangModel,
      providerTimeoutMs: 300,
    });
    const hangMs = Date.now() - t0;
    check(
      "hung provider → generation_timeout (no throw, no pin)",
      hung.ok === false && hung.code === "generation_timeout",
      JSON.stringify(hung),
    );
    check(
      "failure is reported to the caller AS a timeout, not a generic failure",
      hung.ok === false && hung.failureCode === "timeout" && /too long/i.test(hung.message),
      hung.ok === false ? `${hung.failureCode}: ${hung.message}` : "",
    );
    check("aborted within the wall-clock budget", hangMs < 5000, `${hangMs}ms`);
    const hb = await wallet.getBalance(UA);
    check("reserve RELEASED after abort (heldMicro 0)", hb.heldMicro === 0, JSON.stringify(hb));
    check("no debit for the aborted call", (await debitCount(UA)) === 0);
    const hangRows = await runRows(UA);
    check(
      "claim row kept as failed attempt (output NULL)",
      hangRows.length === 1 && hangRows[0]?.output === null,
      JSON.stringify(hangRows.map((r) => ({ id: r.id, output: r.output }))),
    );
    // The failed run must ALSO reach the platform mirror (level ERROR) — a
    // refusal/timeout is exactly the trace a prompt engineer needs to see.
    await new Promise((r) => setImmediate(r)); // flush the fire-and-forget mirror
    const errTrace = platform.recordedTraces().find((t) => t.id === hangRows[0]?.id);
    check(
      "failed run mirrored to the platform with level ERROR + failure code",
      errTrace?.level === "ERROR" && /timeout/.test(errTrace?.statusMessage ?? ""),
      JSON.stringify({ level: errTrace?.level, status: errTrace?.statusMessage }),
    );
    // The observability half: a failed run must be distinguishable from an
    // abandoned one FOREVER, not just in the log line that scrolled past.
    check(
      "run row records WHY it failed (failure_code = timeout)",
      hangRows[0]?.failure_code === "timeout",
      String(hangRows[0]?.failure_code),
    );
    // The PINNED id (what an admin repins), not the resolved catalog object —
    // same identifier the run row's `model` column and the alert tag carry.
    check(
      "failure_detail names the pinned model + how long it burned",
      typeof hangRows[0]?.failure_detail === "string" &&
        hangRows[0].failure_detail.includes(PIN) &&
        /timeout after \d/.test(hangRows[0].failure_detail),
      String(hangRows[0]?.failure_detail),
    );

    process.env.CHAR_FAKE_INFERENCE = prevHangFake;
  }
  hangServer.closeAllConnections();
  await new Promise<void>((resolve) => hangServer.close(() => resolve()));

  // ── task→model bindings + BYOK (task→model→route program) ────────────────
  // The R21-bar additions for the binding layer: a bound model actually serves
  // and bills, a stale binding degrades to the pin (never breaks), a BYOK run
  // touches the wallet ZERO times while contracts still run, the entitlement
  // inversion holds (byok user with no binding still gates), and user A's
  // binding + stored key can never leak into user B's run.
  {
    console.log("\n  task bindings + BYOK:");
    const secrets = await import("../src/lib/connection/secrets.ts");
    const usageRows = async (userId: string) => {
      const { rows } = await pgPool.query<{
        provider: string;
        model: string;
        task: string | null;
        served_model: string | null;
        served_credential: string | null;
      }>(
        `SELECT provider, model, task, served_model, served_credential
           FROM usage_event WHERE user_id = $1 ORDER BY created_at`,
        [userId],
      );
      return rows;
    };
    // recordUsage is fire-and-forget off the response path — settle briefly.
    const settleUsage = () => new Promise((r) => setTimeout(r, 150));

    // (a) Managed binding: the bound model serves, is billed, and is attributed.
    await wipe();
    await giveBalance(UA, 1_000_000);
    const boundModel = fakeModel("char-bound");
    const resolveWithBound = async (id: string) =>
      id === "char-bound" ? boundModel : resolveModel(id);
    const boundSettings: AppSettings = {
      ...managedSettings,
      taskBindings: { [TASK]: { source: "char", model: "char-bound" } },
    };
    const b1 = await run(UA, { settings: boundSettings, resolveModel: resolveWithBound });
    check("bound managed run succeeds", b1.ok === true, JSON.stringify(b1));
    const bRow = (await runRows(UA))[0];
    check("run row records the BOUND model", bRow?.model === "char-bound", String(bRow?.model));
    check("bound run is metered (one debit)", (await debitCount(UA)) === 1);
    await settleUsage();
    const bUsage = (await usageRows(UA))[0];
    check(
      "usage row attributes task + served backend (managed/bound/cred)",
      bUsage?.provider === "char" &&
        bUsage?.model === "char-bound" &&
        bUsage?.task === TASK &&
        bUsage?.served_model === "real-char-bound" &&
        bUsage?.served_credential === "cred",
      JSON.stringify(bUsage),
    );

    // (b) Stale binding (model gone from the catalog) degrades to the pin.
    await wipe();
    await giveBalance(UA, 1_000_000);
    const stale = await run(UA, { settings: boundSettings }); // default resolver: no char-bound
    check("stale binding degrades to the pin (run succeeds)", stale.ok === true, JSON.stringify(stale));
    check("…and served the pinned model", (await runRows(UA))[0]?.model === PIN, String((await runRows(UA))[0]?.model));

    // (c) BYOK: zero wallet touch, prefixed run row, attributed usage row.
    await wipe();
    await secrets.writeSecret(UB, "api_key_openrouter", "sk-or-test-1234567890", "test");
    const byokBound: AppSettings = {
      ...byokSettings,
      taskBindings: { [TASK]: { source: "openrouter", model: "some/or-model" } },
    };
    const y1 = await run(UB, { settings: byokBound });
    check("BYOK run succeeds with ZERO balance", y1.ok === true, JSON.stringify(y1));
    check("BYOK run bills NOTHING (no ledger rows)", (await debitCount(UB)) === 0);
    const { rows: resRows } = await pgPool.query<{ n: string }>(
      `SELECT count(*) n FROM wallet_reserve WHERE user_id = $1`,
      [UB],
    );
    check("BYOK run holds NOTHING (no reserve rows)", Number(resRows[0]?.n ?? 1) === 0);
    const yRow = (await runRows(UB))[0];
    check(
      "BYOK run row is prefixed and costMicro NULL (never a $0 'managed' run)",
      yRow?.model === "byok:openrouter/some/or-model" && yRow?.cost_micro === null,
      JSON.stringify({ model: yRow?.model, cost: yRow?.cost_micro }),
    );
    await settleUsage();
    const yUsage = (await usageRows(UB))[0];
    check(
      "BYOK usage row: the user's provider, NO catalog credential",
      yUsage?.provider === "openrouter" &&
        yUsage?.model === "some/or-model" &&
        yUsage?.task === TASK &&
        yUsage?.served_credential === null,
      JSON.stringify(yUsage),
    );

    // (d) Entitlement inversion guard: a byok-tier user WITHOUT a binding still
    // gates exactly as before — only a RESOLVED byok execution skips the gate.
    const y2 = await run(UB, { settings: byokSettings });
    check(
      "byok user with NO binding is still tier_restricted",
      y2.ok === false && y2.code === "tier_restricted",
      JSON.stringify(y2),
    );

    // (e) Cross-user isolation (house rule 6): A's binding + stored key must
    // never color B's run.
    await wipe();
    await secrets.writeSecret(UA, "api_key_openrouter", "sk-or-A-key-1234567890", "test");
    await giveBalance(UB, 1_000_000);
    const bIso = await run(UB, { settings: managedSettings });
    check(
      "user B (no binding) runs the managed pin, untouched by A's binding/key",
      bIso.ok === true && (await runRows(UB))[0]?.model === PIN,
      JSON.stringify(bIso),
    );
    await settleUsage();
    check(
      "B's usage row is managed — A's BYOK key was never consulted",
      (await usageRows(UB))[0]?.provider === "char",
      JSON.stringify((await usageRows(UB))[0]),
    );

    await pgPool.query(`DELETE FROM user_secret WHERE user_id = ANY($1)`, [[UA, UB]]);
  }

  // Cleanup. Prompt rows stay in place (seeded/active) for the app + other suites.
  // The phase-local `wipe()` above is a fast money-table reset; the FINAL sweep is
  // the shared one (docs/operations/test-db-hygiene.md), because the hand-rolled
  // list misses side-effect rows — analytics_event was leaking here.
  platformMod.setPromptPlatform(new platformMod.FakePlatform());
  await wipe();
  await wipeTestFootprint(pgPool, { ids: [UA, UB], keepUsers: true });
  await pgPool.end();

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
