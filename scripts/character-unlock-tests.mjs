// The PAID CHARACTERS suite (docs/roadmap/monetization/paid-characters.md) over
// the REAL stack: an isolated `next dev`, real Postgres, the real wallet, the
// real mail seam.
//
//   npm run test:character-unlock
//
// What it proves, in order:
//   pricing   who may set a price (admin + 2FA only), the ladder, a price born
//             with the publication + its audit row, free → paid refused once
//             someone else holds a copy, the 30-day sale rule, a sale's
//             effective price and its end;
//   locked    a non-buyer and a guest get the PREVIEW (no definition in the
//             HTML or the meta description — with a free character as the
//             control that the markers do render), `/start` redirects to the
//             unlock dialog, clone and remix answer 402 and write nothing;
//   purchase  paid money only (promo → 402), consent required, a stale price →
//             409 with no debit, a double POST → ONE debit / ONE unlock, the
//             category stamp, the receipt, the balance invariant, the doors
//             opening, the copy and the remix stamped, both unpublishable;
//   isolation one user's unlock opens nobody else's doors; a foreign unlock id
//             is a 404 on the refund route;
//   refund    admin-only; the price returns once, the unlock is revoked, the
//             door locks again, a re-purchase is a new row and re-stamps;
//   clawback  a negative admin adjustment that overdraws PAID money reverses
//             the newest unlock and leaves the wallet at zero, not in debt.
//
// NOT COVERED here (say so rather than imply it):
//  - FORK of a paid character's story: needs a published-chat fixture; the gate
//    is the same `canUseCharacter` call and the route's exhaustive switch is
//    typechecked, but no HTTP assertion drives it;
//  - the Stripe webhook call sites of the clawback hook (`charge.refunded`,
//    `charge.dispute.created`) — the hook is driven through the admin billing
//    route, the third of its three call sites;
//  - the browser: the unlock dialog, the top-up resume, the price dialog and
//    the Discover price pill belong to the visual / browse pass;
//  - mail BODIES: the dev sink records {to, subject, at} only;
//  - the avatar-carries-card refusal (needs a chunked PNG fixture) and the
//    unscreened-version refusal (fake inference always answers `allow`).
//
// Boots its own server on :3187 (NEXT_DIST_DIR=.next-character-unlock). Needs
// DATABASE_URL (.env.local). Run via the npm script (TS loader).

import { spawn } from "node:child_process";
import { readFileSync, unlinkSync, existsSync } from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { enableTwoFactor } from "./lib/totp.mjs";
import { shortIdOf, shortIdSql, userRefOf } from "./lib/test-ids.mjs";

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
loadEnvLocal();
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (set it in .env.local).");
  process.exit(2);
}

const PORT = Number(process.env.CHARUNLOCK_PORT ?? 3187);
const BASE = `http://localhost:${PORT}`;
const DIST_DIR = ".next-character-unlock";
const RUN = Date.now();
const PASSWORD = "password12345";
const EMAIL_LIKE = `cunlock-${RUN}-%@local.dev`;
const EMAIL_LOG = path.join(os.tmpdir(), `char-cunlock-mail-${RUN}.jsonl`);
const DAY = 86_400_000;

Object.assign(process.env, {
  CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
  CHAR_FAKE_EMAIL_LOG: EMAIL_LOG,
  AUTH_DISABLE_RATELIMIT: "1",
  CHAR_ALLOW_NO_OBSERVABILITY: "1",
  // This suite publishes and remixes faster than any human.
  CHAR_REMIX_RATE_PER_MIN: "1000",
  CHAR_REMIX_RATE_PER_DAY: "10000",
  CHAR_CHARACTER_PUBLISH_RATE_PER_MIN: "1000",
  CHAR_CHARACTER_PUBLISH_RATE_PER_DAY: "10000",
});

