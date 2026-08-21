// Regression tests for the MODERATION QUEUE (community slice 7b, Epic J2 —
// `/admin/moderation` + `/api/admin/moderation/actions` over the 7a engine):
//
//   A. Access — the queue is admin-only and 2FA-gated in BOTH halves: page and
//      API, across logged-out / plain user / admin-without-2FA / admin.
//   B. Grouping — J2's "one row per reported ITEM": N reports on one target
//      collapse to one row with count N, the worst reason as the top chip and
//      a `+N` for the rest.
//   C. Priority sort — §10.4's SLA order: an `underage`/`nonconsensual` item
//      outranks an OLDER ordinary one; ties fall back to oldest-waiting.
//   D. Filters — type / reason / status, and that resolution state is READ
//      from `content_report.resolved_*` (the queue never writes it).
//   E. Each action reaches its matching 7a door — asserted by the audit row it
//      wrote + the reports it closed. The cascade SEMANTICS are already covered
//      by test:community-removal's 119 checks and are deliberately not
//      re-asserted here.
//   F. The J2 auto-resolve path — removing something the author already deleted
//      returns `auto_resolved` and closes the reports via `moderationDismiss`.
//   G. The §5 auto-flag badge — a `note = 'parent removed'` report row.
//
//   npm run test:moderation-queue
//
// Runs under scripts/ts-register.mjs so it can read the queue module directly
// (the page is a server component; its projection is the thing worth asserting)
// while a booted server proves the HTTP gates. REQUIRES DATABASE_URL.

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { userRefOf } from "./lib/test-ids.mjs";

// 3183: below community-removal's 3184 (see its port note — a foreign server on
// the port would "pass" waitForServer with the wrong env).
const PORT = Number(process.env.CHARMQ_PORT ?? 3183);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
// Leave the server + seeded rows up for a manual /browse pass (see KEEP below).
const KEEP = process.env.CHARMQ_KEEP === "1";
// The mail sink is a PATH, not a flag (send.ts writes JSONL to it) — priority
// reports fan out to every admin, and a bare "1" would write a file called `1`
// into the repo root.
const EMAIL_LOG =
  process.env.CHAR_FAKE_EMAIL_LOG?.trim() ||
  path.join(os.tmpdir(), `char-modq-mail-${RUN}.jsonl`);
const PASSWORD = "password12345";

const AUTHOR_EMAIL = `charmq-${RUN}-author@local.dev`; // owns the reported content
const REPORTER_EMAIL = `charmq-${RUN}-reporter@local.dev`;
const REPORTER2_EMAIL = `charmq-${RUN}-reporter2@local.dev`;
const PLAIN_EMAIL = `charmq-${RUN}-plain@local.dev`; // non-admin
const ADMIN_NO2FA_EMAIL = `charmq-${RUN}-admin1@local.dev`; // admin, 2FA NOT enrolled
const ADMIN_EMAIL = `charmq-${RUN}-admin2@local.dev`; // admin + 2FA — the moderator
const BANNED_EMAIL = `charmq-${RUN}-banned@local.dev`; // the ban target

const H = (t) => `mq${RUN % 1_000_000}${t}`; // handles: ≤20 chars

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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-charmq)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-charmq",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      CHAR_PERSONA_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_PERSONA_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_CHAT_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHAT_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_REPORT_RATE_PER_MIN: "1000",
      // Reports fire the §10.4 priority email to every admin; log it instead.
      CHAR_FAKE_EMAIL_LOG: EMAIL_LOG,
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  mkdirSync(path.join(process.cwd(), ".next-charmq"), { recursive: true });
  const log = path.join(process.cwd(), ".next-charmq", "server.log");
  const sink = (chunk) => {
    try {
      writeFileSync(log, chunk, { flag: "a" });
    } catch {
      /* best-effort */
    }
  };
  child.stdout.on("data", sink);
  child.stderr.on("data", sink);
  return child;
}

// ── TOTP (the admin-with-2FA session) ───────────────────────────────────────

function base32Decode(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s.replace(/=+$/, "").toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) continue;
    bits += idx.toString(2).padStart(5, "0");
  }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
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

// ── Fixtures ─────────────────────────────────────────────────────────────────

