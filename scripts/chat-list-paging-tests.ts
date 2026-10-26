// /chats paged on the SERVER (mobile M-24): view, window, search and sort are
// evaluated over the user's WHOLE history in Postgres (`loadChatListPage`), one
// page at a time, with the tab counts from the same predicates. Postgres-backed
// (needs DATABASE_URL); the HTTP half boots its own `next dev`.
//
//   npm run test:chat-list-paging
//
// Covers: a chat past page 1 is found by search; q + sort + view + time
// compose; `total` and `counts` equal real counts; stable order across pages
// with TIED activity timestamps; `%`/`_` literal; clipping of long queries;
// bad offset → 400; no session → 401; a second user's rows never appear in the
// first user's pages or counts (rule 6); "Clear drafts" deletes drafts beyond
// page 1 over HTTP and never the character's active chat; the row's character
// peek (`GET /api/characters/[ref]/peek`) is templated, 401s with no session
// and 404s another user's real ref exactly like an unknown one.

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ensureDatabaseUrl, loadEnvFile, testModerationEnv, wipeUsers } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
ensureDatabaseUrl();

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

const USER = "chat-list-paging-test";
const OTHER = "chat-list-paging-test-b";
const RUN = Date.now().toString(36);
const HTTP_EMAIL = `chat-list-${RUN}@local.dev`;
const HTTP_PASSWORD = "ChatListPaging!2026";
const PORT = Number(process.env.CHAT_LIST_PORT ?? 3181);
const BASE = `http://localhost:${PORT}`;
const DAY = 86_400_000;

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { db, chat, chatMessage, chatActive, characterLineage } = await import("../src/db/index.ts");
  const { eq } = await import("drizzle-orm");
  const cstore = await import("../src/lib/characters/character-store.ts");
  const { newPublicId } = await import("../src/lib/short-id.ts");
  const { loadChatListPage, clearableDraftIds } = await import("../src/lib/chat/chat-list-page.ts");
  const { archiveChat } = await import("../src/lib/chat/chat-archive.ts");
  const { deleteChat } = await import("../src/lib/chat/chats.ts");
  const { LIST_PAGE_SIZE } = await import("../src/lib/list-page.ts");
  const { ChatListPageSchema } = await import("../src/lib/chat/chat-list-row.ts");
  const { SEARCH_MAX_QUERY_LEN } = await import("../src/lib/search-terms.ts");
  await wipeUsers(pgPool, [USER, OTHER]);

  const NOW = Date.now();
  type Msg = { role: "user" | "character"; content: string; at: number };
  /** A chat row + its messages, written directly: this suite tests the READ. */
  async function seed(
    userId: string,
    lin: { id: string; cardId: string },
    opts: { title?: string; createdAt?: number; messages?: Msg[]; archived?: boolean; active?: boolean } = {},
  ) {
    const id = randomUUID();
    const createdAt = opts.createdAt ?? NOW;
    await db.insert(chat).values({
      id,
      shortId: newPublicId(),
      userId,
      characterId: lin.cardId,
      lineageId: lin.id,
      title: opts.title ?? "",
      createdAt,
      updatedAt: createdAt,
    });
    const messages = opts.messages ?? [];
    if (messages.length) {
      await db.insert(chatMessage).values(
        messages.map((m, seq) => ({ id: randomUUID(), chatId: id, seq, role: m.role, content: m.content, at: m.at })),
      );
    }
    if (opts.archived) await archiveChat(userId, id);
    if (opts.active) {
      await db
        .insert(chatActive)
        .values({ userId, characterId: lin.id, chatId: id })
        .onConflictDoUpdate({ target: [chatActive.characterId, chatActive.userId], set: { chatId: id } });
    }
    return id;
  }
  const convo = (i: number, at: number, extra: Partial<Msg> = {}): Msg[] => [
    { role: "character", content: `Opener ${i}`, at: at - 1000 },
    { role: "user", content: `hello ${i}`, at, ...extra },
  ];
  async function lineage(userId: string, name: string) {
    const cardId = await cstore.putCard({ name, data: { name } }, null, 1000, null);
    const { id } = await cstore.createLineage(userId, cardId, "created", 1000);
    return { id, cardId };
  }

  let server: ChildProcess | null = null;
  try {
    const astrid = await lineage(USER, "Astrid");
    const zed = await lineage(USER, "Zed");
    const foreign = await lineage(OTHER, "Astrid");

    // ── Seed: 100 conversations, newest first by index ────────────────────────
    const N = 100;
    const convoIds: string[] = [];
    for (let i = 0; i < N; i++) {
      // Ten of them (40..49) share ONE activity timestamp — the tie the order
      // must survive across pages.
      const at = i >= 40 && i < 50 ? NOW - 45 * 60_000 : NOW - i * 60_000;
      convoIds.push(await seed(USER, i % 3 === 0 ? zed : astrid, { title: `Conv ${i}`, createdAt: NOW - i * 60_000 - 5000, messages: convo(i, at) }));
    }
    // One that only exists past page 1 under Recent (index 75), found by title.
    const lighthouse = await seed(USER, astrid, { title: "Lighthouse", createdAt: NOW - 75 * 60_000 - 2500, messages: convo(75, NOW - 75 * 60_000 - 1) });
    // Older words never match: the LATEST message is the search's haystack.
    const keeper = await seed(USER, astrid, {
      title: "Keeper",
      createdAt: NOW - 90 * 60_000,
      messages: [
        { role: "character", content: "The lighthouse keeper waves.", at: NOW - 90 * 60_000 },
        { role: "user", content: "I climb toward the beacon.", at: NOW - 90 * 60_000 + 1 },
      ],
    });
    // Literal `%` and `_`.
    await seed(USER, zed, { title: "100% done", messages: convo(500, NOW - 500 * 60_000) });
    await seed(USER, zed, { title: "snake_case", messages: convo(501, NOW - 501 * 60_000) });
    // The window: one conversation last active 10 days ago, one 400 days ago.
    const tenDays = await seed(USER, zed, { title: "Ten days", messages: convo(600, NOW - 10 * DAY) });
    await seed(USER, zed, { title: "Ancient", messages: convo(601, NOW - 400 * DAY) });
    // Drafts: five on Zed (one ACTIVE), one archived draft (archived wins).
    const draftIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      draftIds.push(await seed(USER, zed, { createdAt: NOW - i * 1000, messages: [{ role: "character", content: `Draft opener ${i}`, at: NOW - i * 1000 }], active: i === 0 }));
    }
    await seed(USER, zed, { createdAt: NOW - 9000, archived: true });
    // Three archived conversations.
    for (let i = 0; i < 3; i++) await seed(USER, astrid, { title: `Archived ${i}`, messages: convo(700 + i, NOW - (700 + i) * 60_000), archived: true });
    // A soft-deleted conversation: in no view, no count.
    const deleted = await seed(USER, astrid, { title: "Lighthouse deleted", messages: convo(800, NOW - 800 * 60_000) });
    await deleteChat(USER, deleted);
    // The other user: a "Lighthouse" of their own, with the same character name.
    await seed(OTHER, foreign, { title: "Lighthouse", messages: convo(0, NOW) });
    await seed(OTHER, foreign, { messages: [{ role: "character", content: "foreign draft", at: NOW }] });

    const CONVERSATIONS = N + 2 + 2 + 2; // + lighthouse, keeper + %/_ + window pair
    const DRAFTS = 5;
    const ARCHIVED = 1 + 3;

    const q = (over: Partial<Parameters<typeof loadChatListPage>[1]> = {}) =>
      loadChatListPage(USER, { view: "conversations", sort: "recent", time: "any", q: "", offset: 0, limit: LIST_PAGE_SIZE, now: NOW, ...over });
    const titles = (p: { items: { title: string }[] }) => p.items.map((r) => r.title);

    console.log("\n/chats — one page in SQL");
    const p0 = await q();
    check("page 0 holds LIST_PAGE_SIZE rows, newest activity first", p0.items.length === LIST_PAGE_SIZE && p0.items[0]?.title === "Conv 0", titles(p0).slice(0, 3).join(","));
    check("total counts the whole view", p0.total === CONVERSATIONS, String(p0.total));
    check("counts partition the user's chats (unfiltered, deleted excluded)", JSON.stringify(p0.counts) === JSON.stringify({ conversations: CONVERSATIONS, drafts: DRAFTS, archived: ARCHIVED }), JSON.stringify(p0.counts));
    check("clearable drafts = drafts minus the character's active chat", p0.clearableDrafts === DRAFTS - 1, String(p0.clearableDrafts));
    const row0 = p0.items[0];
    check("row shape: character, 'You:' preview, count, flags", row0?.characterName === "Zed" && row0.preview === "You: hello 0" && row0.messageCount === 2 && !row0.isEmpty && !row0.archived, JSON.stringify(row0));
    const p1 = await q({ offset: LIST_PAGE_SIZE });
    const p2 = await q({ offset: 2 * LIST_PAGE_SIZE });
    check("a chat past page 1 is on page 1, not page 0", !titles(p0).includes("Lighthouse") && titles(p1).includes("Lighthouse"));
    const all = [...titles(p0), ...titles(p1), ...titles(p2)];
    check("pages cover the view exactly once (tied timestamps included)", new Set(all).size === CONVERSATIONS && all.length === CONVERSATIONS, `${all.length} rows, ${new Set(all).size} distinct`);
    // The tied block at limit 3: every page a strict continuation.
    const tied: string[] = [];
    for (let off = 40; off < 50; off += 3) tied.push(...titles(await q({ offset: off, limit: 3 })));
    check("stable order across pages through the tie", new Set(tied).size === tied.length && tied.length === 12, tied.join(","));

    console.log("\nsearch");
    const found = await q({ q: "lighthouse" });
    check("found by title past page 1; never the other user's, the deleted one, or an older message's words", titles(found).join() === "Lighthouse" && found.total === 1, titles(found).join());
    check("search reads the latest message", titles(await q({ q: "beacon" })).join() === "Keeper");
    check("search reads the character name (within the view)", (await q({ q: "zed" })).total === (await q()).items.concat(p1.items, p2.items).filter((r) => r.characterName === "Zed").length);
    check("every term must match, any order, any case", titles(await q({ q: "KEEPER climb" })).join() === "Keeper" && (await q({ q: "keeper lighthouse" })).total === 0);
    check("a `%` is literal", titles(await q({ q: "%" })).join() === "100% done");
    check("a `_` is literal", titles(await q({ q: "_" })).join() === "snake_case");
    check("the row's 'New chat' / 'Draft' fallback titles are searchable, as shown", (await q({ q: "draft", view: "drafts" })).total === DRAFTS);
    check("terms beyond SEARCH_MAX_TERMS are dropped (a 7th non-matching word still matches)", (await q({ q: "hello h e l o ll zzzz" })).total === CONVERSATIONS - 1);

    console.log("\nview · window · sort compose");
    const drafts = await q({ view: "drafts" });
    check("drafts: no user turn, not archived; the active one is marked", drafts.total === DRAFTS && drafts.items.every((r) => r.isEmpty && !r.archived && r.title === "Draft") && drafts.items.filter((r) => r.isActive).length === 1);
    const archived = await q({ view: "archived" });
    check("archived: wins over empty", archived.total === ARCHIVED && archived.items.some((r) => r.isEmpty));
    check("window: past week drops the 10-day and 400-day chats", (await q({ time: "week" })).total === CONVERSATIONS - 2);
    check("window: past month keeps the 10-day one", (await q({ time: "month" })).total === CONVERSATIONS - 1);
    check("window + search compose", (await q({ time: "year", q: "ten" })).total === 1 && (await q({ time: "week", q: "ten" })).total === 0);
    const oldest = await q({ sort: "oldest", limit: 2 });
    check("sort: oldest activity first", titles(oldest).join() === "Ancient,Ten days", titles(oldest).join());
    const byChar = await q({ sort: "character", limit: 1 });
    check("sort: character A–Z", byChar.items[0]?.characterName === "Astrid");
    const byMessages = await q({ sort: "messages", limit: 1 });
    check("sort: most messages first (count from SQL)", byMessages.items[0]?.messageCount === 2);
    const composed = await q({ view: "conversations", sort: "character", time: "year", q: "hello" });
    // Every conversation's latest message says "hello i" except Keeper's, and
    // Ancient falls outside the year.
    check("q + sort + view + time: total equals the real count", composed.total === CONVERSATIONS - 2 && composed.items[0]?.characterName === "Astrid", String(composed.total));
    check("a page past the end is empty, not an error", (await q({ offset: 10_000 })).items.length === 0);
    check("tenDays stays on the row with its activity", (await q({ q: "ten" })).items[0]?.activityAt === NOW - 10 * DAY);

    console.log("\nisolation");
    const other = await loadChatListPage(OTHER, { view: "conversations", sort: "recent", time: "any", q: "", offset: 0, limit: 10, now: NOW });
    check("the other user sees only theirs", other.total === 1 && other.items[0]?.title === "Lighthouse" && JSON.stringify(other.counts) === JSON.stringify({ conversations: 1, drafts: 1, archived: 0 }), JSON.stringify(other.counts));
    check("clearable draft ids are the user's own, minus the active chat", (await clearableDraftIds(USER)).sort().join() === draftIds.slice(1).sort().join());
    // A kept chat whose character was deleted (`?keep=chats`) stays listed.
    await db.update(characterLineage).set({ deletedAt: NOW }).where(eq(characterLineage.id, astrid.id));
    const kept = await q({ q: "lighthouse" });
    check("a deleted character's chat stays listed as 'Deleted character'", kept.items[0]?.characterName === "Deleted character" && kept.items[0].characterAvatar === "");
    await db.update(characterLineage).set({ deletedAt: null }).where(eq(characterLineage.id, astrid.id));
    void lighthouse;
    void keeper;
    void tenDays;
    void convoIds;

    // ── Over HTTP ───────────────────────────────────────────────────────────
    console.log("\nover HTTP (a booted server)");
    loadEnvFile(".env.local");
    server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
      env: {
        ...process.env,
        ...testModerationEnv(),
        NEXT_DIST_DIR: ".next-chat-list",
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
      const su = await f("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email: HTTP_EMAIL, password: HTTP_PASSWORD, name: "Chat List" }) });
      check("signed up", su.status === 200, String(su.status));
      const ob = await f("/api/onboarding", { method: "POST", body: JSON.stringify({ birthdate: "1995-06-15", gender: "female" }) });
      check("onboarded", ob.status < 300, String(ob.status));
      const httpUserId = String((await pgPool.query(`SELECT id FROM "user" WHERE email = $1`, [HTTP_EMAIL])).rows[0]?.id ?? "");
      const httpLin = await lineage(httpUserId, "Http");
      // 60 drafts (past one page) — the first is the character's ACTIVE chat —
      // and one real conversation that must survive.
      const httpDrafts: string[] = [];
      for (let i = 0; i < 60; i++) httpDrafts.push(await seed(httpUserId, httpLin, { createdAt: NOW - i * 1000, active: i === 0 }));
      const httpConvo = await seed(httpUserId, httpLin, { title: "Real", messages: convo(1, NOW) });

      check("no session → 401", (await f("/api/chats", {}, false)).status === 401);
      check("bad offset (negative) → 400", (await f("/api/chats?offset=-1")).status === 400);
      check("bad offset (text) → 400", (await f("/api/chats?offset=abc")).status === 400);
      const page = await f("/api/chats?view=drafts");
      const body = ChatListPageSchema.safeParse(await page.json());
      check("GET /api/chats?view=drafts → 200, a page the client schema accepts", page.status === 200 && body.success, String(page.status));
      check("…with the whole view's total and the server-counted clearable drafts", body.success && body.data.total === 60 && body.data.items.length === LIST_PAGE_SIZE && body.data.clearableDrafts === 59, body.success ? `${body.data.total}/${body.data.clearableDrafts}` : "");
      const longQ = "x".repeat(SEARCH_MAX_QUERY_LEN * 3);
      const clipped = await f(`/api/chats?q=${longQ}`);
      check("a long query is clipped, not rejected", clipped.status === 200);
      check("unknown view/sort/time fall back to the defaults", (await f("/api/chats?view=nope&sort=nope&time=nope")).status === 200);
      const del = await f("/api/chats/drafts", { method: "DELETE" });
      const delBody = (await del.json()) as { deleted?: number };
      check("DELETE /api/chats/drafts deletes every clearable draft, beyond page 1", del.status === 200 && delBody.deleted === 59, `${del.status} ${JSON.stringify(delBody)}`);
      const after = await loadChatListPage(httpUserId, { view: "drafts", sort: "recent", time: "any", q: "", offset: 0, limit: 10, now: NOW });
      check("…leaving only the character's active chat as a draft", after.total === 1 && after.items[0]?.isActive === true && after.clearableDrafts === 0, String(after.total));
      const active = await db.select({ chatId: chatActive.chatId }).from(chatActive).where(eq(chatActive.userId, httpUserId));
      check("…the active pointer still points at it", active[0]?.chatId === httpDrafts[0]);
      const convos = await loadChatListPage(httpUserId, { view: "conversations", sort: "recent", time: "any", q: "", offset: 0, limit: 10, now: NOW });
      check("…and the real conversation is untouched", convos.total === 1 && convos.items[0]?.title === "Real");
      check("no session → 401 on the bulk delete too", (await f("/api/chats/drafts", { method: "DELETE" }, false)).status === 401);
      void httpConvo;

      // ── The row's character peek: GET /api/characters/[ref]/peek ─────────
      const { CharacterPeekDataSchema } = await import("../src/lib/characters/library-card.ts");
      const { characterPeekApi } = await import("../src/lib/api-urls.ts");
      const refOf = async (lineageId: string) =>
        (await db.select({ ref: characterLineage.shortId }).from(characterLineage).where(eq(characterLineage.id, lineageId)))[0]?.ref ?? "";
      const peekCardId = await cstore.putCard(
        { name: "Lumen", data: { name: "Lumen", description: "{{char}} waits for {{user}}." } },
        null,
        1000,
        null,
      );
      const peekLin = await cstore.createLineage(httpUserId, peekCardId, "created", 1000);
      const peekRef = await refOf(peekLin.id);
      const peekRes = await f(characterPeekApi(peekRef));
      const peekBody = CharacterPeekDataSchema.safeParse(await peekRes.json());
      check("peek → 200, a payload the client schema accepts", peekRes.status === 200 && peekBody.success, String(peekRes.status));
      check(
        "…templated with the account's name, owned, and pointing at the chat",
        peekBody.success && peekBody.data.description === "Lumen waits for Chat." && peekBody.data.saved && peekBody.data.characterRef === peekRef,
        peekBody.success ? JSON.stringify(peekBody.data.description) : "",
      );
      check("peek without a session → 401", (await f(characterPeekApi(peekRef), {}, false)).status === 401);
      // Rule 6 / A10: another user's REAL ref is the same 404 as a made-up one.
      const foreignPeek = await f(characterPeekApi(await refOf(foreign.id)));
      check("another user's character → 404", foreignPeek.status === 404, String(foreignPeek.status));
      const foreignText = await foreignPeek.text();
      check("…leaking none of it", !foreignText.includes("Astrid"), foreignText.slice(0, 80));
      check("unknown ref → 404", (await f(characterPeekApi("no-such-ref"))).status === 404);
    }
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
    await wipeUsers(pgPool, [USER, OTHER]);
    await wipeTestFootprint(pgPool, { emailLike: `chat-list-${RUN}%@local.dev` });
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  await pgPool.end();
  if (fail > 0) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
