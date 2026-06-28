// Regression test for the onboarding / demographics (age) gate, over the real
// HTTP stack. Guards the bug where a freshly signed-up user landed on Discover
// (`/`, the post-auth default) instead of being sent to /onboarding, because the
// gate lived only in the (app) layout and `/` is a (public) route.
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
    await pool.query(`DELETE FROM "user" WHERE email = $1`, [EMAIL]).catch(() => {});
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

  // Complete onboarding, then / becomes reachable.
  const save = await u.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "male" }));
  check("POST /api/onboarding saves demographics", save.status >= 200 && save.status < 300, `status ${save.status} ${await save.clone().text().catch(() => "")}`);

  const homeOk = await u.fetch("/");
  check("onboarded user reaches Discover at / (200)", homeOk.status === 200, `status ${homeOk.status} loc ${homeOk.headers.get("location")}`);
  const libOk = await u.fetch("/library");
  check("onboarded user reaches /library (200)", libOk.status === 200, `status ${libOk.status} loc ${libOk.headers.get("location")}`);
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