async function makeUser(pool, email, name, { handle = null } = {}) {
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  if (handle) {
    const cl = await c.fetch("/api/community/handle", json({ handle }));
    if (cl.status !== 200) throw new Error(`handle claim failed for ${email}: ${cl.status}`);
  }
  await pool.query(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  return c;
}

async function userId(pool, email) {
  const r = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
  return r.rows[0]?.id ?? null;
}

async function createPersona(c, name, description) {
  const res = await c.fetch("/api/personas", json({ name, description }));
  const body = await res.json().catch(() => ({}));
  if (!body.persona?.id) throw new Error(`persona create failed: ${res.status}`);
  return body.persona;
}

async function publishPersona(c, personaRef) {
  const res = await c.fetch("/api/community/personas", json({ personaRef }));
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`persona publish failed: ${res.status}`);
  return body.publicId;
}

async function report(c, targetKind, targetId, reason, note) {
  const res = await c.fetch(
    "/api/community/reports",
    json({ targetKind, targetId, reason, ...(note ? { note } : {}) }),
  );
  return res.status;
}

/** Back-date a report so age-based ordering is deterministic. */
async function ageReport(pool, targetId, ms) {
  await pool.query(`UPDATE content_report SET created_at = created_at - $2 WHERE target_id = $1`, [
    targetId,
    ms,
  ]);
}

async function cleanup(pool) {
  // The ONE shared sweep (scripts/lib/test-cleanup.mjs) — also deletes the
  // "user" rows the old hand-rolled list leaked (7 accounts per run).
  await wipeTestFootprint(pool, { emailLike: `charmq-${RUN}%@local.dev` });
}

// ── The suite ────────────────────────────────────────────────────────────────

