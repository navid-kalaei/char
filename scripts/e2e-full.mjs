// Full PRODUCT end-to-end: the real user journeys, against a real booted app +
// Postgres. Covers create character, import character, chatting (a real turn —
// compose → infer → persist, with the provider response FAKED so there's zero
// spend), and payments (fund wallet via admin comp-credit → metered debit on a
// managed turn → insufficient-credit 402 gate).
//
//   npm run test:e2e:full
//
// Boots its own `next dev` on a separate port + isolated NEXT_DIST_DIR, with
// CHAR_FAKE_INFERENCE + captcha/rate-limit disabled, so the user's dev server is
// untouched and no real model call is made. Cleans up the throwaway user.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { userRefOf } from "./lib/test-ids.mjs";

const PORT = Number(process.env.E2E_PORT ?? 3199);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `e2e-full-${RUN}@local.dev`;
const PASSWORD = "password12345";

let pass = 0;
let fail = 0;
let skipped = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`); }
}
function skip(name, why) { skipped++; console.log(`  \x1b[33m⊘ SKIP\x1b[0m ${name} — ${why}`); }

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
  for (const c of set) { const first = c.split(";")[0]; jar.set(first.split("=")[0], first); }
  return [...jar.values()].join("; ");
}

async function signUp(email, password, name) {
  await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password, name }),
  }).catch(() => {});
}
async function signIn(email, password) {
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
  let cookie = cookiesFrom(res);
  const f = async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = BASE;
    const r = await fetch(`${BASE}${path}`, { ...opts, headers });
    cookie = cookiesFrom(r, cookie);
    return r;
  };
  return f;
}
const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (fake inference, isolated build)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-e2e",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "1", // fakes the provider response → zero spend
    },
    detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}
async function waitForServer(timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const r = await fetch(`${BASE}/api/auth/get-session`); if (r.status < 500) return true; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

const pool = () => new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

async function promoteToAdmin(email) {
  const p = pool();
  try { await p.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [email]); }
  finally { await p.end().catch(() => {}); }
}
async function cleanup() {
  const p = pool();
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs).
    await wipeTestFootprint(p, { emailLike: `e2e-full-${RUN}%@local.dev` });
  } finally { await p.end().catch(() => {}); }
}

// ── The instance-wide admin doc (app_settings:"global") ──────────────────────
// The suite (as admin) PUTs managedInferenceEnabled, which writes this SHARED
// singleton. Snapshot it before the PUT, restore the PRIOR value in the finally
// (idiom copied from scripts/memory-cogate-e2e.mjs). `undefined` = never
// snapshotted → never touched; `null` = no row existed (restore by deleting).
let PRIOR_ADMIN;
async function snapshotAdmin() {
  const p = pool();
  try {
    const { rows } = await p.query(`SELECT data FROM app_settings WHERE id='global'`);
    PRIOR_ADMIN = rows[0] ? rows[0].data : null;
  } finally { await p.end().catch(() => {}); }
}
async function restoreAdmin() {
  if (PRIOR_ADMIN === undefined) return;
  const p = pool();
  try {
    if (PRIOR_ADMIN === null) { await p.query(`DELETE FROM app_settings WHERE id='global'`); return; }
    await p.query(
      `INSERT INTO app_settings (id, data, updated_at) VALUES ('global', $1, $2)
       ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at`,
      [JSON.stringify(PRIOR_ADMIN), Date.now()],
    );
  } finally { await p.end().catch(() => {}); }
}

async function run() {
  console.log(`\nFull product e2e → ${BASE}\n`);
  await signUp(EMAIL, PASSWORD, "E2E Full");
  await promoteToAdmin(EMAIL); // needed for managed toggle + comp-credit
  const f = await signIn(EMAIL, PASSWORD); // fresh session picks up the admin role
  const session = await (await f("/api/auth/get-session")).json().catch(() => ({}));
  const userId = session?.user?.id;
  check("signed in (admin) throwaway user", typeof userId === "string");
  // §10 A2: admin routes address an account by `user.short_id`, not the uuid.
  const withRefPool = async (id) => {
    const p = pool();
    try {
      return await userRefOf(p, id);
    } finally {
      await p.end().catch(() => {});
    }
  };

  // ── 1. CREATE a character ────────────────────────────────────────────────
  console.log("\n1. Create character");
  const form = new FormData();
  form.append("payload", JSON.stringify({ name: "Aria", firstMessage: "Hello, I'm Aria." }));
  const createRes = await f("/api/characters", { method: "POST", body: form });
  const created = await createRes.json().catch(() => ({}));
  const createdId = created.characterId;
  // §10 A2: the per-character chats collection takes the humane SHORT ref.
  const createdRef = created.shortId;
  check("POST /api/characters → characterId", createRes.ok && typeof createdId === "string", `status ${createRes.status}`);

  // ── 2. IMPORT a character (JSON card via the upload route) ────────────────
  console.log("\n2. Import character");
  const card = {
    spec: "chara_card_v2", spec_version: "2.0",
    data: { name: "Imported Bot", description: "A test import.", first_mes: "Imported hello.", personality: "", scenario: "", mes_example: "" },
  };
  const importForm = new FormData();
  importForm.append("file", new File([JSON.stringify(card)], "imported.json", { type: "application/json" }));
  const importRes = await f("/api/chats/import/upload", { method: "POST", body: importForm });
  const imported = await importRes.json().catch(() => ({}));
  const importedId = imported.characterId;
  check("POST /api/chats/import/upload (json card) → characterId", importRes.ok && typeof importedId === "string", `status ${importRes.status} ${JSON.stringify(imported).slice(0, 120)}`);
  // No GET /api/characters list endpoint (the library is server-rendered), so
  // confirm both are OWNED by the user directly via their character_pointer rows.
  const p = pool();
  let ownedIds = [];
  let importedTrustMarked = false;
  try {
    const owned = await p.query(`SELECT card_id FROM character_pointer WHERE user_id = $1`, [userId]);
    ownedIds = owned.rows.map((r) => r.card_id);
    const trust = await p.query(`SELECT 1 FROM character_imported WHERE user_id = $1 AND item_id = $2`, [userId, importedId]);
    importedTrustMarked = trust.rows.length > 0;
  } finally { await p.end().catch(() => {}); }
  check("both characters persisted as owned pointers (create + import)", ownedIds.includes(createdId) && ownedIds.includes(importedId), `owned: ${ownedIds.length}`);
  check("imported card recorded untrusted (P2 fail-closed: prompt-override demotion)", importedTrustMarked);

  // ── 3. CHAT — a real turn (provider response faked, message persisted) ───
  console.log("\n3. Chat with a character (real turn, faked provider)");
  // Open/seed the active chat for the created character.
  const chatOpen = await f(`/api/characters/${encodeURIComponent(createdRef)}/chats`, json({ action: "new" }));
  const openedChat = (await chatOpen.json().catch(() => ({})))?.chat;
  // §10 A2/A3: the chats route projects through `chatToWire`, so a chat has ONE
  // wire id and it is the short ref — which is also how a turn addresses it.
  const chatRef = openedChat?.id;
  check("chat session created", typeof chatRef === "string");
  // Fund the wallet + enable managed inference so the turn meters the wallet.
  // This PUT (as admin) writes the instance-wide app_settings doc — snapshot it
  // first so the finally can restore the prior value.
  await snapshotAdmin();
  await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ managedInferenceEnabled: true }) });
  await f(`/api/admin/users/${await withRefPool(userId)}/billing`, json({ amountUsd: 5, note: "e2e float" }));
  await new Promise((r) => setTimeout(r, 300));
  const bal0 = await (await f("/api/billing/balance")).json().catch(() => ({}));
  check("wallet funded ($5) + managed enabled", Math.round((bal0.balanceUsd ?? 0) * 100) === 500 && bal0.managedEnabled === true, JSON.stringify(bal0));

  const turn = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({
    message: "Hi Aria, how are you?",
    fakeInference: { costUsd: 0.02, promptTokens: 1200, completionTokens: 350 },
  }));
  check("POST /api/chats/:ref/messages → 200 (turn ran)", turn.status === 200, `status ${turn.status}`);
  await turn.text().catch(() => ""); // drain the streamed reply
  await new Promise((r) => setTimeout(r, 700)); // settleTurn runs in finally

  if (!bal0.managedEnabled) {
    skip("chat persistence + debit assertions", "managed inference not active on this env");
  } else {
    const after = await (await f(`/api/characters/${encodeURIComponent(createdRef)}/chats`)).json().catch(() => ({}));
    const chat = Array.isArray(after.chats) ? after.chats.find((c) => c.id === chatRef) : null;
    const contents = chat ? chat.messages.map((m) => `${m.role}:${m.content}`) : [];
    check("user message persisted", contents.some((c) => c.startsWith("user:") && c.includes("how are you")), contents.join(" | ").slice(0, 160));
    check("character reply persisted (a turn produced output)", contents.some((c) => c.startsWith("character:") && c.split(":").slice(1).join(":").trim().length > 0));

    // ── 4. PAYMENTS — the turn debited the wallet ──────────────────────────
    console.log("\n4. Payments (metered debit + insufficient-credit gate)");
    const bal1 = await (await f("/api/billing/balance")).json().catch(() => ({}));
    const drop = Math.round((bal0.balanceUsd - bal1.balanceUsd) * 1e6);
    check("wallet debited for the turn (~$0.02)", drop > 0, `Δ=${drop}µ`);
    const ledger = await (await f("/api/billing/ledger?limit=20")).json().catch(() => ({}));
    check("a debit ledger entry was written", Array.isArray(ledger.entries) && ledger.entries.some((e) => e.amountUsd < 0));

    // Drain the wallet, then a turn must be refused at the reserve gate.
    const cur = (await (await f("/api/billing/balance")).json().catch(() => ({}))).balanceUsd ?? 0;
    if (cur > 0) await f(`/api/admin/users/${await withRefPool(userId)}/billing`, json({ amountUsd: -cur, note: "e2e drain" }));
    await new Promise((r) => setTimeout(r, 300));
    const blocked = await f(`/api/chats/${encodeURIComponent(chatRef)}/messages`, json({ message: "again?", fakeInference: { costUsd: 0.02 } }));
    const body = await blocked.json().catch(() => ({}));
    check("zero balance → 402 insufficient_credit", blocked.status === 402 && body.code === "insufficient_credit", `status ${blocked.status} ${JSON.stringify(body).slice(0, 100)}`);
  }
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) { console.log("  ⊘ SKIP — no DATABASE_URL"); return; }
  let server = null;
  try {
    server = bootServer();
    if (!(await waitForServer())) { console.log("  ✗ server did not become ready"); process.exitCode = 2; return; }
    await run();
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await restoreAdmin().catch((e) => console.error("app_settings restore failed:", e));
    await cleanup().catch((e) => console.error("cleanup failed:", e));
    if (server?.pid) { try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); } }
  }
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed, ${skipped} skipped ===\x1b[0m`);
  process.exitCode = fail === 0 && pass > 0 ? 0 : 1;
}

main();
