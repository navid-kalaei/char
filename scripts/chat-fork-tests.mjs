// Regression tests for chat FORKING + COMMENTS (community slice 4b) over the
// real HTTP stack:
//
//   - the fork route's gates in order: 401 no-cookie (the signed-out page's
//     sign-in prompt is what a 401 drives), 403 unverified email, 400 bad body /
//     out-of-range branch point, 404 unknown + TOMBSTONED source, 422 when the
//     character has left the public catalog;
//   - VERSION PINNING (decision 4): after the catalog moves to a newer card, a
//     fork still pins the card the STORY was written with — the fork's private
//     chat composes against the old snapshot, and the new one is nowhere in it;
//   - BRANCH POINTS: fork-from-end carries the whole frozen transcript;
//     branch-at-seq stops exactly there and carries nothing after it; the copy is
//     the FROZEN text (so hidden messages / unpicked swipes can't arrive via a
//     fork either) and lands as an ordinary private chat (own rows, own user);
//   - fork_count counts PRIVATE forks too, while Continuations lists only the
//     PUBLISHED ones — and a later publish of a fork stamps fork_of_*/fork_point_seq
//     and appears on the source's page, anonymous forks included (the chain never
//     loses a link) but WITHOUT a handle;
//   - the fork's provenance banner on the private chat, and cross-user isolation
//     of it (another account's chat resolves to nothing);
//   - COMMENTS: post/reply, the ONE-LEVEL rule enforced server-side (a reply to a
//     reply is 422, not a silent third level), cross-target parents rejected,
//     comments on a tombstoned story 404, the removed placeholder (author delete
//     + moderation) with the body GONE from the page, foreign delete 404,
//     top/new sort, and the `comment` report target kind resolving through its
//     parent (including going 404 once the parent story is tombstoned).
//
//   npm run test:chat-fork
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR with
// CHAR_FAKE_INFERENCE (the publish screen derives verdicts from content markers —
// no model call) and raised publish/fork/comment knobs. Set CHAR_BASE=<url> to
// run against a running server. REQUIRES DATABASE_URL (seeding + row assertions).

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { seedLineage, shortIdSql } from "./lib/test-ids.mjs";

// 3191: below chat-publish's 3192 (3193 social, 3194 persona, 3195 chat-import,
// 3196 onboarding, 3197 profile/billing, 3198 images/2FA, 3199 e2e). A foreign
// server on the port would "pass" waitForServer with the wrong env — the pre-boot
// guard below aborts loudly instead.
const PORT = Number(process.env.CHATFORK_PORT ?? 3191);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";

const AUTHOR_EMAIL = `chatfork-${RUN}-author@local.dev`;
const FORKER_EMAIL = `chatfork-${RUN}-forker@local.dev`;
const OTHER_EMAIL = `chatfork-${RUN}-other@local.dev`;
const UNVERIFIED_EMAIL = `chatfork-${RUN}-unverified@local.dev`;
const ANON_EMAIL = `chatfork-${RUN}-anon@local.dev`;
const AUTHOR_HANDLE = `cf${RUN}a`;
const FORKER_HANDLE = `cf${RUN}f`;
const OTHER_HANDLE = `cf${RUN}o`;
const UNVERIFIED_HANDLE = `cf${RUN}u`;
const ANON_HANDLE = `cf${RUN}n`;

const CHAR_NAME = `Aoi Fork ${RUN}`;
const TITLE_MAIN = `Rooftop fork ${RUN}`;
const TITLE_UPDATED = `Updated char story ${RUN}`;
const TITLE_DOOMED = `Doomed story ${RUN}`;
const TITLE_CONT = `And then the sun came up ${RUN}`;
const TITLE_ANON = `A colder ending ${RUN}`;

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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-chatfork)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-chatfork",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_INFERENCE: "prompt=1;completion=1;cost=0;reply=test",
      // The suite forks/comments/publishes faster than any human; each 429 path is
      // asserted at the shared-limiter level (rate-limit tests), not over HTTP.
      CHAR_CHAT_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_CHAT_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_PERSONA_PUBLISH_RATE_PER_MIN: "1000",
      CHAR_PERSONA_PUBLISH_RATE_PER_DAY: "10000",
      CHAR_FORK_RATE_PER_MIN: "1000",
      CHAR_FORK_RATE_PER_DAY: "10000",
      CHAR_COMMENT_RATE_PER_MIN: "1000",
      CHAR_COMMENT_RATE_PER_DAY: "10000",
      CHAR_REPORT_RATE_PER_MIN: "1000",
      CHAR_REPORT_RATE_PER_DAY: "10000",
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
    // The ONE shared sweep (scripts/lib/test-cleanup.mjs); lineageIdLike reaches
    // the catalog fixtures owned by the fake 'chatfork-admin' user.
    await wipeTestFootprint(pool, {
      emailLike: `chatfork-${RUN}%@local.dev`,
      cardIdLike: `chatfork${RUN}%`,
      lineageIdLike: `chatfork-${RUN}%`,
    });
  } finally {
    await pool.end().catch(() => {});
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
  return c;
}

