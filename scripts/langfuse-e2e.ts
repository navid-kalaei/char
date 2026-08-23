// Iteration-6 Phase-1 LangfusePlatform END-TO-END test on REAL data.
//
// Unlike test:langfuse (which calls the adapter with a hand-built TaskRunTrace), this
// drives a GENUINE task run through the real executor into the real Langfuse:
//   CHAR_PROMPT_PLATFORM=langfuse → the env selector picks the real LangfusePlatform
//   (NO setPromptPlatform override), and CHAR_FAKE_INFERENCE fakes ONLY the provider
//   HTTP response so the real reserve/settle/debit + run-lifecycle path executes with
//   ZERO spend. The run row Postgres writes is then asserted to appear in Langfuse with
//   its REAL fields — rendered+fenced prompt, served model, cost, latency.
//
// Skips cleanly unless BOTH a DB and a local Langfuse are present (like the DB-backed
// and Langfuse-backed suites), so CI without either still passes.
//
//   Run: npm run langfuse:up && CHAR_PROMPT_PLATFORM=langfuse npm run test:langfuse:e2e
//   (needs DATABASE_URL + LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY in .env.local)

import { readFileSync } from "fs";
import { ensureDatabaseUrl } from "./test-support.ts";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { CharModel } from "../src/lib/billing/char-catalog.ts";
import { DEFAULT_SETTINGS, type AppSettings } from "../src/lib/settings/settings-schema.ts";

ensureDatabaseUrl();

// Load LANGFUSE_* from .env.local if absent (mirrors ensureDatabaseUrl).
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

// The whole point: route the REAL executor at the REAL sink. Set BEFORE importing the
// platform module so the lazy selector resolves to LangfusePlatform on first use.
process.env.CHAR_PROMPT_PLATFORM = "langfuse";
// Real metered lifecycle, zero spend + known reply; deterministic prompt reads.
process.env.CHAR_FAKE_INFERENCE = "prompt=1000;completion=300;cost=0.01;reply=Enhanced description.";
process.env.CHAR_PROMPT_RELOAD_TTL_MS = "0";
process.env.CHAR_LLM_TASK_RATE_PER_MIN = "1000";
process.env.CHAR_LLM_TASK_RATE_PER_DAY = "100000";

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
const USER = `langfuse-e2e-user-${Date.now()}`;

// A priced managed model (1 µUSD/token in+out), same shape as the task-exec harness.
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

