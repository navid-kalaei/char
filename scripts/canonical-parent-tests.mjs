// Regression tests for the WRONG-PARENT canonical 308 on the two private
// two-segment URLs — `/chats/<characterRef>/<chatRef>` and
// `/studio/<characterRef>/<sessionRef>` — over the real HTTP stack.
//
// The scheme (ui-url-inventory.md §12, §15.7) says the LEAF is the address and
// the parent segment is redundant context: a leaf that resolves under a
// wrong-but-valid parent 308s to its canonical URL, carrying the whole query
// (§11.9), rather than dead-ending. Before this suite:
//   - `/chats` 404'd on a mismatch (a link saved before a character was
//     replaced just died);
//   - `/studio` was worse — it 307'd to the WRONG character's studio and
//     silently dropped the session you asked for.
//
// What is pinned here, and why each assertion is load-bearing:
//   - the canonical URL still 200s (a 308 whose target is broken is not a fix);
//   - the mismatch 308s to canonical with the ENTIRE query preserved;
//   - §10 A10 NO-ORACLE: refusing someone else's leaf is byte-identical to
//     refusing a nonexistent one — the 308 must never become a probe that says
//     "this ref exists, it just isn't yours";
//   - `/studio`'s unknown-session fallback (307 to the character's active
//     session) is UNCHANGED — the new branch must not swallow it;
//   - the studio redirect never targets its own URL (the ref-inequality guard):
//     a room that fails to assemble for any other reason must not 308 forever.
//
//   npm run test:canonical-parent
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR. Set CHAR_BASE
// to run against a running server. REQUIRES DATABASE_URL.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import pg from "pg";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { seedLineage, shortIdOf } from "./lib/test-ids.mjs";

// 3184: below community-browse's 3185 (see that file's port ladder).
const PORT = Number(process.env.CANONICAL_PORT ?? 3184);
const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
/** A well-formed short id (short-id.ts alphabet) that resolves to nothing. */
const ABSENT = "qqqqqqqqqqqq";
const EMAIL_LIKE = `canon-${RUN}%@local.dev`;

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

function client() {
  let cookie = "";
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

/** Sign up + clear BOTH onboarding steps (demographics, @handle), else every
 *  page under test 307s to /onboarding and proves nothing. */
async function signUp(pool, tag) {
  const email = `canon-${RUN}-${tag}@local.dev`;
  const c = client();
  const su = await c.fetch(
    "/api/auth/sign-up/email",
    json({ email, password: PASSWORD, name: `Canon ${tag}` }),
  );
  if (su.status !== 200) throw new Error(`sign-up ${tag} failed: ${su.status}`);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "male" }));
  if (ob.status >= 300) throw new Error(`onboarding ${tag} failed: ${ob.status}`);
  const handle = `t${RUN}${tag}`;
  const h = await c.fetch("/api/community/handle", json({ handle }));
  if (h.status !== 200) throw new Error(`handle ${tag} failed: ${h.status}`);
  const { rows } = await pool.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const id = rows[0]?.id;
  if (!id) throw new Error(`no user row for ${email}`);
  return { client: c, id, email };
}

/** A character the chat room can actually RENDER — seedLineage's placeholder
 *  card has no greeting, and the 200 control below is the whole point. */
async function seedCharacter(pool, userId, tag, name) {
  const lineageId = `canon-${RUN}-lin-${tag}`;
  const cardId = `canon${RUN}${tag}`;
  await pool.query(
    `INSERT INTO character_card (card_id, card, created_at) VALUES ($1, $2::jsonb, $3)`,
    [
      cardId,
      JSON.stringify({ name, description: "d", first_mes: "Hello.", spec: "chara_card_v3" }),
      Date.now(),
    ],
  );
  await seedLineage(pool, userId, lineageId, cardId);
  await pool.query(
    `INSERT INTO character_pointer (user_id, card_id, source, added_at)
     VALUES ($1, $2, 'created', $3) ON CONFLICT DO NOTHING`,
    [userId, cardId, Date.now()],
  );
  const ref = await shortIdOf(pool, "character_lineage", lineageId);
  return { lineageId, cardId, ref };
}

