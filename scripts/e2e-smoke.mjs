// Live end-to-end storage smoke test (hardening Phase 5).
//
// Proves the migrated stores round-trip through the REAL HTTP routes → lib →
// Postgres, which the per-store integration tests don't cover (they call the lib
// directly). It exercises personas, settings, character create, chat sessions,
// and archive/restore, asserting each survives a reload (i.e. is actually in PG).
//
// Self-contained: it boots its OWN `next dev` on a separate port with an
// isolated NEXT_DIST_DIR (.next-e2e), so the user's running dev server and its
// .next dir are never touched. Captcha is disabled for the child (TURNSTILE
// secret blank). No inference: this is a storage smoke, so it never calls
// /api/chat. Cleans up the throwaway user's rows from Postgres at the end.
//
//   npm run test:e2e:smoke
//
// Reuses .env.local for DATABASE_URL / BETTER_AUTH_SECRET etc. If a server is
// already running, set CHAR_BASE=<url> to skip the boot and run against it.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";

const PORT = Number(process.env.E2E_PORT ?? 3199);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `e2e-${RUN}@local.dev`;
const PASSWORD = "password12345";

let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

/** Load KEY=VALUE lines from .env.local into process.env if not already set. */
function loadEnvLocal() {
  let raw = "";
  try {
    raw = readFileSync(".env.local", "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

// ── HTTP helpers (cookie jar, signin) — mirrors billing-tests.mjs ────────────
function cookiesFrom(res, prev = "") {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0], c]) : []);
  for (const c of set) {
    const first = c.split(";")[0];
    jar.set(first.split("=")[0], first);
  }
  return [...jar.values()].join("; ");
}

async function signIn(email, password, name) {
  const signup = await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password, name }),
  }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
  const signin = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password }),
  });
  if (!signin.ok) {
    // Surface the sign-up outcome too — a 429 here means the auth rate limit was
    // hit (set AUTH_DISABLE_RATELIMIT on the server), not a storage bug.
    const why = signup.ok ? "" : ` (sign-up was ${signup.status}: ${(await signup.text()).slice(0, 120)})`;
    throw new Error(`sign-in failed: ${signin.status} ${await signin.text()}${why}`);
  }
  let cookie = cookiesFrom(signin);
  const f = async (path, opts = {}) => {
    const headers = { ...(opts.headers ?? {}), Cookie: cookie };
    if (opts.method && opts.method !== "GET") headers.Origin = BASE;
    const res = await fetch(`${BASE}${path}`, { ...opts, headers });
    cookie = cookiesFrom(res, cookie);
    return res;
  };
  return f;
}

const json = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

// ── Server lifecycle ─────────────────────────────────────────────────────────
async function waitForServer(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/auth/get-session`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-e2e)…`);
  const child = spawn(
    "npx",
    ["next", "dev", "-p", String(PORT)],
    {
      env: {
        ...process.env,
        NEXT_DIST_DIR: ".next-e2e",
        PORT: String(PORT),
        // Disable captcha for the child so sign-up works headless.
        TURNSTILE_SECRET_KEY: "",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
        // A test server must not rate-limit the test (5 sign-ups/hour/IP would
        // trip after a few runs). Honored by auth.ts's rateLimit.enabled gate.
        AUTH_DISABLE_RATELIMIT: "1",
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

async function cleanupUser() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    const { rows } = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [EMAIL]);
    const id = rows[0]?.id;
    if (id) {
      for (const t of [
        "user_settings", "user_personas", "user_lorebooks",
        "user_archived_characters", "user_archived_chats", "user_deleted_chats",
        "user_imported_characters",
      ]) {
        await pool.query(`DELETE FROM ${t} WHERE id = $1`, [id]).catch(() => {});
      }
      for (const t of ["user_secret", "character_pointer", "chat"]) {
        await pool.query(`DELETE FROM ${t} WHERE user_id = $1`, [id]).catch(() => {});
      }
      // account/session cascade off "user"; delete the user last.
      await pool.query(`DELETE FROM "user" WHERE id = $1`, [id]).catch(() => {});
    }
  } finally {
    await pool.end().catch(() => {});
  }
}

