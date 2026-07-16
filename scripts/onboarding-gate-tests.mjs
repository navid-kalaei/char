// Regression test for the onboarding / demographics (age) gate and the 18+-only
// platform invariant, over the real HTTP stack. Guards:
//   - the bug where a freshly signed-up user landed on Discover (`/`, the
//     post-auth default) instead of /onboarding (gate lived only in (app));
//   - the 18+ floor at EVERY birthdate write path (/api/onboarding AND the
//     generic Better Auth /api/auth/update-user + sign-up field smuggling);
//   - birthdate immutability (no self-aging-up via update-user);
//   - the stored-minor lockout (pages 307 → /eighteen-plus, APIs 403);
//   - the per-visit consent modal marker + the public /terms and /eighteen-plus.
//
//   npm run test:onboarding
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR (like
// e2e-smoke / two-factor-tests), so the user's running dev server is untouched.
// Set CHAR_BASE=<url> to run against an already-running server instead.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";

const PORT = Number(process.env.ONBOARD_PORT ?? 3196);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `onboard-${RUN}@local.dev`;
const SMUGGLE_EMAIL = `onboard-${RUN}-smuggle@local.dev`;
const PASSWORD = "password12345";

// A birthdate that is unambiguously under 18 whenever the test runs.
function minorBirthdate() {
  const d = new Date();
  return `${d.getUTCFullYear() - 10}-01-01`;
}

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

function client(initial = "") {
  let cookie = initial;
  return {
    async fetch(path, opts = {}) {
      const headers = { ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${path}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
  };
}

const json = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function waitForServer(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-onboard)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-onboard",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    await pool
      .query(`DELETE FROM "user" WHERE email LIKE $1`, [`onboard-${RUN}%@local.dev`])
      .catch(() => {});
  } finally {
    await pool.end().catch(() => {});
  }
}

function redirectsTo(res, target) {
  return res.status === 307 && (res.headers.get("location") ?? "").startsWith(target);
}

async function run() {
  console.log(`\nOnboarding gate → ${BASE}\n`);

  // Logged-out: Discover is public.
  const anon = client();
  const anonHome = await anon.fetch("/");
  check("logged-out user can see Discover at / (200)", anonHome.status === 200, `status ${anonHome.status}`);

  // ── Per-visit consent modal (ConsentGate) ─────────────────────────────────
  // No consent cookie → the blocking modal is in the SSR HTML; with the cookie
  // it isn't. The marker is the dialog's aria-labelledby id.
  const anonHtml = await anonHome.text();
  check(
    "🔒 consent modal is in the SSR HTML without char_consent",
    anonHtml.includes("consent-gate-title"),
    "marker consent-gate-title not found"
  );
  const consentedHome = await fetch(`${BASE}/`, { headers: { Cookie: "char_consent=1" } });
  const consentedHtml = await consentedHome.text();
  check(
    "consent modal absent once char_consent=1",
    consentedHome.status === 200 && !consentedHtml.includes("consent-gate-title"),
    `status ${consentedHome.status}`
  );

  // Consent-exempt public legal/exit pages.
  const terms = await fetch(`${BASE}/terms`, { redirect: "manual" });
  check("logged-out /terms is reachable (200)", terms.status === 200, `status ${terms.status}`);
  const exitPage = await fetch(`${BASE}/eighteen-plus`, { redirect: "manual" });
  check("logged-out /eighteen-plus is reachable (200)", exitPage.status === 200, `status ${exitPage.status}`);

  // Fresh signup → no demographics yet.
  const u = client();
  const su = await u.fetch("/api/auth/sign-up/email", json({ email: EMAIL, password: PASSWORD, name: "Onboard" }));
  check("sign-up succeeds", su.status === 200, `status ${su.status}`);

  // THE regression: an authed user without birthdate/gender must be gated at /
  // (the post-auth landing), not shown Discover.
  const homeGated = await u.fetch("/");
  check("🔒 un-onboarded user is redirected from / to /onboarding (307)", redirectsTo(homeGated, "/onboarding"), `status ${homeGated.status} loc ${homeGated.headers.get("location")}`);

  // The gate also holds on (app) routes (unchanged behavior).
  for (const path of ["/library", "/chats", "/personas"]) {
    const r = await u.fetch(path);
    check(`un-onboarded user is redirected from ${path} to /onboarding`, redirectsTo(r, "/onboarding"), `status ${r.status} loc ${r.headers.get("location")}`);
  }

  // And on the routes OUTSIDE the (app)/(public) groups that act on user data:
  // /chat (its own layout gate) and /start (a proxy-public page that self-gates).
  // The gate must fire before any character resolution, so a bogus id is fine.
  const chatGated = await u.fetch("/chat/nonexistent-id");
  check("🔒 un-onboarded user is redirected from /chat/* to /onboarding", redirectsTo(chatGated, "/onboarding"), `status ${chatGated.status} loc ${chatGated.headers.get("location")}`);
  const startGated = await u.fetch("/start/nonexistent-id");
  check("🔒 un-onboarded user is redirected from /start/* to /onboarding", redirectsTo(startGated, "/onboarding"), `status ${startGated.status} loc ${startGated.headers.get("location")}`);

  // ── 18+ floor at every birthdate write path ───────────────────────────────
  // Under-18 onboarding is rejected (validateBirthdate's floor).
  const minorSave = await u.fetch("/api/onboarding", json({ birthdate: minorBirthdate(), gender: "male" }));
  check("🔒 under-18 POST /api/onboarding is rejected (400)", minorSave.status === 400, `status ${minorSave.status}`);

  // The generic Better Auth endpoint can't sidestep the floor either (field
  // validator in auth.ts runs inside parseUserInput on update).
  const minorUpdate = await u.fetch("/api/auth/update-user", json({ birthdate: minorBirthdate() }));
  check("🔒 under-18 birthdate via /api/auth/update-user is rejected (400)", minorUpdate.status === 400, `status ${minorUpdate.status}`);

  // Complete onboarding, then / becomes reachable.
  const save = await u.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "male" }));
  check("POST /api/onboarding saves demographics", save.status >= 200 && save.status < 300, `status ${save.status} ${await save.clone().text().catch(() => "")}`);

  const homeOk = await u.fetch("/");
  check("onboarded user reaches Discover at / (200)", homeOk.status === 200, `status ${homeOk.status} loc ${homeOk.headers.get("location")}`);
  const libOk = await u.fetch("/library");
  check("onboarded user reaches /library (200)", libOk.status === 200, `status ${libOk.status} loc ${libOk.headers.get("location")}`);

  // Birthdate immutability: once stored, update-user can't change it (a stored
  // minor must not be able to self-age-up; hook in auth.ts databaseHooks).
  const ageUp = await u.fetch("/api/auth/update-user", json({ birthdate: "1990-01-01" }));
  check("🔒 changing a stored birthdate via update-user is rejected (400)", ageUp.status === 400, `status ${ageUp.status}`);

  // Sign-up field smuggling: a birthdate in the sign-up body must not land an
  // under-18 value (the field validator runs on create too).
  const smuggler = client();
  const smuggleRes = await smuggler.fetch(
    "/api/auth/sign-up/email",
    json({ email: SMUGGLE_EMAIL, password: PASSWORD, name: "Smuggle", birthdate: minorBirthdate() })
  );
  let smuggleBlocked = smuggleRes.status >= 400;
  if (!smuggleBlocked && process.env.DATABASE_URL) {
    // If sign-up ignored the extra field instead of rejecting, the stored
    // birthdate must be NULL — either way the minor value must not persist.
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      const r = await pool.query(`SELECT birthdate FROM "user" WHERE email = $1`, [SMUGGLE_EMAIL]);
      smuggleBlocked = r.rows.length > 0 && r.rows[0].birthdate == null;
    } finally {
      await pool.end().catch(() => {});
    }
  }
  check("🔒 under-18 birthdate smuggled into sign-up does not persist", smuggleBlocked, `signup status ${smuggleRes.status}`);

  // ── Stored-minor lockout (pre-existing under-18 account) ─────────────────
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m stored-minor lockout tests (no DATABASE_URL)");
    return;
  }
  {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      await pool.query(`UPDATE "user" SET birthdate = $1 WHERE email = $2`, [minorBirthdate(), EMAIL]);
    } finally {
      await pool.end().catch(() => {});
    }
  }
  // Fresh sign-in so the session (and its cookie cache) reflects the SQL edit.
  const m = client();
  const signin = await m.fetch("/api/auth/sign-in/email", json({ email: EMAIL, password: PASSWORD }));
  check("minor account can still authenticate (lockout is at the gates)", signin.status === 200, `status ${signin.status}`);

  for (const path of ["/", "/library", "/chat/nonexistent-id", "/start/nonexistent-id", "/onboarding"]) {
    const r = await m.fetch(path);
    check(`🔒 minor is redirected from ${path} to /eighteen-plus`, redirectsTo(r, "/eighteen-plus"), `status ${r.status} loc ${r.headers.get("location")}`);
  }

  // APIs refuse too — a live minor session must not reach content/billing.
  const minorChat = await m.fetch("/api/chat", json({}));
  const minorChatBody = await minorChat.json().catch(() => ({}));
  check("🔒 minor POST /api/chat → 403 age_restricted", minorChat.status === 403 && minorChatBody.code === "age_restricted", `status ${minorChat.status} code ${minorChatBody.code}`);
  const minorOnboard = await m.fetch("/api/onboarding", json({ birthdate: "1990-01-01", gender: "male" }));
  check("🔒 minor POST /api/onboarding → 403 (no aging-up)", minorOnboard.status === 403, `status ${minorOnboard.status}`);
  const minorTopup = await m.fetch("/api/billing/topup/create", json({ amountUsd: 10 }));
  check("🔒 minor POST /api/billing/topup/create → 403", minorTopup.status === 403, `status ${minorTopup.status}`);
  const minorSettings = await m.fetch("/api/settings");
  check("🔒 minor GET /api/settings → 403", minorSettings.status === 403, `status ${minorSettings.status}`);

  // The exit page itself stays reachable for the locked-out account.
  const minorExit = await m.fetch("/eighteen-plus");
  check("minor can load /eighteen-plus (200)", minorExit.status === 200, `status ${minorExit.status}`);
}

async function main() {
  loadEnvLocal();
  let server = null;
  try {
    if (!EXTERNAL) {
      server = bootServer();
      if (!(await waitForServer())) {
        console.log("  \x1b[31m✗ server did not become ready\x1b[0m");
        process.exitCode = 2;
        return;
      }
    } else if (!(await waitForServer(5000))) {
      console.log(`  \x1b[33m⊘ SKIP\x1b[0m no server at ${BASE}`);
      return;
    }
    await run();
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await cleanup().catch((e) => console.error("cleanup failed:", e));
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
  }
  console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m`);
  if (fail > 0) process.exitCode = 1;
}

main();
