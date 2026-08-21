// P0 end-to-end: model-capability-aware budget across an IN-CHAT model switch.
// REAL inference on OPENROUTER_MANAGED_KEY (a few cents). Boots an isolated next
// dev (own port + .next-e2e dist, rate-limit off), plants a codeword, fills
// history, then switches the connection model 200k → 8k → 200k and asserts:
//   - the assembled prompt never overflows C at any model (dry-run budget)
//   - history TIGHTENS on the 8k model and RELAXES back on 200k
//   - the planted codeword is still recalled on the small model (summary/recall)
//
//   npm run test:context-budget:e2e

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

const PORT = Number(process.env.E2E_PORT ?? 3197);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `qa-budget-${RUN}@local.dev`;
const PASSWORD = "password12345";
const BIG = "openai/gpt-4o-mini"; // C = 128k
const SMALL = "openai/gpt-4";      // C = 8192
const CODEWORD = "Phoenix";

let pass = 0, fail = 0;
const check = (n, c, d = "") => { c ? (pass++, console.log(`  \x1b[32m✓\x1b[0m ${n}`)) : (fail++, console.log(`  \x1b[31m✗ ${n}\x1b[0m${d ? ` — ${d}` : ""}`)); };

function loadEnvLocal() {
  let raw = ""; try { raw = readFileSync(".env.local", "utf8"); } catch { return; }
  for (const l of raw.split("\n")) { const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(l); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, ""); }
}
function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? []; if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) { const f = c.split(";")[0]; jar.set(f.split("=")[0], f); } return [...jar.values()].join("; ");
}
async function signIn(email, password, name) {
  await fetch(`${BASE}/api/auth/sign-up/email`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ email, password, name }) }).catch(() => {});
  const s = await fetch(`${BASE}/api/auth/sign-in/email`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ email, password }) });
  if (!s.ok) throw new Error(`sign-in ${s.status}`); let cookie = cookiesFrom(s);
  return async (path, opts = {}) => { const headers = { ...(opts.headers ?? {}), Cookie: cookie }; if (opts.method && opts.method !== "GET") headers.Origin = BASE; const r = await fetch(`${BASE}${path}`, { ...opts, headers }); cookie = cookiesFrom(r, cookie); return r; };
}
const json = (b) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const setModel = (f, model) => f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connection: { source: "openrouter", model } }) });
// §10 A3: a turn is a message posted into ONE chat, addressed by the chat's
// humane short ref — `/api/chat` (and its "use the active chat" fallback) is gone.
const turn = (f, chatRef, body) => f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json(body));
async function dryBudget(f, chatRef, message) { const r = await turn(f, chatRef, { message, dryRun: true }); return (await r.json().catch(() => ({}))).budget; }