async function runSmoke() {
  console.log(`\nE2E storage smoke → ${BASE}\n`);
  const f = await signIn(EMAIL, PASSWORD, "E2E Tester");
  const session = await (await f("/api/auth/get-session")).json().catch(() => ({}));
  check("signed in a throwaway user", typeof session?.user?.id === "string");

  // ── Personas ───────────────────────────────────────────────────────────────
  console.log("\nPersonas round-trip");
  let p = await (await f("/api/personas")).json();
  const before = Array.isArray(p.personas) ? p.personas.length : 0;
  const created = await f("/api/personas", json({ name: "E2E Persona", description: "smoke" }));
  check("POST /api/personas → 201", created.status === 201, `status ${created.status}`);
  // Malformed body (name must be a string) → rejected at the edge by zod.
  const bad = await f("/api/personas", json({ name: 123, lockToChat: "nope" }));
  check("POST /api/personas with bad types → 400 (route validation)", bad.status === 400, `status ${bad.status}`);
  p = await (await f("/api/personas")).json();
  check(
    "persona persisted + readable after reload (from PG)",
    p.personas.length === before + 1 && p.personas.some((x) => x.name === "E2E Persona")
  );

  // ── Settings ─────────────────────────────────────────────────────────────────
  // This is a PER-USER storage smoke (a plain throwaway user), so assert on a
  // per-user field (authorsNote). systemPrompt is an admin-only key that PUT
  // /api/settings only writes for an *active* admin (isActiveAdmin = admin AND
  // 2FA-enrolled — route.ts), so it deliberately round-trips to "" here; the
  // admin+2FA instance-settings path is covered by test:2fa, not this smoke.
  console.log("\nSettings round-trip");
  const marker = `E2E-${RUN}`;
  const put = await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ authorsNote: marker }) });
  check("PUT /api/settings → 200", put.status === 200, `status ${put.status}`);
  const s = await (await f("/api/settings")).json();
  check("setting persisted after reload (from PG)", s?.settings?.authorsNote === marker, JSON.stringify(s?.settings?.authorsNote));

  // Per-user memoryModel override (BYOK memory-extraction lever): the exact call
  // the Settings → "Character memory" control makes. Asserts the route persists it
  // AND returns it on reload (it's per-user, never admin-redacted). Clears back to
  // "" (= use the chat model, the default) to prove the reset round-trips too.
  const memPut = await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memoryModel: "cheap/byok-extractor" }) });
  check("PUT /api/settings {memoryModel} → 200", memPut.status === 200, `status ${memPut.status}`);
  const memPersisted = memPut.status === 200 ? (await memPut.json())?.settings?.memoryModel : undefined;
  check("memoryModel returned in the PUT response (not redacted)", memPersisted === "cheap/byok-extractor", JSON.stringify(memPersisted));
  const s2 = await (await f("/api/settings")).json();
  check("memoryModel persisted after reload (from PG)", s2?.settings?.memoryModel === "cheap/byok-extractor", JSON.stringify(s2?.settings?.memoryModel));
  const memClear = await f("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memoryModel: "" }) });
  const s3 = memClear.status === 200 ? await (await f("/api/settings")).json() : null;
  check('memoryModel clears back to "" (default = use chat model)', s3?.settings?.memoryModel === "", JSON.stringify(s3?.settings?.memoryModel));

  // ── Character + chat session ────────────────────────────────────────────────
  console.log("\nCharacter + chat round-trip");
  const form = new FormData();
  form.append("payload", JSON.stringify({ name: "E2E Char", firstMessage: "Hello from E2E." }));
  const createChar = await f("/api/characters/create", { method: "POST", body: form });
  const charBody = await createChar.json().catch(() => ({}));
  const characterId = charBody.characterId;
  check("POST /api/characters/create → characterId", createChar.ok && typeof characterId === "string", `status ${createChar.status} ${JSON.stringify(charBody)}`);

  let chatId = null;
  if (characterId) {
    const newChat = await f(`/api/chats/${encodeURIComponent(characterId)}`, json({ action: "new" }));
    const cb = await newChat.json().catch(() => ({}));
    chatId = cb?.chat?.id ?? null;
    check("POST /api/chats/:id {new} → chat created", newChat.status === 201 && typeof chatId === "string", `status ${newChat.status}`);

    const listed = await (await f(`/api/chats/${encodeURIComponent(characterId)}`)).json();
    check(
      "chat persisted + listed after reload (from PG)",
      Array.isArray(listed.chats) && listed.chats.some((c) => c.id === chatId) && listed.activeId === chatId
    );
  }

  // ── Archive / restore ────────────────────────────────────────────────────────
  if (chatId && characterId) {
    console.log("\nArchive / restore round-trip");
    // Archive is a flag, not exclusion: listChats still returns the chat but
    // sets archived=true (the UI sections it). Assert the flag flips — that
    // round-trips the migrated archive registry (idSetStore → readArchivedChatIds).
    const arch = await f(`/api/chat-sessions/${encodeURIComponent(chatId)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived: true }) });
    check("PATCH archived:true → 200", arch.ok, `status ${arch.status}`);
    let listed = await (await f(`/api/chats/${encodeURIComponent(characterId)}`)).json();
    check("chat flagged archived=true after reload (from PG registry)", listed.chats.find((c) => c.id === chatId)?.archived === true);

    const restore = await f(`/api/chat-sessions/${encodeURIComponent(chatId)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived: false }) });
    check("PATCH archived:false → 200", restore.ok, `status ${restore.status}`);
    listed = await (await f(`/api/chats/${encodeURIComponent(characterId)}`)).json();
    check("chat flagged archived=false after restore", listed.chats.find((c) => c.id === chatId)?.archived === false);

    // ── On-demand "Update memory now" (3.4) ────────────────────────────────────
    // The Memory drawer button's endpoint: forces one extraction pass and returns
    // the fresh memoryView. Extraction itself is best-effort (no provider key in
    // smoke → it holds the window silently), so this asserts the ROUTE contract —
    // auth-gated, 200, and the view shape the drawer renders.
    console.log("\nOn-demand memory extraction");
    const extract = await f(`/api/chat-sessions/${encodeURIComponent(chatId)}/memory/extract`, { method: "POST", headers: { Origin: BASE } });
    check("POST /memory/extract (authed) → 200", extract.status === 200, `status ${extract.status}`);
    const exView = extract.status === 200 ? await extract.json() : {};
    check(
      "extract returns the memoryView shape (cast/places/facts + memoryEnabled)",
      Array.isArray(exView.cast) && Array.isArray(exView.places) && Array.isArray(exView.facts) && typeof exView.memoryEnabled === "boolean",
      JSON.stringify(Object.keys(exView))
    );
    // withUser must block an unauthenticated hit (no cookie jar) — a bare POST 401s.
    const noAuth = await fetch(`${BASE}/api/chat-sessions/${encodeURIComponent(chatId)}/memory/extract`, { method: "POST", headers: { Origin: BASE } });
    check("POST /memory/extract without a session → 401", noAuth.status === 401, `status ${noAuth.status}`);
  }
}

async function main() {
  loadEnvLocal();
  let server = null;
  try {
    if (!EXTERNAL) {
      server = bootServer();
      const up = await waitForServer();
      if (!up) {
        console.log("  \x1b[31m✗ server did not become ready in time\x1b[0m");
        process.exitCode = 2;
        return;
      }
    } else {
      const up = await waitForServer(5000);
      if (!up) {
        console.log(`  \x1b[33m⊘ SKIP\x1b[0m no server reachable at ${BASE}`);
        return;
      }
    }
    await runSmoke();
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await cleanupUser().catch((e) => console.error("cleanup failed:", e));
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
  }

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exitCode = fail === 0 && pass > 0 ? 0 : 1;
}

main();
