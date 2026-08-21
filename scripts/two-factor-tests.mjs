// Live security + functional test for two-factor auth, over the REAL HTTP stack
// (proxy → Better Auth plugin → Postgres). Mirrors e2e-smoke.mjs: boots its own
// `next dev` on an isolated port + NEXT_DIST_DIR (.next-2fa), disables captcha +
// rate limit for the child, and cleans up its throwaway users at the end.
//
//   npm run test:2fa
//
// What it PROVES (not just status codes — actual behavior):
//   1. Enroll: enable() returns a TOTP secret + backup codes; verifyTotp flips
//      twoFactorEnabled true (we generate real RFC-6238 codes with node:crypto).
//   2. NO BYPASS: after a 2FA user signs in with the correct password ALONE,
//      that cookie cannot reach a protected route (GET /api/personas → 401).
//      Only after completing the TOTP challenge does the session work.
//   3. Backup codes are single-use: a code works once, then is rejected.
//   4. Privilege gate: an admin who hasn't enrolled is blocked from a withAdmin
//      route (403 TwoFactorRequired); after enrolling, the same route returns 200.
//
// Not covered here: email-OTP delivery (no RESEND in test env) — we assert the
// send endpoint is reachable but can't read the emailed code. TOTP is the
// primary method and is fully exercised.
//
// If a server is already running, set CHAR_BASE=<url> to run against it (it must
// have AUTH_DISABLE_RATELIMIT=1, or sign-ups will 429).

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";

const PORT = Number(process.env.TWOFA_PORT ?? 3198);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const EMAIL_USER = `2fa-user-${RUN}@local.dev`;
const EMAIL_ADMIN = `2fa-admin-${RUN}@local.dev`;
const EMAIL_EDGE = `2fa-edge-${RUN}@local.dev`;
const EMAIL_ELEV = `2fa-elev-${RUN}@local.dev`;
const EMAIL_SMUGGLE = `2fa-smuggle-${RUN}@local.dev`;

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

