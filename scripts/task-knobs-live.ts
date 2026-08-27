// LIVE proof of the four runTask call knobs (audit F2/F3/F4/F5). REAL managed
// inference, real billing — a few cents a run. It exists because none of this is
// observable hermetically: the fake-inference seam returns before a request body is
// ever built, so every assertion below needs a real provider on the other end.
//
// Taps global fetch to record the OUTBOUND request, then runs three real tasks:
//   1. a wand task (enhance_description → char-prime) from a deliberately HOT chat
//      connection → the wire carries the TASK's 0.8 and topP 1, never the chat's
//      1.7/0.5 (F2), at the reasoning-stretched cap (F4).
//   2. a creator section reroll (creator_build_voice → char-concept) → reasoning
//      disabled on the wire (F3), flat cap, and a de-fenced JSON output (F5).
//   3. studio_turn → char-prime/aion, the endpoint that REFUSES the knob: one
//      retry with reasoning back on and the stretched cap, and the run still
//      succeeds. This branch has no other test — and it silently did not fire the
//      first time it shipped (the parse that turns a 400 into a throw sat outside
//      the retry), which is why it is a permanent probe and not a scratch script.
//
//   Run: npm run test:task-knobs-live   (needs the catalog + real credentials)

import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { DEFAULT_SETTINGS, type AppSettings } from "../src/lib/settings/settings-schema.ts";
for (const key of ["CHAR_SECRETS_KEY", "BETTER_AUTH_SECRET"]) {
  if (!process.env[key]) {
    const m = readFileSync(".env.local", "utf8").match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, "m"));
    const v = m?.[1]?.trim();
    if (v) process.env[key] = v;
  }
}
process.env.CHAR_PROMPT_RELOAD_TTL_MS = "0";
process.env.CHAR_LLM_TASK_RATE_PER_MIN = "1000";

const USER = `knobs-probe-${Date.now()}`;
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

interface SentBody {
  model?: string;
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  reasoning?: { enabled?: boolean; effort?: string };
}
const sent: SentBody[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (init?.body && typeof init.body === "string" && url.includes("/chat/completions")) {
    try {
      sent.push(JSON.parse(init.body) as SentBody);
    } catch {
      /* not our body */
    }
  }
  return realFetch(input, init);
};

