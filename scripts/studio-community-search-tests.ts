// The studio's community browse in SQL (server-side-search migration, Prompt
// 4): `studioCommunityPage` runs q + chip (all / mine / tag) + page over EVERY
// live opted-in character through Discover's search core, and `GET
// /api/studio/community` serves it to signed-in users. Postgres-backed (needs
// DATABASE_URL); the HTTP half boots its own `next dev`.
//
//   npm run test:studio-community-search
//
// Covers: only opted-in characters appear; revoking the opt-in removes one at
// once; author delete / moderation remove / admin archive remove one at once;
// Mine is only the viewer's own and `mineCount` matches it; q + tag chip
// compose; a character past the home's bounded rows is found by search; the
// order is stable across pages through a tie; cross-user: another user's
// draft, or a publication they took down, never appears even when it was
// opted in; the popular-tag facet is counted over the opted-in set. Over HTTP:
// 401 logged out, 400 on a bad chip / sort / offset, the chip normalised like
// `hasTagKey`, facets on page 0 only. Teardown via `wipeTestFootprint()`.

import { spawn, type ChildProcess } from "node:child_process";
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
const CREATOR = `scsearch-${RUN}-creator`;
const OTHER = `scsearch-${RUN}-other`;
const ADMIN = `scsearch-${RUN}-admin`;
const USERS = [CREATOR, OTHER, ADMIN];
const HTTP_EMAIL = `scsearch-${RUN}@local.dev`;
const HTTP_PASSWORD = "StudioCommunity!2026";
// 3179: below discover-search's 3180.
const PORT = Number(process.env.STUDIO_COMMUNITY_SEARCH_PORT ?? 3179);
const BASE = `http://localhost:${PORT}`;
/** A unique stem so no seeded word collides with the dev catalog. */
const STEM = `scs${RUN}`;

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
  const { createCharacterCard, deleteCharacterCard } = await import("../src/lib/characters/characters.ts");
  const { publishCharacter } = await import("../src/lib/community/published-characters.ts");
  const { archivePublishedByPublicId, publishedStateForLineage } =
    await import("../src/lib/characters/published-catalog.ts");
  const { moderationRemove } = await import("../src/lib/community/removal.ts");
  const { tagKey } = await import("../src/lib/community/types.ts");
  const { searchTerms } = await import("../src/lib/search-terms.ts");
  const { LIST_PAGE_SIZE } = await import("../src/lib/list-page.ts");
  const { STUDIO_COMMUNITY_HOME_ROWS, parseStudioCommunityChip, studioCommunityPage } =
    await import("../src/lib/studio/studio-community.ts");
  const { StudioCommunityPageSchema } = await import("../src/lib/studio/studio-schema.ts");
  const { loadCommunityCharacters } = await import("../src/app/studio/[characterRef]/load-studio.ts");

  await wipeUsers(pgPool, USERS);
  for (const id of USERS) {
    await pgPool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", short_id, "createdAt", "updatedAt")
       VALUES ($1, $1, $2, true, $3, now(), now())`,
      [id, `${id}@local.dev`, testShortId()],
    );
  }

  /** Create a character; publish it with the opt-in unless `draft`. */
  async function make(
    userId: string,
    name: string,
    over: { tags?: string[]; description?: string; allow?: boolean; draft?: boolean } = {},
  ): Promise<{ publicId: string; lineageId: string; name: string }> {
    const input = emptyCharacterCard();
    input.name = name;
    input.description = over.description ?? `${STEM} character ${name}.`;
    input.tags = over.tags ?? [];
    const { lineageId } = await createCharacterCard(userId, input, null);
    if (over.draft) return { publicId: "", lineageId, name };
    await tolerant(publishCharacter(userId, lineageId, { avatarGate: false, allowImageGeneration: over.allow ?? true }));
    const state = await publishedStateForLineage(userId, lineageId);
    if (!state) throw new Error(`publish failed for ${name}`);
    return { publicId: state.publicId, lineageId, name };
  }
  const page = (
    viewer: string,
    over: { q?: string; chip?: string; offset?: number; limit?: number; sort?: "popular" | "chats" } = {},
    facets = false,
  ) => {
    const chip = parseStudioCommunityChip(over.chip ?? "all");
    if (!chip) throw new Error(`bad chip ${over.chip}`);
    return studioCommunityPage(
      viewer,
      {
        terms: searchTerms(over.q ?? ""),
        chip,
        sort: over.sort ?? "popular",
        offset: over.offset ?? 0,
        limit: over.limit ?? LIST_PAGE_SIZE,
      },
      { facets },
    );
  };
  const ids = (p: { items: Array<{ publicId: string }> }) => p.items.map((r) => r.publicId);

  let server: ChildProcess | null = null;
  try {
    // ── Seed: 30 opted-in (ten tagged Sci-Fi, five of those "nebula"), one
    // NOT opted in, three of OTHER's (one draft, one live, one archived) ────
    const N = 30;
    const seeded: Array<{ publicId: string; lineageId: string; name: string }> = [];
    for (let i = 1; i <= N; i++) {
      const name = `${STEM} Char ${String(i).padStart(3, "0")}`;
      const over: { tags?: string[]; description?: string } = {};
      if (i >= 11 && i <= 20) {
        over.tags = [i % 2 ? "Sci-Fi" : "sci fi"];
        // The name keeps each body distinct (the publish core's body-hash gate).
        if (i <= 15) over.description = `${STEM} ${name} dreams of the ${STEM}nebula.`;
      }
      // #030 — past the home's bounded rows under every tie-break.
      if (i === N) over.description = `${STEM} keeper of the farlighthouse lamp.`;
      seeded.push(await make(CREATOR, name, over));
    }
    const deep = seeded[N - 1];
    const optedOut = await make(CREATOR, `${STEM} Hermit`, { allow: false });
    const otherLive = await make(OTHER, `${STEM} Wanderer`);
    const otherDraft = await make(OTHER, `${STEM} Sketch`, { draft: true, description: `${STEM} draftonlyword` });
    const otherGone = await make(OTHER, `${STEM} Ghost`, { description: `${STEM} takendownword` });
    if (!deep) throw new Error("seed");

    console.log("\nonly opted-in, live characters");
    const all = await page(CREATOR, { q: STEM, limit: 1000 });
    check("every opted-in seed is listed, and the total counts them", all.total === N + 2 && all.items.length === N + 2, `${all.total}`);
    check("🔒 a character WITHOUT the opt-in never appears", !ids(all).includes(optedOut.publicId));
    check("…not even by its own name", (await page(CREATOR, { q: `${STEM} hermit` })).total === 0);
    check("isMine is the viewer's: true on CREATOR's, false on OTHER's",
      all.items.find((r) => r.publicId === deep.publicId)?.isMine === true &&
      all.items.find((r) => r.publicId === otherLive.publicId)?.isMine === false);
    check("rows ship no search haystack", all.items.every((r) => !("searchText" in r)));
    check("rows parse as the client's page schema", StudioCommunityPageSchema.safeParse(all).success);

    console.log("\nthe home's bounded rows vs search");
    const home = await loadCommunityCharacters(CREATOR);
    check(`the home renders at most STUDIO_COMMUNITY_HOME_ROWS (${STUDIO_COMMUNITY_HOME_ROWS}) rows, with the real total`,
      home !== null && home.items.length === STUDIO_COMMUNITY_HOME_ROWS && home.total >= N + 2, `${home?.items.length}/${home?.total}`);
    check("the deep character is NOT among them", home !== null && !ids(home).includes(deep.publicId));
    const found = await page(CREATOR, { q: "farlighthouse" });
    check("…and search finds it, total 1", ids(found).join() === deep.publicId && found.total === 1, JSON.stringify(ids(found)));

    console.log("\nq + chip compose");
    for (const spelling of ["Sci-Fi", "sci fi", "SCIFI", "sci_fi"]) {
      const r = await page(CREATOR, { chip: `tag:${spelling}`, q: STEM, limit: 1000 });
      check(`chip tag:${JSON.stringify(spelling)} → the ten Sci-Fi characters`, r.total === 10, String(r.total));
    }
    check("tag chip + q compose", (await page(CREATOR, { chip: "tag:scifi", q: `${STEM}nebula` })).total === 5);
    check("…and a q outside the tag answers none", (await page(CREATOR, { chip: "tag:scifi", q: "farlighthouse" })).total === 0);
    check("an all-punctuation tag is no chip", parseStudioCommunityChip("tag:!!!") === null && parseStudioCommunityChip("bogus") === null);

    console.log("\nMine");
    const mine = await page(CREATOR, { chip: "mine", q: STEM, limit: 1000 }, true);
    check("Mine lists only the viewer's own opted-in publications", mine.total === N && mine.items.every((r) => r.isMine), String(mine.total));
    check("🔒 …never another user's", !ids(mine).includes(otherLive.publicId));
    const facetPage = await page(CREATOR, {}, true);
    check("mineCount is the server count over the same predicate (no q)", facetPage.mineCount === N, String(facetPage.mineCount));
    check("…unchanged by a query or a chip", (await page(CREATOR, { q: "farlighthouse", chip: "tag:scifi" }, true)).mineCount === N);
    check("OTHER's mineCount is theirs (their 2 live opted-in)", (await page(OTHER, {}, true)).mineCount === 2);
    check("Mine + q compose", (await page(CREATOR, { chip: "mine", q: `${STEM}nebula` })).total === 5);
    check("the popular tags are counted over the opted-in set",
      (facetPage.tags ?? []).some((t) => tagKey(t) === "scifi"), JSON.stringify(facetPage.tags));
    check("facets ride page 0 only when asked", (await page(CREATOR)).mineCount === undefined);

    console.log("\nstable order across pages with ties");
    const walked: string[] = [];
    for (let off = 0; ; off += 7) {
      const p = ids(await page(CREATOR, { q: STEM, offset: off, limit: 7 }));
      if (p.length === 0) break;
      walked.push(...p);
    }
    check("pages cover the set exactly once through the popularity tie", walked.length === N + 2 && new Set(walked).size === N + 2, `${walked.length} rows, ${new Set(walked).size} distinct`);
    const chatsWalk: string[] = [];
    for (let off = 0; ; off += 9) {
      const p = ids(await page(CREATOR, { q: STEM, offset: off, limit: 9, sort: "chats" }));
      if (p.length === 0) break;
      chatsWalk.push(...p);
    }
    check("…and through the chats tie", chatsWalk.length === N + 2 && new Set(chatsWalk).size === N + 2);

    console.log("\ncross-user isolation");
    check("🔒 another user's DRAFT (never published) is never returned", (await page(CREATOR, { q: "draftonlyword" })).total === 0 && otherDraft.publicId === "");
    check("another user's live opted-in character IS listed", (await page(CREATOR, { q: `${STEM} wanderer` })).total === 1);
    await deleteCharacterCard(OTHER, otherGone.lineageId);
    check("🔒 another user's publication they took down (opted in) is never returned", (await page(CREATOR, { q: "takendownword" })).total === 0);

    console.log("\nopt-out and liveness leave at once");
    const revoker = seeded[0];
    const modGone = seeded[1];
    const archived = seeded[2];
    if (!revoker || !modGone || !archived) throw new Error("seed");
    const word = (s: { name: string }) => s.name.split(" ").at(-1) ?? "";
    check("before: the revoker is listed", (await page(CREATOR, { q: `${STEM} ${word(revoker)}` })).total === 1);
    await tolerant(publishCharacter(CREATOR, revoker.lineageId, { avatarGate: false, allowImageGeneration: false }));
    check("revoking the opt-in removes it on the next request", (await page(CREATOR, { q: `${STEM} ${word(revoker)}` })).total === 0);
    check("…from Mine and mineCount too", (await page(CREATOR, {}, true)).mineCount === N - 1);
    const mod = await moderationRemove({ adminUserId: ADMIN, targetKind: "character", targetId: modGone.publicId, reason: "spam" });
    check("moderation remove: gone at once", mod.ok && (await page(CREATOR, { q: `${STEM} ${word(modGone)}` })).total === 0);
    check("admin archive: gone at once", (await archivePublishedByPublicId(archived.publicId)) && (await page(CREATOR, { q: `${STEM} ${word(archived)}` })).total === 0);
    check("…and mineCount follows", (await page(CREATOR, {}, true)).mineCount === N - 3);

    // ── Over HTTP ───────────────────────────────────────────────────────────
    console.log("\nover HTTP (a booted server)");
    loadEnvFile(".env.local");
    server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
      env: {
        ...process.env,
        ...testModerationEnv(),
        NEXT_DIST_DIR: ".next-studio-community-search",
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
      const api = "/api/studio/community";
      check("🔒 logged out → 401", (await f(`${api}?q=farlighthouse`, {}, false)).status === 401);

      const su = await f("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email: HTTP_EMAIL, password: HTTP_PASSWORD, name: "Studio Search" }) });
      check("signed up", su.status === 200, String(su.status));
      const ob = await f("/api/onboarding", { method: "POST", body: JSON.stringify({ birthdate: "1995-06-15", gender: "female" }) });
      check("onboarded", ob.status < 300, String(ob.status));
      // Onboarding also needs a handle, or every studio PAGE 307s to /onboarding.
      const hd = await f("/api/community/handle", { method: "POST", body: JSON.stringify({ handle: `scs${RUN}h` }) });
      check("handle claimed", hd.status < 300, String(hd.status));
      const httpUserId = String((await pgPool.query(`SELECT id FROM "user" WHERE email = $1`, [HTTP_EMAIL])).rows[0]?.id ?? "");
      const own = await make(httpUserId, `${STEM} Selfie`, { description: `${STEM} myownword` });

      const deepRes = await f(`${api}?q=farlighthouse`);
      const deepBody = StudioCommunityPageSchema.safeParse(await deepRes.json());
      check("signed in: 200, a page the client schema accepts, the deep character found",
        deepRes.status === 200 && deepBody.success && deepBody.data.total === 1 && deepBody.data.items[0]?.publicId === deep.publicId, String(deepRes.status));
      check("page 0 carries the facets", deepBody.success && deepBody.data.mineCount === 1 && Array.isArray(deepBody.data.tags));
      const later = StudioCommunityPageSchema.safeParse(await (await f(`${api}?q=${STEM}&offset=${LIST_PAGE_SIZE}`)).json());
      check("a later page does not", later.success && later.data.mineCount === undefined && later.data.tags === undefined);
      const mineRes = StudioCommunityPageSchema.safeParse(await (await f(`${api}?chip=mine`)).json());
      check("chip=mine over HTTP: only the session user's own", mineRes.success && mineRes.data.total === 1 && mineRes.data.items[0]?.publicId === own.publicId && mineRes.data.items[0].isMine);
      const tagRes = StudioCommunityPageSchema.safeParse(await (await f(`${api}?chip=${encodeURIComponent("tag:Sci-Fi")}&q=${encodeURIComponent(`${STEM}nebula`)}`)).json());
      check("chip=tag:Sci-Fi normalises like hasTagKey and composes with q", tagRes.success && tagRes.data.total === 5);
      check("chip=bogus → 400", (await f(`${api}?chip=bogus`)).status === 400);
      check("chip=tag:!!! → 400", (await f(`${api}?chip=${encodeURIComponent("tag:!!!")}`)).status === 400);
      check("sort=nope → 400", (await f(`${api}?sort=nope`)).status === 400);
      check("offset=-1 → 400", (await f(`${api}?offset=-1`)).status === 400);
      check("offset=abc → 400", (await f(`${api}?offset=abc`)).status === 400);
      check("an over-long query is clipped, not rejected", (await f(`${api}?q=${"x".repeat(400)}`)).status === 200);
      const home = await f("/studio");
      const html = await home.text();
      check("/studio renders the bounded community rows (not the deep one)", home.status === 200 && !html.includes(`${STEM} Char 030`), String(home.status));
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
    await wipeTestFootprint(pgPool, { emailLike: `scsearch-${RUN}%@local.dev`, ids: USERS });
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  await pgPool.end();
  if (fail > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
