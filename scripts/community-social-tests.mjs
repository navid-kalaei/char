// Regression tests for the first SOCIAL mounts (community slice 3b) over the
// real HTTP stack:
//
//   - reactions: one-per-emoji-per-user (a second tap REMOVES, never
//     double-counts), the counts-only read shape (no reactor identity anywhere
//     in the payload), viewer-scoped `mine`, the closed emoji/kind unions, and
//     404 on an absent/tombstoned target;
//   - the §9 gates on every new mutation: 401 logged-out, 403 unverified email,
//     and the 429 rate-limit path over HTTP (report bucket, prod-shaped knob);
//   - reports: rows land, and the §10.4 PRIORITY EMAIL fires for `underage` +
//     `nonconsensual` and for NOTHING else (observed through the
//     CHAR_FAKE_EMAIL_LOG sink — the only way to tell "didn't send" from
//     "silently no-oped without an API key");
//   - "Use this persona": idempotent by provenance (second tap opens the copy,
//     never duplicates), and the copy carries the version's bytes;
//   - the upstream update offer: a one-tap `update` on an EDITED copy is
//     refused (409) and leaves the copy byte-identical; `overwrite` is the only
//     path that replaces it; `separate` keeps both; `dismiss` clears the badge;
//   - the bio: caps + link scheme validation, the bio report path, and the
//     public render;
//   - account deletion tombstones the user's published personas (kind
//     `account`) and the page flattens to the stub;
//   - isolation: a foreign persona/copy id is the same 404 as an absent one.
//
//   npm run test:community-social
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR with
// CHAR_FAKE_INFERENCE (publish screen verdicts from content markers) and
// CHAR_FAKE_EMAIL_LOG (mail to a temp file). Set CHAR_BASE=<url> to run against
// a running server. REQUIRES DATABASE_URL (seeding + row assertions).

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

// 3193: the first port below the persona-publish suite's 3194 (3195 chat-import,
// 3196 onboarding, 3197 profile/billing, 3198 images/2FA, 3199 e2e). Sharing a
// port silently tests a FOREIGN server's env — see the squat guard in main().
const PORT = Number(process.env.SOCIAL_PORT ?? 3193);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
// The mail sink the SERVER writes to. When we boot the server ourselves we pick
// the path; under CHAR_BASE (the nightly runs every HTTP suite against one
// long-lived server) the server already has its own CHAR_FAKE_EMAIL_LOG and we
// must read THAT file — reading a path nothing writes would silently turn every
// priority-email assertion into "no email fired".
const EMAIL_LOG =
  process.env.CHAR_FAKE_EMAIL_LOG?.trim() || path.join(os.tmpdir(), `char-social-mail-${RUN}.jsonl`);

const CREATOR_EMAIL = `social-${RUN}-creator@local.dev`;
const VIEWER_EMAIL = `social-${RUN}-viewer@local.dev`;
const VIEWER2_EMAIL = `social-${RUN}-viewer2@local.dev`;
const UNVERIFIED_EMAIL = `social-${RUN}-unverified@local.dev`;
const LIMITED_EMAIL = `social-${RUN}-limited@local.dev`;
const DOOMED_EMAIL = `social-${RUN}-doomed@local.dev`;
const ADMIN_EMAIL = `social-${RUN}-admin@local.dev`;

const CREATOR_HANDLE = `so${RUN}c`;
const VIEWER_HANDLE = `so${RUN}v`;
const VIEWER2_HANDLE = `so${RUN}w`;
const UNVERIFIED_HANDLE = `so${RUN}u`;
const LIMITED_HANDLE = `so${RUN}l`;
const DOOMED_HANDLE = `so${RUN}d`;
const ADMIN_HANDLE = `so${RUN}a`;

