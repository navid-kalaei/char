// Regression tests for the public profile `/u/[handle]` (community slice 1b) —
// the first logged-out-reachable content page beyond Discover, and THE
// public-page template later community pages copy. Over the real HTTP stack:
//
//   - ZERO private data: a profile renders only public identity fields — a
//     seeded user's private chat titles/messages, character names, email and
//     birthdate must never appear in the HTML (isolation is a data-layer
//     property; this is the test that would catch a future private-table join);
//   - 404s: unknown handle, invalid syntax, reserved word, malformed percent-
//     encoding (must 404, never URIError → 500), bare /u, banned user (§5 ban
//     = tombstone treatment);
//   - case-insensitivity + lowercase canonical;
//   - the auth.md §13 gate matrix for /u/[handle] across all SEVEN states
//     (logged-out / no-demographics / demographics-but-no-handle / stored
//     minor / onboarded / admin-no-2FA / admin+2FA);
//   - crawlability (§8.1): full profile content + adult self-labels in the
//     no-cookie SSR HTML, consent overlay PRESENT but never content-stripping;
//   - own-view vs visitor-view affordances (Edit name / This is you / locked);
//   - the display-name edit route: happy path, 401/400s, cross-user isolation,
//     and the session-cookie-cache expiry (AppNav must show the new name
//     immediately, not five minutes later);
//   - Discover creator attribution: the card carries the creator chip linking
//     to /u/[handle].
//
//   npm run test:profile
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR. Set
// CHAR_BASE=<url> to run against an already-running server. Needs DATABASE_URL
// (skips the DB-seeded suites without it).

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdSql } from "./lib/test-ids.mjs";

const PORT = Number(process.env.PROFILE_PORT ?? 3197);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";

// Run-unique everything (handles are permanent; emails are the cleanup key).
const OWNER_EMAIL = `profile-${RUN}-owner@local.dev`;
const VISITOR_EMAIL = `profile-${RUN}-visitor@local.dev`;
const FRESH_EMAIL = `profile-${RUN}-fresh@local.dev`;
const NOHANDLE_EMAIL = `profile-${RUN}-nohandle@local.dev`;
const MINOR_EMAIL = `profile-${RUN}-minor@local.dev`;
const ADMIN_EMAIL = `profile-${RUN}-admin@local.dev`;
const ADMIN2_EMAIL = `profile-${RUN}-admin2@local.dev`;
const BANNED_EMAIL = `profile-${RUN}-banned@local.dev`;
const OWNER_HANDLE = `p${RUN}`;
const VISITOR_HANDLE = `p${RUN}v`;
const MINOR_HANDLE = `p${RUN}m`;
const ADMIN_HANDLE = `p${RUN}a`;
const ADMIN2_HANDLE = `p${RUN}b`;
const BANNED_HANDLE = `p${RUN}x`;
const OWNER_NAME = "Yuki Profiletest";
const RENAMED = "Yuki Renamed";

// The distinctive private strings that must NEVER surface on the profile.
const PRIVATE_CHAT_TITLE = `secret-chat-title-${RUN}`;
const PRIVATE_MSG = `secret-message-body-${RUN}`;
const PRIVATE_CHAR = `SecretChar${RUN}`;
// The seeded PUBLIC catalog character (drives the attribution chip check).
const PUBLIC_CHAR = `PublicChar${RUN}`;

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

// ── TOTP (RFC 6238) — for the admin+2FA gate-matrix state ─────────────────────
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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-profile)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-profile",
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
    // Seeded content rows first (no FK from chat to user, but keep it tidy),
    // then every run-scoped account.
    await pool.query(`DELETE FROM chat_message WHERE chat_id = $1`, [`profchat-${RUN}`]).catch(() => {});
    await pool.query(`DELETE FROM chat WHERE id = $1`, [`profchat-${RUN}`]).catch(() => {});
    await pool.query(`DELETE FROM character_lineage WHERE id IN ($1, $2)`, [`proflin-${RUN}`, `profpublin-${RUN}`]).catch(() => {});
    await pool.query(`DELETE FROM published_character WHERE public_id = $1`, [`profpub-${RUN}`]).catch(() => {});
    await pool.query(`DELETE FROM character_card WHERE card_id IN ($1, $2)`, [`profcard-${RUN}`, `profpubcard-${RUN}`]).catch(() => {});
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — run-user rows
    // incl. the "user" delete itself.
    await wipeTestFootprint(pool, { emailLike: `profile-${RUN}%@local.dev` });
  } finally {
    await pool.end().catch(() => {});
  }
}