let pass = 0;
let fail = 0;
function check(label, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${label}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}
const section = (name) => console.log(`\n\x1b[1m${name}\x1b[0m`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = encodeURIComponent;

// Product modules (dynamic: they read env at import).
const wallet = await import("../src/lib/billing/wallet.ts");
const pricing = await import("../src/lib/community/character-pricing.ts");
const { cardBodyHash } = await import("../src/lib/characters/characters.ts");
const { characterUnlockEmail } = await import("../src/lib/email/templates.ts");
const promoAdmin = await import("../src/lib/billing/promo/promo-admin.ts");
const { redeemCode } = await import("../src/lib/billing/promo/promo.ts");
const urls = await import("../src/lib/api-urls.ts");

const [, , LIST, ] = pricing.UNLOCK_PRICE_POINTS_MICRO; // the third rung is the list price used here
const SALE = pricing.UNLOCK_PRICE_POINTS_MICRO[1];
const NAME = `Unlockable ${RUN}`;
const FREE_NAME = `Freebie ${RUN}`;
const RECEIPT_SUBJECT = characterUnlockEmail("x@x", { characterName: NAME, priceUsd: 1, date: "d", characterUrl: "u" }).subject;
// Definition markers: present on a free character's page, absent on a locked one.
// The description is LONG on purpose: the app has no separate tagline field —
// the public teaser on every card and page is the first 240 characters of the
// description (`parseCardSummary`), and the preview deliberately keeps it. So
// the teaser marker sits at the start (expected on a locked page) and the
// definition marker past the clamp (must be absent).
const TEASER = `TEASERMARK${RUN}`;
const MARK = {
  description: `${TEASER} opens the story. ${"She keeps the lighthouse and its long ledger of ships. ".repeat(8)}DESCMARK${RUN}`,
  personality: `PERSMARK${RUN}`,
  scenario: `SCENMARK${RUN}`,
  mes_example: `EXMARK${RUN}`,
  creator_notes: `NOTEMARK${RUN}`,
};
const OPENING = `OPENMARK${RUN}`;

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 6 });
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0] ?? null;
const countOf = async (sql, params = []) => Number((await q(sql, params))[0]?.n ?? 0);

// ── HTTP client with a cookie jar ────────────────────────────────────────────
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
function client() {
  let cookie = "";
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
const guest = client();
const send = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const post = (b) => send("POST", b);
async function jsonOf(res) {
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: null };
  }
}
/** A page's HTML, following same-origin redirects with the client's cookies. */
async function html(c, p) {
  let at = p;
  for (let i = 0; i < 5; i++) {
    const res = await c.fetch(at);
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      at = loc.startsWith("http") ? new URL(loc).pathname + new URL(loc).search : loc;
      continue;
    }
    return { status: res.status, text: await res.text(), at };
  }
  return { status: 0, text: "", at };
}
/** Where a GET redirects to (path + query), or null. */
async function redirectOf(c, p) {
  const res = await c.fetch(p);
  await res.text();
  const loc = res.headers.get("location");
  if (!loc) return null;
  return loc.startsWith("http") ? new URL(loc).pathname + new URL(loc).search : loc;
}