const HEART = "❤️";
const LAUGH = "😂";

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
    async fetch(p, opts = {}) {
      const headers = { ...(opts.headers ?? {}), Cookie: cookie };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${p}`, { ...opts, redirect: "manual", headers });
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

/** Every line the fake mail sink has written so far. */
function sentEmails() {
  if (!existsSync(EMAIL_LOG)) return [];
  return readFileSync(EMAIL_LOG, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-social)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-social",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // Mail lands in a file instead of Resend — this is what makes "the
      // priority email fired" and "no email fired" distinguishable at all.
      CHAR_FAKE_EMAIL_LOG: EMAIL_LOG,
      CHAR_PERSONA_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_PERSONA_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_REACT_RATE_PER_MIN: "1000",
      CHAR_REACT_RATE_PER_DAY: "10000",
      CHAR_PERSONA_COPY_RATE_PER_MIN: "1000",
      CHAR_PERSONA_COPY_RATE_PER_DAY: "10000",
      // Reports keep a PRODUCTION-SHAPED limit (limits are per-user, so one
      // dedicated account trips it while every other test runs unimpeded) —
      // that's what makes the 429 assertion below a real HTTP-level check.
      CHAR_REPORT_RATE_PER_MIN: "8",
      CHAR_REPORT_RATE_PER_DAY: "100",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

/** User ids captured AT CREATION — the doomed user deletes its own account
 *  mid-test, so an email lookup at cleanup time can no longer find it. */
const CREATED_USER_IDS = [];

async function cleanup() {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — replaces the old
    // hand-rolled DELETE list.
    await wipeTestFootprint(pool, {
      emailLike: `social-${RUN}%@local.dev`,
      ids: CREATED_USER_IDS,
    });
  } finally {
    await pool.end().catch(() => {});
  }
  // Only OUR temp sink is ours to delete — under CHAR_BASE the file belongs to
  // the long-lived server (and to the suites sharing it).
  if (!process.env.CHAR_FAKE_EMAIL_LOG) {
    try {
      unlinkSync(EMAIL_LOG);
    } catch {
      /* never written */
    }
  }
}

async function makeUser(pool, email, name, { handle = null, verified = true } = {}) {
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  if (handle) {
    const cl = await c.fetch("/api/community/handle", json({ handle }));
    if (cl.status !== 200) throw new Error(`handle claim failed for ${email}: ${cl.status}`);
  }
  if (verified) await pool.query(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  const r = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const uid = r.rows[0]?.id;
  if (uid) CREATED_USER_IDS.push(uid);
  return c;
}

async function createPersona(c, name, description) {
  const res = await c.fetch("/api/personas", json({ name, description }));
  const body = await res.json().catch(() => ({}));
  if (!body.persona?.id) throw new Error(`persona create failed: ${res.status}`);
  return body.persona;
}

async function publish(c, personaRef, body = {}) {
  // §10 A5/§14.3: publishing is a POST to the COLLECTION; the private persona
  // rides the body by its humane short ref.
  const res = await c.fetch("/api/community/personas", json({ personaRef, ...body }));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function react(c, targetId, emoji, kind = "persona") {
  const res = await c.fetch("/api/community/reactions", json({ targetKind: kind, targetId, emoji }));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function report(c, targetKind, targetId, reason, note) {
  const res = await c.fetch(
    "/api/community/reports",
    json({ targetKind, targetId, reason, ...(note ? { note } : {}) }),
  );
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function copyPersonaVia(c, publicId) {
  const res = await c.fetch(`/api/community/personas/${encodeURIComponent(publicId)}/use`, json({}));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function upstream(c, personaRef, mode) {
  const res = await c.fetch(`/api/personas/${personaRef}/upstream`, json({ mode }));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function run(pool) {
  console.log(`\nCommunity social mounts (slice 3b) → ${BASE}\n`);

  // ── Accounts ───────────────────────────────────────────────────────────────
  const creator = await makeUser(pool, CREATOR_EMAIL, "Cass Creator", { handle: CREATOR_HANDLE });
  const viewer = await makeUser(pool, VIEWER_EMAIL, "Vic Viewer", { handle: VIEWER_HANDLE });
  const viewer2 = await makeUser(pool, VIEWER2_EMAIL, "Wynn Viewer", { handle: VIEWER2_HANDLE });
  const unverified = await makeUser(pool, UNVERIFIED_EMAIL, "Uma Unverified", {
    handle: UNVERIFIED_HANDLE,
    verified: false,
  });
  const limited = await makeUser(pool, LIMITED_EMAIL, "Lee Limited", { handle: LIMITED_HANDLE });
  const doomed = await makeUser(pool, DOOMED_EMAIL, "Dana Doomed", { handle: DOOMED_HANDLE });
  await makeUser(pool, ADMIN_EMAIL, "Ada Admin", { handle: ADMIN_HANDLE });
  await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [ADMIN_EMAIL]);

  const creatorId = (await pool.query(`SELECT id FROM "user" WHERE email = $1`, [CREATOR_EMAIL])).rows[0]?.id;
  const viewerId = (await pool.query(`SELECT id FROM "user" WHERE email = $1`, [VIEWER_EMAIL])).rows[0]?.id;
  if (!creatorId || !viewerId) throw new Error("seeded users not found");

  // A published persona to react to / report / copy.
  const sourcePersona = await createPersona(creator, `Night Owl ${RUN}`, `A quiet insomniac ${RUN}.`);
  const published = await publish(creator, sourcePersona.id);
  if (published.status !== 200) throw new Error(`seed publish failed: ${published.status}`);
  const publicId = published.body.publicId;

  // ═══ Reactions ═════════════════════════════════════════════════════════════
  console.log("\n— Reactions —");

  const anonReact = await client().fetch(
    "/api/community/reactions",
    json({ targetKind: "persona", targetId: publicId, emoji: HEART }),
  );
  check("🔒 logged-out react → 401 (client shows the sign-in prompt)", anonReact.status === 401,
    `status ${anonReact.status}`);

  const unverReact = await react(unverified, publicId, HEART);
  check(
    "🔒 unverified email → 403 email_unverified",
    unverReact.status === 403 && unverReact.body.code === "email_unverified",
    `status ${unverReact.status} code ${unverReact.body.code}`,
  );

  const badEmoji = await react(viewer, publicId, "🍕");
  check("🔒 emoji outside the closed union → 400", badEmoji.status === 400, `status ${badEmoji.status}`);

  for (const emoji of ["♥", "\u2764"]) {
    const retired = await react(viewer, publicId, emoji);
    check(`🔒 retired glyph / bare heart ${JSON.stringify(emoji)} → 400`, retired.status === 400, `status ${retired.status}`);
  }

  const negative = await react(viewer, publicId, "😡");
  check(
    "🔒 a story-only negative on a persona → 400, naming the emoji field",
    negative.status === 400 && /emoji/.test(negative.body.error ?? ""),
    `status ${negative.status} ${JSON.stringify(negative.body)}`,
  );

  // The DB CHECK is the backstop under zod: a negative can't be written onto a
  // non-message target even by code that skips the API.
  {
    let violated = null;
    const { rows: [viewerRow] } = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [VIEWER_EMAIL]);
    try {
      await pool.query(
        `INSERT INTO reaction (target_kind, target_id, emoji, user_id, at) VALUES ('image', $1, '😡', $2, 0)`,
        [`social-${RUN}-img`, viewerRow.id],
      );
    } catch (err) {
      violated = err.constraint ?? err.message;
    }
    check("🔒 DB refuses a 😡 on an image (reaction_emoji CHECK)", violated === "reaction_emoji", String(violated));
  }

  const badKind = await react(viewer, publicId, HEART, "bio");
  check("🔒 target kind outside the reaction subset → 400", badKind.status === 400, `status ${badKind.status}`);

  const ghost = await react(viewer, "zzzzzzzzzzzz", HEART);
  check("🔒 reaction on an unknown target → 404", ghost.status === 404, `status ${ghost.status}`);

  const r1 = await react(viewer, publicId, HEART);
  check("react → 200, count 1, mine includes it",
    r1.status === 200 && r1.body.counts?.[HEART] === 1 && r1.body.mine?.includes(HEART),
    JSON.stringify(r1.body));

  const r2 = await react(viewer2, publicId, HEART);
  check("second USER, same emoji → count 2", r2.body.counts?.[HEART] === 2, JSON.stringify(r2.body));

  const dbRows = await pool.query(
    `SELECT COUNT(*)::int AS n FROM reaction WHERE target_kind='persona' AND target_id=$1 AND emoji=$2`,
    [publicId, HEART],
  );
  check("one row per (user, emoji) — 2 users, 2 rows", dbRows.rows[0].n === 2, `${dbRows.rows[0].n} rows`);

  const r3 = await react(viewer, publicId, HEART);
  check("SAME user taps again → removed, count back to 1, mine empty",
    r3.body.counts?.[HEART] === 1 && !r3.body.mine?.includes(HEART),
    JSON.stringify(r3.body));

  const afterToggle = await pool.query(
    `SELECT COUNT(*)::int AS n FROM reaction WHERE target_kind='persona' AND target_id=$1 AND user_id=$2`,
    [publicId, viewerId],
  );
  check("a re-tap DELETES the row (never a duplicate)", afterToggle.rows[0].n === 0,
    `${afterToggle.rows[0].n} rows`);

  await react(viewer, publicId, LAUGH);
  const viewerState = await viewer.fetch(
    `/api/community/reactions/persona/${encodeURIComponent(publicId)}`,
  );
  const viewerBody = await viewerState.json().catch(() => ({}));
  check("read returns all counts but only the viewer's own picks in `mine`",
    viewerBody.counts?.[HEART] === 1 && viewerBody.counts?.[LAUGH] === 1 &&
      viewerBody.mine?.includes(LAUGH) && !viewerBody.mine?.includes(HEART),
    JSON.stringify(viewerBody));

  const otherState = await viewer2.fetch(
    `/api/community/reactions/persona/${encodeURIComponent(publicId)}`,
  );
  const otherBody = await otherState.json().catch(() => ({}));
  check("`mine` is VIEWER-scoped: viewer2 sees only their own ❤️",
    otherBody.mine?.includes(HEART) && !otherBody.mine?.includes(LAUGH),
    JSON.stringify(otherBody));

  const payload = JSON.stringify(viewerBody);
  check("payload leaks NO reactor identity (counts only, decision 17)",
    !payload.includes(viewerId) && !payload.includes(VIEWER2_EMAIL) && !/user/i.test(payload),
    payload);

  const pageWithReactions = await fetch(`${BASE}/p/${publicId}`, { redirect: "manual" });
  const pageHtml = pageWithReactions.status === 308
    ? await (await fetch(`${BASE}${pageWithReactions.headers.get("location")}`)).text()
    : await pageWithReactions.text();
  check("logged-out persona page server-renders the counts", pageHtml.includes(HEART), "no ❤️ in HTML");

  // ═══ Reports + the §10.4 priority email ════════════════════════════════════
  console.log("\n— Reports & the priority email —");

  const anonReport = await client().fetch(
    "/api/community/reports",
    json({ targetKind: "persona", targetId: publicId, reason: "spam" }),
  );
  check("🔒 logged-out report → 401", anonReport.status === 401, `status ${anonReport.status}`);

  const unverReport = await report(unverified, "persona", publicId, "spam");
  check("🔒 unverified email → 403 (§9 covers reports too)",
    unverReport.status === 403 && unverReport.body.code === "email_unverified",
    `status ${unverReport.status}`);

  const badReason = await report(viewer, "persona", publicId, "i_dont_like_it");
  check("🔒 reason outside the closed union → 400", badReason.status === 400, `status ${badReason.status}`);

  const ghostReport = await report(viewer, "persona", "zzzzzzzzzzzz", "spam");
  check("🔒 report on an unknown target → 404", ghostReport.status === 404, `status ${ghostReport.status}`);

  const mailBefore = sentEmails().length;
  const spamReport = await report(viewer, "persona", publicId, "spam");
  check("ordinary report → 200", spamReport.status === 200, `status ${spamReport.status}`);
  await new Promise((r) => setTimeout(r, 600)); // the email is fire-and-forget
  check("NON-priority reason sends NO admin email", sentEmails().length === mailBefore,
    `${sentEmails().length - mailBefore} email(s)`);

  const otherReport = await report(viewer, "persona", publicId, "other", `note ${RUN}`);
  check("`other` + note → 200", otherReport.status === 200, `status ${otherReport.status}`);
  const noteRow = await pool.query(
    `SELECT note FROM content_report WHERE target_id=$1 AND reason='other' AND reporter_user_id=$2`,
    [publicId, viewerId],
  );
  check("the note is stored", noteRow.rows[0]?.note === `note ${RUN}`, JSON.stringify(noteRow.rows[0]));
  await new Promise((r) => setTimeout(r, 600));
  check("`other` still sends NO admin email", sentEmails().length === mailBefore,
    `${sentEmails().length - mailBefore} email(s)`);

  for (const reason of ["underage", "nonconsensual"]) {
    const before = sentEmails().length;
    const res = await report(viewer2, "persona", publicId, reason);
    check(`priority report (${reason}) → 200`, res.status === 200, `status ${res.status}`);
    // Fire-and-forget: poll rather than assume a fixed delay.
    let mails = [];
    for (let i = 0; i < 30 && sentEmails().length === before; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    mails = sentEmails().slice(before);
    // Every role='admin' account is notified — a dev/staging DB usually has a
    // pre-existing admin besides the one this suite seeds, so assert OUR admin
    // is among the recipients rather than pinning the count.
    const mine = mails.filter((m) => m.to === ADMIN_EMAIL);
    check(`${reason} → admin email fired`, mails.length >= 1, `${mails.length} email(s)`);
    check(`${reason} → the seeded ADMIN account is a recipient`, mine.length === 1,
      JSON.stringify(mails.map((m) => m.to)));
    check(`${reason} → subject flags the 24h SLA`, /24h/.test(mine[0]?.subject ?? ""), mine[0]?.subject);
  }

  const reportRows = await pool.query(
    `SELECT reason FROM content_report WHERE target_kind='persona' AND target_id=$1`,
    [publicId],
  );
  check("every report is a row (no dedupe swallowing a second reason)",
    reportRows.rows.length === 4, `${reportRows.rows.length} rows`);

  // Rate limit — a DEDICATED account, because the bucket is per-subject: every
  // other test account stays well under the knob while this one runs it out.
  let limitedStatus = 200;
  for (let i = 0; i < 12 && limitedStatus === 200; i++) {
    limitedStatus = (await report(limited, "persona", publicId, "harassment")).status;
  }
  check("🔒 report rate limit trips over HTTP → 429", limitedStatus === 429, `status ${limitedStatus}`);
  const limitedRes = await limited.fetch(
    "/api/community/reports",
    json({ targetKind: "persona", targetId: publicId, reason: "harassment" }),
  );
  check("🔒 429 carries Retry-After", !!limitedRes.headers.get("Retry-After"),
    `${limitedRes.headers.get("Retry-After")}`);

  // ═══ Bio ═══════════════════════════════════════════════════════════════════
  console.log("\n— Bio —");

  const anonBio = await client().fetch("/api/community/profile", json({ bio: "hi" }));
  check("🔒 logged-out bio write → 401", anonBio.status === 401, `status ${anonBio.status}`);

  const longBio = await creator.fetch("/api/community/profile", json({ bio: "x".repeat(200), bioLink: "" }));
  check("🔒 bio over 160 chars → 400", longBio.status === 400, `status ${longBio.status}`);

  const jsLink = await creator.fetch(
    "/api/community/profile",
    json({ bio: "ok", bioLink: "javascript:alert(1)" }),
  );
  check("🔒 non-http(s) bio link → 400 (no javascript: in a public anchor)",
    jsLink.status === 400, `status ${jsLink.status}`);

  const BIO = `Insomniac worldbuilder ${RUN}`;
  const okBio = await creator.fetch(
    "/api/community/profile",
    json({ bio: BIO, bioLink: "https://example.com/cass" }),
  );
  check("bio + link save → 200", okBio.status === 200, `status ${okBio.status}`);

  const bioStored = await pool.query(`SELECT bio, bio_link FROM "user" WHERE id = $1`, [creatorId]);
  check("bio persisted", bioStored.rows[0]?.bio === BIO, JSON.stringify(bioStored.rows[0]));

  const profileHtml = await (await fetch(`${BASE}/u/${CREATOR_HANDLE}`)).text();
  check("bio renders on the public profile (server-rendered)", profileHtml.includes(BIO), "bio absent");
  check("bio link is rel-hardened (nofollow/noopener/ugc)",
    /rel="[^"]*nofollow[^"]*"/.test(profileHtml) && /rel="[^"]*noopener[^"]*"/.test(profileHtml),
    "no hardened rel");

  const bioReport = await report(viewer, "bio", creatorId, "harassment");
  check("bio is reportable (target id = userId, §4)", bioReport.status === 200, `status ${bioReport.status}`);

  const emptyBioReport = await report(viewer, "bio", viewerId, "spam");
  check("🔒 report on a user with NO bio → 404 (nothing to report)",
    emptyBioReport.status === 404, `status ${emptyBioReport.status}`);

  const clearBio = await creator.fetch("/api/community/profile", json({ bio: "", bioLink: "" }));
  const clearedRow = await pool.query(`SELECT bio, bio_link FROM "user" WHERE id = $1`, [creatorId]);
  check("clearing the bio nulls BOTH fields (they travel together)",
    clearBio.status === 200 && clearedRow.rows[0].bio === null && clearedRow.rows[0].bio_link === null,
    JSON.stringify(clearedRow.rows[0]));

  // Restore a bio for the rest of the run (the report path above needs one).
  await creator.fetch("/api/community/profile", json({ bio: BIO, bioLink: "" }));

  const nameStill = await pool.query(`SELECT name FROM "user" WHERE id = $1`, [creatorId]);
  check("a bio write never clobbers the display name", nameStill.rows[0]?.name === "Cass Creator",
    nameStill.rows[0]?.name);

  // ═══ "Use this persona" ════════════════════════════════════════════════════
  console.log("\n— Use this persona —");

  const anonCopy = await client().fetch(`/api/community/personas/${encodeURIComponent(publicId)}/use`, json({}));
  check("🔒 logged-out copy → 401", anonCopy.status === 401, `status ${anonCopy.status}`);

  const unverCopy = await copyPersonaVia(unverified, publicId);
  check("🔒 unverified email → 403", unverCopy.status === 403, `status ${unverCopy.status}`);

  const ghostCopy = await copyPersonaVia(viewer, "zzzzzzzzzzzz");
  check("🔒 copy of an unknown persona → 404", ghostCopy.status === 404, `status ${ghostCopy.status}`);

  const copy1 = await copyPersonaVia(viewer, publicId);
  check("first tap copies → alreadyHad false",
    copy1.status === 200 && copy1.body.alreadyHad === false, JSON.stringify(copy1.body));

  const copyId = copy1.body.personaRef;
  const copyRow = await pool.query(
    `SELECT name, description, based_on_public_id, based_on_seq FROM persona WHERE short_id=$1 AND user_id=$2`,
    [copyId, viewerId],
  );
  check("the copy carries the version's content + provenance",
    copyRow.rows[0]?.name === `Night Owl ${RUN}` &&
      copyRow.rows[0]?.based_on_public_id === publicId &&
      copyRow.rows[0]?.based_on_seq === 1,
    JSON.stringify(copyRow.rows[0]));

  // persona_pref.active_id is the uuid FK, so this compares against the row the
  // ref points at — not the ref itself.
  const activeRow = await pool.query(
    `SELECT p.short_id AS active_ref FROM persona_pref f JOIN persona p ON p.id = f.active_id WHERE f.user_id=$1`,
    [viewerId],
  );
  check("a fresh copy becomes the active persona", activeRow.rows[0]?.active_ref === copyId,
    JSON.stringify(activeRow.rows[0]));

  const copy2 = await copyPersonaVia(viewer, publicId);
  check("second tap OPENS the same copy (alreadyHad, same id)",
    copy2.body.alreadyHad === true && copy2.body.personaRef === copyId, JSON.stringify(copy2.body));

  const copyCount = await pool.query(
    `SELECT COUNT(*)::int AS n FROM persona WHERE user_id=$1 AND based_on_public_id=$2`,
    [viewerId, publicId],
  );
  check("still exactly ONE copy (idempotent by provenance)", copyCount.rows[0].n === 1,
    `${copyCount.rows[0].n} copies`);

  // Concurrent double-tap: the advisory lock is what stops two rows here.
  const [c1, c2] = await Promise.all([copyPersonaVia(viewer2, publicId), copyPersonaVia(viewer2, publicId)]);
  const viewer2Id = (await pool.query(`SELECT id FROM "user" WHERE email=$1`, [VIEWER2_EMAIL])).rows[0].id;
  const raceCount = await pool.query(
    `SELECT COUNT(*)::int AS n FROM persona WHERE user_id=$1 AND based_on_public_id=$2`,
    [viewer2Id, publicId],
  );
  check("CONCURRENT double-tap still yields one copy",
    raceCount.rows[0].n === 1 && c1.status === 200 && c2.status === 200,
    `${raceCount.rows[0].n} copies (${c1.status}/${c2.status})`);

  // ═══ Upstream update offer ═════════════════════════════════════════════════
  console.log("\n— Upstream update offer —");

  const noOffer = await upstream(viewer, copyId, "update");
  check("no newer version → 409 no_update", noOffer.status === 409 && noOffer.body.code === "no_update",
    `status ${noOffer.status} code ${noOffer.body.code}`);

  // Mutate the last character to something it ISN'T — `replace(/.$/, "0")` was a
  // 1-in-36 flake: when copyId already ended in "0" the "foreign" id WAS copyId,
  // and the route correctly answered 409 no_update instead of 404.
  const foreignId = copyId.replace(/.$/, (c) => (c === "0" ? "1" : "0"));
  const foreign = await upstream(viewer, foreignId, "update");
  check("🔒 unknown/foreign persona id → 404 (isolation: same miss)",
    foreign.status === 404, `status ${foreign.status}`);

  const foreignReal = await upstream(viewer2, copyId, "update");
  check("🔒 ANOTHER user's persona id → 404, not 409",
    foreignReal.status === 404, `status ${foreignReal.status}`);

  // Creator publishes v2.
  await creator.fetch(
    `/api/personas/${sourcePersona.id}`,
    { ...json({ description: `A quiet insomniac ${RUN} — softened v2.` }), method: "PUT" },
  );
  const v2 = await publish(creator, sourcePersona.id);
  check("source republished → v2", v2.status === 200 && v2.body.seq === 2, JSON.stringify(v2.body));

  // viewer2's copy is UNEDITED → one-tap update works.
  const cleanCopyId = (
    await pool.query(`SELECT short_id FROM persona WHERE user_id=$1 AND based_on_public_id=$2`, [viewer2Id, publicId])
  ).rows[0].short_id;
  const cleanUpdate = await upstream(viewer2, cleanCopyId, "update");
  check("UNEDITED copy → one-tap update succeeds", cleanUpdate.status === 200, `status ${cleanUpdate.status}`);
  const cleanRow = await pool.query(`SELECT description, based_on_seq FROM persona WHERE short_id=$1`, [cleanCopyId]);
  check("updated copy holds v2 content + seq", cleanRow.rows[0].based_on_seq === 2 &&
    cleanRow.rows[0].description.includes("softened v2"), JSON.stringify(cleanRow.rows[0]));

  // viewer's copy IS edited → the one-tap path must refuse.
  const EDITED_DESC = `My own take ${RUN}`;
  await viewer.fetch(`/api/personas/${copyId}`, { ...json({ description: EDITED_DESC }), method: "PUT" });
  const editedUpdate = await upstream(viewer, copyId, "update");
  check("EDITED copy → 409 edited (the quiet path refuses)",
    editedUpdate.status === 409 && editedUpdate.body.code === "edited",
    `status ${editedUpdate.status} code ${editedUpdate.body.code}`);
  const untouched = await pool.query(`SELECT description, based_on_seq FROM persona WHERE short_id=$1`, [copyId]);
  check("the refused update left the copy BYTE-IDENTICAL",
    untouched.rows[0].description === EDITED_DESC && untouched.rows[0].based_on_seq === 1,
    JSON.stringify(untouched.rows[0]));

  const separate = await upstream(viewer, copyId, "separate");
  check("`separate` → 200", separate.status === 200, `status ${separate.status}`);
  const afterSeparate = await pool.query(
    `SELECT id, description, based_on_seq FROM persona WHERE user_id=$1 AND based_on_public_id=$2 ORDER BY created_at`,
    [viewerId, publicId],
  );
  check("`separate` keeps MY edits and adds a second persona",
    afterSeparate.rows.length === 2 &&
      afterSeparate.rows[0].description === EDITED_DESC &&
      afterSeparate.rows[1].description.includes("softened v2"),
    JSON.stringify(afterSeparate.rows));
  check("`separate` also reconciles the original (badge clears)",
    afterSeparate.rows[0].based_on_seq === 2, JSON.stringify(afterSeparate.rows[0]));

  // Publish v3 so there's a fresh offer for the explicit-overwrite path.
  await creator.fetch(
    `/api/personas/${sourcePersona.id}`,
    { ...json({ description: `A quiet insomniac ${RUN} — v3.` }), method: "PUT" },
  );
  await publish(creator, sourcePersona.id);
  const overwrite = await upstream(viewer, copyId, "overwrite");
  check("`overwrite` → 200 (explicit, the ONLY path that replaces edits)",
    overwrite.status === 200, `status ${overwrite.status}`);
  const overwritten = await pool.query(`SELECT description, based_on_seq FROM persona WHERE short_id=$1`, [copyId]);
  check("`overwrite` replaced the copy with v3",
    overwritten.rows[0].description.includes("v3") && overwritten.rows[0].based_on_seq === 3,
    JSON.stringify(overwritten.rows[0]));

  // dismiss: content untouched, seq advanced.
  await creator.fetch(
    `/api/personas/${sourcePersona.id}`,
    { ...json({ description: `A quiet insomniac ${RUN} — v4.` }), method: "PUT" },
  );
  await publish(creator, sourcePersona.id);
  const beforeDismiss = (await pool.query(`SELECT description FROM persona WHERE short_id=$1`, [copyId])).rows[0]
    .description;
  const dismiss = await upstream(viewer, copyId, "dismiss");
  const afterDismiss = await pool.query(`SELECT description, based_on_seq FROM persona WHERE short_id=$1`, [copyId]);
  check("`dismiss` clears the badge WITHOUT touching content",
    dismiss.status === 200 && afterDismiss.rows[0].description === beforeDismiss &&
      afterDismiss.rows[0].based_on_seq === 4,
    JSON.stringify(afterDismiss.rows[0]));

  // ═══ Account deletion → tombstone (§5) ═════════════════════════════════════
  console.log("\n— Account deletion tombstones published personas —");

  const doomedPersona = await createPersona(doomed, `Doomed P ${RUN}`, `Bound for deletion ${RUN}.`);
  const doomedPub = await publish(doomed, doomedPersona.id);
  check("doomed user published", doomedPub.status === 200, `status ${doomedPub.status}`);
  const doomedPublicId = doomedPub.body.publicId;

  const beforeDelete = await fetch(`${BASE}/p/${doomedPublicId}`, { redirect: "follow" });
  check("its page is live before deletion", beforeDelete.status === 200, `status ${beforeDelete.status}`);

  const del = await doomed.fetch("/api/auth/delete-user", json({ password: PASSWORD }));
  check("account deletion accepted", del.status === 200, `status ${del.status}`);

  // The afterDelete hook is async inside Better Auth — give it a beat.
  let tomb = null;
  for (let i = 0; i < 40; i++) {
    tomb = (
      await pool.query(`SELECT removed_at, removed_kind FROM published_persona WHERE public_id=$1`, [
        doomedPublicId,
      ])
    ).rows[0];
    if (tomb?.removed_kind) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  check("published persona tombstoned with kind `account`", tomb?.removed_kind === "account",
    JSON.stringify(tomb));

  // The deletion RECEIPT rides the same afterDelete hook: exactly one, to the
  // deleted address, and nobody else hears about it.
  const RECEIPT_SUBJECT = "Your Char account has been deleted";
  let receipts = [];
  for (let i = 0; i < 40; i++) {
    receipts = sentEmails().filter((m) => m.subject === RECEIPT_SUBJECT);
    if (receipts.length) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  check("✉ deletion sends ONE receipt, to the deleted address",
    receipts.length === 1 && receipts[0].to === DOOMED_EMAIL,
    JSON.stringify(receipts));
  check("the row is NEVER deleted (chains keep their trail)", tomb !== undefined && tomb !== null,
    "row gone");

  const tombPage = await fetch(`${BASE}/p/${doomedPublicId}`, { redirect: "follow" });
  const tombHtml = await tombPage.text();
  check("the page renders the account tombstone (200 + noindex)",
    tombPage.status === 200 && /deleted their account/i.test(tombHtml) && /noindex/i.test(tombHtml),
    `status ${tombPage.status}`);
  check("attribution flattens to `deleted user`", /deleted user/i.test(tombHtml), "no flattened chip");

  const tombReact = await react(viewer, doomedPublicId, HEART);
  check("🔒 a tombstoned persona can't be reacted to → 404", tombReact.status === 404,
    `status ${tombReact.status}`);
  const tombCopy = await copyPersonaVia(viewer, doomedPublicId);
  check("🔒 a tombstoned persona can't be copied → 404", tombCopy.status === 404,
    `status ${tombCopy.status}`);
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m community-social tests need DATABASE_URL");
    return;
  }
  let server = null;
  let pool = null;
  try {
    if (!EXTERNAL) {
      // Port-squat guard (persona-publish learned this the hard way): if
      // anything already answers here, booting would silently test THAT server.
      const squatter = await fetch(`${BASE}/api/health`).then((r) => r.status < 500).catch(() => false);
      if (squatter) {
        console.log(`  \x1b[31m✗ port ${PORT} is already serving — kill it or set SOCIAL_PORT/CHAR_BASE\x1b[0m`);
        process.exitCode = 2;
        return;
      }
      writeFileSync(EMAIL_LOG, "");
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
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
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