function redirectsTo(res, target) {
  return res.status === 307 && (res.headers.get("location") ?? "").startsWith(target);
}

/** Sign up + demographics (+ optional handle claim) in one go. */
async function makeUser(email, name, { handle = null } = {}) {
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  if (handle) {
    const cl = await c.fetch("/api/community/handle", json({ handle }));
    if (cl.status !== 200) throw new Error(`handle claim failed for ${email}: ${cl.status}`);
  }
  return c;
}

async function run(pool) {
  console.log(`\nPublic profile /u/[handle] → ${BASE}\n`);

  // ── Accounts across the gate-matrix states ─────────────────────────────────
  const owner = await makeUser(OWNER_EMAIL, OWNER_NAME, { handle: OWNER_HANDLE });
  const visitor = await makeUser(VISITOR_EMAIL, "Visitor V", { handle: VISITOR_HANDLE });
  await makeUser(BANNED_EMAIL, "Banned B", { handle: BANNED_HANDLE });

  const fresh = client(); // signed up, no demographics
  await fresh.fetch("/api/auth/sign-up/email", json({ email: FRESH_EMAIL, password: PASSWORD, name: "Fresh F" }));

  const noHandle = client(); // demographics done, handle still NULL
  await noHandle.fetch("/api/auth/sign-up/email", json({ email: NOHANDLE_EMAIL, password: PASSWORD, name: "NoHandle N" }));
  await noHandle.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "male" }));

  // ── DB-seeded state (private content, minor/admin/banned flags, catalog) ───
  if (pool) {
    const ids = await pool.query(`SELECT id, email FROM "user" WHERE email IN ($1, $2)`, [OWNER_EMAIL, BANNED_EMAIL]);
    const ownerId = ids.rows.find((r) => r.email === OWNER_EMAIL)?.id;
    const bannedId = ids.rows.find((r) => r.email === BANNED_EMAIL)?.id;
    if (!ownerId || !bannedId) throw new Error("seeded users not found");
    const now = Date.now();

    // The owner's PRIVATE character + chat — the strings the profile must never show.
    await pool.query(`INSERT INTO character_card (card_id, card, created_at) VALUES ($1, $2, $3)`, [
      `profcard-${RUN}`,
      JSON.stringify({ name: PRIVATE_CHAR, description: `private description ${RUN}` }),
      now,
    ]);
    await pool.query(
      `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, added_at) VALUES ($1, ${shortIdSql()}, $2, $3, 'create', $4)`,
      [`proflin-${RUN}`, ownerId, `profcard-${RUN}`, now]
    );
    await pool.query(
      `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at) VALUES ($1, ${shortIdSql()}, $2, $3, $4, $5, $6, $6)`,
      [`profchat-${RUN}`, ownerId, `profcard-${RUN}`, `proflin-${RUN}`, PRIVATE_CHAT_TITLE, now]
    );
    await pool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at) VALUES ($1, $2, 1, 'user', $3, $4)`,
      [`profmsg-${RUN}`, `profchat-${RUN}`, PRIVATE_MSG, now]
    );

    // A PUBLIC catalog entry credited to the owner (Discover attribution chip).
    await pool.query(`INSERT INTO character_card (card_id, card, created_at) VALUES ($1, $2, $3)`, [
      `profpubcard-${RUN}`,
      JSON.stringify({ name: PUBLIC_CHAR, description: "public blurb" }),
      now,
    ]);
    await pool.query(
      `INSERT INTO published_character (public_id, card_id, source_user_id, source_lineage_id, published_at) VALUES ($1, $2, $3, $4, $5)`,
      [`profpub-${RUN}`, `profpubcard-${RUN}`, ownerId, `profpublin-${RUN}`, now]
    );

    await pool.query(`UPDATE "user" SET banned = true WHERE id = $1`, [bannedId]);
  }

  // ── Logged-out + crawlability (§8.1) ───────────────────────────────────────
  const anonRes = await fetch(`${BASE}/u/${OWNER_HANDLE}`, { redirect: "manual" });
  check("logged-out visitor gets the profile (200)", anonRes.status === 200, `status ${anonRes.status}`);
  const anonHtml = anonRes.status === 200 ? await anonRes.text() : "";

  check("HTML carries the display name", anonHtml.includes(OWNER_NAME));
  check("HTML carries the @handle", anonHtml.includes(`@${OWNER_HANDLE}`));
  check(
    "🔒 crawlability: profile content is server-rendered UNDER the consent overlay (no cloaking)",
    anonHtml.includes("consent-gate-title") && anonHtml.includes(OWNER_NAME),
    "content or overlay marker missing from no-cookie HTML"
  );
  check(
    "tab empty states are server-rendered (crawlable)",
    // No apostrophe in the probe — React escapes ' to &#x27; in SSR HTML.
    anonHtml.includes("published any personas"),
    "empty-state copy missing"
  );
  check(
    'adult self-label <meta name="rating" content="adult"> present',
    /name="rating"[^>]*content="adult"|content="adult"[^>]*name="rating"/.test(anonHtml),
    "rating=adult meta missing"
  );
  check("RTA label present", anonHtml.includes("RTA-5042-1996-1400-1577-RTA"));
  check(
    "canonical points at the lowercase profile URL",
    anonHtml.includes(`/u/${OWNER_HANDLE}"`) && /rel="canonical"/.test(anonHtml),
    "canonical link missing"
  );
  check("visitor view has no Edit affordance", !anonHtml.includes("Edit name"));
  check("visitor view has no This-is-you marker", !anonHtml.includes("This is you"));

  // ── ZERO private data ──────────────────────────────────────────────────────
  if (pool) {
    check("🔒 private chat title never appears", !anonHtml.includes(PRIVATE_CHAT_TITLE));
    check("🔒 private message body never appears", !anonHtml.includes(PRIVATE_MSG));
    check("🔒 private character name never appears", !anonHtml.includes(PRIVATE_CHAR));
    check("🔒 email never appears", !anonHtml.includes(OWNER_EMAIL));
    check("🔒 birthdate never appears", !anonHtml.includes("1995-06-15"));
  } else {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m zero-private-data seeding (no DATABASE_URL)");
  }

  // ── 404s ───────────────────────────────────────────────────────────────────
  const unknown = await fetch(`${BASE}/u/nosuchhandle${RUN}`, { redirect: "manual" });
  check("unknown handle → 404", unknown.status === 404, `status ${unknown.status}`);
  const invalid = await fetch(`${BASE}/u/no%20spaces!`, { redirect: "manual" });
  check("invalid syntax → 404", invalid.status === 404, `status ${invalid.status}`);
  const reserved = await fetch(`${BASE}/u/admin`, { redirect: "manual" });
  check("reserved word → 404", reserved.status === 404, `status ${reserved.status}`);
  const malformed = await fetch(`${BASE}/u/%e0%a4%a`, { redirect: "manual" });
  // Next itself may reject the malformed sequence with a 400 before the page
  // runs; either way the requirement is "clean client error, never a 500".
  check("🔒 malformed percent-encoding → 4xx, not 500", malformed.status === 400 || malformed.status === 404, `status ${malformed.status}`);
  const bareU = await fetch(`${BASE}/u`, { redirect: "manual" });
  check("bare /u → 404 (not a login bounce)", bareU.status === 404, `status ${bareU.status}`);
  if (pool) {
    const banned = await fetch(`${BASE}/u/${BANNED_HANDLE}`, { redirect: "manual" });
    check("🔒 banned user's profile → 404 (§5 tombstone treatment)", banned.status === 404, `status ${banned.status}`);
  }

  // ── Case-insensitivity ─────────────────────────────────────────────────────
  const mixed = await fetch(`${BASE}/u/${OWNER_HANDLE.toUpperCase()}`, { redirect: "manual" });
  check("mixed-case URL resolves (200)", mixed.status === 200, `status ${mixed.status}`);
  const mixedHtml = mixed.status === 200 ? await mixed.text() : "";
  check(
    "mixed-case URL canonicalizes to lowercase",
    mixedHtml.includes(`/u/${OWNER_HANDLE}"`) && /rel="canonical"/.test(mixedHtml),
    "lowercase canonical missing"
  );

  // ── Gate matrix (auth.md §13) — the remaining signed-in states ─────────────
  const freshRes = await fresh.fetch(`/u/${OWNER_HANDLE}`);
  check("authed-not-onboarded → 307 /onboarding", redirectsTo(freshRes, "/onboarding"), `status ${freshRes.status} loc ${freshRes.headers.get("location")}`);
  const noHandleRes = await noHandle.fetch(`/u/${OWNER_HANDLE}`);
  check("demographics-done-but-no-handle → 307 /onboarding", redirectsTo(noHandleRes, "/onboarding"), `status ${noHandleRes.status} loc ${noHandleRes.headers.get("location")}`);
  const visitorRes = await visitor.fetch(`/u/${OWNER_HANDLE}`);
  check("onboarded non-admin → 200", visitorRes.status === 200, `status ${visitorRes.status}`);

  // The 2FA-enrolled admin client, hoisted so the Discover section below can
  // reuse it to bust the public-library cache.
  let adminBust = null;

  if (pool) {
    // Stored minor: flag an onboarded account, then re-sign-in so the session
    // cookie cache reflects it.
    await makeUser(MINOR_EMAIL, "Minor M", { handle: MINOR_HANDLE });
    await pool.query(`UPDATE "user" SET birthdate = $1 WHERE email = $2`, [minorBirthdate(), MINOR_EMAIL]);
    const minor = client();
    await minor.fetch("/api/auth/sign-in/email", json({ email: MINOR_EMAIL, password: PASSWORD }));
    const minorRes = await minor.fetch(`/u/${OWNER_HANDLE}`);
    check("🔒 stored minor → 307 /eighteen-plus", redirectsTo(minorRes, "/eighteen-plus"), `status ${minorRes.status} loc ${minorRes.headers.get("location")}`);

    // Admin WITHOUT 2FA: (public) pages don't carry the enrollment bounce —
    // that gate lives on admin surfaces only.
    await makeUser(ADMIN_EMAIL, "Admin A", { handle: ADMIN_HANDLE });
    await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [ADMIN_EMAIL]);
    const adminNo2fa = client();
    await adminNo2fa.fetch("/api/auth/sign-in/email", json({ email: ADMIN_EMAIL, password: PASSWORD }));
    const adminNoRes = await adminNo2fa.fetch(`/u/${OWNER_HANDLE}`);
    check("admin without 2FA → 200 (enrollment gate is admin-surface-only)", adminNoRes.status === 200, `status ${adminNoRes.status}`);

    // Admin WITH 2FA (real TOTP enrollment).
    const admin2 = await makeUser(ADMIN2_EMAIL, "Admin B", { handle: ADMIN2_HANDLE });
    await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [ADMIN2_EMAIL]);
    const enableRes = await admin2.fetch("/api/auth/two-factor/enable", json({ password: PASSWORD }));
    const enableBody = await enableRes.json().catch(() => ({}));
    const totpURI = enableBody.totpURI ?? enableBody?.data?.totpURI;
    if (typeof totpURI === "string") {
      const parsed = parseTotpUri(totpURI);
      await admin2.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));
      // Fresh sign-in so role + twoFactorEnabled are both live on the session.
      const a2 = client();
      await a2.fetch("/api/auth/sign-in/email", json({ email: ADMIN2_EMAIL, password: PASSWORD }));
      const challenge = await a2.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsed.secret, parsed) }));
      const admin2Res = await a2.fetch(`/u/${OWNER_HANDLE}`);
      check("admin with 2FA → 200", admin2Res.status === 200, `status ${admin2Res.status} (challenge ${challenge.status})`);
      adminBust = a2;
    } else {
      check("admin with 2FA → 200", false, `two-factor enable returned no totpURI (${enableRes.status})`);
    }
  } else {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m minor/admin gate states (no DATABASE_URL)");
  }

  // ── Own view ───────────────────────────────────────────────────────────────
  const ownRes = await owner.fetch(`/u/${OWNER_HANDLE}`);
  const ownHtml = ownRes.status === 200 ? await ownRes.text() : "";
  check("own profile → 200", ownRes.status === 200, `status ${ownRes.status}`);
  check("own view shows the Edit-name affordance", ownHtml.includes("Edit name"));
  check("own view shows This is you", ownHtml.includes("This is you"));
  check("own view marks the handle permanent", ownHtml.includes("Your handle is permanent"));

  // ── Display-name edit ──────────────────────────────────────────────────────
  const anon = client();
  const anonRename = await anon.fetch("/api/community/profile", json({ displayName: "Sneaky" }));
  check("🔒 unauthenticated rename → 401", anonRename.status === 401, `status ${anonRename.status}`);

  const overCap = await owner.fetch("/api/community/profile", json({ displayName: "x".repeat(41) }));
  check("🔒 over-cap name (41 chars) → 400", overCap.status === 400, `status ${overCap.status}`);
  const emptyName = await owner.fetch("/api/community/profile", json({ displayName: "   " }));
  check("🔒 blank name → 400", emptyName.status === 400, `status ${emptyName.status}`);
  const nonString = await owner.fetch("/api/community/profile", json({ displayName: { evil: true } }));
  check("🔒 non-string name → 400", nonString.status === 400, `status ${nonString.status}`);

  const rename = await owner.fetch("/api/community/profile", json({ displayName: RENAMED }));
  const renameBody = await rename.json().catch(() => ({}));
  check("rename succeeds", rename.status === 200 && renameBody.name === RENAMED, `status ${rename.status} body ${JSON.stringify(renameBody)}`);

  const afterRename = await owner.fetch(`/u/${OWNER_HANDLE}`);
  const afterHtml = afterRename.status === 200 ? await afterRename.text() : "";
  check("profile shows the new name", afterHtml.includes(RENAMED), "new name missing from profile");

  // THE COOKIE-CACHE GOTCHA: AppNav renders session.user.name — without the
  // route expiring the cached-session cookie this shows the OLD name for 5 min.
  const navAfter = await owner.fetch("/");
  const navHtml = navAfter.status === 200 ? await navAfter.text() : "";
  check("AppNav shows the new name immediately (cookie cache expired)", navHtml.includes(RENAMED), `status ${navAfter.status}`);

  if (pool) {
    // Cross-user isolation: the route has no target field, but assert the
    // invariant anyway — a rename touches ONLY the caller's row.
    const others = await pool.query(`SELECT name FROM "user" WHERE email = $1`, [VISITOR_EMAIL]);
    check("🔒 cross-user isolation: another user's name untouched by the rename", others.rows[0]?.name === "Visitor V", `name ${others.rows[0]?.name}`);
  }

  // ── Discover attribution chip ──────────────────────────────────────────────
  if (pool) {
    // The catalog row was seeded by SQL, which bypasses the publish core's
    // revalidateTag(PUBLIC_LIBRARY_TAG) — so on a SHARED server (nightly CI runs
    // every suite against one `next dev`) an earlier suite has already rendered
    // "/" and cached a grid without our character, for DISCOVER_REVALIDATE_SEC
    // (5 min). Bust it through the sanctioned admin door: an un-feature PATCH is
    // a no-op on the never-featured row, but its side effect is exactly that
    // revalidateTag. This was the cause of 10+ nights of red nightlies.
    if (adminBust) {
      const bust = await adminBust.fetch(
        `/api/admin/community/characters/${encodeURIComponent(`profpub-${RUN}`)}`,
        {
          ...json({ featured: false }),
          method: "PATCH",
        },
      );
      check("public-library cache bust (admin curation PATCH)", bust.status === 200, `status ${bust.status}`);
    }
    // revalidateTag's effect can land just AFTER the PATCH response resolves,
    // so poll briefly rather than asserting on the very next render.
    let discover = null;
    let discoverHtml = "";
    let cardShown = false;
    for (let i = 0; i < 10 && !cardShown; i++) {
      discover = await fetch(`${BASE}/`, { headers: { Cookie: "char_consent=1" } });
      discoverHtml = discover.status === 200 ? await discover.text() : "";
      cardShown = discoverHtml.includes(PUBLIC_CHAR);
      if (!cardShown) await new Promise((r) => setTimeout(r, 500));
    }
    check("seeded public character renders on Discover", cardShown, `status ${discover.status}`);
    check(
      "Discover card renders the creator @handle",
      discoverHtml.includes(`@${OWNER_HANDLE}`),
      "chip @handle missing from card HTML"
    );
    check(
      "creator chip links to the profile",
      discoverHtml.includes(`href="/u/${OWNER_HANDLE}"`),
      "profile href missing from card HTML"
    );
    check(
      "chip shows the CURRENT display name (attribution resolved outside the cache)",
      cardShown && discoverHtml.includes(RENAMED),
      "renamed creator not reflected on the card"
    );
  } else {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m Discover attribution (no DATABASE_URL)");
  }
}

async function main() {
  loadEnvLocal();
  let server = null;
  let pool = null;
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
    if (process.env.DATABASE_URL) {
      pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    }
    await run(pool);
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await pool?.end().catch(() => {});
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
