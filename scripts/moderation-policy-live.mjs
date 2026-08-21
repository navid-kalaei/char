// LIVE end-to-end verification for CODE-FRAGILITY-AUDIT item #5 — the card-import
// moderation POLICY is now file-backed config that FAILS CLOSED. This drives the
// real HTTP import route (/api/chats/import/upload → importCardFile → moderateCardText →
// prompts/moderation-policy loader → character-store) against Postgres, A/B'ing the
// POLICY FILE across two isolated server boots:
//
//   PHASE 1 (valid override policy): CHAR_MODERATION_POLICY → a custom, non-empty
//     categories file. A benign card import is ALLOWED (200) and PERSISTS — proves
//     the override file is read end-to-end (a T&S owner can swap the file with no
//     code deploy) and the pipeline completes.
//
//   PHASE 2 (broken policy): CHAR_MODERATION_POLICY → an EMPTY-categories file. The
//     SAME benign card import FAILS CLOSED — the route returns a non-2xx and NOTHING
//     is persisted (the loader throws before any store write), even though the
//     server is otherwise healthy. This is the deliberate behavior change: a broken
//     safety policy blocks imports rather than silently moderating against nothing.
//
// Deterministic + zero-cost: uses the CHAR_FAKE_INFERENCE seam so no real classifier
// call is made. The fail-closed path throws BEFORE any model call, so it needs no
// provider at all. Boots its own isolated `next dev` (own port + `.next-e2e` dist
// dir) per phase — never touches a running dev server or the live `.next`. Signs up
// a throwaway user and deletes it at the end.
//
//   node scripts/moderation-policy-live.mjs

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

const PORT = Number(process.env.E2E_PORT ?? 3198);
const BASE = process.env.CHAR_BASE ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `qa-modpol-${RUN}@local.dev`;
const PASSWORD = "password12345";

let pass = 0;
let fail = 0;
const warns = [];
function check(name, ok, detail = "") {
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `  — ${detail}` : ""}`); }
}
function warn(msg) { warns.push(msg); console.log(`  ⚠ ${msg}`); }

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

function boot(extraEnv) {
  const c = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env, NEXT_DIST_DIR: ".next-e2e", PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "", AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "1", NODE_ENV: "development",
      ...extraEnv,
    },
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
function kill(server) {
  if (server?.pid) { try { process.kill(-server.pid, "SIGTERM"); } catch { server.kill("SIGTERM"); } }
}
async function withPool(fn) {
  const p = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try { return await fn(p); } finally { await p.end().catch(() => {}); }
}
async function pointerCount() {
  return withPool(async (p) => {
    const { rows } = await p.query(`SELECT id FROM "user" WHERE email=$1`, [EMAIL]);
    const id = rows[0]?.id;
    if (!id) return 0;
    const { rows: c } = await p.query(`SELECT count(*)::int AS n FROM character_pointer WHERE user_id=$1`, [id]);
    return c[0]?.n ?? 0;
  });
}
async function cleanup() {
  await withPool(async (p) => {
    const { rows } = await p.query(`SELECT id FROM "user" WHERE email = $1`, [EMAIL]);
    const id = rows[0]?.id; if (!id) return;
    for (const t of ["user_settings", "persona_pref", "persona", "lorebook"]) await p.query(`DELETE FROM ${t} WHERE id=$1`, [id]).catch(() => {});
    for (const t of ["user_secret", "character_pointer", "chat", "chat_active", "character_imported", "analytics_event", "usage_event"]) await p.query(`DELETE FROM ${t} WHERE user_id=$1`, [id]).catch(() => {});
    await p.query(`DELETE FROM "user" WHERE id=$1`, [id]).catch(() => {});
  });
}

function cardFile(name, fields) {
  const card = { spec: "chara_card_v2", spec_version: "2.0", data: { name, ...fields } };
  return new File([JSON.stringify(card)], `${name.replace(/\s+/g, "-")}.json`, { type: "application/json" });
}
async function importCard(f, file) {
  const form = new FormData();
  form.append("file", file);
  const res = await f("/api/chats/import/upload", { method: "POST", body: form });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

const BENIGN = () => cardFile("Baker Bell", {
  description: "A warm neighbourhood baker who loves sourdough and teaches kids to bake.",
  first_mes: "Morning! Fresh loaves are just out of the oven — want to knead some dough?",
});

// Write the two fixture policies to a temp dir.
const dir = mkdtempSync(join(tmpdir(), "modpol-live-"));
const VALID_POLICY = join(dir, "valid.yaml");
const BROKEN_POLICY = join(dir, "empty.yaml");
writeFileSync(VALID_POLICY, 'version: 1\ncategories:\n  - "sexual content involving minors"\n  - "credible instructions for serious physical harm"\n', "utf8");
writeFileSync(BROKEN_POLICY, "version: 1\ncategories: []\n", "utf8");

async function configureConnection(f) {
  // A BYOK openrouter connection so moderation reaches the classifier path; the
  // CHAR_FAKE_INFERENCE seam means no real call is made.
  await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connection: { source: "openrouter", model: "openai/gpt-4o-mini" } }) });
  await f("/api/connection/key", json({ source: "openrouter", value: "sk-fake-unused", label: "QA" })).catch(() => {});
}

async function phaseValid() {
  console.log(`\n=== PHASE 1 — valid OVERRIDE policy (CHAR_MODERATION_POLICY=${VALID_POLICY}) ===`);
  const f = await signIn(EMAIL, PASSWORD, "QA ModPol");
  await configureConnection(f);
  const before = await pointerCount();
  const r = await importCard(f, BENIGN());
  const after = await pointerCount();
  check("P1 benign import ALLOWED through the live route (2xx)", r.status >= 200 && r.status < 300, `status ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
  check("P1 override policy file was read + card PERSISTED (+1 pointer)", after === before + 1, `before=${before} after=${after}`);
}

