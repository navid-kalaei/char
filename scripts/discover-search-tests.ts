// Discover search + tag filter in SQL (server-side-search migration, Prompt 3):
// `searchPublicCharacters` evaluates q + tag + sort + page over EVERY live
// published character in Postgres, and `GET /api/discover/search` serves it
// publicly. Postgres-backed (needs DATABASE_URL); the HTTP half boots its own
// `next dev`.
//
//   npm run test:discover-search
//
// Covers: a character beyond the first page of the unfiltered grid is found by
// q; q + tag + EVERY sort compose, with each sort's own order pinned; `total`
// is the real count, not the page length; stable order across pages with tied
// scores; a character unpublished or removed by every door (author delete,
// moderation remove, ban = account sweep, admin archive) leaves search at
// once and comes back when restored; `@handle` matches at publish and after a
// handle claim (a stale haystack is the bug); `%` / `_` literal; a 2-char term
// (no trigram) gives the same answer as `matchesAllTerms`; over HTTP: 400 on a
// bad sort / offset, 200 logged out with `saved` false and a /start link, and
// `saved` + the viewer's own chat link only when signed in. Teardown via
// `wipeTestFootprint()`.

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  ensureDatabaseUrl,
  loadEnvFile,
  setTestModerationConfig,
  testModerationEnv,
  wipeUsers,
} from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { testShortId } from "./lib/test-ids.mjs";
import { emptyCharacterCard } from "../src/lib/characters/character-card.ts";
ensureDatabaseUrl();

// The publish core runs the §10.1 screen; the fake seam makes it an instant
// `allow` (this suite is about search, test:character-publish owns the screen).
process.env.CHAR_FAKE_INFERENCE ??= "prompt=1;completion=1;cost=0;reply=test";
setTestModerationConfig();

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const RUN = Date.now().toString(36);
const CREATOR = `dsearch-${RUN}-creator`;
const OTHER = `dsearch-${RUN}-other`;
const ADMIN = `dsearch-${RUN}-admin`;
const USERS = [CREATOR, OTHER, ADMIN];
const CREATOR_HANDLE = `dsr${RUN}c`;
const OTHER_HANDLE = `dsr${RUN}o`;
const HTTP_EMAIL = `dsearch-${RUN}@local.dev`;
const HTTP_PASSWORD = "DiscoverSearch!2026";
// 3180: below chat-list-paging's 3181 (3182 admin-user-search, 3183
// moderation-queue, 3184 removal, 3185 browse …).
const PORT = Number(process.env.DISCOVER_SEARCH_PORT ?? 3180);
const BASE = `http://localhost:${PORT}`;
/** A unique stem so no seeded word collides with the dev catalog. */
const STEM = `dsr${RUN}`;

