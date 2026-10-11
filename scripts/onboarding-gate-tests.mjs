// Regression test for the onboarding / demographics (age) gate and the 18+-only
// platform invariant, over the real HTTP stack. Guards:
//   - the bug where a freshly signed-up user landed on Discover (`/`, the
//     post-auth default) instead of /onboarding (gate lived only in (app));
//   - the 18+ floor at EVERY birthdate write path (/api/onboarding AND the
//     generic Better Auth /api/auth/update-user + sign-up field smuggling);
//   - birthdate immutability (no self-aging-up via update-user);
//   - the stored-minor lockout (pages 307 → /eighteen-plus, APIs 403);
//   - the per-visit consent modal marker + the public /terms and /eighteen-plus;
//   - the community @handle step (slice 1a): the gate fires while `handle IS NULL`
//     across every mount, the claim route's set-once + case-insensitive
//     uniqueness, cross-user isolation, that no Better-Auth write path can set a
//     handle, and that claiming clears the 5-minute session cookie cache (else the
//     gate would keep bouncing the user for minutes after a successful claim).
//
//   npm run test:onboarding
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR (like
// e2e-smoke / two-factor-tests), so the user's running dev server is untouched.
// Set CHAR_BASE=<url> to run against an already-running server instead.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";

const PORT = Number(process.env.ONBOARD_PORT ?? 3196);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const EMAIL = `onboard-${RUN}@local.dev`;
const SMUGGLE_EMAIL = `onboard-${RUN}-smuggle@local.dev`;
const HANDLE_SMUGGLE_EMAIL = `onboard-${RUN}-hsmuggle@local.dev`;
const RIVAL_EMAIL = `onboard-${RUN}-rival@local.dev`;
const PASSWORD = "password12345";
// Run-unique handles (handles are permanent — a fixed one would collide with the
// previous run's leftovers). `t<epoch-ms>` is 14 chars of [a-z0-9_].
const HANDLE = `t${RUN}`;
const RIVAL_HANDLE = `t${RUN}b`;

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

// The welcome mail fires on onboarding completion. The booted server writes
// every send to this sink ({to, subject} per line — never a body), which is the
// only way to assert "sent exactly once" rather than "didn't throw". Against an
// external server (CHAR_BASE) the sink isn't ours, so those checks are skipped.
const EMAIL_LOG = path.join(os.tmpdir(), `char-onboard-mail-${RUN}.jsonl`);
const WELCOME_SUBJECT = "Welcome to Char — you're in";
function welcomesFor(email) {
  let raw = "";
  try {
    raw = readFileSync(EMAIL_LOG, "utf8");
  } catch {
    return [];
  }
  return raw
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === email && m.subject === WELCOME_SUBJECT);
}
// The send is fire-and-forget off the route, so give it a moment to land.
async function welcomesForSettled(email, expected) {
  for (let i = 0; i < 30; i++) {
    const got = welcomesFor(email);
    if (got.length >= expected) return got;
    await new Promise((r) => setTimeout(r, 100));
  }
  return welcomesFor(email);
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
      CHAR_FAKE_EMAIL_LOG: EMAIL_LOG,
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
function nextOf(res) {
  return new URL(res.headers.get("location") ?? "/", BASE).searchParams.get("next");
}

async function run() {
  console.log(`\nOnboarding gate → ${BASE}\n`);

  // Logged-out: Discover is public.
  const anon = client();
  const anonHome = await anon.fetch("/");
  check("logged-out user can see Discover at / (200)", anonHome.status === 200, `status ${anonHome.status}`);

  // The proxy's own bounce carries path + query, so the page comes back the same.
  const anonGated = await anon.fetch("/personas?sort=name");
  check("🔒 logged-out /personas?sort=name → /login carrying ?next=/personas?sort=name", redirectsTo(anonGated, "/login") && nextOf(anonGated) === "/personas?sort=name", `status ${anonGated.status} loc ${anonGated.headers.get("location")}`);
  // A cookie that is PRESENT but invalid passes the proxy and is rejected by the
  // server guard — which must still return the user to the page they asked for.
  const expired = await anon.fetch("/personas", { headers: { Cookie: "char.session_token=expired-or-garbage" } });
  check("🔒 an invalid session cookie → /login carrying ?next=/personas", redirectsTo(expired, "/login") && nextOf(expired) === "/personas", `status ${expired.status} loc ${expired.headers.get("location")}`);
  // The guest studio door for an id the catalog doesn't have: the whole draft
  // (`?to=images&prompt=`) survives the bounce.
  const draft = await anon.fetch("/start/nonexistent-id?to=images&prompt=hello");
  check("🔒 logged-out /start/<unknown>?to=images&prompt= → /login carrying the full URL", redirectsTo(draft, "/login") && nextOf(draft) === "/start/nonexistent-id?to=images&prompt=hello", `status ${draft.status} loc ${draft.headers.get("location")}`);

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
  check("  …bare: / is onboarding's default landing already", nextOf(homeGated) === null, `loc ${homeGated.headers.get("location")}`);

  // The gate also holds on (app) routes (unchanged behavior). `/ideas` and
  // `/settings/connection` are new tree positions from the URL redesign — both
  // are inside (app), and this is what proves it (the route-group trap).
  for (const path of ["/characters", "/chats", "/personas", "/ideas", "/settings/connection"]) {
    const r = await u.fetch(path);
    check(`un-onboarded user is redirected from ${path} to /onboarding`, redirectsTo(r, "/onboarding"), `status ${r.status} loc ${r.headers.get("location")}`);
    // The redirect carries WHERE they were headed, so onboarding returns them
    // there instead of Discover (the guest sidebar's feature links depend on it).
    check(`  …and carries ?next=${path}`, nextOf(r) === path, `loc ${r.headers.get("location")}`);
  }
  // The pathname rides a request header the PROXY stamps; a client-sent value
  // must be overwritten, never trusted (it would become an open-redirect seam).
  const spoofed = await u.fetch("/personas", { headers: { "x-char-pathname": "//evil.example" } });
  check("🔒 a forged x-char-pathname header is ignored", nextOf(spoofed) === "/personas", `loc ${spoofed.headers.get("location")}`);

  // And on the routes OUTSIDE the (app)/(public) groups that act on user data:
  // the whole /chats tree (its own gate layout — index, import AND rooms, which
  // the URL redesign merged into one namespace with THREE shells) and /start (a
  // proxy-public page that self-gates). The gate must fire before any character
  // resolution, so a bogus id is fine.
  const chatGated = await u.fetch("/chats/nonexistent-id");
  check("🔒 un-onboarded user is redirected from /chats/* to /onboarding", redirectsTo(chatGated, "/onboarding"), `status ${chatGated.status} loc ${chatGated.headers.get("location")}`);
  const importGated = await u.fetch("/chats/import");
  check("🔒 un-onboarded user is redirected from /chats/import to /onboarding", redirectsTo(importGated, "/onboarding"), `status ${importGated.status} loc ${importGated.headers.get("location")}`);
  check("  …and carries ?next=/chats/import", nextOf(importGated) === "/chats/import", `loc ${importGated.headers.get("location")}`);
  const startGated = await u.fetch("/start/nonexistent-id");
  check("🔒 un-onboarded user is redirected from /start/* to /onboarding", redirectsTo(startGated, "/onboarding"), `status ${startGated.status} loc ${startGated.headers.get("location")}`);
  check("  …and carries ?next=/start/nonexistent-id", nextOf(startGated) === "/start/nonexistent-id", `loc ${startGated.headers.get("location")}`);

  // ── 18+ floor at every birthdate write path ───────────────────────────────
  // Under-18 onboarding is rejected (validateBirthdate's floor).
  const minorSave = await u.fetch("/api/onboarding", json({ birthdate: minorBirthdate(), gender: "male" }));
  check("🔒 under-18 POST /api/onboarding is rejected (400)", minorSave.status === 400, `status ${minorSave.status}`);

  // The generic Better Auth endpoint can't sidestep the floor either (field
  // validator in auth.ts runs inside parseUserInput on update).
  const minorUpdate = await u.fetch("/api/auth/update-user", json({ birthdate: minorBirthdate() }));
  check("🔒 under-18 birthdate via /api/auth/update-user is rejected (400)", minorUpdate.status === 400, `status ${minorUpdate.status}`);

  // Complete the demographics step. The gate does NOT open yet — the community
  // @handle is the second thing /onboarding owes (needsOnboarding → handle IS NULL).
  const save = await u.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "male" }));
  check("POST /api/onboarding saves demographics", save.status >= 200 && save.status < 300, `status ${save.status} ${await save.clone().text().catch(() => "")}`);

  // ── community @handle step (slice 1a) ─────────────────────────────────────
  // Handle-missing must hold at all FOUR gate mounts, exactly like demographics —
  // the whole point of extending the one predicate instead of adding a fifth gate.
  for (const path of ["/", "/characters", "/chats", "/chats/import", "/chats/nonexistent-id", "/ideas", "/start/nonexistent-id"]) {
    const r = await u.fetch(path);
    check(`🔒 handle-less user is redirected from ${path} to /onboarding`, redirectsTo(r, "/onboarding"), `status ${r.status} loc ${r.headers.get("location")}`);
  }
  // The step itself renders (demographics done → the handle card).
  const handlePage = await u.fetch("/onboarding");
  const handleHtml = handlePage.status === 200 ? await handlePage.text() : "";
  check("handle-less user gets the handle step at /onboarding", handlePage.status === 200 && handleHtml.includes("Choose your handle"), `status ${handlePage.status}`);

  // Unauthenticated callers can't reach the claim route at all.
  const anonClaim = await anon.fetch("/api/community/handle", json({ handle: HANDLE }));
  check("🔒 unauthenticated POST /api/community/handle → 401", anonClaim.status === 401, `status ${anonClaim.status}`);
  const anonCheck = await anon.fetch(`/api/community/handle?handle=${HANDLE}`);
  check("🔒 unauthenticated GET /api/community/handle → 401", anonCheck.status === 401, `status ${anonCheck.status}`);

  // Invalid + reserved handles are refused server-side (never trust the form).
  for (const [label, bad] of [["too short", "ab"], ["symbols", "yuki draws!"], ["reserved", "admin"], ["reserved (mixed case)", "AdMiN"]]) {
    const r = await u.fetch("/api/community/handle", json({ handle: bad }));
    check(`🔒 claiming a ${label} handle → 400`, r.status === 400, `status ${r.status}`);
  }
  const nonString = await u.fetch("/api/community/handle", json({ handle: { evil: true } }));
  check("🔒 claiming a non-string handle → 400", nonString.status === 400, `status ${nonString.status}`);

  // Availability check, then the claim.
  const freeCheck = await u.fetch(`/api/community/handle?handle=${HANDLE}`);
  const freeBody = await freeCheck.json().catch(() => ({}));
  check("GET availability reports a free handle as available", freeCheck.status === 200 && freeBody.available === true, `status ${freeCheck.status} body ${JSON.stringify(freeBody)}`);

  // WELCOME, PART 1: demographics are saved but the handle isn't — not
  // onboarded yet, so no welcome may have gone out.
  if (!EXTERNAL) {
    check("✉ no welcome before the handle is claimed", welcomesFor(EMAIL).length === 0, `${welcomesFor(EMAIL).length} sent`);
  }

  const claim = await u.fetch("/api/community/handle", json({ handle: HANDLE, displayName: "Onboard Tester" }));
  const claimBody = await claim.json().catch(() => ({}));
  check("POST claims the handle", claim.status === 200 && claimBody.handle === HANDLE, `status ${claim.status} body ${JSON.stringify(claimBody)}`);

  // WELCOME, PART 2: the claim completed onboarding → exactly one welcome, to
  // this user, and it's the completion that sends it, not signup.
  if (!EXTERNAL) {
    const welcomes = await welcomesForSettled(EMAIL, 1);
    check("✉ onboarding completion sends the welcome — exactly once", welcomes.length === 1, `${welcomes.length} sent`);
  }

  const takenCheck = await u.fetch(`/api/community/handle?handle=${HANDLE}`);
  const takenBody = await takenCheck.json().catch(() => ({}));
  check("GET availability reports a claimed handle as taken, with suggestions", takenBody.available === false && Array.isArray(takenBody.suggestions) && takenBody.suggestions.length > 0, `body ${JSON.stringify(takenBody)}`);

  // IMMUTABILITY: the UPDATE carries `WHERE handle IS NULL`, so a second claim
  // by the same account matches zero rows however it arrives.
  const reclaim = await u.fetch("/api/community/handle", json({ handle: `${HANDLE}x` }));
  const reclaimBody = await reclaim.json().catch(() => ({}));
  check("🔒 a second claim by the same user → 409 (handle is permanent)", reclaim.status === 409 && reclaimBody.reason === "already_set", `status ${reclaim.status} body ${JSON.stringify(reclaimBody)}`);

  // WELCOME, PART 3: neither a refused re-claim nor a re-post of the same
  // demographics is a transition — still exactly one.
  const repost = await u.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "male" }));
  if (!EXTERNAL) {
    await new Promise((r) => setTimeout(r, 400));
    check(`✉ a re-post of demographics (${repost.status}) and a refused re-claim send no second welcome`, welcomesFor(EMAIL).length === 1, `${welcomesFor(EMAIL).length} sent`);
  }

  // No Better-Auth write path can set or change a handle (`input: false`).
  const authWrite = await u.fetch("/api/auth/update-user", json({ handle: `${HANDLE}z` }));
  check("🔒 handle via /api/auth/update-user is refused", authWrite.status >= 400, `status ${authWrite.status}`);

  // THE COOKIE-CACHE REGRESSION: the session cookie cache (5 min) still held
  // `handle: null` at claim time; the route expires it, so the gate must open
  // IMMEDIATELY rather than minutes later.
  const homeOk = await u.fetch("/");
  check("onboarded user reaches Discover at / (200) right after claiming", homeOk.status === 200, `status ${homeOk.status} loc ${homeOk.headers.get("location")}`);
  for (const path of ["/characters", "/chats", "/chats/import", "/ideas", "/settings/connection"]) {
    const r = await u.fetch(path);
    check(`onboarded user reaches ${path} (200)`, r.status === 200, `status ${r.status} loc ${r.headers.get("location")}`);
  }
  const onboardDone = await u.fetch("/onboarding");
  check("fully-onboarded user is bounced OFF /onboarding", redirectsTo(onboardDone, "/"), `status ${onboardDone.status} loc ${onboardDone.headers.get("location")}`);

  // ── uniqueness + cross-user isolation ────────────────────────────────────
  // A second account may not take the same handle, not even a case variant (the
  // UNIQUE INDEX is on lower(handle)) — and its own row must stay untouched.
  const rival = client();
  const rivalSignup = await rival.fetch("/api/auth/sign-up/email", json({ email: RIVAL_EMAIL, password: PASSWORD, name: "Rival" }));
  check("second account signs up", rivalSignup.status === 200, `status ${rivalSignup.status}`);

  const dupe = await rival.fetch("/api/community/handle", json({ handle: HANDLE }));
  const dupeBody = await dupe.json().catch(() => ({}));
  check("🔒 a second account claiming the same handle → 409 taken", dupe.status === 409 && dupeBody.reason === "taken", `status ${dupe.status} body ${JSON.stringify(dupeBody)}`);
  const dupeCase = await rival.fetch("/api/community/handle", json({ handle: HANDLE.toUpperCase() }));
  check("🔒 a case variant of a claimed handle → 409 taken", dupeCase.status === 409, `status ${dupeCase.status}`);

  // Identity comes from the SESSION: a userId smuggled into the body is ignored,
  // so one user can never write another's handle (the body has no such field).
  if (process.env.DATABASE_URL) {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      const ids = await pool.query(`SELECT id, email, handle FROM "user" WHERE email IN ($1, $2)`, [EMAIL, RIVAL_EMAIL]);
      const victim = ids.rows.find((r) => r.email === EMAIL);
      const attacker = ids.rows.find((r) => r.email === RIVAL_EMAIL);
      check("claimer's row holds the handle", victim?.handle === HANDLE, `handle ${victim?.handle}`);
      check("the other account's handle is still NULL", attacker?.handle == null, `handle ${attacker?.handle}`);

      // Smuggle the victim's id AND a fresh handle: the route must claim for the
      // CALLER (the rival), leaving the victim's permanent handle untouched.
      const smuggle = await rival.fetch("/api/community/handle", json({ userId: victim?.id, id: victim?.id, handle: RIVAL_HANDLE }));
      check("claim with a smuggled userId still succeeds for the CALLER", smuggle.status === 200, `status ${smuggle.status}`);
      const after = await pool.query(`SELECT email, handle FROM "user" WHERE email IN ($1, $2)`, [EMAIL, RIVAL_EMAIL]);
      const victimAfter = after.rows.find((r) => r.email === EMAIL);
      const attackerAfter = after.rows.find((r) => r.email === RIVAL_EMAIL);
      check("🔒 cross-user isolation: the victim's handle is unchanged", victimAfter?.handle === HANDLE, `handle ${victimAfter?.handle}`);
      check("🔒 the smuggled claim landed on the caller's own row", attackerAfter?.handle === RIVAL_HANDLE, `handle ${attackerAfter?.handle}`);
    } finally {
      await pool.end().catch(() => {});
    }
  } else {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m handle isolation DB assertions (no DATABASE_URL)");
  }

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

  // Same smuggling test for the handle: `input: false` makes Better Auth refuse
  // the field outright, so a handle can never be self-assigned at sign-up.
  const handleSmuggler = client();
  const hsRes = await handleSmuggler.fetch(
    "/api/auth/sign-up/email",
    json({ email: HANDLE_SMUGGLE_EMAIL, password: PASSWORD, name: "HSmuggle", handle: `${HANDLE}s` })
  );
  let handleSmuggleBlocked = hsRes.status >= 400;
  if (!handleSmuggleBlocked && process.env.DATABASE_URL) {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      const r = await pool.query(`SELECT handle FROM "user" WHERE email = $1`, [HANDLE_SMUGGLE_EMAIL]);
      handleSmuggleBlocked = r.rows.length > 0 && r.rows[0].handle == null;
    } finally {
      await pool.end().catch(() => {});
    }
  }
  check("🔒 a handle smuggled into sign-up does not persist", handleSmuggleBlocked, `signup status ${hsRes.status}`);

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

  for (const path of ["/", "/characters", "/chats", "/chats/import", "/chats/nonexistent-id", "/ideas", "/settings/connection", "/start/nonexistent-id", "/onboarding"]) {
    const r = await m.fetch(path);
    check(`🔒 minor is redirected from ${path} to /eighteen-plus`, redirectsTo(r, "/eighteen-plus"), `status ${r.status} loc ${r.headers.get("location")}`);
  }

  // APIs refuse too — a live minor session must not reach content/billing.
  // The chat ref is deliberately nonsense: the 18+ lockout lives in `withUser`
  // and fires BEFORE the route resolves its `[id]`, so a minor must be refused
  // without the server ever looking a chat up. A 404 here would mean the gate
  // moved behind resolution.
  const minorChat = await m.fetch("/api/chats/nosuchchat22/messages", json({}));
  const minorChatBody = await minorChat.json().catch(() => ({}));
  check("🔒 minor POST /api/chats/:ref/messages → 403 age_restricted", minorChat.status === 403 && minorChatBody.code === "age_restricted", `status ${minorChat.status} code ${minorChatBody.code}`);
  const minorOnboard = await m.fetch("/api/onboarding", json({ birthdate: "1990-01-01", gender: "male" }));
  check("🔒 minor POST /api/onboarding → 403 (no aging-up)", minorOnboard.status === 403, `status ${minorOnboard.status}`);
  const minorTopup = await m.fetch("/api/billing/topups", json({ amountUsd: 10 }));
  check("🔒 minor POST /api/billing/topups → 403", minorTopup.status === 403, `status ${minorTopup.status}`);
  const minorSettings = await m.fetch("/api/settings");
  check("🔒 minor GET /api/settings → 403", minorSettings.status === 403, `status ${minorSettings.status}`);
  // The 18+ lockout covers the community surface too — a locked-out account must
  // not be able to mint a public identity.
  const minorHandle = await m.fetch("/api/community/handle", json({ handle: `${HANDLE}m` }));
  check("🔒 minor POST /api/community/handle → 403", minorHandle.status === 403, `status ${minorHandle.status}`);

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
