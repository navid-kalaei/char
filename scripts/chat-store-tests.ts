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

  const userA = "chatUserA0";
  const userB = "chatUserB0";
  const lineageId = "lin-1"; // character identity (groups chats)
  const cardId = "card-1"; // the pinned snapshot the chat composes against
  await wipeUsers(pgPool, [userA, userB]);

  console.log("\nChat store — messages as rows");

  // Seed with greeting swipes.
  const chat = await c.getOrCreateActiveChat(userA, lineageId, cardId, {
    seedFirstMessage: "Hi",
    seedGreetings: ["Hey", "Yo"],
  });
  check("new chat groups by lineage + pins the snapshot", chat.lineageId === lineageId && chat.characterId === cardId);
  let got = await c.readChatById(userA, chat.id);
  check("seeded opener stored as a message row", got?.messages.length === 1 && got?.messages[0].content === "Hi");
  check("greeting swipes round-trip via message_swipe rows", JSON.stringify(got?.messages[0].swipes) === JSON.stringify(["Hi", "Hey", "Yo"]));

  // ctid is Postgres' physical row identity — it changes whenever a row is
  // rewritten (UPDATE, or DELETE+re-INSERT). Capture the seeded message's ctid,
  // then append: a TARGETED insert must leave the existing row untouched. (The
  // old replace-all-on-write would have changed every ctid.)
  const seededId = (await c.readChatById(userA, chat.id))!.messages[0].id!;
  const ctidBefore = (
    await pgPool.query<{ ctid: string }>(`SELECT ctid FROM chat_message WHERE id = $1`, [seededId])
  ).rows[0].ctid;

  // Append a user turn + a character reply.
  await c.appendMessage(userA, chat.id, { role: "user", content: "hello there" });
  await c.appendMessage(userA, chat.id, { role: "character", content: "reply one" });
  got = await c.readChatById(userA, chat.id);
  check("appends are ordered by seq", got?.messages.map((m) => m.content).join("|") === "Hi|hello there|reply one");
  check("title derived from first user turn", got?.title === "hello there");

  const ctidAfter = (
    await pgPool.query<{ ctid: string }>(`SELECT ctid FROM chat_message WHERE id = $1`, [seededId])
  ).rows[0].ctid;
  check("append does NOT rewrite untouched rows (O(1), targeted insert)", ctidBefore === ctidAfter, `${ctidBefore} → ${ctidAfter}`);

  // Edit the user turn.
  await c.editMessage(userA, chat.id, 1, "edited turn");
  got = await c.readChatById(userA, chat.id);
  check("editMessage updates one row in place", got?.messages[1].content === "edited turn");

  // Swipe the character reply (index 2).
  await c.addSwipe(userA, chat.id, 2, "reply two");
  got = await c.readChatById(userA, chat.id);
  check("addSwipe appends + activates", got?.messages[2].content === "reply two" && got?.messages[2].swipes?.length === 2);
  await c.selectSwipe(userA, chat.id, 2, 0);
  got = await c.readChatById(userA, chat.id);
  check("selectSwipe switches active back", got?.messages[2].content === "reply one" && got?.messages[2].swipe_id === 0);

  // Hide the user turn.
  await c.setMessageHidden(userA, chat.id, 1, true);
  got = await c.readChatById(userA, chat.id);
  check("setMessageHidden persists the flag", got?.messages[1].hidden === true);

  // Row count matches the in-memory view.
  const rowCount = await pgPool.query<{ n: string }>(
    `SELECT count(*) n FROM chat_message WHERE chat_id = $1`,
    [chat.id]
  );
  check("chat_message row count == message count", Number(rowCount.rows[0].n) === got?.messages.length);

  // Truncate from index 2 (drop the reply).
  await c.truncateMessages(userA, chat.id, 2);
  got = await c.readChatById(userA, chat.id);
  check("truncateMessages drops rows from the index", got?.messages.length === 2);
  const afterTrunc = await pgPool.query<{ n: string }>(
    `SELECT count(*) n FROM chat_message WHERE chat_id = $1`,
    [chat.id]
  );
  check("truncate removed the rows (not just the array)", Number(afterTrunc.rows[0].n) === 2);

  // Ownership scoping.
  check("readChatById is user-scoped (B can't read A's)", (await c.readChatById(userB, chat.id)) === null);

  // listChatsForCharacter assembles messages.
  const list = await c.listChatsForCharacter(userA, lineageId);
  check("listChatsForCharacter assembles messages", list.length === 1 && list[0].messages.length === 2);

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