// ── server ───────────────────────────────────────────────────────────────────
let SERVER_LOG = "";
let child = null;
function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=${DIST_DIR})…`);
  const env = { ...process.env, NEXT_DIST_DIR: DIST_DIR, PORT: String(PORT), TURNSTILE_SECRET_KEY: "", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "" };
  child = spawn("npx", ["next", "dev", "-p", String(PORT)], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (b) => (SERVER_LOG += b));
  child.stderr.on("data", (b) => (SERVER_LOG += b));
  child.on("exit", (code) => (SERVER_LOG += `\n[child exited ${code}]\n`));
}
async function waitForServer(timeoutMs = 240_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${BASE}/api/auth/get-session`);
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await sleep(1000);
  }
  return false;
}
async function portInUse() {
  try {
    await fetch(`${BASE}/api/auth/get-session`, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

// ── fixtures ─────────────────────────────────────────────────────────────────
const userIds = [];
const publicIds = [];
let seq = 0;
let promoOwner = null;

/** A signed-in, onboarded user. `admin` = role + 2FA (an ACTIVE admin). */
async function mkUser(label, { admin = false, verified = true, fundMicro = 0, promoMicro = 0 } = {}) {
  const email = `cunlock-${RUN}-${label}-${++seq}@local.dev`.toLowerCase();
  const c = client();
  const su = await c.fetch("/api/auth/sign-up/email", post({ email, password: PASSWORD, name: email }));
  if (!su.ok) throw new Error(`sign-up ${label}: ${su.status}`);
  if (verified) await q(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
  if (admin) await q(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [email]);
  const si = await c.fetch("/api/auth/sign-in/email", post({ email, password: PASSWORD }));
  if (!si.ok) throw new Error(`sign-in ${label}: ${si.status}`);
  const u = await one(`SELECT id FROM "user" WHERE email = $1`, [email]);
  userIds.push(u.id);
  await c.fetch("/api/onboarding", post({ birthdate: "1995-06-15", gender: "female" }));
  // Onboarding is birthdate + gender + a HANDLE; without one every gated page
  // (and /start) bounces to /onboarding.
  const handle = await c.fetch("/api/community/handle", post({ handle: `cu${RUN}${seq}` }));
  if (handle.status !== 200) throw new Error(`handle claim ${label}: ${handle.status}`);
  if (admin) {
    const r = await enableTwoFactor(c, PASSWORD, BASE);
    if (!r.ok) throw new Error(`2FA enrol ${label} failed`);
  } else {
    // A fresh session: the PAGE gates read the onboarding state off the session
    // cookie's cached user, which predates the onboarding POST.
    const again = await c.fetch("/api/auth/sign-in/email", post({ email, password: PASSWORD }));
    if (!again.ok) throw new Error(`re-sign-in ${label}: ${again.status}`);
  }
  const user = { label, email, id: u.id, c, ref: await userRefOf(pool, u.id) };
  if (fundMicro) await fund(user, fundMicro);
  if (promoMicro) await grantPromo(user, promoMicro);
  return user;
}
let refSeq = 0;
const fund = (u, micro) => wallet.credit({ userId: u.id, amountMicro: micro, source: "admin", refId: `cunlock-${RUN}-${++refSeq}`, meta: { reason: "character-unlock suite" } });
async function grantPromo(u, micro) {
  promoOwner ??= `cunlock-admin-${RUN}`;
  const made = await promoAdmin.createCampaign(promoOwner, { name: `cunlock ${micro}`, kind: "redemption_code", config: { amountMicro: micro }, budgetMicro: null });
  if (!made.ok) throw new Error(`createCampaign: ${made.error}`);
  const act = await promoAdmin.updateCampaign(promoOwner, made.id, { status: "active" });
  if (!act.ok) throw new Error(`activate: ${act.error}`);
  const codes = await promoAdmin.generateCodes(promoOwner, made.id, { count: 1, maxRedemptions: 1, expiresAt: null });
  if (!codes.ok) throw new Error("generateCodes failed");
  const r = await redeemCode(u.id, codes.codes[0]);
  if (!r.ok) throw new Error(`redeemCode: ${JSON.stringify(r)}`);
}
const bal = async (u) => (await wallet.getBalance(u.id)).balanceMicro;

/** Seed a private character at the row level; returns its lineage ref. */
async function seedCharacter(uid, tag, name, card) {
  const cardId = `cunlock${RUN}${tag}`;
  const now = Date.now();
  const cardJson = { name, spec: "chara_card_v3", ...card };
  await pool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at, body_hash) VALUES ($1, $2, NULL, $3, $4)`,
    [cardId, JSON.stringify(cardJson), now, cardBodyHash(cardJson, null)],
  );
  const lineageId = `cunlock-${RUN}-lin-${tag}`;
  await pool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, 'created', NULL, $4)`,
    [lineageId, uid, cardId, now],
  );
  await pool.query(
    `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at) VALUES ($1, $2, 'created', NULL, $3)`,
    [uid, cardId, now],
  );
  await pool.query(`INSERT INTO character_lineage_history (lineage_id, card_id, seq, at) VALUES ($1, $2, 1, $3)`, [lineageId, cardId, now]);
  return { lineageId, ref: await shortIdOf(pool, "character_lineage", lineageId) };
}

const unlockApi = (id) => urls.communityCharacterUnlockApi(id);
const cloneApi = (id) => urls.characterCloneApi(id);
const remixApi = (id) => urls.communityCharacterRemixApi(id);
const catalogApi = (id) => urls.adminCommunityCharacterApi(id);
const unlockBody = (expected) => ({ consent: true, attemptKey: crypto.randomUUID(), expectedPriceMicro: expected });
const buy = async (u, id, body) => jsonOf(await u.c.fetch(unlockApi(id), post(body)));
const liveUnlocks = (u, id) => q(`SELECT * FROM character_unlock WHERE user_id = $1 AND public_id = $2 AND revoked_at IS NULL`, [u.id, id]);
const allUnlocks = (u, id) => q(`SELECT * FROM character_unlock WHERE user_id = $1 AND public_id = $2 ORDER BY created_at`, [u.id, id]);
const unlockDebits = (u) => q(`SELECT amount_micro, spend_category, ref_id FROM wallet_ledger WHERE user_id = $1 AND source = $2`, [u.id, pricing.CHARACTER_UNLOCK_SOURCE]);
const refundCredits = (u) => q(`SELECT amount_micro, kind, ref_id FROM wallet_ledger WHERE user_id = $1 AND source = $2`, [u.id, pricing.CHARACTER_UNLOCK_REFUND_SOURCE]);
const publicLineages = (u) => q(`SELECT id, short_id, unlock_id, current_card_id FROM character_lineage WHERE user_id = $1 AND source = 'public' ORDER BY added_at`, [u.id]);
function mailTo(email) {
  if (!existsSync(EMAIL_LOG)) return [];
  return readFileSync(EMAIL_LOG, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === email);
}

// ═════════════════════════════════════════════════════════════════════════════
async function run() {
  const admin = await mkUser("admin", { admin: true });
  const buyer = await mkUser("buyer", { fundMicro: 20_000_000 });
  const promoOnly = await mkUser("promo", { promoMicro: 10_000_000 });
  const unverified = await mkUser("unverified", { verified: false, fundMicro: 20_000_000 });

  const TAG = `cutag${RUN}`;
  const definition = { ...MARK, first_mes: `Hello there. ${OPENING}`, tags: [TAG] };
  const paidSrc = await seedCharacter(admin.id, "paid", NAME, definition);
  // A different body: the publish core refuses two publications of one
  // character (same body hash), whatever they are named.
  const freeSrc = await seedCharacter(admin.id, "free", FREE_NAME, { ...definition, scenario: `${MARK.scenario} (the free one)` });
  const userSrc = await seedCharacter(buyer.id, "mine", `Mine ${RUN}`, { description: "plain" });

  // ── pricing ────────────────────────────────────────────────────────────────
  section("pricing");
  {
    const r = await jsonOf(await buyer.c.fetch(urls.communityCharacterPublishApi, post({ characterRef: userSrc.ref, priceMicro: LIST })));
    check("a non-admin sending a price is refused (403 price_forbidden)", r.status === 403 && r.body?.code === "price_forbidden", `${r.status} ${JSON.stringify(r.body)}`);
    check("…and nothing was published", (await countOf(`SELECT count(*) AS n FROM published_character WHERE source_user_id = $1`, [buyer.id])) === 0);
  }
  {
    const r = await jsonOf(await admin.c.fetch(urls.ADMIN_COMMUNITY_CHARACTERS_API, post({ characterRef: paidSrc.ref, priceMicro: 3_000_000 })));
    check("an off-ladder price is a 400", r.status === 400, `${r.status}`);
  }
  const pubPaid = await jsonOf(await admin.c.fetch(urls.ADMIN_COMMUNITY_CHARACTERS_API, post({ characterRef: paidSrc.ref, priceMicro: LIST })));
  check("admin publishes a character WITH a price", pubPaid.status === 200 && typeof pubPaid.body?.publicId === "string", `${pubPaid.status} ${JSON.stringify(pubPaid.body)}`);
  const P = pubPaid.body?.publicId;
  if (!P) throw new Error("paid publication failed — cannot continue");
  publicIds.push(P);
  {
    const row = await one(`SELECT price_micro::text AS p, priced_at, sale_price_micro FROM published_character WHERE public_id = $1`, [P]);
    check("the publication is BORN with its price", Number(row?.p) === LIST && row?.priced_at != null && row?.sale_price_micro == null, JSON.stringify(row));
    const audit = await q(`SELECT actor_user_id, price_micro::text AS p FROM character_price_change WHERE public_id = $1`, [P]);
    check("…and an audit row names the admin and the price", audit.length === 1 && audit[0].actor_user_id === admin.id && Number(audit[0].p) === LIST, JSON.stringify(audit));
  }
  const pubFree = await jsonOf(await admin.c.fetch(urls.ADMIN_COMMUNITY_CHARACTERS_API, post({ characterRef: freeSrc.ref })));
  const F = pubFree.body?.publicId;
  if (!F) throw new Error(`free publication failed — cannot continue: ${pubFree.status} ${JSON.stringify(pubFree.body)}`);
  publicIds.push(F);
  check("publishing without a price is free", (await one(`SELECT price_micro FROM published_character WHERE public_id = $1`, [F]))?.price_micro == null);
  {
    const c = await jsonOf(await promoOnly.c.fetch(cloneApi(F), post()));
    check("a free character clones as before (200)", c.status === 200 && typeof c.body?.ref === "string", `${c.status}`);
    const r = await jsonOf(await admin.c.fetch(catalogApi(F), send("PATCH", { priceMicro: LIST })));
    check("free → paid is refused once someone else holds a copy (422 price_has_holders)", r.status === 422 && r.body?.code === "price_has_holders", `${r.status} ${JSON.stringify(r.body)}`);
    check("…and the character is still free", (await one(`SELECT price_micro FROM published_character WHERE public_id = $1`, [F]))?.price_micro == null);
  }
  {
    const r = await jsonOf(await buyer.c.fetch(catalogApi(P), send("PATCH", { priceMicro: null })));
    check("a non-admin cannot PATCH the catalog entry", r.status === 403 || r.status === 401, `${r.status}`);
    const g = await jsonOf(await guest.fetch(catalogApi(P), send("PATCH", { priceMicro: null })));
    check("…nor can a guest", g.status === 401 || g.status === 403 || g.status === 307, `${g.status}`);
    check("…and the price is unchanged", Number((await one(`SELECT price_micro::text AS p FROM published_character WHERE public_id = $1`, [P]))?.p) === LIST);
  }
  const saleBody = { sale: { priceMicro: SALE, endsAt: Date.now() + 7 * DAY } };
  {
    const r = await jsonOf(await admin.c.fetch(catalogApi(P), send("PATCH", saleBody)));
    check("a sale inside 30 days of pricing is refused (422 sale_too_soon)", r.status === 422 && r.body?.code === "sale_too_soon", `${r.status} ${JSON.stringify(r.body)}`);
    const notLower = await jsonOf(await admin.c.fetch(catalogApi(P), send("PATCH", { sale: { priceMicro: LIST, endsAt: Date.now() + 7 * DAY } })));
    check("a sale that is not lower is refused", notLower.status === 422 && notLower.body?.code === "sale_not_lower", `${notLower.status} ${JSON.stringify(notLower.body)}`);
  }
  // 31 days later…
  await q(`UPDATE published_character SET priced_at = priced_at - $2::bigint WHERE public_id = $1`, [P, 31 * DAY]);
  {
    const r = await jsonOf(await admin.c.fetch(catalogApi(P), send("PATCH", saleBody)));
    check("…and allowed once the list price has stood for 30 days", r.status === 200 && r.body?.price?.salePriceMicro === SALE, `${r.status} ${JSON.stringify(r.body)}`);
    const st = await jsonOf(await buyer.c.fetch(unlockApi(P)));
    check("during the sale the buyer is quoted the SALE price, with the list price beside it", st.status === 200 && st.body?.price?.priceMicro === SALE && st.body?.price?.listPriceMicro === LIST && st.body?.price?.saleEndsAt > Date.now(), JSON.stringify(st.body));
    const before = await bal(buyer);
    const stale = await buy(buyer, P, unlockBody(LIST));
    check("a stale expected price charges nothing (409 price_changed)", stale.status === 409 && stale.body?.code === pricing.PRICE_CHANGED_CODE && stale.body?.price?.priceMicro === SALE, `${stale.status} ${JSON.stringify(stale.body)}`);
    check("…balance untouched, no unlock row", (await bal(buyer)) === before && (await liveUnlocks(buyer, P)).length === 0);
    const again = await jsonOf(await admin.c.fetch(catalogApi(P), send("PATCH", { sale: { priceMicro: pricing.UNLOCK_PRICE_POINTS_MICRO[0], endsAt: Date.now() + 3 * DAY } })));
    check("a running sale cannot be edited (422 sale_active)", again.status === 422 && again.body?.code === "sale_active", `${again.status}`);
    const end = await jsonOf(await admin.c.fetch(catalogApi(P), send("PATCH", { sale: null })));
    check("the sale can be ended", end.status === 200, `${end.status}`);
    const st2 = await jsonOf(await buyer.c.fetch(unlockApi(P)));
    check("…and the price is the list price again", st2.body?.price?.priceMicro === LIST && st2.body?.price?.saleEndsAt === null, JSON.stringify(st2.body));
    const audit = await countOf(`SELECT count(*) AS n FROM character_price_change WHERE public_id = $1`, [P]);
    check("every change is in the audit trail (birth, sale start, sale end)", audit === 3, `${audit}`);
  }

  // ── locked ─────────────────────────────────────────────────────────────────
  section("locked (non-buyer and guest)");
  {
    const tail = (m) => m.slice(m.lastIndexOf(" ") + 1); // the description's marker is its last word
    const free = await html(guest, `/c/${enc(F)}`);
    const shown = Object.values(MARK).filter((m) => free.text.includes(tail(m)));
    check("CONTROL: a FREE character's page renders the definition markers", free.status === 200 && shown.length >= 2 && free.text.includes(OPENING), `status ${free.status}, markers shown ${shown.length}`);
    for (const [who, c] of [["guest", guest], ["signed-in non-buyer", buyer.c]]) {
      const page = await html(c, `/c/${enc(P)}`);
      const leaked = Object.entries(MARK).filter(([, m]) => page.text.includes(tail(m))).map(([k]) => k);
      check(`${who}: the 240-character teaser IS shown (the preview keeps it)`, page.text.includes(TEASER));
      check(`${who}: the paid page loads with the name and the opening line`, page.status === 200 && page.text.includes(NAME) && page.text.includes(OPENING), `status ${page.status}`);
      check(`${who}: NO definition text anywhere in the HTML (body, RSC payload, meta)`, leaked.length === 0, `leaked: ${leaked.join(", ")}`);
      check(`${who}: the page offers the unlock at the list price`, page.text.includes(`Unlock for ${pricing.formatPriceUsd(LIST)}`));
    }
    // Every LIST a paid character appears on carries its price, visibly (the
    // free character beside it is the control that the mark is not just text
    // that happens to be on the page).
    const priceText = pricing.formatPriceUsd(LIST);
    const adminHandle = (await one(`SELECT handle FROM "user" WHERE id = $1`, [admin.id]))?.handle;
    const profile = await html(guest, `/u/${enc(adminHandle)}`);
    check("the creator's profile grid shows the price on the paid character", profile.status === 200 && profile.text.includes(NAME) && profile.text.includes(priceText), `status ${profile.status}`);
    const tagPage = await html(guest, `/t/${enc(TAG)}`);
    check("the tag page shows the price on the paid character", tagPage.status === 200 && tagPage.text.includes(NAME) && tagPage.text.includes(priceText), `status ${tagPage.status}`);
    const discover = await jsonOf(await guest.fetch(`${urls.DISCOVER_SEARCH_API}?q=${enc(NAME)}`));
    const hit = discover.body?.items?.find((r) => r.card?.id === P);
    check("Discover search rows carry the price and the unlock door for a guest", hit?.card?.price?.priceMicro === LIST && String(hit?.card?.href).includes(`${pricing.UNLOCK_PARAM}=1`), `${discover.status} ${JSON.stringify(hit?.card?.price)}`);
    const freeHit = (await jsonOf(await guest.fetch(`${urls.DISCOVER_SEARCH_API}?q=${enc(FREE_NAME)}`))).body?.items?.find((r) => r.card?.id === F);
    check("CONTROL: a free character's row carries no price", freeHit !== undefined && freeHit.card.price === undefined, JSON.stringify(freeHit?.card?.price));

    const to = await redirectOf(buyer.c, `/start/${enc(P)}`);
    check("/start sends a locked visitor to the unlock dialog, not into a room", typeof to === "string" && to.startsWith(`/c/${P}`) && to.includes(`${pricing.UNLOCK_PARAM}=1`), `${to}`);
    const clone = await jsonOf(await buyer.c.fetch(cloneApi(P), post()));
    check("clone answers 402 character_locked with the unlock URL", clone.status === 402 && clone.body?.code === pricing.CHARACTER_LOCKED_CODE && String(clone.body?.unlockUrl).includes(`${pricing.UNLOCK_PARAM}=1`) && clone.body?.price?.priceMicro === LIST, `${clone.status} ${JSON.stringify(clone.body)}`);
    const remix = await jsonOf(await buyer.c.fetch(remixApi(P), post({})));
    check("remix answers 402 character_locked", remix.status === 402 && remix.body?.code === pricing.CHARACTER_LOCKED_CODE, `${remix.status} ${JSON.stringify(remix.body)}`);
    check("…and no copy was written for the non-buyer", (await publicLineages(buyer)).length === 0);
    const own = await redirectOf(admin.c, `/start/${enc(P)}`);
    check("the SELLER starts their own paid character without unlocking", typeof own === "string" && own.startsWith("/chats/"), `${own}`);
  }

  // ── purchase ───────────────────────────────────────────────────────────────
  section("purchase");
  {
    const g = await jsonOf(await guest.fetch(unlockApi(P), post(unlockBody(LIST))));
    check("a guest cannot unlock", g.status === 401 || g.status === 307, `${g.status}`);
    const uv = await buy(unverified, P, unlockBody(LIST));
    check("an unverified email cannot unlock (403)", uv.status === 403 && uv.body?.code === "email_unverified", `${uv.status} ${JSON.stringify(uv.body)}`);
    const noConsent = await buy(buyer, P, { attemptKey: crypto.randomUUID(), expectedPriceMicro: LIST });
    check("no consent → 400", noConsent.status === 400, `${noConsent.status}`);
    const promo = await buy(promoOnly, P, unlockBody(LIST));
    check("PROMO credit cannot buy an unlock (402 insufficient_credit, paid available 0)", promo.status === 402 && promo.body?.code === "insufficient_credit" && promo.body?.availableUsd === 0, `${promo.status} ${JSON.stringify(promo.body)}`);
    check("…nothing written for them", (await allUnlocks(promoOnly, P)).length === 0 && (await unlockDebits(promoOnly)).length === 0);
  }
  const before = await bal(buyer);
  {
    const [a, b] = await Promise.all([buy(buyer, P, unlockBody(LIST)), buy(buyer, P, unlockBody(LIST))]);
    const statuses = [a.status, b.status].sort().join(",");
    check("a double POST: one 201, one 200 `already`", statuses === "200,201", statuses);
    const debits = await unlockDebits(buyer);
    check("exactly ONE debit, for the price, stamped `character_unlock`", debits.length === 1 && Number(debits[0].amount_micro) === -LIST && debits[0].spend_category === "character_unlock", JSON.stringify(debits));
    const rows = await liveUnlocks(buyer, P);
    check("exactly ONE live unlock, recording the seller and the price paid", rows.length === 1 && rows[0].seller_user_id === admin.id && Number(rows[0].price_micro) === LIST && Number(rows[0].list_price_micro) === LIST && debits[0]?.ref_id === rows[0].id, JSON.stringify(rows));
    check("the balance fell by exactly the price", (await bal(buyer)) === before - LIST, `${before} → ${await bal(buyer)}`);
    const inv = await wallet.verifyBalanceInvariant(buyer.id);
    check("the ledger still sums to the balance", inv.ok, JSON.stringify(inv));
    const third = await buy(buyer, P, unlockBody(LIST));
    check("a later POST is `already` and charges nothing", third.status === 200 && third.body?.already === true && (await unlockDebits(buyer)).length === 1);
    let mail = [];
    for (let i = 0; i < 20 && mail.length === 0; i++) {
      mail = mailTo(buyer.email).filter((m) => m.subject === RECEIPT_SUBJECT);
      if (mail.length === 0) await sleep(250);
    }
    check("ONE receipt went to the buyer", mail.length === 1, `${mail.length}`);
  }
  const firstUnlock = (await liveUnlocks(buyer, P))[0];
  {
    const st = await jsonOf(await buyer.c.fetch(unlockApi(P)));
    check("the dialog state now reads unlocked", st.body?.unlocked === true && st.body?.price === null, JSON.stringify(st.body));
    const to = await redirectOf(buyer.c, `/start/${enc(P)}`);
    check("/start now lands in a chat", typeof to === "string" && to.startsWith("/chats/"), `${to}`);
    const copies = await publicLineages(buyer);
    check("the buyer's copy is stamped with the unlock", copies.length === 1 && copies[0].unlock_id === firstUnlock.id, JSON.stringify(copies));
    const page = await html(buyer.c, `/c/${enc(P)}`);
    check("the buyer's page shows the definition", page.text.includes(`DESCMARK${RUN}`) && page.text.includes(MARK.personality) && page.text.includes("Unlocked"));
    const remix = await jsonOf(await buyer.c.fetch(remixApi(P), post({})));
    check("the buyer can remix (privately)", remix.status === 200, `${remix.status} ${JSON.stringify(remix.body)}`);
    const all = await publicLineages(buyer);
    check("…and the remix is stamped too", all.length === 2 && all.every((l) => l.unlock_id === firstUnlock.id), JSON.stringify(all));
    for (const l of all) {
      const r = await jsonOf(await buyer.c.fetch(urls.communityCharacterPublishApi, post({ characterRef: l.short_id })));
      check(`a copy of the paid character cannot be published (422 paid_source) [${l.short_id}]`, r.status === 422 && r.body?.code === "paid_source", `${r.status} ${JSON.stringify(r.body)}`);
    }
    check("…and nothing of the buyer's went public", (await countOf(`SELECT count(*) AS n FROM published_character WHERE source_user_id = $1`, [buyer.id])) === 0);
  }

  // ── isolation ──────────────────────────────────────────────────────────────
  section("isolation");
  {
    const clone = await jsonOf(await promoOnly.c.fetch(cloneApi(P), post()));
    check("the buyer's unlock opens nobody else's door", clone.status === 402, `${clone.status}`);
    const st = await jsonOf(await promoOnly.c.fetch(unlockApi(P)));
    check("…and their dialog state is still locked", st.body?.unlocked === false && st.body?.price?.priceMicro === LIST);
    const foreign = await jsonOf(await admin.c.fetch(urls.adminUserUnlockRefundApi(promoOnly.ref, firstUnlock.id), post()));
    check("refunding an unlock under the WRONG user is a 404", foreign.status === 404, `${foreign.status}`);
    check("…and the unlock is untouched", (await liveUnlocks(buyer, P)).length === 1 && (await refundCredits(buyer)).length === 0);
  }

  // ── refund ─────────────────────────────────────────────────────────────────
  section("refund");
  {
    const nonAdmin = await jsonOf(await buyer.c.fetch(urls.adminUserUnlockRefundApi(buyer.ref, firstUnlock.id), post()));
    check("a user cannot refund themselves", nonAdmin.status === 403 || nonAdmin.status === 401, `${nonAdmin.status}`);
    const list = await jsonOf(await admin.c.fetch(urls.adminUserUnlocksApi(buyer.ref)));
    check("the admin sees the user's unlock", list.status === 200 && list.body?.unlocks?.length === 1 && list.body.unlocks[0].id === firstUnlock.id, JSON.stringify(list.body));
    const beforeRefund = await bal(buyer);
    const r = await jsonOf(await admin.c.fetch(urls.adminUserUnlockRefundApi(buyer.ref, firstUnlock.id), post()));
    check("admin refund & revoke succeeds", r.status === 200 && r.body?.ok === true && r.body?.already === false, `${r.status} ${JSON.stringify(r.body)}`);
    const credits = await refundCredits(buyer);
    check("the price paid came back, once, as an adjustment", credits.length === 1 && Number(credits[0].amount_micro) === LIST && credits[0].kind === "adjustment" && (await bal(buyer)) === beforeRefund + LIST, JSON.stringify(credits));
    const row = (await allUnlocks(buyer, P))[0];
    check("the unlock is revoked with reason `refund`", row.revoked_at != null && row.revoked_reason === "refund", JSON.stringify(row));
    const again = await jsonOf(await admin.c.fetch(urls.adminUserUnlockRefundApi(buyer.ref, firstUnlock.id), post()));
    check("a second refund pays nothing more", again.status === 200 && again.body?.already === true && (await refundCredits(buyer)).length === 1);
    check("the ledger still sums to the balance", (await wallet.verifyBalanceInvariant(buyer.id)).ok);
    const to = await redirectOf(buyer.c, `/start/${enc(P)}`);
    check("the door is locked again for the refunded buyer", typeof to === "string" && to.includes(`${pricing.UNLOCK_PARAM}=1`), `${to}`);
    const re = await buy(buyer, P, unlockBody(LIST));
    const rows = await allUnlocks(buyer, P);
    check("re-buying is a NEW unlock row (history kept)", re.status === 201 && rows.length === 2 && rows.filter((x) => x.revoked_at == null).length === 1, `${re.status} rows ${rows.length}`);
    await redirectOf(buyer.c, `/start/${enc(P)}`);
    const live = (await liveUnlocks(buyer, P))[0];
    // The clone door reuses the MOST RECENT un-edited public copy on the card
    // (here the remix), so that is the one re-stamped; the point is no third copy.
    const copies = await publicLineages(buyer);
    check("…and starting again re-stamps the reused copy with the new unlock (no third copy)", copies.length === 2 && copies.some((l) => l.unlock_id === live.id), JSON.stringify(copies));
  }

  // ── clawback ───────────────────────────────────────────────────────────────
  section("clawback");
  {
    const u = await mkUser("clawback", { fundMicro: 5_000_000 });
    const b = await buy(u, P, unlockBody(LIST));
    // PAID money throughout: a verified account also holds a promo welcome
    // credit, which is exactly what must NOT absorb the clawback.
    const paid = () => wallet.getPaidBalanceMicro(u.id);
    check("setup: bought with a $5.00 paid balance", b.status === 201 && (await paid()) === 5_000_000 - LIST, `${b.status} paid ${await paid()}`);
    const adj = await jsonOf(await admin.c.fetch(urls.adminUserBillingApi(u.ref), post({ amountUsd: -5, note: "suite: take the top-up back" })));
    check("the admin takes the $5.00 back", adj.status === 200 && adj.body?.ok === true, `${adj.status} ${JSON.stringify(adj.body)}`);
    const rows = await allUnlocks(u, P);
    check("the overdraft reversed the unlock (revoked, reason `admin`)", rows.length === 1 && rows[0].revoked_at != null && rows[0].revoked_reason === "admin", JSON.stringify(rows));
    check("…and PAID money ends at zero, not in debt (promo credit untouched)", (await paid()) === 0 && (await bal(u)) >= 0, `paid ${await paid()} balance ${await bal(u)}`);
    check("the ledger still sums to the balance", (await wallet.verifyBalanceInvariant(u.id)).ok);
    const clone = await jsonOf(await u.c.fetch(cloneApi(P), post()));
    check("their door is locked again", clone.status === 402, `${clone.status}`);

    const keeper = await mkUser("keeper", { fundMicro: 20_000_000 });
    await buy(keeper, P, unlockBody(LIST));
    const small = await jsonOf(await admin.c.fetch(urls.adminUserBillingApi(keeper.ref), post({ amountUsd: -1, note: "suite: a correction that does not overdraw" })));
    check("a deduction that leaves paid money positive reverses nothing", small.status === 200 && (await liveUnlocks(keeper, P)).length === 1);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
async function cleanup() {
  try {
    const { failures } = await wipeTestFootprint(pool, { emailLike: EMAIL_LIKE, ids: userIds, publicIds, cardIdLike: `cunlock${RUN}%` });
    if (failures.length) console.log(`cleanup: failed tables: ${failures.join(", ")}`);
  } catch (e) {
    console.log(`cleanup: wipeTestFootprint threw: ${e.message}`);
  }
  if (promoOwner) {
    for (const sql of [
      "DELETE FROM promo_redemption WHERE campaign_id IN (SELECT id FROM promo_campaign WHERE created_by=$1)",
      "DELETE FROM promo_code WHERE campaign_id IN (SELECT id FROM promo_campaign WHERE created_by=$1)",
      "DELETE FROM promo_audit WHERE campaign_id IN (SELECT id FROM promo_campaign WHERE created_by=$1)",
      "DELETE FROM promo_campaign WHERE created_by=$1",
    ])
      await pool.query(sql, [promoOwner]).catch((e) => console.log(`cleanup: ${e.message}`));
  }
  await pool.end().catch(() => {});
  try {
    unlinkSync(EMAIL_LOG);
  } catch {
    /* never written */
  }
  if (child) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}
process.on("SIGINT", async () => {
  await cleanup();
  process.exit(130);
});

const started = Date.now();
try {
  if (await portInUse()) throw new Error(`something already answers on :${PORT} — refusing to run against a foreign server`);
  bootServer();
  if (!(await waitForServer())) throw new Error(`server never became ready\n${SERVER_LOG.slice(-3000)}`);
  await run();
} catch (e) {
  fail++;
  console.error("\x1b[31m✗ suite aborted:\x1b[0m", e?.stack || e);
  console.error(SERVER_LOG.slice(-2500));
} finally {
  await cleanup();
}
console.log(`\n${pass} passed, ${fail} failed  (${Math.round((Date.now() - started) / 1000)}s)`);
process.exit(fail ? 1 : 0);