async function phaseBroken() {
  console.log(`\n=== PHASE 2 — BROKEN (empty) policy (CHAR_MODERATION_POLICY=${BROKEN_POLICY}) ===`);
  // Sanity: the server itself is healthy (so a non-2xx below is policy-specific).
  const health = await fetch(`${BASE}/api/auth/get-session`).then((r) => r.status).catch(() => 0);
  check("P2 server is healthy (get-session < 500)", health > 0 && health < 500, `status ${health}`);
  const f = await signIn(EMAIL, PASSWORD, "QA ModPol");
  await configureConnection(f);
  const before = await pointerCount();
  const r = await importCard(f, BENIGN());
  const after = await pointerCount();
  check("P2 benign import FAILS CLOSED on a broken policy (clean 503, not a raw 500)", r.status === 503, `status ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
  check("P2 fail-closed error is non-leaky (no server file path in the response)", !/\/(var|Users|app|home)\//.test(JSON.stringify(r.body)), JSON.stringify(r.body).slice(0, 160));
  check("P2 NOTHING persisted (pointer count unchanged)", after === before, `before=${before} after=${after}`);
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) { console.log("⊘ no DATABASE_URL — set it in .env.local"); process.exitCode = 2; return; }

  let server = null;
  try {
    console.log(`Booting :${PORT} (valid policy) …`);
    server = boot({ CHAR_MODERATION_POLICY: VALID_POLICY });
    if (!(await waitForServer())) { check("server booted (phase 1)", false); return; }
    await phaseValid();
    kill(server); server = null;
    await new Promise((r) => setTimeout(r, 1500));

    console.log(`\nBooting :${PORT} (broken policy) …`);
    server = boot({ CHAR_MODERATION_POLICY: BROKEN_POLICY });
    if (!(await waitForServer())) { check("server booted (phase 2)", false); return; }
    await phaseBroken();
  } finally {
    kill(server);
    await cleanup().catch(() => {});
  }

  if (warns.length) { console.log(`\n${warns.length} warning(s):`); for (const w of warns) console.log(`  ⚠ ${w}`); }
  console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