// revalidateTag throws outside a Next request; the catalog write happens
// before it, so tolerate the throw and assert the resulting state.
async function tolerant<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { db, chat, chatMessage, reaction, publishedCharacter } = await import("../src/db/index.ts");
  const { eq } = await import("drizzle-orm");
  const { createCharacterCard, deleteCharacterCard } = await import("../src/lib/characters/characters.ts");
  const { clonePublicCharacter: cloneRaw, publishCharacter } = await import("../src/lib/characters/public-library.ts");
  // The clone door answers a result union (a paid character can be `locked`);
  // these assertions only care about "a lineage, or nothing".
  const clonePublicCharacter = async (...args: Parameters<typeof cloneRaw>) => {
    const r = await cloneRaw(...args);
    return r.ok ? r : null;
  };
  const { archivePublishedByPublicId, bumpChatStarted, listCatalog, publishedStateForLineage } =
    await import("../src/lib/characters/published-catalog.ts");
  const { searchPublicCharacterIds, searchPublicCharacters } = await import("../src/lib/discover/discover-search.ts");
  const { GUEST_VIEWER } = await import("../src/lib/discover/discover-cards.ts");
  const { DiscoverSearchPageSchema } = await import("../src/lib/discover/discover-search-row.ts");
  const { DISCOVER_SORTS } = await import("../src/lib/discover/discover-rank.ts");
  const { RANKING_POPULARITY, RANKING_TRENDING, rankedScores, storeRanking } =
    await import("../src/lib/discover/discover-ranking-store.ts");
  const { claimHandle } = await import("../src/lib/community/handles.ts");
  const { banUser, moderationRemove } = await import("../src/lib/community/removal.ts");
  const { matchesAllTerms, searchTerms } = await import("../src/lib/search-terms.ts");
  const { LIST_PAGE_SIZE } = await import("../src/lib/list-page.ts");
  const { newPublicId } = await import("../src/lib/short-id.ts");

  await wipeUsers(pgPool, USERS);
  // Real user rows: the handle claim writes `user`, the ban reads it, and the
  // publish core reads the handle for the haystack. CREATOR starts WITHOUT a
  // handle (the claim is under test); OTHER has one from the start.
  for (const [id, handle] of [
    [CREATOR, null],
    [OTHER, OTHER_HANDLE],
    [ADMIN, null],
  ] as const) {
    await pgPool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", short_id, handle, "createdAt", "updatedAt")
       VALUES ($1, $1, $2, true, $3, $4, now(), now())`,
      [id, `${id}@local.dev`, testShortId(), handle],
    );
  }

  /** Create + publish one character; returns its public id and lineage. */
  async function publish(
    userId: string,
    name: string,
    over: { description?: string; personality?: string; tags?: string[] } = {},
  ): Promise<{ publicId: string; lineageId: string; cardId: string }> {
    const input = emptyCharacterCard();
    input.name = name;
    input.description = over.description ?? `${STEM} character ${name}.`;
    input.personality = over.personality ?? "";
    input.tags = over.tags ?? [];
    const { lineageId, cardId } = await createCharacterCard(userId, input, null);
    await tolerant(publishCharacter(userId, lineageId));
    const state = await publishedStateForLineage(userId, lineageId);
    if (!state) throw new Error(`publish failed for ${name}`);
    return { publicId: state.publicId, lineageId, cardId };
  }
  const guest = (over: Partial<Parameters<typeof searchPublicCharacterIds>[0]> = {}, viewer: string | null = null) =>
    searchPublicCharacterIds(
      { terms: [], tag: null, sort: "az", offset: 0, limit: LIST_PAGE_SIZE, ...over },
      viewer,
    );
  const q = (text: string, over: Partial<Parameters<typeof searchPublicCharacterIds>[0]> = {}, viewer: string | null = null) =>
    guest({ terms: searchTerms(text), ...over }, viewer);

  let server: ChildProcess | null = null;
  try {
    // ── Seed: 60 characters, alphabetical names, one deep in the grid ───────
    const N = 60;
    const seeded: Array<{ publicId: string; lineageId: string; cardId: string; name: string }> = [];
    for (let i = 1; i <= N; i++) {
      const name = `${STEM} Char ${String(i).padStart(3, "0")}`;
      const over: { description?: string; personality?: string; tags?: string[] } = {};
      // #055 — past the first page of 48 under every alphabetical tie-break.
      if (i === 55) over.description = `${STEM} keeper of the lighthousekeeper lamp.`;
      // Ten Sci-Fi cards (41–50), the tag spelled three ways; five of them
      // (41–45) mention the nebula.
      if (i >= 41 && i <= 50) {
        over.tags = [i % 3 === 0 ? "Sci-Fi" : i % 3 === 1 ? "sci fi" : "SCIFI"];
        if (i <= 45) over.personality = `Dreams of the ${STEM}nebula.`;
      }
      if (i === 10) over.description = `${STEM} 100% loyal, never 90%.`;
      if (i === 11) over.description = `${STEM} prefers snake_case names.`;
      const row = await publish(CREATOR, name, over);
      seeded.push({ ...row, name });
    }
    const lighthouse = seeded[54];
    const scifi = seeded.slice(40, 50);
    const nebula = seeded.slice(40, 45);
    if (!lighthouse) throw new Error("seed");
    // OTHER's three, handle set from the start.
    const others: Array<{ publicId: string; lineageId: string; cardId: string }> = [];
    for (let i = 1; i <= 3; i++) others.push(await publish(OTHER, `${STEM} Zeta ${i}`));
    const ids = (r: { ids: string[] }) => r.ids;
    const mine = new Set(seeded.map((s) => s.publicId));

    console.log("\nsearch runs over the whole live catalog");
    const page0 = await guest({ terms: searchTerms(STEM) });
    const page1 = await guest({ terms: searchTerms(STEM), offset: LIST_PAGE_SIZE });
    check("the lighthouse character is past page 0 of the unfiltered (A–Z) grid", !ids(page0).includes(lighthouse.publicId) && ids(page1).includes(lighthouse.publicId));
    const found = await q("lighthousekeeper");
    check("…and q finds it on page 0, total 1", ids(found).join() === lighthouse.publicId && found.total === 1, JSON.stringify(found));
    check("total is the real count, not the page length", page0.total === N + 3 && page0.ids.length === LIST_PAGE_SIZE, `${page0.total}/${page0.ids.length}`);
    check("every term must match, any order, any case", (await q(`KEEPER lamp`)).total === 1 && (await q("keeper nebula")).total === 0);
    check("the haystack is the card: name, description, personality, tags", (await q("snake_case")).total === 1 && (await q(`${STEM}nebula`)).total === 5 && (await q("scifi")).total === 4);
    // Scoped by STEM: the dev catalog may well hold a `%` or `_` of its own.
    check("a `%` is literal", ids(await q(`${STEM} 100%`)).join() === seeded[9]?.publicId && (await q(`${STEM} %`)).total === 1);
    check("a `_` is literal", ids(await q(`${STEM} _`)).join() === seeded[10]?.publicId);
    const live = await db
      .select({ id: publishedCharacter.publicId, text: publishedCharacter.searchText })
      .from(publishedCharacter)
      .where(eq(publishedCharacter.sourceUserId, CREATOR));
    const expectShort = live.filter((r) => matchesAllTerms(r.text, ["ne"])).map((r) => r.id).sort();
    const gotShort = ids(await q("ne", { limit: 1000 })).filter((id) => mine.has(id)).sort();
    check("a 2-char term (no trigram) answers exactly what matchesAllTerms does", expectShort.length > 0 && expectShort.join() === gotShort.join(), `${expectShort.length} vs ${gotShort.length}`);
    // Six terms, then a 7th that matches nothing: the SQL and `matchesAllTerms`
    // (both over `searchTerms`) must agree, and the answer must be non-empty —
    // which it can only be if the 7th word was dropped on both sides.
    const many = `${STEM} ch ha ar ra ct zzzzzz`;
    const expectMany = live.filter((r) => matchesAllTerms(r.text, searchTerms(many))).map((r) => r.id).sort();
    const gotMany = ids(await q(many, { limit: 1000 })).filter((id) => mine.has(id)).sort();
    check("terms beyond SEARCH_MAX_TERMS are dropped", expectMany.length > 0 && expectMany.join() === gotMany.join(), `${expectMany.length} vs ${gotMany.length}`);

    console.log("\n@handle");
    check("OTHER published WITH a handle: @handle matches at once", (await q(`@${OTHER_HANDLE}`)).total === 3);
    check("CREATOR has no handle yet: nothing matches", (await q(`@${CREATOR_HANDLE}`)).total === 0);
    const claim = await claimHandle(CREATOR, CREATOR_HANDLE);
    check("handle claimed", claim.ok === true, JSON.stringify(claim));
    const afterClaim = await q(`@${CREATOR_HANDLE}`, { limit: 1000 });
    check("…and every row the creator published now matches @handle", afterClaim.total === N, String(afterClaim.total));
    check("…while the other creator's rows do not", ids(afterClaim).every((id) => mine.has(id)));

    console.log("\ntag ∈ keywords (hasTagKey normalisation)");
    for (const spelling of ["Sci-Fi", "sci fi", "SCIFI", "scifi", "SCI_FI"]) {
      check(`?tag=${JSON.stringify(spelling)} → the ten Sci-Fi cards`, (await guest({ tag: spelling, limit: 1000 })).ids.filter((id) => mine.has(id)).length === 10);
    }
    check("tag + q compose", (await q(`${STEM}nebula`, { tag: "Sci-Fi" })).total === 5 && (await q("lighthousekeeper", { tag: "Sci-Fi" })).total === 0);
    check("an all-punctuation tag matches nothing, not everything", (await guest({ tag: "!!!" })).total === 0);
    // Staff picks + New are catalog-row views; the others read the rankings.
    await db.update(publishedCharacter).set({ featuredAt: Date.now() }).where(eq(publishedCharacter.publicId, lighthouse.publicId));
    check("?tag=Staff picks → the featured rows", ids(await guest({ tag: "Staff picks", terms: searchTerms(STEM) })).join() === lighthouse.publicId);
    const newest = await guest({ tag: "New", terms: searchTerms(STEM), limit: 1000 });
    check("?tag=New → the 16 newest publications", newest.total === 16 && ids(newest).includes(others[2]?.publicId ?? ""), String(newest.total));
    await storeRanking(RANKING_TRENDING, rankedScores([seeded[2]?.publicId ?? "", seeded[0]?.publicId ?? ""]));
    check("?tag=Trending → the materialised trending set", ids(await guest({ tag: "Trending" })).sort().join() === [seeded[0]?.publicId, seeded[2]?.publicId].sort().join());
    check("?tag=Has stories → nothing seeded has one", (await guest({ tag: "Has stories", terms: searchTerms(STEM) })).total === 0);

    console.log("\nq + tag + every sort");
    for (const sort of DISCOVER_SORTS) {
      const r = await q(`${STEM}nebula`, { tag: "Sci-Fi", sort }, CREATOR);
      check(`sort=${sort}: composes, total 5`, r.total === 5 && r.ids.length === 5, `${r.total}/${r.ids.length}`);
    }
    const byName = (list: typeof nebula) => list.map((s) => s.publicId);
    check("az: alphabetical", ids(await q(`${STEM}nebula`, { sort: "az" })).join() === byName(nebula).join());
    const bumped = nebula[3];
    if (!bumped) throw new Error("seed");
    await bumpChatStarted(bumped.publicId);
    await bumpChatStarted(bumped.publicId);
    check("chats: most chats started first, then name", ids(await q(`${STEM}nebula`, { sort: "chats" }))[0] === bumped.publicId);
    check("newest: last published first", ids(await q(`${STEM}nebula`, { sort: "newest" }))[0] === nebula[4]?.publicId);
    await db.insert(reaction).values([
      { targetKind: "character", targetId: nebula[2]?.publicId ?? "", emoji: "❤️", userId: CREATOR, at: Date.now() },
      { targetKind: "character", targetId: nebula[2]?.publicId ?? "", emoji: "❤️", userId: OTHER, at: Date.now() },
    ]);
    check("loved: most reactions first", ids(await q(`${STEM}nebula`, { sort: "loved" }))[0] === nebula[2]?.publicId);
    await storeRanking(RANKING_POPULARITY, [
      { publicId: nebula[1]?.publicId ?? "", score: 7 },
      { publicId: nebula[4]?.publicId ?? "", score: 3 },
    ]);
    check("popular: the materialised popularity first, the unranked tail by name", ids(await q(`${STEM}nebula`, { sort: "popular" })).slice(0, 3).join() === [nebula[1]?.publicId, nebula[4]?.publicId, nebula[0]?.publicId].join());
    await storeRanking(RANKING_TRENDING, rankedScores([nebula[4]?.publicId ?? ""]));
    check("recommended: trending first, then popularity, then name", ids(await q(`${STEM}nebula`, { sort: "recommended" })).slice(0, 3).join() === [nebula[4]?.publicId, nebula[1]?.publicId, nebula[0]?.publicId].join());
    // The viewer's own chat on #43: a real message on the author's own lineage.
    const used = nebula[2];
    if (!used) throw new Error("seed");
    const chatId = randomUUID();
    await db.insert(chat).values({ id: chatId, shortId: newPublicId(), userId: CREATOR, characterId: used.cardId, lineageId: used.lineageId, title: "", createdAt: Date.now(), updatedAt: Date.now() });
    await db.insert(chatMessage).values({ id: randomUUID(), chatId, seq: 0, role: "user", content: "hello", at: Date.now() });
    check("recent (viewer): the character they used floats first", ids(await q(`${STEM}nebula`, { sort: "recent" }, CREATOR))[0] === used.publicId);
    check("recent (guest): alphabetical", ids(await q(`${STEM}nebula`, { sort: "recent" })).join() === byName(nebula).join());

    console.log("\nstable order across pages with ties");
    // All but two seeded rows tie on popularity (unranked) under "popular":
    // walk the whole set in pages of 7 and expect each id exactly once.
    const walked: string[] = [];
    for (let off = 0; ; off += 7) {
      const page = ids(await q(STEM, { sort: "popular", offset: off, limit: 7 }));
      if (page.length === 0) break;
      walked.push(...page);
    }
    check("pages cover the set exactly once through the tie", walked.length === N + 3 && new Set(walked).size === N + 3, `${walked.length} rows, ${new Set(walked).size} distinct`);
    check("a page past the end is empty, not an error", (await q(STEM, { offset: 10_000 })).ids.length === 0);

    console.log("\nliveness — every removal door");
    const word = (s: { name: string }) => s.name.split(" ").at(-1) ?? "";
    const authorGone = seeded[20];
    const modGone = seeded[21];
    const archived = seeded[22];
    if (!authorGone || !modGone || !archived) throw new Error("seed");
    await deleteCharacterCard(CREATOR, authorGone.lineageId);
    check("author delete: gone from search at once", (await q(`${STEM} ${word(authorGone)}`)).total === 0);
    const mod = await moderationRemove({ adminUserId: ADMIN, targetKind: "character", targetId: modGone.publicId, reason: "spam" });
    check("moderation remove: gone from search at once", mod.ok && (await q(`${STEM} ${word(modGone)}`)).total === 0);
    check("…and the catalog read agrees (same liveOnly predicate)", !(await listCatalog()).some((e) => e.publicId === modGone.publicId || e.publicId === authorGone.publicId));
    const ban = await banUser({ adminUserId: ADMIN, userId: OTHER, reason: "spam" });
    check("ban (account sweep): the banned creator's cards leave search", ban.ok && (await q(`${STEM} zeta`)).total === 0 && (await q(`@${OTHER_HANDLE}`)).total === 0);
    check("…exactly as they leave browse", !(await listCatalog()).some((e) => e.sourceUserId === OTHER));
    check("admin archive: gone from search", (await archivePublishedByPublicId(archived.publicId)) && (await q(`${STEM} ${word(archived)}`)).total === 0);
    await tolerant(publishCharacter(CREATOR, archived.lineageId));
    check("…and back after a republish restores it (haystack intact, @handle included)", (await q(`${STEM} ${word(archived)} @${CREATOR_HANDLE}`)).total === 1);

    console.log("\nthe wire rows");
    const rows = await searchPublicCharacters({ terms: searchTerms("lighthousekeeper"), tag: null, sort: "recommended", offset: 0, limit: 10 }, GUEST_VIEWER);
    const row = rows.items[0];
    check("a guest's row: the card, unsaved, a /start link, the creator's byline", rows.total === 1 && row?.card.id === lighthouse.publicId && row.card.saved === false && row.card.href.startsWith("/start/") && row.card.attribution?.kind === "user" && row.card.attribution.handle === CREATOR_HANDLE, JSON.stringify(row?.card));
    check("…and it parses as the client's page schema", DiscoverSearchPageSchema.safeParse(rows).success);

    // ── Over HTTP ───────────────────────────────────────────────────────────
    console.log("\nover HTTP (a booted server)");
    loadEnvFile(".env.local");
    server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
      env: {
        ...process.env,
        ...testModerationEnv(),
        NEXT_DIST_DIR: ".next-discover-search",
        PORT: String(PORT),
        TURNSTILE_SECRET_KEY: "",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
        AUTH_DISABLE_RATELIMIT: "1",
        CHAR_ALLOW_NO_OBSERVABILITY: "1",
      },
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    let up = false;
    for (let i = 0; i < 180 && !up; i++) {
      try {
        up = (await fetch(`${BASE}/api/health`)).status < 500;
      } catch {
        /* not up yet */
      }
      if (!up) await new Promise((r) => setTimeout(r, 1000));
    }
    check("server booted", up);
    if (up) {
      let cookie = "";
      const f = async (path: string, init: RequestInit = {}, withCookie = true) => {
        const res = await fetch(`${BASE}${path}`, {
          ...init,
          redirect: "manual",
          headers: { "Content-Type": "application/json", Origin: BASE, ...(withCookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) },
        });
        const set = res.headers.getSetCookie();
        if (set.length && withCookie) {
          const map = new Map(cookie ? cookie.split("; ").map((c) => [c.split("=")[0] ?? "", c]) : []);
          for (const c of set) {
            const first = c.split(";")[0] ?? "";
            map.set(first.split("=")[0] ?? "", first);
          }
          cookie = [...map.values()].join("; ");
        }
        return res;
      };
      const api = "/api/discover/search";
      const out = await f(`${api}?q=lighthousekeeper`, {}, false);
      const body = DiscoverSearchPageSchema.safeParse(await out.json());
      check("logged out: 200, a page the client schema accepts, the deep character found", out.status === 200 && body.success && body.data.total === 1 && body.data.items[0]?.card.id === lighthouse.publicId, String(out.status));
      check("logged out: not saved, the Chat pill goes to /start", body.success && body.data.items[0]?.card.saved === false && body.data.items[0].card.href.startsWith("/start/"));
      check("bad sort → 400", (await f(`${api}?sort=nope`, {}, false)).status === 400);
      check("bad offset (negative) → 400", (await f(`${api}?offset=-1`, {}, false)).status === 400);
      check("bad offset (text) → 400", (await f(`${api}?offset=abc`, {}, false)).status === 400);
      const composed = await f(`${api}?q=${encodeURIComponent(`${STEM}nebula`)}&tag=${encodeURIComponent("Sci-Fi")}&sort=newest`, {}, false);
      const composedBody = DiscoverSearchPageSchema.safeParse(await composed.json());
      check("q + tag + sort over HTTP answer what the in-process query does", composed.status === 200 && composedBody.success && composedBody.data.total === 5 && composedBody.data.items[0]?.card.id === nebula[4]?.publicId);
      check("an over-long query is clipped, not rejected", (await f(`${api}?q=${"x".repeat(400)}`, {}, false)).status === 200);

      const su = await f("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email: HTTP_EMAIL, password: HTTP_PASSWORD, name: "Discover Search" }) });
      check("signed up", su.status === 200, String(su.status));
      const ob = await f("/api/onboarding", { method: "POST", body: JSON.stringify({ birthdate: "1995-06-15", gender: "female" }) });
      check("onboarded", ob.status < 300, String(ob.status));
      const httpUserId = String((await pgPool.query(`SELECT id FROM "user" WHERE email = $1`, [HTTP_EMAIL])).rows[0]?.id ?? "");
      const clone = await clonePublicCharacter(httpUserId, lighthouse.publicId);
      const signedIn = await f(`${api}?q=lighthousekeeper`);
      const signedBody = DiscoverSearchPageSchema.safeParse(await signedIn.json());
      const card = signedBody.success ? signedBody.data.items[0]?.card : undefined;
      check("signed in: the clone is saved and the Chat pill is the viewer's own chat", signedIn.status === 200 && card?.saved === true && card.href === `/chats/${clone?.ref}`, JSON.stringify(card));
      check("signed in: a character the viewer does not own is still /start", (await f(`${api}?q=${encodeURIComponent(`${STEM}nebula`)}`).then((r) => r.json()).then((j) => DiscoverSearchPageSchema.safeParse(j))).data?.items.every((i) => !i.card.saved && i.card.href.startsWith("/start/")) === true);
    }
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
    await wipeUsers(pgPool, USERS);
    await wipeTestFootprint(pgPool, { emailLike: `dsearch-${RUN}%@local.dev`, ids: USERS });
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  await pgPool.end();
  if (fail > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
