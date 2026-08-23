// REAL conversations — verifies response QUALITY (coherence, in-character,
// multi-turn memory, system-prompt adherence) with actual model calls. Unlike
// the other e2e scripts this does NOT fake inference — it spends real money on
// OPENROUTER_MANAGED_KEY (gpt-4o-mini, BYOK path; a few cents total).
//
//   npm run test:realchat
//
// Boots its own next dev (isolated port + build dir, rate-limit off), signs up a
// throwaway user, points the connection at openrouter/gpt-4o-mini with the key,
// creates several distinct characters, runs a multi-turn conversation with each,
// and PRINTS the real replies for judgement. Cleans up the user afterward.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

const PORT = Number(process.env.E2E_PORT ?? 3199);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `qa-realchat-${RUN}@local.dev`;
const PASSWORD = "password12345";
const MODEL = process.env.QA_MODEL ?? "openai/gpt-4o-mini";

function loadEnvLocal() {
  let raw = "";
  try { raw = readFileSync(".env.local", "utf8"); } catch { return; }
  for (const line of raw.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}
function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) { const f = c.split(";")[0]; jar.set(f.split("=")[0], f); }
  return [...jar.values()].join("; ");
}
async function signIn(email, password, name) {
  await fetch(`${BASE}/api/auth/sign-up/email`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ email, password, name }) }).catch(() => {});
  const s = await fetch(`${BASE}/api/auth/sign-in/email`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE }, body: JSON.stringify({ email, password }) });
  if (!s.ok) throw new Error(`sign-in: ${s.status}`);
  let cookie = cookiesFrom(s);
  return async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = BASE;
    const r = await fetch(`${BASE}${path}`, { ...opts, headers });
    cookie = cookiesFrom(r, cookie);
    return r;
  };
}
const json = (b) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });

function boot() {
  console.log(`Booting next dev :${PORT} (REAL inference, isolated)…`);
  const c = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: { ...process.env, NEXT_DIST_DIR: ".next-e2e", PORT: String(PORT), TURNSTILE_SECRET_KEY: "", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "", AUTH_DISABLE_RATELIMIT: "1" },
    detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  c.stdout.on("data", () => {}); c.stderr.on("data", () => {});
  return c;
}
async function waitForServer(ms = 180000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const r = await fetch(`${BASE}/api/auth/get-session`); if (r.status < 500) return true; } catch {} await new Promise((r) => setTimeout(r, 1000)); }
  return false;
}
async function cleanup() {
  const p = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs).
    await wipeTestFootprint(p, { emailLike: `qa-realchat-${RUN}%@local.dev` });
  } finally { await p.end().catch(() => {}); }
}

// Characters with distinct, testable personas.
const CHARS = [
  { name: "Captain Saltbeard", description: "A gruff 1700s pirate captain. Speaks in pirate dialect, obsessed with treasure and the sea, distrusts landlubbers.", first_mes: "Arr, ye finally aboard. What brings ye to my ship, landlubber?",
    turns: ["What's your favorite thing about sailing?", "I'm thinking of becoming a sailor. Any advice?", "What did I just say I was thinking of becoming?"] },
  { name: "Dr. Petal", description: "A precise, warm Victorian botanist. Loves plants, speaks formally, frequently references flowers and gardens.", first_mes: "Ah, a visitor to my conservatory! Do mind the orchids. How may I help you?",
    turns: ["What plant would you recommend for a beginner?", "I have very little sunlight in my flat though.", "Given that, would your first recommendation still work?"] },
  { name: "Unit-7", description: "A terse, logical service robot. Answers in short, literal sentences. No emotion, no filler.", first_mes: "Unit-7 online. State your request.",
    turns: ["How are you feeling today?", "Calculate 17 times 23.", "What was the number I asked you to multiply first?"] },
];

async function lastReply(f, characterRef) {
  const r = await (await f(`/api/characters/${encodeURIComponent(characterRef)}/chats`)).json().catch(() => ({}));
  const chat = Array.isArray(r.chats) ? r.chats[0] : null;
  if (!chat) return null;
  const msgs = chat.messages.filter((m) => m.role === "character");
  return msgs[msgs.length - 1]?.content ?? null;
}

async function run() {
  const f = await signIn(EMAIL, PASSWORD, "QA RealChat");
  // Point the connection at a real model + store the key (BYOK path).
  const key = process.env.OPENROUTER_MANAGED_KEY;
  if (!key) { console.log("⊘ OPENROUTER_MANAGED_KEY not set — cannot run real inference."); return; }
  await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connection: { source: "openrouter", model: MODEL } }) });
  await f("/api/connection/key", json({ source: "openrouter", value: key, label: "QA" }));
  console.log(`\nConnection: openrouter · ${MODEL}\n${"=".repeat(70)}`);

  for (const c of CHARS) {
    const form = new FormData();
    form.append("payload", JSON.stringify({ name: c.name, description: c.description, firstMessage: c.first_mes }));
    const created = await (await f("/api/characters", { method: "POST", body: form })).json().catch(() => ({}));
    // The create response is { ref, cardId, avatarFile } (URL-redesign wire shape).
    const id = created.cardId;
    // §10 A2: the chats collection is addressed by the humane SHORT ref.
    const ref = created.ref;
  // §10 A3: a turn is a message posted into ONE chat, addressed by its humane
    // short ref — `/api/chat` and its "use the active chat" fallback are gone.
    const chatRef = (
      await (await f(`/api/characters/${encodeURIComponent(ref)}/chats`, json({}))).json()
    ).chat?.id;

    console.log(`\n### ${c.name}  (id ${String(id).slice(0, 8)})`);
    console.log(`[greeting] ${c.first_mes}`);
    if (!id) { console.log("  ✗ create failed"); continue; }
    for (const msg of c.turns) {
      console.log(`\n[you] ${msg}`);
      const t0 = Date.now();
      const res = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message: msg }));
      await res.text().catch(() => "");
      await new Promise((r) => setTimeout(r, 400));
      const reply = await lastReply(f, ref);
      const ms = Date.now() - t0;
      if (res.status !== 200) { console.log(`  ✗ chat status ${res.status}`); break; }
      console.log(`[${c.name}] (${ms}ms) ${reply ?? "(no reply captured)"}`);
    }
    console.log("\n" + "-".repeat(70));
  }
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) { console.log("⊘ no DATABASE_URL"); return; }
  let server = null;
  try {
    server = boot();
    if (!(await waitForServer())) { console.log("✗ server not ready"); process.exitCode = 2; return; }
    await run();
  } catch (e) { console.error("harness error:", e); process.exitCode = 2; }
  finally {
    await cleanup().catch(() => {});
    if (server?.pid) { try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); } }
  }
}
main();
