// Integration tests for the NORMALIZED chat store (N4): chat metadata in `chat`,
// messages in `chat_message` (ordered by seq, swipes as JSONB, FK CASCADE).
// Exercises the message-mutation paths the export test doesn't: append, edit,
// swipes, hidden, truncate, ordering, cascade delete, and ownership scoping.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/chat-store-tests.ts

import { ensureDatabaseUrl } from "./test-support.ts";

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

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { pgPool } = await import("../src/lib/auth/db.ts");
  const { wipeUsers } = await import("./test-support.ts");
  const c = await import("../src/lib/chat/chats.ts");

  const cstore = await import("../src/lib/characters/character-store.ts");
  const { isPublicId } = await import("../src/lib/short-id.ts");

  const userA = "chatUserA0";
  const userB = "chatUserB0";
  await wipeUsers(pgPool, [userA, userB]);

  // REAL lineage rows, not string literals. Since §10 A2 the resume/active map
  // producers translate lineage uuid → humane ref with a join, so a chat
  // pointing at a lineage that doesn't exist is invisible to them — which is
  // the behaviour those maps must have, and which a fake id would hide.
  const cardId = await cstore.putCard({ name: "Chat store fixture" }, null, 1000, null);
  const { id: lineageId, shortId: lineageRef } = await cstore.createLineage(userA, cardId, "created", 1000);

  console.log("\nChat store — messages as rows");

  // Seed with greeting swipes.
  const chat = await c.getOrCreateActiveChat(userA, lineageId, cardId, {
    seedFirstMessage: "Hi",
    seedGreetings: ["Hey", "Yo"],
  });
  check("new chat groups by lineage + pins the snapshot", chat.lineageId === lineageId && chat.characterId === cardId);
  let got = await c.readChatById(userA, chat.id);
  check("seeded opener stored as a message row", got?.messages.length === 1 && got.messages[0]?.content === "Hi");
  check("greeting swipes round-trip via message_swipe rows", JSON.stringify(got?.messages[0]?.swipes) === JSON.stringify(["Hi", "Hey", "Yo"]));

  // ctid is Postgres' physical row identity — it changes whenever a row is
  // rewritten (UPDATE, or DELETE+re-INSERT). Capture the seeded message's ctid,
  // then append: a TARGETED insert must leave the existing row untouched. (The
  // old replace-all-on-write would have changed every ctid.)
  const seededId = (await c.readChatById(userA, chat.id))?.messages[0]?.id;
  if (!seededId) throw new Error("fixture: seeded chat has no first message id");
  const ctidBefore = (
    await pgPool.query<{ ctid: string }>(`SELECT ctid FROM chat_message WHERE id = $1`, [seededId])
  ).rows[0]?.ctid;

  // Append a user turn + a character reply.
  await c.appendMessage(userA, chat.id, { role: "user", content: "hello there" });
  await c.appendMessage(userA, chat.id, { role: "character", content: "reply one" });
  got = await c.readChatById(userA, chat.id);
  check("appends are ordered by seq", got?.messages.map((m) => m.content).join("|") === "Hi|hello there|reply one");
  check("title derived from first user turn", got?.title === "hello there");

  const ctidAfter = (
    await pgPool.query<{ ctid: string }>(`SELECT ctid FROM chat_message WHERE id = $1`, [seededId])
  ).rows[0]?.ctid;
  check("append does NOT rewrite untouched rows (O(1), targeted insert)", ctidBefore === ctidAfter, `${ctidBefore} → ${ctidAfter}`);

  // Edit the user turn.
  await c.editMessage(userA, chat.id, 1, "edited turn");
  got = await c.readChatById(userA, chat.id);
  check("editMessage updates one row in place", got?.messages[1]?.content === "edited turn");

  // Swipe the character reply (index 2).
  await c.addSwipe(userA, chat.id, 2, "reply two");
  got = await c.readChatById(userA, chat.id);
  check("addSwipe appends + activates", got?.messages[2]?.content === "reply two" && got.messages[2].swipes?.length === 2);
  await c.selectSwipe(userA, chat.id, 2, 0);
  got = await c.readChatById(userA, chat.id);
  check("selectSwipe switches active back", got?.messages[2]?.content === "reply one" && got.messages[2].swipe_id === 0);

  // Hide the user turn.
  await c.setMessageHidden(userA, chat.id, 1, true);
  got = await c.readChatById(userA, chat.id);
  check("setMessageHidden persists the flag", got?.messages[1]?.hidden === true);

  // Row count matches the in-memory view.
  const rowCount = await pgPool.query<{ n: string }>(
    `SELECT count(*) n FROM chat_message WHERE chat_id = $1`,
    [chat.id]
  );
  check("chat_message row count == message count", Number(rowCount.rows[0]?.n) === got?.messages.length);

  // Truncate from index 2 (drop the reply).
  await c.truncateMessages(userA, chat.id, 2);
  got = await c.readChatById(userA, chat.id);
  check("truncateMessages drops rows from the index", got?.messages.length === 2);
  const afterTrunc = await pgPool.query<{ n: string }>(
    `SELECT count(*) n FROM chat_message WHERE chat_id = $1`,
    [chat.id]
  );
  check("truncate removed the rows (not just the array)", Number(afterTrunc.rows[0]?.n) === 2);

  // Ownership scoping.
  check("readChatById is user-scoped (B can't read A's)", (await c.readChatById(userB, chat.id)) === null);

  // ── Per-chat reply-length override (resolveReplyCap input) ──────────────────
  check("new chat has no reply-length override (inherits the default)", got?.replyTokensOverride === null);
  await c.setReplyTokensOverride(userA, chat.id, 600);
  check("setReplyTokensOverride(600) round-trips", (await c.readChatById(userA, chat.id))?.replyTokensOverride === 600);
  await c.setReplyTokensOverride(userA, chat.id, 0);
  check("an override of 0 (model max) is stored as 0, not coerced", (await c.readChatById(userA, chat.id))?.replyTokensOverride === 0);
  await c.setReplyTokensOverride(userA, chat.id, 99_999);
  check("an over-ceiling value is clamped at the store too", (await c.readChatById(userA, chat.id))?.replyTokensOverride === 16_384);
  // Isolation: B can't set A's — and A's value is untouched afterwards.
  let crossUserThrew = false;
  try {
    await c.setReplyTokensOverride(userB, chat.id, 5);
  } catch {
    crossUserThrew = true;
  }
  check("setReplyTokensOverride is user-scoped (B on A's chat throws)", crossUserThrew);
  check("…and A's override is unchanged", (await c.readChatById(userA, chat.id))?.replyTokensOverride === 16_384);
  await c.setReplyTokensOverride(userA, chat.id, null);
  check("null clears the override (inherit again)", (await c.readChatById(userA, chat.id))?.replyTokensOverride === null);

  // listChatsForCharacter assembles messages.
  const list = await c.listChatsForCharacter(userA, lineageId);
  check("listChatsForCharacter assembles messages", list.length === 1 && list[0]?.messages.length === 2);

  // ── getResumeInfoMap: what Discover's "Jump back in" row + "Recently used"
  // sort read. One pass must answer three questions at once — which chat to
  // resume, what it last said, and when the CHARACTER was last touched — so the
  // interesting cases are the disagreements between them.
  console.log("\nResume info (Discover)");
  const { id: lineB, shortId: refB } = await cstore.createLineage(userA, cardId, "created", 1001);
  // Oldest chat, but the only real conversation (it has a user turn).
  const real = await c.getOrCreateActiveChat(userA, lineB, cardId, { seedFirstMessage: "Hi" });
  await c.appendMessage(userA, real.id, { role: "user", content: "hello" });
  await c.appendMessage(userA, real.id, {
    role: "character",
    content: "*she turns* So… **you came back** after all—",
  });
  // Newer chat with no user turn: a greeting the viewer opened and abandoned.
  const draft = await c.startNewChat(userA, lineB, cardId, { seedFirstMessage: "Hi again" });

  let resume = await c.getResumeInfoMap(userA);
  // §10 A2: BOTH ends of this map are humane refs — keyed by the character's
  // ref, valued with the chat's. Keying it by the lineage uuid used to compile
  // fine and silently miss on every page that read it with `Character.id`.
  const info = resume.get(refB);
  check("resume map is keyed by the character REF", info !== undefined);
  check("resume map does NOT answer to the lineage uuid", resume.get(lineB) === undefined);
  check("resume value is the chat REF, not its uuid", isPublicId(info?.chatRef ?? ""));
  check("resume picks the real conversation over a newer empty draft", info?.chatRef === real.shortId);
  check("resume reports the conversation as started", info?.started === true);
  check(
    "snippet is the last message, markdown stripped",
    info?.snippet === "she turns So… you came back after all—",
    info?.snippet
  );
  check(
    "last-activity is the character's MAX across chats, not the resume chat's",
    (info?.at ?? 0) >= c.lastActivityAt(draft),
    `${info?.at} vs ${c.lastActivityAt(draft)}`
  );

  // Archiving the real conversation hands the slot to the remaining draft.
  const { archiveChat } = await import("../src/lib/chat/chat-archive.ts");
  await archiveChat(userA, real.id);
  resume = await c.getResumeInfoMap(userA);
  check("archived chats drop out of the resume map", resume.get(refB)?.chatRef === draft.shortId);
  check("a greeting-only chat is not `started`", resume.get(refB)?.started === false);
  check("resume map is user-scoped (B sees nothing of A's)", (await c.getResumeInfoMap(userB)).size === 0);

  // The two sibling producers ride the same translation, so assert their
  // currency here too — these are the maps `/`, `/characters` and `/chats` read
  // with `Character.id`.
  const chatMap = await c.getResumeChatMap(userA);
  check("getResumeChatMap: ref → ref, both humane", isPublicId(chatMap.get(refB) ?? ""));
  check("getResumeChatMap: the lineage uuid is not a key", chatMap.get(lineB) === undefined);
  await c.setActiveChat(userA, lineB, draft.id);
  const activeMap = await c.getActiveChatMap(userA);
  check("getActiveChatMap: keyed by character ref", activeMap.get(refB) === draft.shortId);
  check("getActiveChatMap: the lineage uuid is not a key", activeMap.get(lineB) === undefined);
  await c.deleteChatsForCharacter(userA, lineB);

  // Delete the character's chats → chat_message cascades.
  await c.deleteChatsForCharacter(userA, lineageId);
  check("deleteChatsForCharacter removes the chat", (await c.readChatById(userA, chat.id)) === null);
  const orphans = await pgPool.query(`SELECT 1 FROM chat_message WHERE chat_id = $1`, [chat.id]);
  check("ON DELETE CASCADE removed the message rows", orphans.rows.length === 0);

  await wipeUsers(pgPool, [userA, userB]);
  await pgPool.end().catch(() => {});

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