async function createPersona(c, name, description) {
  const res = await c.fetch("/api/personas", json({ name, description }));
  const body = await res.json().catch(() => ({}));
  if (!body.persona?.id) throw new Error(`persona create failed: ${res.status}`);
  return body.persona;
}

async function publishPersona(c, personaRef) {
  const res = await c.fetch("/api/community/personas", json({ personaRef }));
  if (res.status !== 200) throw new Error(`persona publish failed: ${res.status}`);
  return res.json();
}

/** Seed a content-addressed card + (optionally) its live catalog entry. */
async function seedCharacter(pool, { name, inCatalog = true, tag }) {
  const cardId = `chatfork${RUN}${tag}`;
  await pool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, NULL, $3)`,
    [cardId, JSON.stringify({ name, spec: "chara_card_v3" }), Date.now()],
  );
  let catalogId = null;
  if (inCatalog) {
    catalogId = `cfc${RUN}${tag}`;
    await pool.query(
      `INSERT INTO published_character
         (public_id, card_id, source_user_id, source_lineage_id, tags_override, archived_at, published_at, current_seq)
       VALUES ($1, $2, 'chatfork-admin', $3, NULL, NULL, $4, 1)`,
      [catalogId, cardId, `chatfork-${RUN}-lin-${tag}`, Date.now()],
    );
    // Slice 5a: a published character IS its version rows — `published_character`
    // alone is an incomplete state the app never produces (every publish appends a
    // version, and migration 0032 backfilled seq 1 onto the whole legacy catalog).
    // The B1 gate joins the version table, so seeding without this row would test
    // a shape that cannot exist.
    await pool.query(
      `INSERT INTO published_character_version (public_id, seq, card_id, screen_verdict, published_at)
       VALUES ($1, 1, $2, NULL, $3)`,
      [catalogId, cardId, Date.now()],
    );
  }
  return { cardId, catalogId };
}

/** Seed a private chat + messages at the row level. */
async function seedChat(pool, userId, cardId, messages, { title = "" } = {}) {
  const chatId = crypto.randomUUID();
  const now = Date.now();
  // `lineage_id` is NOT NULL since 0061 and FK-backed since 0065, so the
  // synthetic identity has to be a real lineage row. Per (user, card) so a
  // forker and the original publisher never share one.
  const lineageId = await seedLineage(pool, userId, `lin-${userId}-${cardId}`, cardId);
  await pool.query(
    `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, $4, $5, $6, $6)`,
    [chatId, userId, cardId, lineageId, title, now],
  );
  for (let seq = 0; seq < messages.length; seq++) {
    const m = messages[seq];
    const mid = crypto.randomUUID();
    await pool.query(
      `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden, swipe_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [mid, chatId, seq, m.role, m.content, now + seq, m.hidden ?? false, m.swipes ? (m.swipeId ?? 0) : null],
    );
    if (m.swipes) {
      for (let i = 0; i < m.swipes.length; i++) {
        await pool.query(`INSERT INTO message_swipe (message_id, idx, content) VALUES ($1, $2, $3)`, [
          mid,
          i,
          m.swipes[i],
        ]);
      }
    }
  }
  return chatId;
}