async function main() {
  const host = (process.env.LANGFUSE_HOST ?? "").trim().replace(/\/+$/, "");
  const pk = (process.env.LANGFUSE_PUBLIC_KEY ?? "").trim();
  const sk = (process.env.LANGFUSE_SECRET_KEY ?? "").trim();
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  if (!host || !pk || !sk) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m LANGFUSE_HOST/PUBLIC_KEY/SECRET_KEY not set (no local Langfuse)");
    return;
  }
  const authHeader = `Basic ${Buffer.from(`${pk}:${sk}`).toString("base64")}`;

  const store = await import("../src/lib/prompts/prompt-store.ts");
  const exec = await import("../src/lib/prompts/task-executor.ts");
  const wallet = await import("../src/lib/billing/wallet.ts");
  const platformMod = await import("../src/lib/prompts/platform.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  async function cleanup(): Promise<void> {
    await pgPool.query(`DELETE FROM llm_task_run WHERE user_id = $1`, [USER]);
    await pgPool.query(`DELETE FROM wallet_ledger WHERE user_id = $1`, [USER]);
    await pgPool.query(`DELETE FROM wallet_reserve WHERE user_id = $1`, [USER]);
    await pgPool.query(`DELETE FROM wallet WHERE user_id = $1`, [USER]);
    await pgPool.query(`DELETE FROM chat_rate_hit WHERE user_id = $1`, [USER]);
  }

  try {
    // The selector must have picked the REAL sink from the env flag — this is the
    // behaviour under test. (Calling it here also locks in the memoized instance.)
    console.log("\n  selector routes the real executor at the real sink:");
    check(
      "getPromptPlatform() is LangfusePlatform (CHAR_PROMPT_PLATFORM=langfuse)",
      platformMod.getPromptPlatform() instanceof platformMod.LangfusePlatform,
    );

    // Seed the active prompt + fund the wallet, then run a GENUINE task. No platform
    // override — writeTrace fires through the env-selected LangfusePlatform.
    await store.seedPromptsIfAbsent();
    await wallet.credit({ userId: USER, amountMicro: 1_000_000, source: "admin", refId: `seed-${USER}` });

    console.log("\n  real run through the executor:");
    const groupId = randomUUID();
    const result = await exec.runTask({
      userId: USER,
      task: TASK,
      variables: { name: "Nyx", description: "a wandering bard" },
      groupId,
      attempt: 1,
      sessionId: "studio:e2e-session",
      resolveModel: async (id: string) => (id === "char-prime" ? fakeModel(id) : null),
      settings: managedSettings,
    });
    check("run succeeds (real reserve/settle/debit, fake provider)", result.ok === true, JSON.stringify(result));

    const { rows } = await pgPool.query<{ id: string; model: string; cost_micro: string; input: string }>(
      `SELECT id, model, cost_micro, input FROM llm_task_run WHERE user_id = $1`,
      [USER],
    );
    const row = rows[0];
    check("authoritative llm_task_run row written", !!row && Number(row.cost_micro) > 0, JSON.stringify(row));
    if (!row) throw new Error("no run row — cannot assert the mirror");

    // writeTrace is fire-and-forget (void) + Langfuse ingests via an async worker, so
    // poll the trace-detail endpoint until the REAL run appears.
    console.log("\n  real trace lands in Langfuse with the real fields:");
    // The Langfuse REST response is an external boundary — parse it, don't cast it
    // (CLAUDE.md rule 4). A field the API renames then fails HERE, loudly, instead
    // of quietly reading `undefined` and passing a `!== expected` assertion.
    const TraceSchema = z.object({
      id: z.string(),
      userId: z.string().nullish(),
      sessionId: z.string().nullish(),
      input: z.unknown(),
      output: z.unknown(),
      metadata: z
        .object({
          model: z.string().nullish(),
          promptId: z.string().nullish(),
          promptVersion: z.number().nullish(),
          variant: z.string().nullish(),
        })
        .nullish(),
      totalCost: z.number().nullish(),
      latency: z.number().nullish(),
      observations: z.array(z.unknown()),
    });
    let trace: z.infer<typeof TraceSchema> | null = null;
    for (let i = 0; i < 15; i++) {
      const res = await fetch(`${host}/api/public/traces/${encodeURIComponent(row.id)}`, {
        headers: { Authorization: authHeader },
      });
      if (res.ok) {
        const parsed = TraceSchema.safeParse(await res.json());
        if (parsed.success && parsed.data.id === row.id && parsed.data.observations.length > 0) {
          trace = parsed.data;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    check("trace exists in Langfuse with id = the run id", !!trace && trace.id === row.id);
    if (trace) {
      check("trace.userId = the run's userId (per-user isolation tag)", trace.userId === USER, String(trace.userId));
      check(
        "trace.input is the REAL rendered+fenced prompt (not a synthetic payload)",
        typeof trace.input === "string" && trace.input.includes("<var_description"),
        String(trace.input).slice(0, 80),
      );
      check("trace.output = the (fake) generated reply", trace.output === "Enhanced description.", String(trace.output));
      check("trace.metadata.model = the served model", trace.metadata?.model === row.model, JSON.stringify(trace.metadata));
      check("trace.metadata.promptId is set", typeof trace.metadata?.promptId === "string" && trace.metadata.promptId.length > 0);
      check("trace.sessionId = the caller's flow id", trace.sessionId === "studio:e2e-session", String(trace.sessionId));
      check(
        "trace.metadata carries promptVersion + variant",
        typeof trace.metadata?.promptVersion === "number" && trace.metadata?.variant === "default",
        JSON.stringify(trace.metadata),
      );
      check("cost flowed through to the trace (totalCost > 0)", Number(trace.totalCost) > 0, String(trace.totalCost));
      check("duration flowed through to the trace (latency > 0)", Number(trace.latency) > 0, String(trace.latency));
    }

    // Exercise the REAL delete path on the REAL trace as cleanup (best-effort/queued).
    console.log("\n  cleanup (real deleteTraces on real data):");
    let delThrew = false;
    try {
      await platformMod.getPromptPlatform().deleteTraces(USER);
    } catch {
      delThrew = true;
    }
    check("deleteTraces(userId) queues erase without throwing", !delThrew);
  } finally {
    await cleanup();
    // Restore the fake double for any downstream suite in the same runner, and drop
    // the memoized langfuse instance.
    platformMod.setPromptPlatform(new platformMod.FakePlatform());
    await pgPool.end();
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