async function main(): Promise<void> {
  const { isFakeInferenceEnabled } = await import("../src/lib/billing/fake-inference.ts");
  if (isFakeInferenceEnabled()) throw new Error("needs REAL inference (CHAR_FAKE_INFERENCE is set)");
  const { loadCharConfig, resolveCatalogModel } = await import("../src/lib/billing/char-catalog.ts");
  if (!(await loadCharConfig())) throw new Error("catalog not configured");
  const store = await import("../src/lib/prompts/prompt-store.ts");
  const exec = await import("../src/lib/prompts/task-executor.ts");
  const { TASK_DEFS, TASK_SEEDS, LLM_TASKS } = await import("../src/lib/prompts/tasks.ts");
  const wallet = await import("../src/lib/billing/wallet.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  await store.seedPromptsIfAbsent();
  for (const t of LLM_TASKS) {
    const seed = TASK_SEEDS[t];
    await pgPool.query(
      `UPDATE llm_prompt SET template = $2, model = $3, fallback_models = $4::jsonb WHERE task = $1 AND active`,
      [t, seed.template, seed.model, JSON.stringify(seed.fallbackModels)],
    );
  }
  store.reloadPrompts();
  await wallet.credit({ userId: USER, amountMicro: 2_000_000, source: "admin", refId: `seed-${USER}` });

  // A deliberately HOT chat connection: this is what used to leak into task calls.
  const hot: AppSettings = {
    ...DEFAULT_SETTINGS,
    connection: {
      ...DEFAULT_SETTINGS.connection,
      source: "char",
      model: "char-prime",
      temperature: 1.7,
      topP: 0.5,
      maxTokens: 512,
    },
  };

  // ── 1. wand task on char-prime (reasoning mandatory) ──────────────────────
  console.log("\n1. wand task (enhance_description → char-prime)");
  sent.length = 0;
  const r1 = await exec.runTask({
    userId: USER,
    task: "enhance_description",
    variables: { name: "Seraphina", description: "A guardian spirit of the Whispering Woods." },
    groupId: randomUUID(),
    attempt: 1,
    settings: hot,
  });
  check("run succeeds", r1.ok === true, JSON.stringify(r1).slice(0, 200));
  const b1 = sent[0];
  console.log(`   wire: ${JSON.stringify({ ...b1, messages: undefined })}`);
  check("temperature is the TASK's 0.8, not the chat's 1.7", b1?.temperature === 0.8, String(b1?.temperature));
  check("top_p is neutral 1, not the chat's 0.5", b1?.top_p === 1, String(b1?.top_p));
  const prime = await resolveCatalogModel("char-prime");
  const stretched = Math.ceil(TASK_DEFS.enhance_description.outputTokenCap * (prime?.reasoningReserveMultiplier ?? 1));
  check(
    `max_tokens is the reasoning-stretched cap (${stretched})`,
    b1?.max_tokens === stretched,
    `${b1?.max_tokens} (flat cap ${TASK_DEFS.enhance_description.outputTokenCap})`,
  );
  check("no reasoning knob sent (prose keeps its thinking)", b1?.reasoning === undefined);
  check("exactly ONE provider call", sent.length === 1, String(sent.length));

  // ── 2. creator section reroll on char-concept (knob honoured) ─────────────
  console.log("\n2. creator reroll (creator_build_voice → char-concept)");
  sent.length = 0;
  const r2 = await exec.runTask({
    userId: USER,
    task: "creator_build_voice",
    variables: {
      idea: "A guardian spirit who trades riddles for safe passage.",
      concept: "Seraphina — the woods' last warden — riddling, protective, ancient",
      identity: "Seraphina · ageless · she/her — guardian of the Whispering Woods",
      description: "Tall, silver-haired, bark-patterned forearms; weaker away from her grove.",
      personality: "warm, protective, quietly playful, speaks in riddles",
      story: "{{user}} is lost in the woods at dusk when a lantern flickers between the trees.",
    },
    groupId: randomUUID(),
    attempt: 1,
    settings: hot,
  });
  check("run succeeds", r2.ok === true, JSON.stringify(r2).slice(0, 300));
  const b2 = sent[0];
  console.log(`   wire: ${JSON.stringify({ ...b2, messages: undefined })}`);
  check("temperature is the TASK's 0.8", b2?.temperature === 0.8, String(b2?.temperature));
  check("reasoning DISABLED on the wire", b2?.reasoning?.enabled === false, JSON.stringify(b2?.reasoning));
  check(
    `max_tokens is the FLAT cap (${TASK_DEFS.creator_build_voice.outputTokenCap}) — no thinking to reserve for`,
    b2?.max_tokens === TASK_DEFS.creator_build_voice.outputTokenCap,
    String(b2?.max_tokens),
  );
  check("one provider call (the knob was accepted — no retry)", sent.length === 1, String(sent.length));
  if (r2.ok) {
    check("output carries NO markdown fence", !r2.output.trimStart().startsWith("```"), r2.output.slice(0, 40));
    let parsed = false;
    try {
      JSON.parse(r2.output);
      parsed = true;
    } catch {
      /* reported below */
    }
    check("output parses as JSON (the F5 failure class)", parsed, r2.output.slice(0, 120));
    console.log(`   ↳ ${r2.output.replace(/\s+/g, " ").slice(0, 160)}…`);
  }

  // ── 3. the knob-REJECTION retry on aion (F3's load-bearing branch) ────────
  console.log("\n3. rejected reasoning knob (studio_turn → char-prime/aion)");
  sent.length = 0;
  const r3 = await exec.runTask({
    userId: USER,
    task: "studio_turn",
    variables: {
      message: "Show her at dusk by the lantern.",
      history: "",
      character_sheet: "Seraphina — a silver-haired guardian spirit of the Whispering Woods.",
      strikes: "0",
      styles: "photoreal — prose",
      reference: "(none)",
    },
    groupId: randomUUID(),
    attempt: 1,
    settings: hot,
  });
  check("run succeeds", r3.ok === true, JSON.stringify(r3).slice(0, 300));
  console.log(`   calls: ${sent.map((b) => JSON.stringify({ r: b.reasoning ?? null, max: b.max_tokens })).join(" → ")}`);
  check("first attempt asked for reasoning OFF", sent[0]?.reasoning?.enabled === false, JSON.stringify(sent[0]?.reasoning));
  if (sent.length > 1) {
    check("aion refused it → ONE retry with reasoning back on", sent.length === 2, String(sent.length));
    const concept = await resolveCatalogModel("char-prime");
    check(
      "…and the retry carries the stretched cap",
      sent[1]?.max_tokens === Math.ceil(TASK_DEFS.studio_turn.outputTokenCap * (concept?.reasoningReserveMultiplier ?? 1)),
      String(sent[1]?.max_tokens),
    );
  } else {
    console.log("   (aion ACCEPTED the knob — no retry to observe on this backend)");
  }

  const { rows: held } = await pgPool.query<{ n: string }>(
    `SELECT count(*) n FROM wallet_reserve WHERE user_id = $1 AND status = 'held'`,
    [USER],
  );
  check("no reserve left held", held[0]?.n === "0", held[0]?.n);
  const { rows: spend } = await pgPool.query<{ s: string | null }>(
    `SELECT sum(abs(amount_micro)) s FROM wallet_ledger WHERE user_id = $1 AND kind = 'debit'`,
    [USER],
  );
  console.log(`\n   real spend: ${spend[0]?.s ?? 0} µUSD`);

  // The ONE sweep (docs/operations/test-db-hygiene.md) — a hand-rolled DELETE list
  // is how usage_event/analytics_event rows leak past test:db-residue.
  await wipeTestFootprint(pgPool, { ids: [USER], keepUsers: true });
  await pgPool.end();
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