async function run(pool, queue) {
  console.log(`\nModeration queue (slice 7b) → ${BASE}\n`);

  // ── Accounts ──────────────────────────────────────────────────────────────
  const author = await makeUser(pool, AUTHOR_EMAIL, "Aria Author", { handle: H("aut") });
  const reporter = await makeUser(pool, REPORTER_EMAIL, "Rey Reporter", { handle: H("rep") });
  const reporter2 = await makeUser(pool, REPORTER2_EMAIL, "Sam Reporter", { handle: H("re2") });
  const plain = await makeUser(pool, PLAIN_EMAIL, "Plain User", { handle: H("pln") });
  const bannedUser = await makeUser(pool, BANNED_EMAIL, "Ban Target", { handle: H("ban") });

  await makeUser(pool, ADMIN_NO2FA_EMAIL, "Admin NoTwoFA", { handle: H("a1") });
  await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [ADMIN_NO2FA_EMAIL]);
  const adminNo2fa = client();
  await adminNo2fa.fetch("/api/auth/sign-in/email", json({ email: ADMIN_NO2FA_EMAIL, password: PASSWORD }));

  const adminSetup = await makeUser(pool, ADMIN_EMAIL, "Admin", { handle: H("a2") });
  await pool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [ADMIN_EMAIL]);
  const enableRes = await adminSetup.fetch("/api/auth/two-factor/enable", json({ password: PASSWORD }));
  const enableBody = await enableRes.json().catch(() => ({}));
  const totpURI = enableBody.totpURI ?? enableBody?.data?.totpURI;
  if (typeof totpURI !== "string") throw new Error("could not enroll the admin in 2FA");
  const parsedTotp = parseTotpUri(totpURI);
  await adminSetup.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsedTotp.secret, parsedTotp) }));
  const admin = client();
  await admin.fetch("/api/auth/sign-in/email", json({ email: ADMIN_EMAIL, password: PASSWORD }));
  await admin.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(parsedTotp.secret, parsedTotp) }));
  const anon = client();

  const authorId = await userId(pool, AUTHOR_EMAIL);
  const adminId = await userId(pool, ADMIN_EMAIL);
  const bannedId = await userId(pool, BANNED_EMAIL);
  // §10 A2: every admin surface names an account by `user.short_id`.
  const authorRef = await userRefOf(pool, authorId);
  const bannedRef = await userRefOf(pool, bannedId);

  // ── Content: four reportable things ───────────────────────────────────────
  const pA = await createPersona(author, `MQ Alpha ${RUN}`, "the heavily-reported one");
  const alphaId = await publishPersona(author, pA.id);
  const pB = await createPersona(author, `MQ Beta ${RUN}`, "the older ordinary one");
  const betaId = await publishPersona(author, pB.id);
  const pC = await createPersona(author, `MQ Gamma ${RUN}`, "the dismissed one");
  const gammaId = await publishPersona(author, pC.id);
  const pD = await createPersona(bannedUser, `MQ Delta ${RUN}`, "the banned user's persona");
  const deltaId = await publishPersona(bannedUser, pD.id);
  // The auto-resolve fixture: published, reported, then deleted BY ITS AUTHOR.
  const pE = await createPersona(author, `MQ Epsilon ${RUN}`, "author deletes this");
  const epsilonId = await publishPersona(author, pE.id);

  // ── A · Access ────────────────────────────────────────────────────────────
  console.log("A · admin-only access (page + API, 2FA enforced)");
  {
    const cases = [
      ["logged-out", anon, 307, 401],
      ["plain signed-in user", plain, 307, 403],
      ["admin WITHOUT 2FA", adminNo2fa, 307, 403],
    ];
    for (const [label, c, pageStatus, apiStatus] of cases) {
      const page = await c.fetch("/admin/moderation");
      check(`/admin/moderation · ${label} → ${pageStatus}`, page.status === pageStatus, `got ${page.status}`);
      const api = await c.fetch(
        "/api/admin/moderation/actions",
        json({ action: "dismiss", targetKind: "persona", targetId: alphaId, reason: "spam" }),
      );
      check(`POST /api/admin/moderation/actions · ${label} → ${apiStatus}`, api.status === apiStatus, `got ${api.status}`);
    }
    const no2faPage = await adminNo2fa.fetch("/admin/moderation");
    check(
      "admin without 2FA is bounced to ENROLLMENT, not to the queue",
      (no2faPage.headers.get("location") ?? "").includes("enroll=2fa"),
      no2faPage.headers.get("location") ?? "(no location)",
    );
    const ok = await admin.fetch("/admin/moderation");
    check("/admin/moderation · admin with 2FA → 200", ok.status === 200, `got ${ok.status}`);
    // Identity is a PATH now (`/admin/moderation/<kind>/<id>`), not `?kind=&id=`.
    const itemPath = `/admin/moderation/persona/${encodeURIComponent(alphaId)}`;
    const detail = await admin.fetch(itemPath);
    check("detail view · admin with 2FA → 200", detail.status === 200, `got ${detail.status}`);
    const detailUser = await plain.fetch(itemPath);
    check("detail view · plain user → 307", detailUser.status === 307, `got ${detailUser.status}`);
    // §11.11 splits the two failures. A well-formed kind whose id has no reports
    // renders its own "Not in the queue" state at 200 — never an empty shell an
    // admin could act from, and never a generic 404, because the real case is a
    // stale link to an item whose reports were already resolved.
    {
      const res = await admin.fetch("/admin/moderation/persona/nope_not_a_thing");
      const html = await res.text();
      check(
        'detail view · never-reported id → 200 "Not in the queue", nothing actionable',
        res.status === 200 && html.includes("Not in the queue") && !html.includes("Resolving actions"),
        `got ${res.status}`,
      );
    }
    // An unresolvable PATH IDENTITY (a kind outside the union) is a real 404.
    // It has to be decided in generateMetadata: `/admin` has a `loading.tsx`, so
    // a notFound() thrown from the page body would flush after the Suspense
    // shell and arrive as an HTTP 200 (auth.md §13 — the slice-1b trap).
    {
      const res = await admin.fetch("/admin/moderation/planet/x");
      check("🔒 detail view · unknown target kind → a REAL 404", res.status === 404, `got ${res.status}`);
    }
    // …and the bare kind namespace has no page at all.
    {
      const res = await admin.fetch("/admin/moderation/persona");
      check("detail view · a kind with no id → 404", res.status === 404, `got ${res.status}`);
    }
  }

  // ── B · Grouping ──────────────────────────────────────────────────────────
  console.log("\nB · one row per reported ITEM (J2 grouping)");
  {
    check("report 1 on alpha accepted", (await report(reporter, "persona", alphaId, "underage")) === 200);
    check("report 2 on alpha accepted", (await report(reporter2, "persona", alphaId, "underage")) === 200);
    check(
      "report 3 on alpha (different reason) accepted",
      (await report(plain, "persona", alphaId, "harassment", "also this")) === 200,
    );
    check("report on beta accepted", (await report(reporter, "persona", betaId, "spam")) === 200);
    check("report on gamma accepted", (await report(reporter, "persona", gammaId, "spam")) === 200);
    check("report on delta accepted", (await report(reporter, "persona", deltaId, "harassment")) === 200);
    check("report on epsilon accepted", (await report(reporter, "persona", epsilonId, "spam")) === 200);

    // Beta is the OLDEST waiting; epsilon is second-oldest. Alpha is newest but
    // priority — that is what C proves.
    await ageReport(pool, betaId, 72 * 3600_000);
    await ageReport(pool, epsilonId, 48 * 3600_000);

    const items = await queue.listQueue({});
    const alpha = items.find((i) => i.targetId === alphaId);
    check("alpha is ONE row, not three", items.filter((i) => i.targetId === alphaId).length === 1);
    check("alpha aggregates all 3 reports", alpha?.reportCount === 3, `got ${alpha?.reportCount}`);
    check("alpha's open count is 3", alpha?.openCount === 3, `got ${alpha?.openCount}`);
    check(
      "top reason is the most SEVERE cited (underage over harassment)",
      alpha?.topReason === "underage",
      `got ${alpha?.topReason}`,
    );
    check("the remaining reason folds into +1", alpha?.otherReasons === 1, `got ${alpha?.otherReasons}`);
    check("alpha is flagged priority (§10.4 SLA)", alpha?.priority === true);
    check(
      "the preview names the persona and its author",
      // §10 A2: the queue hands out the ADMIN ref, never the Better Auth uuid —
      // comparing against `authorId` would silently never match.
      alpha?.display.label === `MQ Alpha ${RUN}` && alpha?.author?.userRef === authorRef,
      `${alpha?.display.label} / ${alpha?.author?.userRef}`,
    );
    check("alpha reads as open", alpha?.status === "open");
  }

  // ── C · Priority sort ─────────────────────────────────────────────────────
  console.log("\nC · priority sort (§10.4: priority first, then oldest-waiting)");
  {
    const items = await queue.listQueue({});
    const order = items.filter((i) => [alphaId, betaId, epsilonId].includes(i.targetId)).map((i) => i.targetId);
    check(
      "the priority item leads even though it is the NEWEST",
      order[0] === alphaId,
      `order: ${order.join(", ")}`,
    );
    check(
      "non-priority items fall back to oldest-waiting",
      order.indexOf(betaId) < order.indexOf(epsilonId),
      `order: ${order.join(", ")}`,
    );
    const byReports = await queue.listQueue({ sort: "reports" });
    const rOrder = byReports.filter((i) => [alphaId, betaId].includes(i.targetId)).map((i) => i.targetId);
    check("most-reported sort still puts priority first", rOrder[0] === alphaId, `order: ${rOrder.join(", ")}`);
  }

  // ── D · Filters ───────────────────────────────────────────────────────────
  console.log("\nD · filters (type / reason / status)");
  {
    const personasOnly = await queue.listQueue({ targetKind: "persona" });
    check("type filter keeps the persona rows", personasOnly.some((i) => i.targetId === alphaId));
    const chatsOnly = await queue.listQueue({ targetKind: "chat" });
    check("type filter excludes other kinds", !chatsOnly.some((i) => i.targetId === alphaId));
    const underage = await queue.listQueue({ reason: "underage" });
    check("reason filter keeps a matching item", underage.some((i) => i.targetId === alphaId));
    check("reason filter drops non-matching items", !underage.some((i) => i.targetId === betaId));
    const harassment = await queue.listQueue({ reason: "harassment" });
    check(
      "reason filter matches ANY cited reason, not just the top chip",
      harassment.some((i) => i.targetId === alphaId),
    );
    const resolved = await queue.listQueue({ status: "resolved" });
    check("nothing is resolved yet", !resolved.some((i) => i.targetId === alphaId));
  }

  // ── E · Actions reach the 7a doors ────────────────────────────────────────
  console.log("\nE · each action calls the matching 7a engine door");
  {
    // dismiss → moderationDismiss
    const res = await admin.fetch(
      "/api/admin/moderation/actions",
      json({ action: "dismiss", targetKind: "persona", targetId: gammaId, reason: "spam" }),
    );
    const body = await res.json().catch(() => ({}));
    check("dismiss → 200", res.status === 200, `got ${res.status}`);
    check("dismiss outcome is 'dismissed'", body.outcome === "dismissed", JSON.stringify(body));
    check("dismiss closed the open report", body.resolvedReports === 1, `got ${body.resolvedReports}`);
    const audit = await pool.query(
      `SELECT action, reason, cascade FROM moderation_action WHERE target_id = $1`,
      [gammaId],
    );
    check("ONE dismiss audit row written by the engine", audit.rows.length === 1, `${audit.rows.length}`);
    check("audit row records the action + reason", audit.rows[0]?.action === "dismiss" && audit.rows[0]?.reason === "spam");
    const rep = await pool.query(
      `SELECT resolution, resolved_by FROM content_report WHERE target_id = $1`,
      [gammaId],
    );
    check("the report is closed as 'dismissed' by the acting admin",
      rep.rows[0]?.resolution === "dismissed" && rep.rows[0]?.resolved_by === adminId,
      JSON.stringify(rep.rows[0]));
    const stillLive = await pool.query(
      `SELECT removed_at FROM published_persona WHERE public_id = $1`,
      [gammaId],
    );
    check("dismiss touched NO content", stillLive.rows[0]?.removed_at === null);
    // The queue RENDERS that state — it did not write it.
    const resolved = await queue.listQueue({ status: "resolved" });
    check("the dismissed item moves to the Resolved view", resolved.some((i) => i.targetId === gammaId));
    const open = await queue.listQueue({ status: "open" });
    check("…and leaves the open queue", !open.some((i) => i.targetId === gammaId));
  }
  {
    // remove (persona) → moderationRemove, with the two-depth picker
    const missingDepth = await admin.fetch(
      "/api/admin/moderation/actions",
      json({ action: "remove", targetKind: "persona", targetId: alphaId, reason: "underage" }),
    );
    check("a persona remove WITHOUT a depth is refused", missingDepth.status === 400, `got ${missingDepth.status}`);
    const res = await admin.fetch(
      "/api/admin/moderation/actions",
      json({ action: "remove", targetKind: "persona", targetId: alphaId, reason: "underage", depth: "scrub" }),
    );
    const body = await res.json().catch(() => ({}));
    check("remove → 200", res.status === 200, `got ${res.status}`);
    check("remove outcome is 'removed'", body.outcome === "removed", JSON.stringify(body));
    check("the cascade audit comes back for the confirm's blast radius",
      Array.isArray(body.cascade?.removed) && body.cascade.removed.length >= 1,
      JSON.stringify(body.cascade));
    check("all 3 reports closed at once", body.resolvedReports === 3, `got ${body.resolvedReports}`);
    const audit = await pool.query(
      `SELECT action, reason FROM moderation_action WHERE target_id = $1`,
      [alphaId],
    );
    check("ONE remove audit row", audit.rows.length === 1 && audit.rows[0].action === "remove");
    const tomb = await pool.query(
      `SELECT removed_kind FROM published_persona WHERE public_id = $1`,
      [alphaId],
    );
    check("the engine tombstoned it as a MODERATION removal", tomb.rows[0]?.removed_kind === "moderation");
    const notif = await pool.query(
      `SELECT kind, reason FROM notification WHERE user_id = $1 AND kind = 'content_removed'`,
      [authorId],
    );
    check("the author was notified with the reason category", notif.rows[0]?.reason === "underage");
  }
  {
    // ban → banUser
    const res = await admin.fetch(
      "/api/admin/moderation/actions",
      json({ action: "ban", userRef: bannedRef, reason: "harassment" }),
    );
    const body = await res.json().catch(() => ({}));
    check("ban → 200", res.status === 200, `got ${res.status}`);
    check("ban outcome is 'banned'", body.outcome === "banned", JSON.stringify(body));
    const row = await pool.query(`SELECT banned, "banReason" FROM "user" WHERE id = $1`, [bannedId]);
    check("the account is locked by the engine", row.rows[0]?.banned === true);
    const audit = await pool.query(
      `SELECT action, target_kind FROM moderation_action WHERE target_id = $1`,
      [bannedId],
    );
    check("ONE ban audit row, target_kind 'account'",
      audit.rows.length === 1 && audit.rows[0].action === "ban" && audit.rows[0].target_kind === "account");
    check("the ban closed the open report on their content", body.resolvedReports >= 1, `got ${body.resolvedReports}`);
    const again = await admin.fetch(
      "/api/admin/moderation/actions",
      json({ action: "ban", userRef: bannedRef, reason: "harassment" }),
    );
    check("re-banning is refused (409), not a second audit row", again.status === 409, `got ${again.status}`);
    const audit2 = await pool.query(
      `SELECT count(*)::int AS n FROM moderation_action WHERE target_id = $1`,
      [bannedId],
    );
    check("still exactly one ban audit row", audit2.rows[0]?.n === 1, `${audit2.rows[0]?.n}`);
  }

  // ── F · J2 auto-resolve ───────────────────────────────────────────────────
  console.log("\nF · auto-resolve: the author deleted it before review");
  {
    // The author deletes their own persona — `deletePersona` tombstones the
    // publication as `removed_kind='author'`, which the queue can't re-remove.
    const del = await author.fetch(`/api/personas/${pE.id}`, { method: "DELETE" });
    check("author deletes their persona (tombstones the publication)",
      del.status === 200 || del.status === 204, `got ${del.status}`);
    const res = await admin.fetch(
      "/api/admin/moderation/actions",
      json({ action: "remove", targetKind: "persona", targetId: epsilonId, reason: "spam", depth: "scrub" }),
    );
    const body = await res.json().catch(() => ({}));
    check("remove on already-deleted content → 200 (not an error)", res.status === 200, `got ${res.status}`);
    check("…with the auto_resolved outcome", body.outcome === "auto_resolved", JSON.stringify(body));
    check("…and the reports closed anyway", body.resolvedReports === 1, `got ${body.resolvedReports}`);
    const audit = await pool.query(
      `SELECT action FROM moderation_action WHERE target_id = $1`,
      [epsilonId],
    );
    check("it closed them through moderationDismiss (a dismiss audit row)",
      audit.rows.length === 1 && audit.rows[0].action === "dismiss",
      JSON.stringify(audit.rows));
    const kind = await pool.query(
      `SELECT removed_kind FROM published_persona WHERE public_id = $1`,
      [epsilonId],
    );
    check("the author's tombstone was NOT rewritten as a moderation one",
      kind.rows[0]?.removed_kind === "author", `got ${kind.rows[0]?.removed_kind}`);
    const resolved = await queue.listQueue({ status: "resolved" });
    check("the item reads as resolved in the queue", resolved.some((i) => i.targetId === epsilonId));
  }

  // ── G · the §5 auto-flag badge ────────────────────────────────────────────
  console.log("\nG · auto-flagged rows carry the 'parent removed' badge");
  {
    // Written exactly as removal.ts's `autoFlag` does: through the report table,
    // reporter = the acting admin, note = AUTO_FLAG_NOTE.
    await pool.query(
      `INSERT INTO content_report (id, target_kind, target_id, reporter_user_id, reason, note, created_at)
       VALUES ($1, 'persona', $2, $3, 'other', 'parent removed', $4)`,
      [`charmq-${RUN}-flag`, betaId, adminId, Date.now()],
    );
    const items = await queue.listQueue({});
    const beta = items.find((i) => i.targetId === betaId);
    check("the auto-flagged item is badged", beta?.autoFlagged === true);
    check("…and still counts its human reports", beta?.reportCount === 2, `got ${beta?.reportCount}`);
    const detail = await queue.getQueueItem("persona", betaId);
    check("the detail view marks WHICH report is the auto-flag",
      detail?.reports.filter((r) => r.autoFlag).length === 1,
      JSON.stringify(detail?.reports.map((r) => r.autoFlag)));
  }

  // ── H · detail view: reports + author history ─────────────────────────────
  console.log("\nH · detail view (reports, author moderation history, live link)");
  {
    const detail = await queue.getQueueItem("persona", betaId);
    check("the detail resolves", detail !== null);
    check("every report is listed with its reason", (detail?.reports.length ?? 0) === 2);
    check("the live link points at the persona page",
      (detail?.liveHref ?? "").startsWith("/p/"), detail?.liveHref ?? "(none)");
    check("the author's PRIOR moderation actions surface (the alpha removal)",
      (detail?.authorHistory ?? []).some((h) => h.targetId === alphaId && h.action === "remove"),
      JSON.stringify(detail?.authorHistory.map((h) => `${h.action}:${h.targetId}`)));
    check("…and actions against OTHER authors do not",
      !(detail?.authorHistory ?? []).some((h) => h.targetId === bannedId),
      JSON.stringify(detail?.authorHistory.map((h) => h.targetId)));
    const gamma = await queue.getQueueItem("persona", gammaId);
    check("a resolved item's report shows its resolution",
      gamma?.reports[0]?.resolution === "dismissed", JSON.stringify(gamma?.reports[0]));
    check("its own action history is scoped to it",
      gamma?.itemHistory.length === 1 && gamma.itemHistory[0]?.action === "dismiss");
  }

  // ── I · input validation ──────────────────────────────────────────────────
  console.log("\nI · the route validates what withAdmin can't");
  {
    const bad = [
      ["unknown action", { action: "nuke", targetKind: "persona", targetId: betaId, reason: "spam" }],
      ["unknown target kind", { action: "dismiss", targetKind: "planet", targetId: betaId, reason: "spam" }],
      ["unknown reason", { action: "dismiss", targetKind: "persona", targetId: betaId, reason: "vibes" }],
      ["missing target", { action: "dismiss", targetKind: "persona", reason: "spam" }],
      ["ban without a user", { action: "ban", reason: "spam" }],
    ];
    for (const [label, body] of bad) {
      const res = await admin.fetch("/api/admin/moderation/actions", json(body));
      check(`${label} → 400`, res.status === 400, `got ${res.status}`);
    }
    const missing = await admin.fetch(
      "/api/admin/moderation/actions",
      json({ action: "remove", targetKind: "persona", targetId: "no_such_persona", reason: "spam", depth: "scrub" }),
    );
    check("removing a target that never existed → 404", missing.status === 404, `got ${missing.status}`);
  }

  // A `/browse` pass needs a LIVE queue to click through, and re-seeding one by
  // hand is how a manual pass ends up testing a different fixture than the
  // suite. CHARMQ_KEEP=1 leaves the server + rows up and prints the credentials.
  if (KEEP) {
    const zeta = await createPersona(author, `MQ Zeta ${RUN}`, "left open for the browse pass");
    const zetaId = await publishPersona(author, zeta.id);
    await report(reporter, "persona", zetaId, "nonconsensual", "for the manual pass");
    await report(reporter2, "persona", zetaId, "harassment");
    console.log(
      `\nKEEP mode — server stays on ${BASE}, rows retained.\n` +
        `  admin (2FA):     ${ADMIN_EMAIL} / ${PASSWORD}\n` +
        `  TOTP secret:     ${parsedTotp.secret}\n` +
        `  admin (NO 2FA):  ${ADMIN_NO2FA_EMAIL} / ${PASSWORD}\n` +
        `  open item:       persona ${zetaId} (2 reports, priority)\n` +
        `  ban target:      ${AUTHOR_EMAIL}\n`,
    );
  }

  console.log(`\n${pass} passed, ${fail} failed`);
}