// ── TOTP (RFC 6238) — generate valid codes from the enrollment secret ─────────
function base32Decode(s) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let val = 0;
  const out = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) {
    const idx = A.indexOf(c);
    if (idx < 0) continue;
    val = (val << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totp(secretB32, { digits = 6, period = 30, t = Date.now() } = {}) {
  const key = base32Decode(secretB32);
  let counter = Math.floor(t / 1000 / period);
  const buf = Buffer.alloc(8);
  for (let i = 7; i >= 0; i--) {
    buf[i] = counter & 0xff;
    counter = Math.floor(counter / 256);
  }
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0xf;
  const bin =
    ((hmac[off] & 0x7f) << 24) |
    ((hmac[off + 1] & 0xff) << 16) |
    ((hmac[off + 2] & 0xff) << 8) |
    (hmac[off + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, "0");
}

function parseTotpUri(uri) {
  const u = new URL(uri);
  return {
    secret: u.searchParams.get("secret"),
    digits: Number(u.searchParams.get("digits") || 6),
    period: Number(u.searchParams.get("period") || 30),
  };
}

// ── HTTP client with a per-flow cookie jar ───────────────────────────────────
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

function client(initialCookie = "") {
  let cookie = initialCookie;
  return {
    get cookie() {
      return cookie;
    },
    async fetch(path, opts = {}) {
      const headers = { ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${path}`, { ...opts, headers });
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

async function signUp(c, email) {
  return c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name: email }));
}
async function signInPassword(c, email) {
  return c.fetch("/api/auth/sign-in/email", json({ email, password: PASSWORD }));
}

/** Enroll the (already signed-in) client in 2FA. Returns {secret, digits, period, backupCodes}. */
async function enroll(c) {
  const res = await c.fetch("/api/auth/two-factor/enable", json({ password: PASSWORD }));
  const body = await res.json().catch(() => ({}));
  const totpURI = body.totpURI ?? body.totpUri ?? body?.data?.totpURI;
  const backupCodes = body.backupCodes ?? body?.data?.backupCodes ?? [];
  if (!totpURI) throw new Error(`enable() returned no totpURI: ${res.status} ${JSON.stringify(body)}`);
  const parsed = parseTotpUri(totpURI);
  // Verify once to actually flip twoFactorEnabled = true.
  const code = totp(parsed.secret, parsed);
  const vr = await c.fetch("/api/auth/two-factor/verify-totp", json({ code }));
  if (!vr.ok) throw new Error(`verify-totp during enroll failed: ${vr.status} ${await vr.text()}`);
  return { ...parsed, backupCodes };
}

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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-2fa)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-2fa",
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

async function withPool(fn) {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    return await fn(pool);
  } finally {
    await pool.end().catch(() => {});
  }
}

async function promoteToAdmin(email) {
  await withPool((pool) => pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [email]));
}

/** The internal uuid for an email — used to prove it is NOT an id the admin
 *  surfaces accept (§10 A2: one id currency, the short ref). */
async function uuidOf(email) {
  return withPool(async (pool) => {
    const { rows } = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
    return rows[0]?.id ?? null;
  });
}

/** Read the DB-of-record `role` for an email (source of truth, past any client typing). */
async function roleOf(email) {
  return withPool(async (pool) => {
    const { rows } = await pool.query(`SELECT role FROM "user" WHERE email = $1`, [email]);
    return rows[0]?.role ?? null;
  });
}

/**
 * The 2FA email OTP is stored server-side (Better Auth `verification` table,
 * identifier `2fa-otp-<key>`, value `<code>:<attempts>`, storeOTP defaults to
 * "plain"). We read the just-issued code from there — it is the EXACT code that
 * was emailed (storeOTP stores `code`; sendOTP sends the same `code`), so this
 * proves the full email path end-to-end without needing an inbox API. */
async function latestEmailOtp() {
  return withPool(async (pool) => {
    const { rows } = await pool.query(
      `SELECT value FROM verification WHERE identifier LIKE '2fa-otp-%' ORDER BY "createdAt" DESC LIMIT 1`
    );
    const v = rows[0]?.value;
    return v ? String(v).split(":")[0] : null;
  });
}

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  await withPool(async (pool) => {
    for (const email of [EMAIL_USER, EMAIL_ADMIN, EMAIL_EDGE, EMAIL_ELEV, EMAIL_SMUGGLE]) {
      const { rows } = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
      const id = rows[0]?.id;
      if (!id) continue;
      for (const t of ["user_settings", "user_personas"]) {
        await pool.query(`DELETE FROM ${t} WHERE id = $1`, [id]).catch(() => {});
      }
      // twoFactor / account / session cascade off "user"; delete the user last.
      await pool.query(`DELETE FROM "user" WHERE id = $1`, [id]).catch(() => {});
    }
  });
}

// ── Tests ────────────────────────────────────────────────────────────────────
async function run() {
  // ── 1. Enroll (TOTP) ───────────────────────────────────────────────────────
  console.log("\n1. Enrollment (authenticator app / TOTP)");
  const a = client();
  const su = await signUp(a, EMAIL_USER);
  check("sign-up succeeds", su.ok, `status ${su.status}`);

  const before = await (await a.fetch("/api/auth/get-session")).json().catch(() => ({}));
  check("new user starts with 2FA off", before?.user?.twoFactorEnabled !== true);

  const enrollRes = await a.fetch("/api/auth/two-factor/enable", json({ password: PASSWORD }));
  const enrollBody = await enrollRes.json().catch(() => ({}));
  const totpURI = enrollBody.totpURI ?? enrollBody?.data?.totpURI;
  const backupCodes = enrollBody.backupCodes ?? enrollBody?.data?.backupCodes ?? [];
  check("enable() returns a TOTP secret", typeof totpURI === "string" && totpURI.includes("secret="), `status ${enrollRes.status}`);
  check("enable() returns backup codes", Array.isArray(backupCodes) && backupCodes.length > 0, `got ${backupCodes.length}`);

  const parsed = parseTotpUri(totpURI);
  const verifyEnroll = await a.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));
  check("verifyTotp with a valid generated code → 200", verifyEnroll.ok, `status ${verifyEnroll.status} ${await verifyEnroll.clone().text().catch(() => "")}`);

  const wrong = client();
  await signInPassword(wrong, EMAIL_USER); // gets a fresh 2FA-pending cookie
  const badVerify = await wrong.fetch("/api/auth/two-factor/verify-totp", json({ code: "000000" }));
  check("verifyTotp with a WRONG code is rejected", !badVerify.ok, `status ${badVerify.status}`);

  const after = await (await a.fetch("/api/auth/get-session")).json().catch(() => ({}));
  check("twoFactorEnabled is now true", after?.user?.twoFactorEnabled === true, JSON.stringify(after?.user?.twoFactorEnabled));

  // ── 2. No bypass: password alone cannot reach protected data ────────────────
  console.log("\n2. No bypass — password alone is not enough");
  const login = client();
  const pwOnly = await signInPassword(login, EMAIL_USER);
  const pwBody = await pwOnly.json().catch(() => ({}));
  check(
    "password sign-in for a 2FA user signals a second factor (twoFactorRedirect)",
    pwBody?.twoFactorRedirect === true || pwBody?.data?.twoFactorRedirect === true || pwBody?.redirect === true,
    JSON.stringify(pwBody).slice(0, 160)
  );

  const blocked = await login.fetch("/api/personas");
  check(
    "🔒 protected route is BLOCKED with the password-only cookie (401)",
    blocked.status === 401,
    `status ${blocked.status} — a non-401 here would be an auth-bypass`
  );

  // Now complete the TOTP challenge on that same pending session.
  const finish = await login.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));
  check("completing the TOTP challenge → 200", finish.ok, `status ${finish.status}`);
  const allowed = await login.fetch("/api/personas");
  check("protected route works AFTER the second factor (200)", allowed.status === 200, `status ${allowed.status}`);

  // ── 3. Backup codes are single-use ─────────────────────────────────────────
  console.log("\n3. Backup codes are single-use");
  const oneCode = backupCodes[0];
  const b1 = client();
  await signInPassword(b1, EMAIL_USER);
  const useOnce = await b1.fetch("/api/auth/two-factor/verify-backup-code", json({ code: oneCode }));
  check("a backup code works once → 200", useOnce.ok, `status ${useOnce.status} ${await useOnce.clone().text().catch(() => "")}`);

  const b2 = client();
  await signInPassword(b2, EMAIL_USER);
  const useTwice = await b2.fetch("/api/auth/two-factor/verify-backup-code", json({ code: oneCode }));
  check("🔒 the SAME backup code is rejected the second time", !useTwice.ok, `status ${useTwice.status} — reuse would be a security hole`);

  // ── 4. Email-OTP fallback — full path (send via Resend → capture → verify) ──
  console.log("\n4. Email-OTP fallback (authenticator alternative)");
  const e = client();
  await signInPassword(e, EMAIL_USER); // 2FA-pending session
  const sendOtp = await e.fetch("/api/auth/two-factor/send-otp", json({}));
  check("send-otp → 200 (Resend accepted the email handoff)", sendOtp.status === 200, `status ${sendOtp.status} ${await sendOtp.clone().text().catch(() => "")}`);
  const emailedCode = await latestEmailOtp();
  check("a 6-digit one-time code was generated + stored", !!emailedCode && /^\d{6}$/.test(emailedCode), String(emailedCode));
  // Wrong code first — must be rejected.
  const otpBad = await e.fetch("/api/auth/two-factor/verify-otp", json({ code: "000000" }));
  check("verify-otp with a WRONG email code is rejected", !otpBad.ok, `status ${otpBad.status}`);
  // The real emailed code completes the login.
  const otpGood = await e.fetch("/api/auth/two-factor/verify-otp", json({ code: emailedCode }));
  check("verify-otp with the EMAILED code → 200", otpGood.ok, `status ${otpGood.status} ${await otpGood.clone().text().catch(() => "")}`);
  const emailAllowed = await e.fetch("/api/personas");
  check("protected route works after email-code login (200)", emailAllowed.status === 200, `status ${emailAllowed.status}`);

  // ── 4b. Trust this device for 30 days — skips 2FA on the same browser ────────
  console.log("\n4b. Trust this device");
  const t = client();
  await signInPassword(t, EMAIL_USER); // pending
  await t.fetch("/api/auth/two-factor/send-otp", json({}));
  const trustCode = await latestEmailOtp();
  const trusted = await t.fetch("/api/auth/two-factor/verify-otp", json({ code: trustCode, trustDevice: true }));
  check("verify with trustDevice:true → 200", trusted.ok, `status ${trusted.status}`);
  // Sign out (drops the session cookie) but keep the trust-device cookie in the jar.
  await t.fetch("/api/auth/sign-out", json({}));
  const reLogin = await signInPassword(t, EMAIL_USER);
  const reBody = await reLogin.json().catch(() => ({}));
  const stillChallenged = reBody?.twoFactorRedirect === true || reBody?.data?.twoFactorRedirect === true;
  check("a trusted device skips the second factor on next sign-in", !stillChallenged, JSON.stringify(reBody).slice(0, 160));
  const trustedAccess = await t.fetch("/api/personas");
  check("protected route works directly on a trusted device (200)", trustedAccess.status === 200, `status ${trustedAccess.status}`);

  // ── 5. Privilege gate: un-enrolled admin is blocked ─────────────────────────
  console.log("\n5. Admin enforcement (required for admins)");
  const adminC = client();
  const asu = await signUp(adminC, EMAIL_ADMIN);
  check("admin user signs up", asu.ok, `status ${asu.status}`);
  await promoteToAdmin(EMAIL_ADMIN);
  // Re-sign-in so the session reflects the new admin role (not 2FA-enrolled yet).
  const adminLogin = client();
  await signInPassword(adminLogin, EMAIL_ADMIN);
  const adminBlocked = await adminLogin.fetch("/api/admin/users");
  const adminBlockedBody = await adminBlocked.json().catch(() => ({}));
  check(
    "🔒 un-enrolled ADMIN is blocked from a withAdmin route (403)",
    adminBlocked.status === 403,
    `status ${adminBlocked.status}`
  );
  check(
    "the 403 is specifically TwoFactorRequired (not a generic forbidden)",
    adminBlockedBody?.error === "TwoFactorRequired",
    JSON.stringify(adminBlockedBody)
  );

  // 🔒 Admin ELEVATION on a getSession route (not withAdmin) must ALSO require
  // 2FA: an un-enrolled admin writing an admin-only setting key must be treated
  // as a normal user (key dropped). Write a sentinel now while un-enrolled...
  const SENTINEL = `unenrolled-admin-${RUN}`;
  await adminLogin.fetch("/api/settings", { ...json({ systemPrompt: SENTINEL }), method: "PUT" });

  // Enroll the admin, then the same route must open up.
  await enroll(adminLogin);
  const adminAllowed = await adminLogin.fetch("/api/admin/users");
  check("admin route works once the admin has enrolled in 2FA (200)", adminAllowed.status === 200, `status ${adminAllowed.status}`);

  // §10 A2: admin routes address an account by `user.short_id`. An unknown ref
  // must 404 — never fall through to an UNSCOPED read of everyone's data, which
  // is what a missing resolve-or-404 would silently produce here.
  const ghostBilling = await adminLogin.fetch("/api/admin/users/zzzzzzzzzzzz/billing");
  check(
    "🔒 an unknown user ref on an admin route → 404, not an unscoped read",
    ghostBilling.status === 404,
    `status ${ghostBilling.status}`,
  );
  const ghostExport = await adminLogin.fetch("/api/admin/users/zzzzzzzzzzzz/chats/export");
  check("🔒 …same for the chat export door", ghostExport.status === 404, `status ${ghostExport.status}`);
  // The uuid is not an id this surface accepts either (the two-tier scheme is gone).
  const adminUuid = await uuidOf(EMAIL_ADMIN);
  const uuidBilling = await adminLogin.fetch(
    `/api/admin/users/${encodeURIComponent(adminUuid)}/billing`,
  );
  check(
    "🔒 the internal uuid is a 404 on the admin door (one id currency)",
    uuidBilling.status === 404,
    `status ${uuidBilling.status}`,
  );

  // ...now (as an active admin) confirm that un-enrolled write never landed.
  const settingsNow = await (await adminLogin.fetch("/api/settings")).json().catch(() => ({}));
  check(
    "🔒 un-enrolled admin's write to an admin-only setting was DROPPED (isActiveAdmin)",
    settingsNow?.settings?.systemPrompt !== SENTINEL,
    `systemPrompt=${JSON.stringify(settingsNow?.settings?.systemPrompt)}`
  );

  // ── 6. Failure & edge cases ─────────────────────────────────────────────────
  console.log("\n6. Failure & edge cases");

  // 6a. The verify endpoints require the temporary two-factor cookie. A direct
  // hit with no cookie (the /two-factor page is public) must do nothing.
  const noCookie = client();
  for (const ep of ["verify-totp", "verify-otp", "verify-backup-code"]) {
    const r = await noCookie.fetch(`/api/auth/two-factor/${ep}`, json({ code: "123456" }));
    check(`🔒 ${ep} with NO two-factor cookie is rejected`, !r.ok, `status ${r.status}`);
  }

  // 6b. A wrong code then the right code: a single typo is not a lockout.
  const retry = client();
  await signInPassword(retry, EMAIL_USER);
  const wrong1 = await retry.fetch("/api/auth/two-factor/verify-totp", json({ code: "000000" }));
  check("wrong TOTP is rejected", !wrong1.ok, `status ${wrong1.status}`);
  const right1 = await retry.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));
  check("a correct TOTP still works after one wrong attempt (no lockout)", right1.ok, `status ${right1.status}`);

  // 6c. A wrong password cannot disable 2FA (defends a hijacked session).
  const dis = client();
  await signInPassword(dis, EMAIL_USER);
  await dis.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) })); // full session
  const badDisable = await dis.fetch("/api/auth/two-factor/disable", json({ password: "not-the-password" }));
  check("🔒 disable with WRONG password is rejected", !badDisable.ok, `status ${badDisable.status}`);
  const stillOn = await (await dis.fetch("/api/auth/get-session")).json().catch(() => ({}));
  check("2FA is still ON after a failed disable", stillOn?.user?.twoFactorEnabled === true, JSON.stringify(stillOn?.user?.twoFactorEnabled));

  // 6d. A wrong password cannot enable 2FA (fresh email/password user).
  const edge = client();
  await signUp(edge, EMAIL_EDGE);
  const badEnable = await edge.fetch("/api/auth/two-factor/enable", json({ password: "not-the-password" }));
  check("🔒 enable with WRONG password is rejected", !badEnable.ok, `status ${badEnable.status}`);
  const edgeSession = await (await edge.fetch("/api/auth/get-session")).json().catch(() => ({}));
  check("2FA stays OFF after a failed enable", edgeSession?.user?.twoFactorEnabled !== true);

  // 6e. A never-issued backup code is rejected.
  const fakeBackup = client();
  await signInPassword(fakeBackup, EMAIL_USER);
  const badBackup = await fakeBackup.fetch("/api/auth/two-factor/verify-backup-code", json({ code: "00000-00000" }));
  check("🔒 a never-issued backup code is rejected", !badBackup.ok, `status ${badBackup.status}`);

  // 6f. Email-OTP attempt lockout: repeated wrong codes exhaust the OTP so even
  // the correct one stops working until a new code is sent (anti-brute-force).
  const lock = client();
  await signInPassword(lock, EMAIL_USER);
  await lock.fetch("/api/auth/two-factor/send-otp", json({}));
  const realOtp = await latestEmailOtp();
  let exhaustedRejected = false;
  for (let i = 0; i < 6; i++) {
    const r = await lock.fetch("/api/auth/two-factor/verify-otp", json({ code: "000000" }));
    if (!r.ok) exhaustedRejected = true;
  }
  check("repeated wrong email codes are rejected", exhaustedRejected);
  const afterLock = await lock.fetch("/api/auth/two-factor/verify-otp", json({ code: realOtp ?? "000000" }));
  check("🔒 the correct email code FAILS after attempts are exhausted (lockout)", !afterLock.ok, `status ${afterLock.status}`);
  // Recovery: a freshly sent code works again.
  await lock.fetch("/api/auth/two-factor/send-otp", json({}));
  const freshOtp = await latestEmailOtp();
  const recovered = await lock.fetch("/api/auth/two-factor/verify-otp", json({ code: freshOtp ?? "" }));
  check("a newly sent email code works after a lockout (recovery)", recovered.ok, `status ${recovered.status}`);

  // ── 7. `role` is server-controlled — a normal user can't self-elevate ────────
  // The single most important property behind item #19: `role` is a plugin-managed
  // field (Better Auth `admin` plugin), NOT a user-writable additionalField like
  // birthdate/gender (input:true). So it must be un-settable through BOTH the
  // signup body and updateUser. The DB `role` column is the source of truth here,
  // read directly past any client/session typing.
  console.log("\n7. Role is server-controlled (input:false — no self-elevation)");

  // Create a normal user the ordinary way (no role in the body — guaranteed to
  // work), then try to elevate that real, authenticated session.
  const elev = client();
  const elevSignup = await signUp(elev, EMAIL_ELEV);
  check("a normal signup (no role) creates the user", elevSignup.ok, `status ${elevSignup.status}`);
  check(
    "the new user's DB role is 'user' (not admin)",
    (await roleOf(EMAIL_ELEV)) === "user",
    `db role=${await roleOf(EMAIL_ELEV)}`,
  );

  // 7a. updateUser on the user's OWN session, sending role:'admin' alongside a
  //     legit field. Better Auth strips/ignores the non-inputtable `role`; the DB
  //     role must remain 'user'. (input:false proof, path 1.)
  const elevUpdate = await elev.fetch("/api/auth/update-user", json({ name: "still-me", role: "admin" }));
  check(
    "🔒 updateUser {role:'admin'} cannot elevate — DB role stays 'user'",
    (await roleOf(EMAIL_ELEV)) === "user",
    `db role=${await roleOf(EMAIL_ELEV)} (update status ${elevUpdate.status})`,
  );

  // 7b. Smuggling role into the SIGNUP body must never mint an admin. Better Auth
  //     treats `role` as non-inputtable, so it either strips it (role→'user') or
  //     rejects the request outright — either way, never an admin. (input:false
  //     proof, path 2.)
  const smug = client();
  const smugSignup = await smug.fetch(
    "/api/auth/sign-up/email",
    json({ email: EMAIL_SMUGGLE, password: PASSWORD, name: EMAIL_SMUGGLE, role: "admin" }),
  );
  const smuggledRole = await roleOf(EMAIL_SMUGGLE);
  check(
    "🔒 role in the SIGNUP body cannot mint an admin (rejected or stripped)",
    smuggledRole !== "admin",
    `signup status ${smugSignup.status}, db role=${JSON.stringify(smuggledRole)} — 'admin' here is self-elevation`,
  );

  // 7c. End-to-end: the (non-elevated) user is still barred from a withAdmin route.
  //     403 Forbidden (authenticated, not admin) — not 200, not 401.
  const elevAdminHit = await elev.fetch("/api/admin/users");
  check(
    "🔒 the would-be self-elevated user is still Forbidden from a withAdmin route (403)",
    elevAdminHit.status === 403,
    `status ${elevAdminHit.status}`,
  );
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
