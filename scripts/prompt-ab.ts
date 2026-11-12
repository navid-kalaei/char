// Paired-sample prompt/host probe — the detector behind the 2026-09-05 fixes.
//
//   npm run prompt:ab -- --host baseten/fp4 --n 16
//   npm run prompt:ab -- --host baseten/fp4 --n 16 --variant ends-on-system
//   npm run prompt:ab -- --host parasail/fp8 --stops off --bound 300
//   npm run prompt:ab -- --prompt ./prompt.json --host sail-research/fp4
//   npm run prompt:ab -- --n 16                   # route as the app will (the backend's
//                                                 # effective routing: policy + declared + ceiling),
//                                                 # and report which host served each sample
//   npm run prompt:ab -- --n 16 --zdr             # …as a PRIVATE chat turn routes: the same
//                                                 # routing plus `zdr: true` (combines with --host)
//
// Sends the REAL composed prompt of a real chat turn (pulled from the newest
// Langfuse `chat_reply` trace unless --prompt gives a JSON messages file)
// through OUR provider path (`streamNativeGenerate` → `parseSseStream`), forced
// to one host, N times, and reports what the guards cannot see: empty
// completions, the `finish_reason` histogram, TTFT / total medians, reasoning
// tokens, and instruction boilerplate leaking into the reply.
//
// Why it exists: every failure it was built to find — a prompt ending on a
// `system` turn emptying ⅓ of turns, a host that regurgitates rules when it
// skips reasoning, a reasoning bound that leaves no room for the reply — passed
// typecheck, lint, 900+ tests and check:catalog. Sixteen paired samples showed
// each within minutes. Run it before merging anything that changes what is
// sent to the model: a block appended after the user's turn, a routing pin, a
// token heuristic, a template edit.
//
// --variant reshapes the prompt so A/B contrasts are one flag:
//   as-is            the prompt exactly as composed (default)
//   ends-on-system   move trailing system blocks AFTER the last user turn (the
//                    pre-2026-09-05 shape; expect ≈⅓ empties on DeepSeek V4 Pro)
//   ends-on-user     move them BEFORE the last user turn (the shipped shape)
//
// Costs real money on the managed key (≈ $0.004 per sample on the default
// model). Reads DATABASE_URL / CHAR_SECRETS_KEY / LANGFUSE_* from .env.local.

import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { ensureDatabaseUrl, loadEnvFile } from "./test-support.ts";

ensureDatabaseUrl();
loadEnvFile(".env.local");

const { values: args } = parseArgs({
  options: {
    /** Force ONE host (an OpenRouter tag, e.g. baseten/fp4; no fallbacks) —
     *  the per-host measurement of provider-selection.md §7. Without it the
     *  run routes as the app will: the backend's effective routing. */
    host: { type: "string" },
    n: { type: "string", default: "16" },
    stops: { type: "string", default: "on" },
    bound: { type: "string" },
    prompt: { type: "string" },
    variant: { type: "string", default: "as-is" },
    char: { type: "string", default: "" },
    user: { type: "string", default: "User" },
    model: { type: "string", default: "char-deep-0813" },
    "max-tokens": { type: "string", default: "900" },
    /** `off` sends reasoning:{enabled:false} — the ONLY lever that actually
     *  changes DeepSeek V4 Pro's thinking through OpenRouter (2026-09-05:
     *  reasoning.max_tokens 100 → 220–625 tokens; effort low/high → no change). */
    reasoning: { type: "string", default: "on" },
    /** Write every sample's full reply text to this JSON file — the input for
     *  the runbook's blind pairwise quality judge (§5). */
    dump: { type: "string" },
    /** Ablation: drop every SYSTEM message whose content matches this regex
     *  (e.g. "^\\[Scene state\\]" or "^\\[Continuity\\]") before sending — the
     *  with/without contrast for one composer block. */
    "drop-system": { type: "string" },
    /** Route as a PRIVATE chat turn does: `zdr: true` plus `only` narrowed to
     *  the backend's strict zero-retention hosts (the same roster + funnel the
     *  app uses), on top of the policy or --host. */
    zdr: { type: "boolean", default: false },
  },
});

type Msg = { role: "system" | "user" | "assistant"; content: string };
// Narrowed at the declaration: control-flow narrowing from an `if … exit`
// does not reach `main()`'s closure below.
const HOST: string = args.host ?? "(policy)";
const N = Number(args.n);
const MAX_TOKENS = Number(args["max-tokens"]);
const BOUND = args.bound !== undefined ? Number(args.bound) : undefined;
const VARIANT = args.variant;
if (!["as-is", "ends-on-system", "ends-on-user"].includes(VARIANT)) {
  console.error(`unknown --variant ${VARIANT}`);
  process.exit(2);
}