async function publishChat(c, body) {
  const res = await c.fetch("/api/community/chats", json(body));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function fork(c, publicId, body = {}) {
  const res = await c.fetch(`/api/community/chats/${encodeURIComponent(publicId)}/fork`, json(body));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function comment(c, body) {
  const res = await c.fetch("/api/community/comments", json(body));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** The forker's lineage minted by the first fork (S1 reuse check). */
let forkedLineageId = null;

async function run(pool) {
  console.log(`\nChat forking + comments (slice 4b) → ${BASE}\n`);

  // ── Accounts ───────────────────────────────────────────────────────────────
  const author = await makeUser(pool, AUTHOR_EMAIL, "Yuki Author", { handle: AUTHOR_HANDLE });
  const forker = await makeUser(pool, FORKER_EMAIL, "Rin Forker", { handle: FORKER_HANDLE });
  const other = await makeUser(pool, OTHER_EMAIL, "Other O", { handle: OTHER_HANDLE });
  const unverified = await makeUser(pool, UNVERIFIED_EMAIL, "Unverified U", {
    handle: UNVERIFIED_HANDLE,
    verified: false,
  });
  const anonUser = await makeUser(pool, ANON_EMAIL, "Mika Anon", { handle: ANON_HANDLE });

  const idOf = async (email) =>
    (await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email])).rows[0]?.id;
  const authorId = await idOf(AUTHOR_EMAIL);
  const forkerId = await idOf(FORKER_EMAIL);
  const anonId = await idOf(ANON_EMAIL);
  if (!authorId || !forkerId) throw new Error("seeded users not found");

  const personaAuthor = await createPersona(author, `Night Owl ${RUN}`, "author persona");
  await publishPersona(author, personaAuthor.id);
  const personaForker = await createPersona(forker, `Moonlark ${RUN}`, "forker persona");
  await publishPersona(forker, personaForker.id);
  const personaAnon = await createPersona(anonUser, `Ghost ${RUN}`, "anon persona");
  await publishPersona(anonUser, personaAnon.id);

  // Two characters: `main` stays on its v1 card; `upd` gets moved to a v2 card
  // AFTER its story publishes, which is the version-pinning probe.
  const mainChar = await seedCharacter(pool, { name: CHAR_NAME, tag: "main" });
  const updChar = await seedCharacter(pool, { name: `${CHAR_NAME} v1`, tag: "upd" });
  const doomedChar = await seedCharacter(pool, { name: `Doomed ${RUN}`, tag: "doom" });

  // The main story: 5 visible messages + a hidden one + a swiped one, so the
  // FROZEN copy (not the live chat) is provably what a fork carries.
  const SECRET_HIDDEN = `SECRET-HIDDEN-${RUN}`;
  const SECRET_SWIPE = `SECRET-SWIPE-${RUN}`;
  const chatMain = await seedChat(
    pool,
    authorId,
    mainChar.cardId,
    [
      { role: "character", content: `M1 hello ${RUN}` },
      { role: "user", content: `M2 hey ${RUN}` },
      { role: "character", content: SECRET_HIDDEN, hidden: true },
      {
        role: "character",
        content: `M3 picked ${RUN}`,
        swipes: [SECRET_SWIPE, `M3 picked ${RUN}`],
        swipeId: 1,
      },
      { role: "user", content: `M4 later ${RUN}` },
      { role: "character", content: `M5 end ${RUN}` },
    ],
    { title: TITLE_MAIN },
  );
  const pubMain = await publishChat(author, { chatId: chatMain, title: TITLE_MAIN });
  if (pubMain.status !== 200) throw new Error(`main publish failed: ${JSON.stringify(pubMain)}`);
  const mainId = pubMain.body.publicId;
  check("fixture: main story published with 5 frozen messages", true);

  // ── Fork route gates ───────────────────────────────────────────────────────
  const anonFork = await client().fetch(`/api/community/chats/${mainId}/fork`, json({}));
  check(
    "🔒 signed-out fork → 401 (what drives the page's in-place sign-in prompt)",
    anonFork.status === 401,
    `status ${anonFork.status}`,
  );

  const unverFork = await fork(unverified, mainId);
  check(
    "🔒 unverified email → 403 email_unverified",
    unverFork.status === 403 && unverFork.body.code === "email_unverified",
    `status ${unverFork.status} code ${unverFork.body.code}`,
  );

  const unknownFork = await fork(other, "zzzzzzzzzzzz");
  check("🔒 unknown story → 404", unknownFork.status === 404, `status ${unknownFork.status}`);
  const badIdFork = await fork(other, "not-a-valid-id!");
  check("🔒 invalid public id → 404", badIdFork.status === 404, `status ${badIdFork.status}`);

  const badSeq = await fork(other, mainId, { seq: 99 });
  check(
    "🔒 branch point past the transcript → 400 bad_branch_point (never a silent clamp)",
    badSeq.status === 400 && badSeq.body.code === "bad_branch_point",
    `status ${badSeq.status} code ${badSeq.body.code}`,
  );
  const zeroSeq = await fork(other, mainId, { seq: 0 });
  check("🔒 seq 0 → 400 (zod min)", zeroSeq.status === 400, `status ${zeroSeq.status}`);
  const negSeq = await fork(other, mainId, { seq: -3 });
  check("🔒 negative seq → 400 (zod)", negSeq.status === 400, `status ${negSeq.status}`);

  // ── Fork from the END ──────────────────────────────────────────────────────
  const forkEnd = await fork(forker, mainId);
  check(
    "fork from end → 200 with a private chat url + carried count",
    forkEnd.status === 200 &&
      forkEnd.body.carriedMessages === 5 &&
      /^\/chats\/[^/]+\/[^/]+$/.test(forkEnd.body.url ?? ""),
    JSON.stringify(forkEnd.body),
  );
  const forkEndChatId = forkEnd.body.chatId;
  {
    const row = (
      await pool.query(
        `SELECT user_id, character_id, forked_from_published_chat_id, forked_from_seq, title
           FROM chat WHERE id = $1`,
        [forkEndChatId],
      )
    ).rows[0];
    check(
      "fork chat: owned by the FORKER, pins the story's card, stamps provenance",
      row?.user_id === forkerId &&
        row?.character_id === mainChar.cardId &&
        row?.forked_from_published_chat_id === mainId &&
        row?.forked_from_seq === 5 &&
        row?.title === TITLE_MAIN,
      JSON.stringify(row),
    );
    const msgs = (
      await pool.query(`SELECT seq, role, content FROM chat_message WHERE chat_id = $1 ORDER BY seq`, [
        forkEndChatId,
      ])
    ).rows;
    check(
      "fork copy: all 5 frozen messages, dense seqs from 0, roles preserved",
      msgs.length === 5 &&
        msgs[0]?.seq === 0 &&
        msgs[4]?.seq === 4 &&
        msgs[0]?.role === "character" &&
        msgs[1]?.role === "user",
      JSON.stringify(msgs.map((m) => [m.seq, m.role])),
    );
    check(
      "🔒 fork copies the FROZEN text — no hidden message, no unpicked swipe",
      msgs.every((m) => m.content !== SECRET_HIDDEN && !m.content.includes(SECRET_SWIPE)) &&
        msgs.some((m) => m.content === `M3 picked ${RUN}`),
      JSON.stringify(msgs.map((m) => m.content)),
    );
    const lineage = (
      await pool.query(
        `SELECT current_card_id, source FROM character_lineage WHERE user_id = $1 AND current_card_id = $2`,
        [forkerId, mainChar.cardId],
      )
    ).rows[0];
    check(
      "fork mints the forker's own lineage on the pinned card (chat can resolve it)",
      lineage?.current_card_id === mainChar.cardId && lineage?.source === "public",
      JSON.stringify(lineage),
    );
    const pointer = (
      await pool.query(`SELECT 1 FROM character_pointer WHERE user_id = $1 AND card_id = $2`, [
        forkerId,
        mainChar.cardId,
      ])
    ).rows.length;
    check("fork adds the entitlement pointer for the pinned card", pointer === 1);
    // S1: the forked card is someone else's — its system_prompt/PHI must never
    // take the operator's slots. Imported after loadEnvLocal() so the db client
    // sees DATABASE_URL (this suite runs under ts-register for exactly this).
    const { isImported } = await import("../src/lib/characters/character-trust.ts");
    forkedLineageId = (
      await pool.query(
        `SELECT id FROM character_lineage WHERE user_id = $1 AND current_card_id = $2`,
        [forkerId, mainChar.cardId],
      )
    ).rows[0]?.id;
    check("🔒 S1: the forked lineage is untrusted for prompt overrides", await isImported(forkerId, forkedLineageId));
  }

  // fork_count counts PRIVATE forks (nothing has been published from one yet).
  {
    const n = (await pool.query(`SELECT fork_count FROM published_chat WHERE public_id = $1`, [mainId]))
      .rows[0]?.fork_count;
    check("private fork bumps fork_count", n === 1, `fork_count ${n}`);
  }

  // ── Branch from a mid-chat message ─────────────────────────────────────────
  const forkMid = await fork(forker, mainId, { seq: 2 });
  check(
    "branch at seq 2 → 200 carrying exactly 2 messages",
    forkMid.status === 200 && forkMid.body.carriedMessages === 2,
    JSON.stringify(forkMid.body),
  );
  const forkMidChatId = forkMid.body.chatId;
  {
    const msgs = (
      await pool.query(`SELECT seq, content FROM chat_message WHERE chat_id = $1 ORDER BY seq`, [
        forkMidChatId,
      ])
    ).rows;
    check(
      "branch copy STOPS at the branch point — nothing after it is carried",
      msgs.length === 2 &&
        msgs[0]?.content === `M1 hello ${RUN}` &&
        msgs[1]?.content === `M2 hey ${RUN}` &&
        !msgs.some((m) => m.content.startsWith("M3") || m.content.startsWith("M4") || m.content.startsWith("M5")),
      JSON.stringify(msgs.map((m) => m.content)),
    );
    const row = (
      await pool.query(`SELECT forked_from_seq FROM chat WHERE id = $1`, [forkMidChatId])
    ).rows[0];
    check("branch point recorded on the private chat", row?.forked_from_seq === 2, JSON.stringify(row));
    const n = (await pool.query(`SELECT fork_count FROM published_chat WHERE public_id = $1`, [mainId]))
      .rows[0]?.fork_count;
    check("second fork bumps fork_count again", n === 2, `fork_count ${n}`);
    // S1 reuse path: the second fork reuses the public lineage on the same
    // pinned card — and it is still untrusted.
    const { isImported } = await import("../src/lib/characters/character-trust.ts");
    const midLineage = (await pool.query(`SELECT lineage_id FROM chat WHERE id = $1`, [forkMidChatId])).rows[0]
      ?.lineage_id;
    check(
      "🔒 S1: a second fork reuses the same lineage, still untrusted",
      midLineage === forkedLineageId && (await isImported(forkerId, midLineage)),
      `${midLineage} vs ${forkedLineageId}`,
    );
  }

  // The author may fork their own story (a private continuation, not a republish).
  const selfFork = await fork(author, mainId, { seq: 1 });
  check("author can fork their own story", selfFork.status === 200, JSON.stringify(selfFork.body));

  // ── The provenance banner (and its isolation) ──────────────────────────────
  {
    const room = await forker.fetch(forkEnd.body.url);
    check("fork room → 200 for its owner", room.status === 200, `status ${room.status}`);
    const html = room.status === 200 ? await room.text() : "";
    check(
      '"Forked from <title> · @author" banner links back to the story',
      html.includes("Forked from") &&
        html.includes(TITLE_MAIN) &&
        html.includes(`@${AUTHOR_HANDLE}`) &&
        html.includes(`/s/${mainId}`),
      "banner missing",
    );
    check("the fork room is a LIVE chat (composer present)", html.includes("Message "), "no composer");
    // Isolation: the same URL under another account must not resolve.
    const foreign = await other.fetch(forkEnd.body.url);
    check(
      "🔒 another account opening the fork's URL → 404 (never another user's chat)",
      foreign.status === 404,
      `status ${foreign.status}`,
    );
  }

  // ── VERSION PINNING: the character moves on AFTER the story publishes ──────
  const chatUpd = await seedChat(
    pool,
    authorId,
    updChar.cardId,
    [
      { role: "character", content: `U1 old snapshot ${RUN}` },
      { role: "user", content: `U2 ${RUN}` },
    ],
    { title: TITLE_UPDATED },
  );
  const pubUpd = await publishChat(author, { chatId: chatUpd, title: TITLE_UPDATED });
  if (pubUpd.status !== 200) throw new Error(`upd publish failed: ${JSON.stringify(pubUpd)}`);
  const updId = pubUpd.body.publicId;
  // The creator publishes a NEW version of the character: same catalog entry,
  // new content-addressed card.
  const v2CardId = `chatfork${RUN}updv2`;
  await pool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, NULL, $3)`,
    [v2CardId, JSON.stringify({ name: `${CHAR_NAME} v2`, spec: "chara_card_v3" }), Date.now()],
  );
  await pool.query(`UPDATE published_character SET card_id = $1 WHERE public_id = $2`, [
    v2CardId,
    updChar.catalogId,
  ]);
  {
    const forkUpd = await fork(forker, updId);
    check(
      "fork still works after the character was updated (gate is catalog identity)",
      forkUpd.status === 200,
      JSON.stringify(forkUpd.body),
    );
    const row = (
      await pool.query(`SELECT character_id FROM chat WHERE id = $1`, [forkUpd.body.chatId])
    ).rows[0];
    check(
      "🔒 fork PINS the version the story was written with — the update can't reach it",
      row?.character_id === updChar.cardId && row?.character_id !== v2CardId,
      `character_id ${row?.character_id} (v1 ${updChar.cardId} / v2 ${v2CardId})`,
    );
  }

  // ── Character no longer public → 422 ──────────────────────────────────────
  const chatDoomed = await seedChat(pool, authorId, doomedChar.cardId, [
    { role: "character", content: `D1 ${RUN}` },
  ], { title: TITLE_DOOMED });
  const pubDoomed = await publishChat(author, { chatId: chatDoomed, title: TITLE_DOOMED });
  if (pubDoomed.status !== 200) throw new Error(`doomed publish failed: ${JSON.stringify(pubDoomed)}`);
  const doomedId = pubDoomed.body.publicId;
  await pool.query(`UPDATE published_character SET archived_at = $1 WHERE public_id = $2`, [
    Date.now(),
    doomedChar.catalogId,
  ]);
  {
    const res = await fork(forker, doomedId);
    check(
      "🔒 character left the catalog → 422 character_unavailable",
      res.status === 422 && res.body.code === "character_unavailable",
      `status ${res.status} code ${res.body.code}`,
    );
  }

  // ── Continuations: private forks count, published forks list ───────────────
  const canonicalMain = `/s/${mainId}/${TITLE_MAIN.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  {
    const res = await fetch(`${BASE}${canonicalMain}`, { redirect: "manual" });
    const html = res.status === 200 ? await res.text() : "";
    // Three private forks so far: fork-from-end, branch-at-2, and the author's
    // own branch-at-1. All private, so none is listed below.
    check("story page → 200 with 3 private forks in the stats", res.status === 200 && html.includes("3 forks"), `status ${res.status}`);
    check(
      "🔒 private forks are COUNTED but never listed (no Continuations section)",
      !html.includes("Continuations"),
      "Continuations rendered with no published forks",
    );
    check("fork affordances present (primary CTA + per-message branch)", html.includes("Fork &amp; continue") && html.includes("Branch from here"));
  }

  // The forker publishes their fork-from-end → it becomes a Continuation.
  const pubCont = await publishChat(forker, { chatId: forkEndChatId, title: TITLE_CONT });
  check("a fork can be published like any chat", pubCont.status === 200, JSON.stringify(pubCont.body));
  const contId = pubCont.body.publicId;
  {
    const row = (
      await pool.query(
        `SELECT fork_of_published_chat_id, fork_point_seq, message_count FROM published_chat WHERE public_id = $1`,
        [contId],
      )
    ).rows[0];
    check(
      "publishing a fork STAMPS fork_of_* from the private chat's columns",
      row?.fork_of_published_chat_id === mainId && row?.fork_point_seq === 5,
      JSON.stringify(row),
    );
  }
  // An ANONYMOUS published fork: stays in the chain, without a handle.
  const forkAnon = await fork(anonUser, mainId, { seq: 3 });
  check("anon user forks at seq 3", forkAnon.status === 200, JSON.stringify(forkAnon.body));
  const pubAnon = await publishChat(anonUser, {
    chatId: forkAnon.body.chatId,
    title: TITLE_ANON,
    anonymous: true,
  });
  check("anonymous publish of a fork → 200", pubAnon.status === 200, JSON.stringify(pubAnon.body));
  {
    const res = await fetch(`${BASE}${canonicalMain}`, { redirect: "manual" });
    const html = res.status === 200 ? await res.text() : "";
    check(
      "Continuations lists the published fork with its branch point + added count",
      html.includes("Continuations") &&
        html.includes(TITLE_CONT) &&
        html.includes(`@${FORKER_HANDLE}`) &&
        html.includes("branched at msg 5"),
      "continuation row missing",
    );
    check(
      "🔒 an anonymous fork stays in the chain but shows NO handle",
      html.includes(TITLE_ANON) && html.includes("Anonymous") && !html.includes(`@${ANON_HANDLE}`),
      "anonymous continuation wrong",
    );
    check(
      "2 published forks reported in the Continuations header",
      html.includes("2 published forks"),
      "count wrong",
    );
  }
  // A tombstoned fork leaves the shelf (every list read filters removed_at).
  await pool.query(`UPDATE published_chat SET removed_at = $1, removed_kind = 'author' WHERE public_id = $2`, [
    Date.now(),
    contId,
  ]);
  {
    const res = await fetch(`${BASE}${canonicalMain}`, { redirect: "manual" });
    const html = res.status === 200 ? await res.text() : "";
    check(
      "a tombstoned fork drops out of Continuations",
      !html.includes(TITLE_CONT) && html.includes(TITLE_ANON),
      "tombstoned continuation still listed",
    );
  }

  // ── Forking a TOMBSTONED story → 404 ──────────────────────────────────────
  {
    const res = await fork(forker, contId);
    check(
      "🔒 forking a tombstoned story → 404",
      res.status === 404,
      `status ${res.status}`,
    );
  }

  // ── COMMENTS ──────────────────────────────────────────────────────────────
  const anonComment = await client().fetch("/api/community/comments", json({ targetKind: "chat", targetId: mainId, body: "hi" }));
  check("🔒 signed-out comment → 401", anonComment.status === 401, `status ${anonComment.status}`);
  const unverComment = await comment(unverified, { targetKind: "chat", targetId: mainId, body: "hi" });
  check(
    "🔒 unverified email → 403 email_unverified",
    unverComment.status === 403 && unverComment.body.code === "email_unverified",
    `status ${unverComment.status} code ${unverComment.body.code}`,
  );
  const emptyComment = await comment(other, { targetKind: "chat", targetId: mainId, body: "   " });
  check("🔒 blank body → 400", emptyComment.status === 400, `status ${emptyComment.status}`);
  const longComment = await comment(other, { targetKind: "chat", targetId: mainId, body: "x".repeat(2001) });
  check("🔒 over-long body → 400", longComment.status === 400, `status ${longComment.status}`);
  const badKind = await comment(other, { targetKind: "persona", targetId: mainId, body: "hi" });
  check("🔒 non-commentable target kind → 400 (closed union)", badKind.status === 400, `status ${badKind.status}`);
  const ghostTarget = await comment(other, { targetKind: "chat", targetId: "zzzzzzzzzzzz", body: "hi" });
  check("🔒 comment on an unknown story → 404", ghostTarget.status === 404, `status ${ghostTarget.status}`);
  const tombTarget = await comment(other, { targetKind: "chat", targetId: contId, body: "hi" });
  check("🔒 comment on a tombstoned story → 404", tombTarget.status === 404, `status ${tombTarget.status}`);

  const ROOT_BODY = `Root comment ${RUN}`;
  const root = await comment(other, { targetKind: "chat", targetId: mainId, body: ROOT_BODY });
  check("root comment posts → 200 with an id", root.status === 200 && !!root.body.id, JSON.stringify(root.body));
  const rootId = root.body.id;

  const REPLY_BODY = `A reply ${RUN}`;
  const reply = await comment(author, { targetKind: "chat", targetId: mainId, body: REPLY_BODY, parentId: rootId });
  check("reply to a root posts → 200", reply.status === 200, JSON.stringify(reply.body));
  const replyId = reply.body.id;

  // The one-level rule — the whole reason parenting is server-checked.
  const deep = await comment(forker, {
    targetKind: "chat",
    targetId: mainId,
    body: "third level",
    parentId: replyId,
  });
  check(
    "🔒 reply to a REPLY → 422 too_deep (one level, enforced server-side)",
    deep.status === 422 && deep.body.code === "too_deep",
    `status ${deep.status} code ${deep.body.code}`,
  );
  {
    // `parent_id` is an FK to the uuid PK while `replyId` is the short ref the
    // API handed back (§10 A2) — comparing them directly would count 0 whatever
    // the server did, so this assertion would pass vacuously. Resolve first.
    const n = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM comment
          WHERE parent_id = (SELECT id FROM comment WHERE short_id = $1)`,
        [replyId],
      )
    ).rows[0]?.n;
    check("🔒 the refused third level wrote NO row", n === 0, `rows ${n}`);
  }
  const ghostParent = await comment(forker, {
    targetKind: "chat",
    targetId: mainId,
    body: "orphan",
    parentId: crypto.randomUUID(),
  });
  check("🔒 unknown parent → 404 parent_not_found", ghostParent.status === 404 && ghostParent.body.code === "parent_not_found", `status ${ghostParent.status}`);
  const crossParent = await comment(forker, {
    targetKind: "chat",
    targetId: updId,
    body: "smuggled",
    parentId: rootId,
  });
  check(
    "🔒 parent on ANOTHER target → 404 (a reply can't be smuggled onto a thread)",
    crossParent.status === 404 && crossParent.body.code === "parent_not_found",
    `status ${crossParent.status} code ${crossParent.body.code}`,
  );

  // ── Comments on the page ──────────────────────────────────────────────────
  {
    const res = await fetch(`${BASE}${canonicalMain}`, { redirect: "manual" });
    const html = res.status === 200 ? await res.text() : "";
    check(
      "comments render SERVER-SIDE (crawlable) with the thread + count",
      html.includes(ROOT_BODY) && html.includes(REPLY_BODY) && html.includes(`@${OTHER_HANDLE}`),
      "comment thread missing from the HTML",
    );
    check("comment sort tabs are plain links (?comments=new)", html.includes("?comments=new#comments"), "sort links missing");
    const newSort = await fetch(`${BASE}${canonicalMain}?comments=new`, { redirect: "manual" });
    const newHtml = newSort.status === 200 ? await newSort.text() : "";
    check("?comments=new renders the thread too", newSort.status === 200 && newHtml.includes(ROOT_BODY), `status ${newSort.status}`);
    const junkSort = await fetch(`${BASE}${canonicalMain}?comments=wat`, { redirect: "manual" });
    check("junk ?comments= falls back to the default (never a 400)", junkSort.status === 200, `status ${junkSort.status}`);
  }

  // ── Report a comment (the `comment` target kind resolves via its parent) ──
  {
    const res = await forker.fetch(
      "/api/community/reports",
      json({ targetKind: "comment", targetId: rootId, reason: "harassment" }),
    );
    check("reporting a comment → 200 (target resolves through its story)", res.status === 200, `status ${res.status}`);
    const row = (
      await pool.query(`SELECT target_kind, target_id FROM content_report WHERE target_id = $1`, [rootId])
    ).rows[0];
    check("report row stored with kind `comment`", row?.target_kind === "comment", JSON.stringify(row));
    const ghost = await forker.fetch(
      "/api/community/reports",
      json({ targetKind: "comment", targetId: crypto.randomUUID(), reason: "spam" }),
    );
    check("🔒 reporting an unknown comment → 404", ghost.status === 404, `status ${ghost.status}`);
  }

  // ── Delete: owner-only, tombstone with the placeholder ───────────────────
  {
    const foreign = await forker.fetch(`/api/community/comments/${rootId}`, { method: "DELETE" });
    check(
      "🔒 deleting someone else's comment → 404 (owner-scoped, same as unknown)",
      foreign.status === 404,
      `status ${foreign.status}`,
    );
    // §10 A10 (no oracle): "someone else's real comment" and "no such comment"
    // must be the SAME answer — status and body — now that the id in the path is
    // a short ref someone could otherwise probe for.
    const unknownDel = await forker.fetch("/api/community/comments/zzzzzzzzzzzz", { method: "DELETE" });
    check(
      "🔒 …byte-identical to deleting a comment ref that doesn't exist (A10)",
      unknownDel.status === foreign.status &&
        (await unknownDel.text()) === (await foreign.text()),
      `foreign ${foreign.status} unknown ${unknownDel.status}`,
    );
    const mine = await other.fetch(`/api/community/comments/${rootId}`, { method: "DELETE" });
    check("author deletes their own comment → 200", mine.status === 200, `status ${mine.status}`);
    const again = await other.fetch(`/api/community/comments/${rootId}`, { method: "DELETE" });
    check("🔒 double delete → 404 (already tombstoned)", again.status === 404, `status ${again.status}`);
    const row = (
      await pool.query(`SELECT removed_at, removed_kind, body FROM comment WHERE short_id = $1`, [rootId])
    ).rows[0];
    check(
      "delete is a TOMBSTONE — the row survives with removed_kind 'author'",
      row?.removed_at !== null && row?.removed_kind === "author" && row?.body === ROOT_BODY,
      JSON.stringify({ ...row, body: row?.body?.slice(0, 12) }),
    );
    const res = await fetch(`${BASE}${canonicalMain}`, { redirect: "manual" });
    const html = res.status === 200 ? await res.text() : "";
    check(
      "🔒 removed placeholder replaces the row and the BODY is gone from the page",
      html.includes("Comment deleted by author") && !html.includes(ROOT_BODY),
      "placeholder/body leak",
    );
    check(
      "the reply survives under the placeholder (the slot keeps the thread)",
      html.includes(REPLY_BODY),
      "reply lost with its parent",
    );
    check(
      "a removed root is excluded from the live count (reply only)",
      /Comments\s*<[^>]*>\s*1/.test(html) || html.includes(">1<"),
      "count includes the tombstone",
    );
  }
  // Moderation removal renders the other placeholder.
  {
    await pool.query(
      // §10 A2: `replyId` is the comment's short ref (what the API handed back),
      // so the raw fixture UPDATE keys on short_id rather than the uuid PK.
      `UPDATE comment SET removed_at = $1, removed_kind = 'moderation' WHERE short_id = $2`,
      [Date.now(), replyId],
    );
    const res = await fetch(`${BASE}${canonicalMain}`, { redirect: "manual" });
    const html = res.status === 200 ? await res.text() : "";
    check(
      "moderation removal renders its own placeholder, body gone",
      html.includes("Comment removed by moderation") && !html.includes(REPLY_BODY),
      "moderation placeholder wrong",
    );
  }
  // A tombstoned comment is no longer a reportable target.
  {
    const res = await forker.fetch(
      "/api/community/reports",
      json({ targetKind: "comment", targetId: rootId, reason: "spam" }),
    );
    check("🔒 reporting a tombstoned comment → 404", res.status === 404, `status ${res.status}`);
  }
  // Replying to a removed parent is refused (its slot is a record now).
  {
    const res = await comment(forker, {
      targetKind: "chat",
      targetId: mainId,
      body: "reply to a ghost",
      parentId: rootId,
    });
    check(
      "🔒 replying to a removed comment → 404 parent_not_found",
      res.status === 404 && res.body.code === "parent_not_found",
      `status ${res.status}`,
    );
  }

  // ── Isolation sweep on the new tables ────────────────────────────────────
  {
    const rows = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM chat WHERE forked_from_published_chat_id IS NOT NULL AND user_id = $1`,
        [forkerId],
      )
    ).rows[0];
    check("forker's fork chats belong to the forker only", (rows?.n ?? 0) >= 3, `n ${rows?.n}`);
    const leak = (
      await pool.query(
        `SELECT COUNT(*)::int AS n FROM chat WHERE id = $1 AND user_id <> $2`,
        [forkEndChatId, forkerId],
      )
    ).rows[0];
    check("🔒 no fork chat is visible under another user_id", leak?.n === 0, `n ${leak?.n}`);
    void anonId;
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
}

// ── main ─────────────────────────────────────────────────────────────────────
loadEnvLocal();
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (row-level seeding + assertions).");
  process.exit(2);
}

let server = null;
if (!EXTERNAL) {
  // A foreign server on the port would "pass" waitForServer with the wrong env.
  try {
    const probe = await fetch(`${BASE}/api/health`);
    if (probe.status < 500) {
      console.error(
        `Something is already listening on :${PORT}. This suite needs its OWN server ` +
          `(fake inference + raised fork/comment knobs). Stop it, or set CHATFORK_PORT.`,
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

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
let code = 0;
try {
  await run(pool);
  code = fail > 0 ? 1 : 0;
} catch (err) {
  console.error("\nsuite crashed:", err);
  code = 1;
} finally {
  await pool.end().catch(() => {});
  await cleanup();
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {
      /* already gone */
    }
  }
}
process.exit(code);