async function seedChat(pool, userId, character) {
  const id = crypto.randomUUID();
  const now = Date.now();
  await pool.query(
    `INSERT INTO chat (id, short_id, user_id, character_id, lineage_id, title, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
    [id, crypto.randomBytes(6).toString("hex").replace(/[0-9]/g, "q"), userId, character.cardId, character.lineageId, "Canon chat", now],
  );
  await pool.query(
    `INSERT INTO chat_message (id, chat_id, seq, role, content, at, hidden)
     VALUES ($1, $2, 0, 'assistant', 'Hello.', $3, false)`,
    [crypto.randomUUID(), id, now],
  );
  return { id, ref: await shortIdOf(pool, "chat", id) };
}

async function seedStudioSession(pool, userId, character) {
  const id = crypto.randomUUID();
  const now = Date.now();
  await pool.query(
    `INSERT INTO studio_session (id, short_id, user_id, character_lineage_id, title, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'Canon session', $5, $5)`,
    [id, crypto.randomBytes(6).toString("hex").replace(/[0-9]/g, "q"), userId, character.lineageId, now],
  );
  return { id, ref: await shortIdOf(pool, "studio_session", id) };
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
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-canon)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-canon",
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

const loc = (res) => res.headers.get("location") ?? "";

async function run(pool) {
  console.log(`\nWrong-parent canonical 308 → ${BASE}\n`);

  const a = await signUp(pool, "a");
  const b = await signUp(pool, "b");
  const alpha = await seedCharacter(pool, a.id, "alpha", "Alpha");
  const beta = await seedCharacter(pool, a.id, "beta", "Beta");
  const foreign = await seedCharacter(pool, b.id, "far", "Far");
  const chat = await seedChat(pool, a.id, alpha);
  const foreignChat = await seedChat(pool, b.id, foreign);
  const session = await seedStudioSession(pool, a.id, alpha);
  const foreignSession = await seedStudioSession(pool, b.id, foreign);

  // ── /chats/<characterRef>/<chatRef> ───────────────────────────────────────
  const canonicalChat = await a.client.fetch(`/chats/${alpha.ref}/${chat.ref}`);
  check(
    "canonical /chats/<char>/<chat> renders (200)",
    canonicalChat.status === 200,
    `status ${canonicalChat.status} loc ${loc(canonicalChat)}`,
  );

  const wrongParent = await a.client.fetch(`/chats/${beta.ref}/${chat.ref}?tab=memory&x=1`);
  check(
    "🔁 a chat under the WRONG character segment 308s to canonical",
    wrongParent.status === 308 &&
      loc(wrongParent).endsWith(`/chats/${alpha.ref}/${chat.ref}?tab=memory&x=1`),
    `status ${wrongParent.status} loc ${loc(wrongParent)}`,
  );

  const unknownLeaf = await a.client.fetch(`/chats/${beta.ref}/${ABSENT}`);
  const foreignLeaf = await a.client.fetch(`/chats/${beta.ref}/${foreignChat.ref}`);
  check("an unknown chat ref 404s", unknownLeaf.status === 404, `status ${unknownLeaf.status}`);
  check(
    "🔒 §10 A10 no-oracle: someone ELSE's chat ref is byte-identical to a nonexistent one",
    foreignLeaf.status === unknownLeaf.status && loc(foreignLeaf) === loc(unknownLeaf),
    `foreign ${foreignLeaf.status} ${loc(foreignLeaf)} vs unknown ${unknownLeaf.status} ${loc(unknownLeaf)}`,
  );

  // ── /studio/<characterRef>/<sessionRef> ───────────────────────────────────
  const canonicalStudio = await a.client.fetch(`/studio/${alpha.ref}/${session.ref}`);
  check(
    "canonical /studio/<char>/<session> renders (200)",
    canonicalStudio.status === 200,
    `status ${canonicalStudio.status} loc ${loc(canonicalStudio)}`,
  );

  const wrongStudioParent = await a.client.fetch(`/studio/${beta.ref}/${session.ref}?panel=sessions`);
  check(
    "🔁 a session under the WRONG character segment 308s to canonical (was: 307 to the wrong studio)",
    wrongStudioParent.status === 308 &&
      loc(wrongStudioParent).endsWith(`/studio/${alpha.ref}/${session.ref}?panel=sessions`),
    `status ${wrongStudioParent.status} loc ${loc(wrongStudioParent)}`,
  );

  const unknownSession = await a.client.fetch(`/studio/${beta.ref}/${ABSENT}`);
  const foreignSessionRes = await a.client.fetch(`/studio/${beta.ref}/${foreignSession.ref}`);
  check(
    "an unknown session ref still falls back to the character's studio (307, unchanged)",
    unknownSession.status === 307 && loc(unknownSession).endsWith(`/studio/${beta.ref}`),
    `status ${unknownSession.status} loc ${loc(unknownSession)}`,
  );
  check(
    "🔒 §10 A10 no-oracle: someone ELSE's session ref is byte-identical to a nonexistent one",
    foreignSessionRes.status === unknownSession.status &&
      loc(foreignSessionRes) === loc(unknownSession),
    `foreign ${foreignSessionRes.status} ${loc(foreignSessionRes)} vs unknown ${unknownSession.status} ${loc(unknownSession)}`,
  );
  check(
    "the studio fallback never targets the URL it was requested at (no 308 loop)",
    !loc(unknownSession).endsWith(`/studio/${beta.ref}/${ABSENT}`),
    `loc ${loc(unknownSession)}`,
  );

  // ── the loading.tsx Suspense trap (auth.md §13, route-guard invariant 3) ───
  // A `loading.tsx` at or above a page starts the response streaming before the
  // page body runs, so `notFound()` becomes a 200 and `redirect()` a 200 +
  // client navigation. These pin the STATUS, which is the only way to see it —
  // the rendered HTML looks correct either way.
  const unknownCharStudio = await a.client.fetch(`/studio/${ABSENT}`);
  check(
    "🔒 an unknown character's studio 404s with a real status (no loading.tsx shadow)",
    unknownCharStudio.status === 404,
    `status ${unknownCharStudio.status} loc ${loc(unknownCharStudio)}`,
  );
  const bareStudio = await a.client.fetch(`/studio/${alpha.ref}`);
  check(
    "/studio/<char> hands off to the session URL as a real 307",
    bareStudio.status === 307 && loc(bareStudio).includes(`/studio/${alpha.ref}/`),
    `status ${bareStudio.status} loc ${loc(bareStudio)}`,
  );
  // Each of these four indexes keeps a route-level skeleton, moved into an
  // `(index)` route group so the Suspense boundary covers the index ONLY. Both
  // halves are asserted together because that pairing IS the fix: the index
  // still streams (200), and its `[id]` sibling — now outside the boundary —
  // still answers a real 404. Get the group scoping wrong and the second half
  // silently reverts to 200, which is the state this suite was written to catch.
  // `skeleton` = this index keeps a route-level `loading.tsx`, moved into an
  // `(index)` route group so the Suspense boundary covers the index ONLY. Three
  // assertions per tree, because the fix is the COMBINATION:
  //   - the index still renders (200);
  //   - the fallback really is in the streamed HTML (`aria-busy`), i.e. the
  //     boundary is live rather than a file nobody reaches;
  //   - the `[id]` sibling — now OUTSIDE the boundary — answers a real 404 and
  //     carries no fallback. Mis-scope the group and this one silently reverts
  //     to 200, which is the whole defect this suite exists to catch.
  // `/ideas` is listed with skeleton:false on purpose: its index is a SYNC
  // server component wrapping a "use client" child, so it can never suspend and
  // a loading.tsx there would be a file that never renders (its old one only
  // ever painted over the `[ideaRef]` pages, in the index's shape).
  const BUSY = 'aria-busy="true"';
  for (const { label, skeleton } of [
    { label: "characters", skeleton: true },
    { label: "personas", skeleton: true },
    { label: "lorebooks", skeleton: true },
    { label: "ideas", skeleton: false },
  ]) {
    const idx = await a.client.fetch(`/${label}`);
    const idxHtml = await idx.text();
    check(
      `/${label} index still renders (200)`,
      idx.status === 200,
      `status ${idx.status} loc ${loc(idx)}`,
    );
    check(
      skeleton
        ? `/${label} streams its (index)-scoped skeleton`
        : `/${label} has no skeleton (a sync index cannot suspend)`,
      idxHtml.includes(BUSY) === skeleton,
      `aria-busy present: ${idxHtml.includes(BUSY)}`,
    );
    const r = await a.client.fetch(`/${label}/${ABSENT}`);
    const rHtml = await r.text();
    check(
      `🔒 an unknown ref under /${label} 404s with a real status`,
      r.status === 404,
      `status ${r.status} loc ${loc(r)}`,
    );
    check(
      `🔒 /${label}/<absent> is OUTSIDE the skeleton's boundary`,
      !rHtml.includes(BUSY),
      "the sibling inherited a loading.tsx — its 404 will degrade to a 200",
    );
  }
}

async function main() {
  loadEnvLocal();
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  let server = null;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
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
    await run(pool);
  } catch (e) {
    console.error("harness error:", e);
    process.exitCode = 2;
  } finally {
    await wipeTestFootprint(pool, {
      emailLike: EMAIL_LIKE,
      lineageIdLike: `canon-${RUN}-%`,
      cardIdLike: `canon${RUN}%`,
    }).catch((e) => console.error("cleanup failed:", e));
    await pool.end().catch(() => {});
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