// Instruction boilerplate in the REPLY = broken output. In-character prose never
// opens like this; hosts that skip the model's thinking phase do.
const LEAK =
  /\b(Do not|Never|Always|Only the characters|Use \*asterisks|stay within the voice|reference the (Prompt|system)|User['’]s (actions|speech)|point of view|narrative style|in-world|as an AI)\b/;

async function loadPrompt(): Promise<{ messages: Msg[]; from: string }> {
  if (args.prompt) {
    const raw = JSON.parse(readFileSync(args.prompt, "utf8")) as unknown;
    if (!Array.isArray(raw)) throw new Error("--prompt file must be a JSON array of {role, content}");
    return { messages: raw as Msg[], from: args.prompt };
  }
  const host = process.env.LANGFUSE_HOST ?? "http://localhost:3100";
  const pk = process.env.LANGFUSE_PUBLIC_KEY ?? "";
  const sk = process.env.LANGFUSE_SECRET_KEY ?? "";
  if (!pk || !sk) throw new Error("LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY missing — pass --prompt <file> instead");
  const r = await fetch(`${host}/api/public/observations?type=GENERATION&name=chat_reply&limit=5`, {
    headers: { Authorization: "Basic " + Buffer.from(`${pk}:${sk}`).toString("base64") },
  });
  if (!r.ok) throw new Error(`langfuse ${r.status}`);
  const data = ((await r.json()) as { data: { startTime: string; input: unknown; level: string }[] }).data;
  // Newest trace that carried a real prompt (an empty-stream ERROR trace does too).
  // A private chat's trace is redacted at the source (platform.ts) — never a sample.
  const { PRIVATE_REDACTED } = await import("@/lib/chat/private-chat");
  const obs = data
    .sort((a, b) => (a.startTime < b.startTime ? 1 : -1))
    .find((o) => o.input && o.input !== PRIVATE_REDACTED);
  if (!obs) throw new Error("no chat_reply trace with an input found");
  const messages = (typeof obs.input === "string" ? JSON.parse(obs.input) : obs.input) as Msg[];
  return { messages, from: `langfuse chat_reply @ ${obs.startTime}` };
}

/** Reshape the tail: every system message after the last user turn moves to
 *  just before it (ends-on-user), or every system message that sits just
 *  before the last user turn moves after it (ends-on-system). */
function reshape(messages: Msg[], variant: string): Msg[] {
  if (variant === "as-is") return messages;
  const lastUser = messages.map((m, i) => [m, i] as const).filter(([m]) => m.role === "user").at(-1)?.[1];
  if (lastUser === undefined) return messages;
  const user = messages[lastUser];
  if (!user) return messages;
  if (variant === "ends-on-user") {
    const trailing = messages.slice(lastUser + 1).filter((m) => m.role === "system");
    const rest = messages.slice(lastUser + 1).filter((m) => m.role !== "system");
    return [...messages.slice(0, lastUser), ...trailing, user, ...rest];
  }
  // ends-on-system: peel the system run immediately before the last user turn
  let i = lastUser;
  while (i > 2 && messages[i - 1]?.role === "system") i -= 1;
  const preceding = messages.slice(i, lastUser);
  return [...messages.slice(0, i), user, ...preceding, ...messages.slice(lastUser + 1)];
}

async function main(): Promise<void> {
  const { messages: composed, from } = await loadPrompt();
  const dropRe = args["drop-system"] ? new RegExp(args["drop-system"]) : null;
  const kept = dropRe ? composed.filter((m) => !(m.role === "system" && dropRe.test(m.content))) : composed;
  if (dropRe) console.log(`drop-system /${args["drop-system"]}/ removed ${composed.length - kept.length} system message(s)`);
  const messages = reshape(kept, VARIANT);
  const tailRoles = messages.slice(-3).map((m) => m.role);

  const { loadCharConfig, getCredentialFrom } = await import("@/lib/billing/char-catalog");
  const { streamNativeGenerate } = await import("@/lib/inference/provider");
  const { parseSseStream } = await import("@/lib/inference/sse");
  const { buildStopStrings } = await import("@/lib/inference/response-cleaner");
  const { pgPool } = await import("@/lib/auth/db");

  const config = await loadCharConfig();
  if (!config) throw new Error("catalog not loaded");
  const model = config.catalog.find((m) => m.id === args.model);
  if (!model) throw new Error(`model ${args.model} not in catalog`);
  const backend = model.backends[0];
  if (!backend) throw new Error("model has no backend");
  const cred = getCredentialFrom(config, backend.credential);
  const routing = args.host ? { order: [args.host], allowFallbacks: false } : backend.routing;
  // --zdr: the strict-ZDR slugs a private turn would be narrowed to, judged
  // under the routing this run sends.
  let zdrOnly: string[] | undefined;
  if (args.zdr) {
    const { loadZdrIndex, strictZdrHosts } = await import("@/lib/inference/private-inference");
    const zdr = await loadZdrIndex();
    if (!zdr) throw new Error("--zdr: the OpenRouter ZDR roster could not be loaded");
    zdrOnly = strictZdrHosts(zdr, { model: backend.model, routing }, model).map((h) => h.slug);
    if (zdrOnly.length === 0) throw new Error(`--zdr: no strict zero-retention host for ${backend.model} under this routing — a private turn would be refused`);
  }

  // Same stop list the chat route builds. The character name matters only for
  // names-as-stop-strings; pass --char to match the prompt's character.
  const stop =
    args.stops === "off"
      ? []
      : buildStopStrings({ charName: args.char ?? "", userName: args.user ?? "User", namesAsStopStrings: true, customStopStrings: [] });

  console.log(`prompt: ${from} (${messages.length} messages, variant=${VARIANT}, tail=${tailRoles.join(",")})`);
  console.log(`host=${HOST}${zdrOnly ? ` zdr=true only=[${zdrOnly.join(",")}]` : ""} n=${N} stops=${args.stops}${stop.length ? ` ${JSON.stringify(stop)}` : ""} max_tokens=${MAX_TOKENS} bound=${BOUND ?? "none"} model=${backend.model}\n`);

  const rows: { ms: number; ttft: number | null; len: number; finish: string | null; reason: number; host: string | null; leak: boolean; head: string }[] = [];
  const texts: string[] = [];
  for (let i = 0; i < N; i++) {
    const t0 = Date.now();
    const payload = { messages, stream: true, stop, max_tokens: MAX_TOKENS, temperature: 1, top_p: 1 } as Parameters<typeof streamNativeGenerate>[1];
    const conn = { source: "openrouter", model: backend.model, maxTokens: MAX_TOKENS, temperature: 1, topP: 1 } as never;
    const resp = await streamNativeGenerate(conn, payload, cred.apiKey, undefined, {
      managed: true,
      // Default: what a real turn sends (policy + declared + ceiling; the
      // catalog loader derived it). --host: one host, no fallbacks.
      routing,
      reasoningMaxTokens: BOUND,
      disableReasoning: args.reasoning === "off",
      zdrOnly,
    });
    if (!resp.ok || !resp.body) {
      console.log(`#${String(i).padStart(2)} HTTP ${resp.status}`);
      continue;
    }
    let text = "";
    let ttft: number | null = null;
    let finish: string | null = null;
    let reason = 0;
    let host: string | null = null;
    for await (const ev of parseSseStream(resp.body.getReader())) {
      if (ev.type === "text") {
        if (ttft === null) ttft = Date.now() - t0;
        text += ev.text;
      } else if (ev.type === "finish") finish = ev.rawReason;
      else if (ev.type === "usage") {
        reason = ev.reasoningTokens ?? 0;
        host = ev.servedHost;
      }
    }
    texts.push(text);
    const head = text.trim().slice(0, 300);
    const row = { ms: Date.now() - t0, ttft, len: text.length, finish, reason, host, leak: LEAK.test(head), head: head.slice(0, 80).replace(/\n/g, "⏎") };
    rows.push(row);
    console.log(
      `#${String(i).padStart(2)} ${String(row.ms).padStart(5)}ms ttft=${String(row.ttft ?? "-").padStart(5)} len=${String(row.len).padStart(5)} finish=${(row.finish ?? "-").padEnd(6)} reason=${String(row.reason).padStart(4)} host=${(row.host ?? "?").padEnd(14)} ${row.len === 0 ? "EMPTY " : row.leak ? "LEAK  " : "ok    "} ${row.head}`,
    );
  }

  const med = (xs: number[]): number => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] ?? 0;
  };
  const finishes: Record<string, number> = {};
  for (const r of rows) finishes[r.finish ?? "none"] = (finishes[r.finish ?? "none"] ?? 0) + 1;
  const empties = rows.filter((r) => r.len === 0).length;
  const leaks = rows.filter((r) => r.len > 0 && r.leak).length;
  console.log(`\n== ${HOST} · ${VARIANT} · stops=${args.stops} · bound=${BOUND ?? "none"} · reasoning=${args.reasoning} ==`);
  const hosts: Record<string, number> = {};
  for (const r of rows) hosts[r.host ?? "?"] = (hosts[r.host ?? "?"] ?? 0) + 1;
  console.log(`samples=${rows.length} EMPTY=${empties}/${rows.length} LEAK=${leaks}/${rows.length} finish=${JSON.stringify(finishes)} served=${JSON.stringify(hosts)}`);
  console.log(`ttft_med=${med(rows.map((r) => r.ttft ?? 0))}ms total_med=${med(rows.map((r) => r.ms))}ms reasoning_med=${med(rows.map((r) => r.reason))} len_med=${med(rows.map((r) => r.len))}`);
  if (args.dump) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(args.dump, JSON.stringify({ host: HOST, variant: VARIANT, stops: args.stops, bound: BOUND ?? null, reasoning: args.reasoning, texts }, null, 2));
    console.log(`dumped ${texts.length} replies → ${args.dump}`);
  }
  await pgPool.end();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
