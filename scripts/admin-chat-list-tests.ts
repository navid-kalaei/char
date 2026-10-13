// The admin chat viewer (`/admin/users/[userId]/chats`) pages and searches a
// user's chats in SQL (`listUserChatsForAdmin` → GET
// /api/admin/users/[id]/chats) and loads ONE transcript on demand
// (`loadAdminChatTranscript` → GET /api/admin/users/[id]/chats/[chatRef]),
// instead of shipping the user's whole export to the browser.
// Postgres-backed (needs DATABASE_URL); the HTTP half boots its own `next dev`.
//
//   npm run test:admin-chat-list
//
// Covers: a chat whose ONLY match is message 200 of a chat on page 2 is found;
// each term may match a different place; `total` counts the whole predicate;
// stable order through tied activity; `%`/`_` literal; deleted + archived
// chats are listed, flagged (like the export); the transcript's swipes,
// hidden flag and model timeline equal what the old page rendered from
// `buildUserChatExport` + `chatModelTimelines` (one fixture, snapshotted);
// cross-user: user B's chats never appear under A, nor open under A's ref;
// over HTTP: 401 / 403 / admin-without-2FA refused / unknown ref 404 / bad
// offset 400, and the page HTML holds page 0 but no unopened message body.

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { openSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { ensureDatabaseUrl, loadEnvFile, testModerationEnv } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { parseTotpUri, totp } from "./totp.mjs";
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

const RUN = Date.now().toString(36);
const P = `acl-${RUN}`; // every seeded email starts with this
const PASSWORD = "AdminChatList!2026";
const PORT = Number(process.env.ADMIN_CHAT_LIST_PORT ?? 3203);
const BASE = `http://localhost:${PORT}`;
const ADMIN_ID = "admin-chat-list-test-admin";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { db, chat, chatMessage, messageSwipe, usageEvent } = await import("../src/db/index.ts");
  const cstore = await import("../src/lib/characters/character-store.ts");
  const { newPublicId } = await import("../src/lib/short-id.ts");
  const { listUserChatsForAdmin, loadAdminChatTranscript } = await import("../src/lib/chat/admin-chat-list.ts");
  const { AdminChatListPageSchema, AdminChatTranscriptSchema } = await import("../src/lib/chat/admin-chat-wire.ts");
  const { buildUserChatExport } = await import("../src/lib/chat/chat-export.ts");
  const { chatModelTimelines } = await import("../src/lib/analytics/admin-analytics.ts");
  const { archiveChat } = await import("../src/lib/chat/chat-archive.ts");
  const { markChatDeleted } = await import("../src/lib/chat/chat-trash.ts");
  const { LIST_PAGE_SIZE } = await import("../src/lib/list-page.ts");

  let server: ChildProcess | null = null;
  try {
    // ── Two target accounts (real user rows: the HTTP half resolves refs) ──
    const targets = (
      await pgPool.query(
        `INSERT INTO "user" (id, name, email, "emailVerified", short_id, "createdAt", "updatedAt") VALUES
         (gen_random_uuid()::text, 'Target A', $1, true, substr(md5(random()::text), 1, 12), now(), now()),
         (gen_random_uuid()::text, 'Target B', $2, true, substr(md5(random()::text), 1, 12), now(), now())
         RETURNING id, short_id, email`,
        [`${P}-a@local.dev`, `${P}-b@local.dev`],
      )
    ).rows as { id: string; short_id: string; email: string }[];
    const A = targets.find((t) => t.email === `${P}-a@local.dev`);
    const B = targets.find((t) => t.email === `${P}-b@local.dev`);
    if (!A || !B) throw new Error("could not seed the target accounts");

    const NOW = Date.now();
    type Msg = { role: "user" | "character"; content: string; at: number; hidden?: boolean; swipes?: string[]; swipeId?: number };
    /** A chat row + its messages, written directly: this suite tests the READ. */
    async function seed(userId: string, lin: { id: string; cardId: string }, opts: { title?: string; createdAt?: number; messages?: Msg[]; summary?: string }) {
      const id = randomUUID();
      const shortId = newPublicId();
      const createdAt = opts.createdAt ?? NOW;
      await db.insert(chat).values({
        id,
        shortId,
        userId,
        characterId: lin.cardId,
        lineageId: lin.id,
        title: opts.title ?? "",
        summary: opts.summary ?? "",
        createdAt,
        updatedAt: createdAt,
      });
      const messages = (opts.messages ?? []).map((m, seq) => ({ ...m, id: randomUUID(), seq }));
      for (let i = 0; i < messages.length; i += 500) {
        await db.insert(chatMessage).values(
          messages.slice(i, i + 500).map((m) => ({
            id: m.id,
            chatId: id,
            seq: m.seq,
            role: m.role,
            content: m.content,
            at: m.at,
            hidden: m.hidden ?? false,
            swipeId: m.swipeId ?? null,
          })),
        );
      }
      for (const m of messages) {
        if (m.swipes) await db.insert(messageSwipe).values(m.swipes.map((content, idx) => ({ messageId: m.id, idx, content })));
      }
      return { id, ref: shortId, messageIds: messages.map((m) => m.id) };
    }
    const convo = (i: number, at: number): Msg[] => [
      { role: "character", content: `Opener ${i}`, at: at - 1000 },
      { role: "user", content: `hello ${i}`, at },
    ];
    async function lineage(userId: string, name: string) {
      const cardId = await cstore.putCard({ name, data: { name } }, null, 1000, null);
      const { id } = await cstore.createLineage(userId, cardId, "created", 1000);
      return { id, cardId };
    }

    const astrid = await lineage(A.id, "Astrid");
    const zed = await lineage(A.id, "Zed");
    const foreign = await lineage(B.id, "Astrid");

    // ── Seed A: 110 conversations, newest first by index; 40..49 tie ────────
    const N = 110;
    for (let i = 0; i < N; i++) {
      const at = i >= 40 && i < 50 ? NOW - 45 * 60_000 : NOW - i * 60_000;
      await seed(A.id, i % 3 === 0 ? zed : astrid, { title: `Conv ${i}`, createdAt: NOW - i * 60_000 - 5000, messages: convo(i, at) });
    }
    // "Deep": 250 messages; the ONLY occurrence of "obsidian" is message 200.
    // Its activity puts it ~70th — page 2 of the unsearched list.
    const deepMsgs: Msg[] = Array.from({ length: 250 }, (_, k) => ({
      role: k % 2 === 0 ? "character" : "user",
      content: k === 200 ? "The obsidian beacon flickers." : `filler line ${k}`,
      at: NOW - 70 * 60_000 - 30_000 - (250 - k),
    }));
    const deep = await seed(A.id, astrid, { title: "Deep", createdAt: NOW - 80 * 60_000, messages: deepMsgs });
    // Literal `%` and `_`.
    await seed(A.id, zed, { title: "100% done", messages: convo(500, NOW - 500 * 60_000) });
    await seed(A.id, zed, { title: "snake_case", messages: convo(501, NOW - 501 * 60_000) });
    // Lifecycle: one archived, one soft-deleted — both listed, flagged.
    const archived = await seed(A.id, astrid, { title: "Shelved", messages: convo(600, NOW - 600 * 60_000) });
    await archiveChat(A.id, archived.id);
    const trashed = await seed(A.id, astrid, { title: "Binned", messages: convo(601, NOW - 601 * 60_000) });
    await markChatDeleted(A.id, trashed.id);
    // The snapshot fixture: swipes, a hidden message, no title (label falls to
    // the first user line), a summary, and a two-model timeline.
    const T0 = NOW - 700 * 60_000;
    const fixture = await seed(A.id, zed, {
      summary: "They met at the docks.",
      createdAt: T0 - 10_000,
      messages: [
        { role: "character", content: "Welcome aboard.", at: T0 },
        { role: "user", content: "  Where   are we sailing to?  ", at: T0 + 1000 },
        { role: "character", content: "North.", at: T0 + 2000, swipes: ["South.", "North.", "East."], swipeId: 1 },
        { role: "user", content: "(ooc: skip)", at: T0 + 3000, hidden: true },
        { role: "character", content: "Ice ahead.", at: T0 + 4000 },
      ],
    });
    const usage = (atMs: number, model: string, extra: Partial<typeof usageEvent.$inferInsert> = {}) => ({
      id: randomUUID(),
      userId: A.id,
      createdAt: new Date(atMs).toISOString(),
      kind: "chat" as const,
      provider: "test",
      model,
      chatId: fixture.id,
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      tokenSource: "estimated" as const,
      costUsd: "0",
      ...extra,
    });
    await db.insert(usageEvent).values([
      usage(T0 - 1, "m-one", { messageId: fixture.messageIds[0] }),
      usage(T0 + 1999, "m-two", { messageId: fixture.messageIds[2], swipeId: 1 }),
      // Neither is a model switch: an empty turn and a summariser call.
      usage(T0 + 3500, "m-empty", { completionTokens: 0 }),
      usage(T0 + 3600, "m-summary", { kind: "summary" }),
    ]);
    // B: a lookalike that must never surface under A.
    const foreignDeep = await seed(B.id, foreign, {
      title: "Deep",
      messages: [{ role: "user", content: "obsidian 100% snake_case", at: NOW }],
    });

    const TOTAL_A = N + 1 + 2 + 2 + 1; // + deep, %/_, archived/deleted, fixture
    const list = (over: { q?: string; offset?: number; limit?: number } = {}) =>
      listUserChatsForAdmin(A.id, { q: "", offset: 0, limit: LIST_PAGE_SIZE, ...over });
    const titles = (p: { items: { title: string }[] }) => p.items.map((r) => r.title);

    console.log("list — paged in SQL");
    const p0 = await list();
    const p1 = await list({ offset: LIST_PAGE_SIZE });
    const p2 = await list({ offset: 2 * LIST_PAGE_SIZE });
    check("page 0: LIST_PAGE_SIZE rows, most recent activity first", p0.items.length === LIST_PAGE_SIZE && p0.items[0]?.title === "Conv 0", titles(p0).slice(0, 3).join(","));
    check("total counts every chat of the user (archived + deleted included)", p0.total === TOTAL_A, String(p0.total));
    check("fixture: Deep sits on page 2 (offset 48), not page 1", !titles(p0).includes("Deep") && titles(p1).includes("Deep"));
    const all = [...p0.items, ...p1.items, ...p2.items];
    check("the pages cover the list exactly once", all.length === TOTAL_A && new Set(all.map((r) => r.chatRef)).size === TOTAL_A, `${all.length}`);
    const tied: string[] = [];
    for (let off = 40; off < 50; off += 3) tied.push(...titles(await list({ offset: off, limit: 3 })));
    check("stable order through tied activity", new Set(tied).size === 12 && tied.length === 12, tied.join(","));
    const tiedAgain: string[] = [];
    for (let off = 40; off < 50; off += 3) tiedAgain.push(...titles(await list({ offset: off, limit: 3 })));
    check("…and the same order on a second read", tied.join() === tiedAgain.join());
    const shelved = all.find((r) => r.title === "Shelved");
    const binned = all.find((r) => r.title === "Binned");
    check("archived and deleted chats are listed, flagged", shelved?.archived === true && !shelved.deleted && binned?.deleted === true, JSON.stringify([shelved, binned]));
    const fixRow = all.find((r) => r.chatRef === fixture.ref);
    check("row shape: label from the first user line, character, count, model summary", fixRow?.title === "Where are we sailing to?" && fixRow.characterName === "Zed" && fixRow.messageCount === 5 && fixRow.modelSummary.join() === "m-one,m-two", JSON.stringify(fixRow));
    check("the page parses against the wire schema", AdminChatListPageSchema.safeParse(p0).success);

    console.log("\nsearch — every chat, every message body");
    const found = await list({ q: "obsidian" });
    check("a match only in message 200 of a chat on page 2 is found", titles(found).join() === "Deep" && found.total === 1, `${titles(found).join()} total=${found.total}`);
    check("each term may match a different place (title + body)", titles(await list({ q: "DEEP obsidian" })).join() === "Deep");
    check("…(character name + body)", titles(await list({ q: "astrid obsidian" })).join() === "Deep");
    check("every term must match somewhere", (await list({ q: "obsidian zed" })).total === 0);
    check("a `%` is literal", titles(await list({ q: "%" })).join() === "100% done");
    check("a `_` is literal", titles(await list({ q: "_" })).join() === "snake_case");
    const zedTotal = all.filter((r) => r.characterName === "Zed").length;
    check("the character name is searched", (await list({ q: "zed" })).total === zedTotal, String(zedTotal));
    const helloAll = await list({ q: "hello" });
    check("search pages too: total counts the whole match set", helloAll.total === N + 4 && helloAll.items.length === LIST_PAGE_SIZE, String(helloAll.total));

    console.log("\ntranscript — one chat, as the old page rendered it");
    const tr = await loadAdminChatTranscript(ADMIN_ID, A.id, fixture.ref);
    const doc = await buildUserChatExport({ id: A.id, email: null, name: null }, { id: ADMIN_ID, email: null, name: null }, new Date(NOW).toISOString());
    const old = doc.chats.find((c) => c.id === fixture.ref);
    const oldTimeline = (await chatModelTimelines(A.id))[fixture.ref];
    check("the transcript parses against the wire schema", AdminChatTranscriptSchema.safeParse(tr).success);
    const stripGen = (ms: NonNullable<typeof old>["messages"]) => ms.map(({ generations: _g, ...m }) => m);
    check("messages (content, swipes, swipe_id, hidden) = the export's", !!old && !!tr && isDeepStrictEqual(tr.chat.messages, stripGen(old.messages)), JSON.stringify(tr?.chat.messages));
    check("model timeline = the old page's chatModelTimelines entry", !!tr && isDeepStrictEqual(tr.timeline, oldTimeline), JSON.stringify([tr?.timeline, oldTimeline]));
    check(
      "header fields = the export's",
      !!old && !!tr && tr.chat.characterName === old.characterName && tr.chat.summary === old.summary && tr.chat.createdAt === old.createdAt && tr.chat.archived === old.archived && tr.chat.deleted === old.deleted && tr.chat.messageCount === old.messageCount,
    );
    // The snapshot itself — what the viewer draws from this fixture.
    const snap = tr && {
      title: tr.chat.title,
      swipes: tr.chat.messages.map((m) => (m.swipes ? `${m.swipe_id}/${m.swipes.join("|")}` : "")),
      hidden: tr.chat.messages.map((m) => m.hidden === true),
      timeline: tr.timeline.map((t) => `${t.model}@${t.atMs - T0}`),
    };
    check(
      "snapshot",
      isDeepStrictEqual(snap, {
        title: "Where are we sailing to?",
        swipes: ["", "", "1/South.|North.|East.", "", ""],
        hidden: [false, false, false, true, false],
        timeline: ["m-one@-1", "m-two@1999"],
      }),
      JSON.stringify(snap),
    );
    const trDeleted = await loadAdminChatTranscript(ADMIN_ID, A.id, trashed.ref);
    check("a deleted chat still opens, flagged", trDeleted?.chat.deleted === true && trDeleted.chat.messages.length === 2);

    console.log("\ncross-user (rule 6)");
    const aAll = [...all, ...(await list({ q: "obsidian" })).items, ...(await list({ q: "%" })).items];
    check("B's chats never appear under A (list or search)", !aAll.some((r) => r.chatRef === foreignDeep.ref));
    check("B's chat does not open under A", (await loadAdminChatTranscript(ADMIN_ID, A.id, foreignDeep.ref)) === null);
    check("an unknown chat ref is null", (await loadAdminChatTranscript(ADMIN_ID, A.id, "nope-not-a-ref")) === null);
    const bList = await listUserChatsForAdmin(B.id, { q: "", offset: 0, limit: LIST_PAGE_SIZE });
    check("B's list holds only B's chat", bList.total === 1 && bList.items[0]?.chatRef === foreignDeep.ref);

    // ── Over HTTP ───────────────────────────────────────────────────────────
    console.log("\nover HTTP (a booted server)");
    loadEnvFile(".env.local");
    server = spawn("npx", ["next", "dev", "-p", String(PORT)], {
      env: {
        ...process.env,
        ...testModerationEnv(),
        NEXT_DIST_DIR: ".next-admin-chat-list",
        PORT: String(PORT),
        TURNSTILE_SECRET_KEY: "",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
        AUTH_DISABLE_RATELIMIT: "1",
        CHAR_ALLOW_NO_OBSERVABILITY: "1",
        CHAR_INTEGRITY_INTERVAL_MS: "0",
      },
      detached: true,
      // ADMIN_CHAT_LIST_SERVER_LOG=<file> keeps the server's output for a failed run.
      stdio: process.env.ADMIN_CHAT_LIST_SERVER_LOG
        ? ["ignore", openSync(process.env.ADMIN_CHAT_LIST_SERVER_LOG, "a"), openSync(process.env.ADMIN_CHAT_LIST_SERVER_LOG, "a")]
        : ["ignore", "ignore", "ignore"],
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
    if (!up) return;

    /** A cookie-jar client. */
    const client = () => {
      let cookie = "";
      return async (path: string, init: RequestInit = {}) => {
        const res = await fetch(`${BASE}${path}`, {
          ...init,
          redirect: "manual",
          headers: { "Content-Type": "application/json", Origin: BASE, ...(cookie ? { Cookie: cookie } : {}) },
        });
        const set = res.headers.getSetCookie();
        if (set.length) {
          const map = new Map(cookie ? cookie.split("; ").map((c) => [c.split("=")[0] ?? "", c]) : []);
          for (const c of set) {
            const first = c.split(";")[0] ?? "";
            map.set(first.split("=")[0] ?? "", first);
          }
          cookie = [...map.values()].join("; ");
        }
        return res;
      };
    };
    const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
    const makeUser = async (email: string, admin: boolean) => {
      const c = client();
      await c("/api/auth/sign-up/email", post({ email, password: PASSWORD, name: "Chat List Test" }));
      await c("/api/onboarding", post({ birthdate: "1990-01-01", gender: "female" }));
      const handle = `acl${RUN}${email.split("-").at(-1)?.split("@")[0] ?? ""}`.slice(0, 20);
      const claim = await c("/api/community/handle", post({ handle }));
      if (claim.status !== 200) throw new Error(`handle claim failed for ${email}: ${claim.status}`);
      if (admin) await pgPool.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [email]);
      return c;
    };
    const signIn = async (email: string) => {
      const c = client();
      await c("/api/auth/sign-in/email", post({ email, password: PASSWORD }));
      return c;
    };

    const plain = await makeUser(`${P}-plain@local.dev`, false);
    await makeUser(`${P}-admin1@local.dev`, true);
    const adminNo2fa = await signIn(`${P}-admin1@local.dev`);
    const setup = await makeUser(`${P}-admin2@local.dev`, true);
    const enable = (await (await setup("/api/auth/two-factor/enable", post({ password: PASSWORD }))).json()) as { totpURI?: string };
    if (typeof enable.totpURI !== "string") throw new Error("could not enroll the admin in 2FA");
    const t = parseTotpUri(enable.totpURI);
    if (!t.secret) throw new Error("totpURI had no secret");
    await setup("/api/auth/two-factor/verify-totp", post({ code: totp(t.secret, t) }));
    const admin = await signIn(`${P}-admin2@local.dev`);
    await admin("/api/auth/two-factor/verify-totp", post({ code: totp(t.secret, t) }));

    const listUrl = (ref: string, qs = "") => `/api/admin/users/${ref}/chats${qs}`;
    const chatUrl = (ref: string, chatRef: string) => `/api/admin/users/${ref}/chats/${chatRef}`;
    for (const [name, path] of [
      ["list", listUrl(A.short_id)],
      ["transcript", chatUrl(A.short_id, fixture.ref)],
    ] as const) {
      check(`${name}: no session → 401`, (await client()(path)).status === 401);
      const asPlain = await plain(path);
      check(`${name}: a plain user → 403`, asPlain.status === 403, `${asPlain.status} ${(await asPlain.text()).slice(0, 160)}`);
      const no2fa = await adminNo2fa(path);
      const no2faBody = (await no2fa.json().catch(() => ({}))) as { error?: string };
      check(`${name}: an admin without 2FA → refused (403 TwoFactorRequired)`, no2fa.status === 403 && no2faBody.error === "TwoFactorRequired", `${no2fa.status} ${JSON.stringify(no2faBody)}`);
      check(`${name}: an unknown user ref → 404`, (await admin(path.replace(A.short_id, "nope-not-a-ref"))).status === 404);
    }

    const searchRes = await admin(listUrl(A.short_id, "?q=obsidian"));
    const search = AdminChatListPageSchema.safeParse(await searchRes.json());
    check("list ?q=: the body-only match, in the shape the viewer parses", searchRes.status === 200 && search.success && search.data.items.map((r) => r.title).join() === "Deep" && search.data.total === 1);
    const page1 = AdminChatListPageSchema.safeParse(await (await admin(listUrl(A.short_id, `?offset=${LIST_PAGE_SIZE}`))).json());
    check("list ?offset=: the second page, same rows as the store", page1.success && isDeepStrictEqual(page1.data, p1));
    check("list: a bad offset → 400", (await admin(listUrl(A.short_id, "?offset=-1"))).status === 400 && (await admin(listUrl(A.short_id, "?offset=abc"))).status === 400);
    const trRes = await admin(chatUrl(A.short_id, fixture.ref));
    check("transcript over HTTP = the store's transcript", trRes.status === 200 && isDeepStrictEqual(await trRes.json(), JSON.parse(JSON.stringify(tr))));
    check("transcript: B's chat under A's ref → 404", (await admin(chatUrl(A.short_id, foreignDeep.ref))).status === 404);
    check("transcript: an unknown chat ref → 404", (await admin(chatUrl(A.short_id, "nope-not-a-ref"))).status === 404);
    check("transcript: B's chat under B's ref → 200", (await admin(chatUrl(B.short_id, foreignDeep.ref))).status === 200);

    const pageRes = await admin(`/admin/users/${A.short_id}/chats`);
    const html = await pageRes.text();
    check("the page renders page 0 (most recent chat in the SERVER html)", pageRes.status === 200 && html.includes("Conv 0"), String(pageRes.status));
    check("…and no unopened chat's message body (no full export)", !html.includes("obsidian beacon") && !html.includes("filler line"));
    const deepRes = await admin(`/admin/users/${A.short_id}/chats/${deep.ref}`);
    const deepHtml = await deepRes.text();
    check("the /chats/<chatRef> deep link preloads THAT transcript, cold", deepRes.status === 200 && deepHtml.includes("obsidian beacon"));
    const plainPage = await plain(`/admin/users/${A.short_id}/chats`);
    check("the page is not served to a plain user", plainPage.status !== 200 || !(await plainPage.text()).includes("Conv 0"), String(plainPage.status));
    check("the page 404s on an unknown user ref", (await admin(`/admin/users/nope-not-a-ref/chats`)).status === 404);
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
    await wipeTestFootprint(pgPool, { emailLike: `${P}-%@local.dev` });
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  await pgPool.end();
  if (fail > 0) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