// ── main ─────────────────────────────────────────────────────────────────────
loadEnvLocal();
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (row-level seeding + assertions).");
  process.exit(2);
}

let server = null;
if (!EXTERNAL) {
  try {
    const probe = await fetch(`${BASE}/api/health`);
    if (probe.status < 500) {
      console.error(
        `Something is already listening on :${PORT}. This suite needs its OWN server ` +
          `(fake inference + raised publish knobs). Stop it, or set CHARMQ_PORT.`,
      );
      process.exit(2);
    }
  } catch {
    /* nothing there — good */
  }
  server = bootServer();
  if (!(await waitForServer())) {
    console.error("server did not come up");
    try {
      process.kill(-server.pid);
    } catch {
      /* already gone */
    }
    process.exit(1);
  }
}

// The queue's read module, imported AFTER env load (its db client reads
// DATABASE_URL at module init). ts-register resolves the `@/` alias + .ts.
const queue = await import("@/lib/community/moderation-queue");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
let code = 0;
try {
  await run(pool, queue);
  code = fail > 0 ? 1 : 0;
} catch (err) {
  console.error("\nsuite crashed:", err);
  code = 1;
} finally {
  if (!KEEP) await cleanup(pool).catch(() => {});
  await pool.end().catch(() => {});
  if (server && !KEEP) {
    try {
      process.kill(-server.pid);
    } catch {
      /* already gone */
    }
  }
}
if (KEEP && server) {
  console.log("KEEP=1 — leaving the server running. Ctrl-C to stop it.");
  server.unref();
  // Hold the process so the detached group isn't reaped.
  await new Promise(() => {});
}
process.exit(code);