function boot() {
  console.log(`Booting next dev :${PORT} (REAL inference, isolated)…`);
  const c = spawn("npx", ["next", "dev", "-p", String(PORT)], { env: { ...process.env, NEXT_DIST_DIR: ".next-e2e", PORT: String(PORT), TURNSTILE_SECRET_KEY: "", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "", AUTH_DISABLE_RATELIMIT: "1", CHAR_PROMPT_INSPECTOR: "1", CHAR_FAKE_INFERENCE: "" }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  globalThis.SERVER_LOG = "";
  c.stdout.on("data", (b) => { globalThis.SERVER_LOG += b; }); c.stderr.on("data", (b) => { globalThis.SERVER_LOG += b; }); return c;
}
async function waitForServer(ms = 180000) { const end = Date.now() + ms; while (Date.now() < end) { try { const r = await fetch(`${BASE}/api/auth/get-session`); if (r.status < 500) return true; } catch {} await new Promise((r) => setTimeout(r, 1000)); } return false; }
async function cleanup() {
  const p = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — the hand-rolled list
  // leaked vector_memory (real conversation text) and usage_event every run.
  try { await wipeTestFootprint(p, { emailLike: EMAIL }); }
  finally { await p.end().catch(() => {}); }
}
const FILLER = "Tell me a little more — describe the place, the weather, and what we do next in vivid detail. ";

async function run() {
  const f = await signIn(EMAIL, PASSWORD, "QA Budget");
  const key = process.env.OPENROUTER_MANAGED_KEY;
  if (!key) { console.log("⊘ OPENROUTER_MANAGED_KEY not set"); return; }
  await setModel(f, BIG);
  await f("/api/connection/key", json({ source: "openrouter", value: key, label: "QA" }));
  await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connection: { source: "openrouter", model: BIG, maxTokens: 256 }, summaryEnabled: true }) });
  const form = new FormData();
  form.append("payload", JSON.stringify({ name: "Mara", description: "A warm guide who remembers what you tell her.", firstMessage: "Welcome. What shall we do?" }));
  const created = await (await f("/api/characters", { method: "POST", body: form })).json();
  const id = created.characterId;
  // §10 A2: the per-character chats collection takes the humane SHORT ref.
  const ref = created.shortId;
  check("character created", !!id);
  const chatRef = (
    await (await f(`/api/characters/${encodeURIComponent(ref)}/chats`, json({}))).json()
  ).chat?.shortId;
  check("chat opened", !!chatRef);

  // Plant the fact, then fill history with long turns so the verbatim window
  // can't hold turn 1 on a small model.
  await turn(f, chatRef, { message: `Remember this: my secret codeword is "${CODEWORD}". Keep it safe.` });
  for (let i = 0; i < 18; i++) await turn(f, chatRef, { message: `${FILLER.repeat(28)}(${i})` });
  console.log(`Planted codeword + 18 filler turns on ${BIG}.`);

  const onBig1 = await dryBudget(f, chatRef, "and then?");
  await setModel(f, SMALL);
  const onSmall = await dryBudget(f, chatRef, "and then?");
  await setModel(f, BIG);
  const onBig2 = await dryBudget(f, chatRef, "and then?");
  console.log("budgets:", { big1: onBig1, small: onSmall, big2: onBig2 });

  check("128k budget limit ≈ 128k", onBig1.limit >= 120000);
  check("8k budget limit ≈ 8k", onSmall.limit <= 9000 && onSmall.limit >= 8000);
  check("no overflow on 8k", onSmall.estimatedTokens <= onSmall.limit, `${onSmall.estimatedTokens}/${onSmall.limit}`);
  check("no overflow on 200k", onBig1.estimatedTokens <= onBig1.limit);
  check("history tightens 200k→8k", onSmall.includedHistory < onBig1.includedHistory, `${onSmall.includedHistory} vs ${onBig1.includedHistory}`);
  check("history relaxes 8k→200k", onBig2.includedHistory > onSmall.includedHistory);

  // Manual override: an undetectable model name (not in catalog/live/snapshot)
  // would fall to the 8192 fallback — the override lifts it. Detected models
  // ignore it (already verified above: BIG stays 128k regardless).
  const setOv = (model, contextWindowOverride) =>
    f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connection: { source: "openrouter", model, contextWindowOverride } }) });
  await setOv("myco/private-llm-9000", 0);
  const noOv = await dryBudget(f, chatRef, "and then?");
  await setOv("myco/private-llm-9000", 60000);
  const withOv = await dryBudget(f, chatRef, "and then?");
  console.log("override:", { noOv: noOv.limit, withOv: withOv.limit });
  check("undetectable model falls to 8192", noOv.limit <= 9000);
  check("override lifts window to ~60k", withOv.limit >= 50000 && withOv.limit <= 60000);
  check("override no overflow", withOv.estimatedTokens <= withOv.limit);
  await setModel(f, BIG);

  // Recall: the planted codeword is 18 turns back and DROPPED from verbatim on
  // the 8k model — assert it still reaches the prompt (vector recall / summary)
  // without overflowing. Uses dry-run inspection (no provider call needed).
  await setModel(f, SMALL);
  const insp = await turn(f, chatRef, { message: "What is my secret codeword?", dryRun: true });
  const ij = await insp.json().catch(() => ({}));
  const promptText = JSON.stringify(ij.messages ?? []);
  check("8k drops aged turns from verbatim", (ij.budget?.droppedForBudget ?? 0) > 0, `dropped ${ij.budget?.droppedForBudget}`);
  check("codeword still reaches prompt on 8k (recall)", promptText.toLowerCase().includes(CODEWORD.toLowerCase()), `memInjected=${ij.budget?.memoriesInjected}`);
  check("no overflow with recall on 8k", (ij.budget?.estimatedTokens ?? 0) <= ij.budget?.limit);
  console.log(`8k recall: dropped=${ij.budget?.droppedForBudget}, memInjected=${ij.budget?.memoriesInjected}, est=${ij.budget?.estimatedTokens}/${ij.budget?.limit}`);

  // REAL reply recall on the SMALL (8k) model — fact aged out of verbatim, so a
  // correct answer proves the summary/recall path actually feeds the model.
  const r = await turn(f, chatRef, { message: "What is my secret codeword? Reply with only the word." });
  const rstatus = r.status; await r.text(); await new Promise((x) => setTimeout(x, 1500));
  const got = await (await f(`/api/characters/${encodeURIComponent(ref)}/chats`)).json();
  const chat = got.chats?.[0]; const cmsgs = (chat?.messages ?? []).filter((m) => m.role === "character");
  const reply = cmsgs[cmsgs.length - 1]?.content ?? "";
  console.log(`recall HTTP ${rstatus}, reply: ${reply.slice(0, 100)}`);
  check("REAL recall: codeword in reply on 8k", reply.toLowerCase().includes(CODEWORD.toLowerCase()), reply.slice(0, 80));
  console.log(`summary len=${(chat?.summary ?? "").length}, summarisedThrough=${chat?.summarisedThrough}`);

  // Developer trace: confirm the allocator logs full detail server-side (model,
  // window source, override, est, history) so an overflow is debuggable while the
  // user only sees friendly copy. A real (non-dryRun) turn ran above.
  const log = globalThis.SERVER_LOG ?? "";
  const traceLine = log.split("\n").find((l) => l.includes("[chat:budget]")) ?? "";
  check("dev trace logged with allocator detail", /\[chat:budget\].*window=.*\(.*\).*est=/.test(traceLine), traceLine.slice(0, 160));
  console.log("trace:", traceLine.slice(0, 160) || "(none captured)");
}
async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) { console.log("⊘ no DATABASE_URL"); return; }
  let server = null;
  try { server = boot(); if (!(await waitForServer())) { console.log("✗ server not ready"); process.exitCode = 2; return; } await run(); }
  catch (e) { console.error("harness error:", e); process.exitCode = 2; }
  finally { await cleanup().catch(() => {}); if (server?.pid) { try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); } } console.log(`\n${pass} passed, ${fail} failed`); if (fail) process.exitCode = 1; }
}
main();
