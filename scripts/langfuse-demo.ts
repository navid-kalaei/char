// One-shot DEV demo: run a REAL enhance_description task through the real executor into
// the LOCAL self-hosted Langfuse, then print the trace URL to click. It asserts nothing
// and — unlike test:langfuse:e2e — does NOT delete the trace, so you can eyeball a real
// trace in the console without clicking through the character editor.
//
// The provider HTTP response is faked (CHAR_FAKE_INFERENCE) so the full metered
// reserve/settle/debit + run-lifecycle + writeTrace path runs for ZERO real spend. Only
// the Langfuse trace is left behind; the throwaway Postgres rows (task-run, wallet) are
// cleaned up (deleting the run row does NOT touch the independent Langfuse copy).
//
//   Run: npm run langfuse:up && npm run langfuse:demo
//   Needs DATABASE_URL + LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY in .env.local.

import { readFileSync } from "fs";
import { ensureDatabaseUrl } from "./test-support.ts";
import { randomUUID } from "node:crypto";
import type { CharModel } from "../src/lib/billing/char-catalog.ts";
import { DEFAULT_SETTINGS, type AppSettings } from "../src/lib/settings/settings-schema.ts";

ensureDatabaseUrl();

// Load LANGFUSE_* from .env.local if absent (mirrors ensureDatabaseUrl / the e2e harness).
function ensureLangfuseEnv(): void {
  let text = "";
  try {
    text = readFileSync(".env.local", "utf8");
  } catch {
    return;
  }
  for (const key of ["LANGFUSE_HOST", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"]) {
    if (process.env[key]) continue;
    const m = text.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, "m"));
    if (m?.[1]) process.env[key] = m[1].trim().replace(/^["']|["']$/g, "");
  }
}
ensureLangfuseEnv();

// Route the REAL executor at the REAL sink — set BEFORE importing the platform module so
// the lazy selector resolves to LangfusePlatform on first use.
process.env.CHAR_PROMPT_PLATFORM = "langfuse";
process.env.CHAR_FAKE_INFERENCE =
  "prompt=1000;completion=300;cost=0.01;reply=A wandering bard whose ballads carry the grief of towns long burned.";
process.env.CHAR_PROMPT_RELOAD_TTL_MS = "0";
process.env.CHAR_LLM_TASK_RATE_PER_MIN = "1000";
process.env.CHAR_LLM_TASK_RATE_PER_DAY = "100000";

const TASK = "enhance_description";
const USER = `langfuse-demo-${Date.now()}`;

// A priced managed model (1 µUSD/token in+out), same shape as the task-exec/e2e harness.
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
// Derived from DEFAULT_SETTINGS so the fixture can never fall behind AppSettings.
const managedSettings: AppSettings = {
  ...DEFAULT_SETTINGS,
  connection: { ...DEFAULT_SETTINGS.connection, source: "char", model: "char-prime", maxTokens: 512 },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const host = (process.env.LANGFUSE_HOST ?? "").trim().replace(/\/+$/, "");
  const pk = (process.env.LANGFUSE_PUBLIC_KEY ?? "").trim();
  const sk = (process.env.LANGFUSE_SECRET_KEY ?? "").trim();
  if (!process.env.DATABASE_URL) {
    console.error("✗ DATABASE_URL not set — add it to .env.local (is Postgres up?)");
    process.exit(1);
  }
  if (!host || !pk || !sk) {
    console.error("✗ LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY not set — fill them in .env.local and run `npm run langfuse:up`");
    process.exit(1);
  }
  const authHeader = `Basic ${Buffer.from(`${pk}:${sk}`).toString("base64")}`;

  const store = await import("../src/lib/prompts/prompt-store.ts");
  const exec = await import("../src/lib/prompts/task-executor.ts");
  const wallet = await import("../src/lib/billing/wallet.ts");
  const platformMod = await import("../src/lib/prompts/platform.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  try {
    if (!(platformMod.getPromptPlatform() instanceof platformMod.LangfusePlatform))
      throw new Error("selector did not resolve to LangfusePlatform — is CHAR_PROMPT_PLATFORM being overridden?");

    // Seed the active prompt + fund the throwaway wallet, then run a GENUINE task.
    await store.seedPromptsIfAbsent();
    await wallet.credit({ userId: USER, amountMicro: 1_000_000, source: "admin", refId: `demo-${USER}` });

    const groupId = globalThis.crypto.randomUUID();
    const result = await exec.runTask({
      userId: USER,
      task: TASK,
      variables: { name: "Nyx", description: "a wandering bard" },
      groupId,
      attempt: 1,
      resolveModel: async (id: string) => (id === "char-prime" ? fakeModel(id) : null),
      settings: managedSettings,
    });
    if (!result.ok) throw new Error(`task run failed: ${JSON.stringify(result)}`);

    const { rows } = await pgPool.query<{ id: string; model: string; cost_micro: string }>(
      `SELECT id, model, cost_micro FROM llm_task_run WHERE user_id = $1`,
      [USER],
    );
    const row = rows[0];
    if (!row) throw new Error("no llm_task_run row was written");

    // writeTrace is fire-and-forget + Langfuse ingests via an async worker, so poll the
    // trace endpoint until it lands (a few seconds normally).
    process.stdout.write("  waiting for Langfuse to ingest the trace");
    let ingested = false;
    for (let i = 0; i < 20; i++) {
      const res = await fetch(`${host}/api/public/traces/${encodeURIComponent(row.id)}`, {
        headers: { Authorization: authHeader },
      });
      if (res.ok) {
        const body = (await res.json()) as { id?: string };
        if (body?.id === row.id) {
          ingested = true;
          break;
        }
      }
      process.stdout.write(".");
      await sleep(1500);
    }
    console.log(ingested ? " ingested." : " still queued (the URL works once the worker catches up).");

    // Resolve the project id (the key is scoped to one project) for a deep link.
    let projectId = "";
    const pres = await fetch(`${host}/api/public/projects`, { headers: { Authorization: authHeader } });
    if (pres.ok) {
      const pbody = (await pres.json()) as { data?: Array<{ id: string }> };
      projectId = pbody.data?.[0]?.id ?? "";
    }
    const url = projectId
      ? `${host}/project/${projectId}/traces/${row.id}`
      : `${host}  (open Tracing → filter User = ${USER})`;

    console.log("\n  ✓ real task run mirrored to Langfuse (fake inference — zero real spend)");
    console.log(`     task:   ${TASK}`);
    console.log(`     user:   ${USER}`);
    console.log(`     run id: ${row.id}`);
    console.log(`     model:  ${row.model}`);
    console.log(`     cost:   $${(Number(row.cost_micro) / 1_000_000).toFixed(6)}`);
    console.log(`\n  →  ${url}\n`);
  } finally {
    // Clean the throwaway Postgres rows (leaves the Langfuse trace for viewing —
    // deleting the run row does NOT reach the independent Langfuse copy).
    await pgPool.query(`DELETE FROM llm_task_run WHERE user_id = $1`, [USER]);
    await pgPool.query(`DELETE FROM wallet_ledger WHERE user_id = $1`, [USER]);
    await pgPool.query(`DELETE FROM wallet_reserve WHERE user_id = $1`, [USER]);
    await pgPool.query(`DELETE FROM wallet WHERE user_id = $1`, [USER]);
    await pgPool.query(`DELETE FROM chat_rate_hit WHERE user_id = $1`, [USER]);
    platformMod.setPromptPlatform(new platformMod.FakePlatform());
    await pgPool.end();
  }
}

main().catch((e) => {
  console.error("demo failed:", e);
  process.exit(1);
});
