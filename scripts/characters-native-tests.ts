// Integration tests for native character CRUD (Postgres-backed store; needs
// DATABASE_URL). Validates the create → list → get → tag → delete round-trip AND
// the card-JSON → Character mapping (summary, alternateGreetings, world,
// characterNote, PHI…).
//
//   npm run test:characters-native

import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";
import { emptyCharacterCard } from "../src/lib/characters/character-card.ts";
import { isPublicId } from "../src/lib/short-id.ts";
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

const USER = "chars-native-test-a";
const USER_B = "chars-native-test-b";

/** Did this call reject? Used for the "refuses the wrong id space" guards. */
async function threw(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { createCharacterCard, listCharacters, getCharacterById, deleteCharacterCard, writeCharacterTags, characterIsNsfw, parseStoredCard } =
    await import("../src/lib/characters/characters.ts");
  const cstore = await import("../src/lib/characters/character-store.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER, USER_B]);

  // --- Item 21: stored-card JSONB boundary validation (parseStoredCard) ------
  // Pure-unit failure paths. `name` is the one field toCharacter reads unguarded,
  // so a nameless / non-object / wrong-typed card must degrade to null.
  check("parseStoredCard: valid card → parsed", parseStoredCard({ name: "Ok", description: "x" })?.name === "Ok");
  check("parseStoredCard: unknown card keys pass through (.loose)", (parseStoredCard({ name: "Ok", spec: "chara_card_v2", data: { extra: 1 } }) as { spec?: string } | null)?.spec === "chara_card_v2");
  check("parseStoredCard: no name → null", parseStoredCard({ description: "orphaned" }) === null);
  check("parseStoredCard: empty name → null", parseStoredCard({ name: "" }) === null);
  check("parseStoredCard: wrong-typed field → null", parseStoredCard({ name: "Ok", tags: "not-an-array" }) === null);
  check("parseStoredCard: not an object → null", parseStoredCard("nope") === null && parseStoredCard(null) === null);

  const input = emptyCharacterCard();
  input.name = "Seraphina";
  input.description = "A guardian of the ancient forest, calm and watchful.";
  input.firstMessage = "*She steps out from the trees.* You found me.";
  input.personality = "calm, watchful, kind";
  input.scenario = "Deep in the whispering woods.";
  input.alternateGreetings = ["*A twig snaps behind you.*", "*She was already waiting.*"];
  input.systemPrompt = "Stay in character as Seraphina.";
  input.postHistoryInstructions = "Never break character.";
  input.world = "Whispering Woods";
  input.tags = ["Fantasy", "OC"];
  input.depthPrompt = { prompt: "Seraphina is bound to the forest.", depth: 4, role: "system" };

  const avatar = new File([Buffer.from("PNG-bytes-for-seraphina")], "sera.png", { type: "image/png" });
  // TWO ids, deliberately (§10 A2): `lineageId` is the internal uuid every store
  // call takes, `ref` is the humane short id that IS `Character.id` on every
  // surface. Asserting both here is what catches the day a producer flips one
  // space to the other — they are both plain strings, so tsc never will.
  const { ref, lineageId, cardId } = await createCharacterCard(USER, input, avatar);
  check("create: returns a lineage uuid", typeof lineageId === "string" && lineageId.length > 0);
  check("create: returns a humane ref", isPublicId(ref));
  check("create: the ref is NOT the uuid", ref !== lineageId);

  // --- list -----------------------------------------------------------------
  const list = await listCharacters(USER);
  check("list: Character.id is the REF, not the lineage uuid", list.some((c) => c.id === ref));
  check("list: the lineage uuid never appears as an id", !list.some((c) => c.id === lineageId));
  check("list: name mapped", list.find((c) => c.id === ref)?.name === "Seraphina");

  // --- get + full field mapping ---------------------------------------------
  const ch = await getCharacterById(USER, lineageId);
  check("get: a humane ref is REFUSED (uuid-only entry point)", await threw(() => getCharacterById(USER, ref)));
  check("get: resolves", ch !== null);
  if (ch) {
    check("map: firstMessage", ch.firstMessage === input.firstMessage);
    check("map: alternateGreetings", ch.alternateGreetings.length === 2);
    check("map: systemPrompt (card override)", ch.systemPrompt === "Stay in character as Seraphina.");
    check("map: postHistoryInstructions (PHI)", ch.postHistoryInstructions === "Never break character.");
    check("map: world link", ch.world === "Whispering Woods");
    check("map: characterNote depth_prompt", ch.characterNote?.prompt === "Seraphina is bound to the forest.");
    check("map: tags", ch.tags.includes("Fantasy") && ch.tags.includes("OC"));
    check("map: summary parsed (blurb or traits)", ch.summary.blurb.length > 0 || ch.summary.traits.length > 0);
    check("map: avatarPath points at the avatar route", ch.avatarPath === `/api/avatars/${ch.cardId}`);
    check("map: not archived", ch.archived === false);
  }

  // --- tag override (immutable record, stable id) ---------------------------
  await writeCharacterTags(USER, lineageId, "Seraphina", ["Fantasy", "OC", "nsfw"]);
  const tagged = await getCharacterById(USER, lineageId);
  check("tags: override applied, ref unchanged", tagged?.id === ref && tagged?.tags.includes("nsfw"));
  check("tags: characterIsNsfw true", tagged ? characterIsNsfw(tagged) : false);

  // --- isolation ------------------------------------------------------------
  check("isolation: other user's list empty", (await listCharacters(USER_B)).length === 0);
  check("isolation: other user can't get it", (await getCharacterById(USER_B, lineageId)) === null);

  // --- cross-user delete IDOR (fragility audit Tier 0 / item 0) -------------
  // USER_B must not be able to delete USER's character (or wipe its history).
  const { LineageNotFoundError } = await import("../src/lib/characters/character-store.ts");
  let idorThrew = false;
  try {
    await deleteCharacterCard(USER_B, lineageId, { deleteChats: false });
  } catch (err) {
    idorThrew = err instanceof LineageNotFoundError;
  }
  check("isolation: other user delete throws LineageNotFoundError", idorThrew);
  check("isolation: character survives cross-user delete", (await getCharacterById(USER, lineageId)) !== null);

  // --- Item 21: a malformed stored card degrades, doesn't render garbage -----
  // The write-side CardSchema allows an absent `name` (it's `.optional()`), so a
  // nameless card is persistable — but has no usable identity. Simulate the stale/
  // legacy row by putCard-ing one directly and pointing a lineage at it, then
  // assert recordToCharacter fails CLEANLY: filtered from the list, null from get
  // — never a nameless Character. (A real chat pinned to it 404s instead of
  // resolving garbage.)
  const badCardId = await cstore.putCard({ description: "no name here" }, null, 1000);
  const { id: badLineageId, shortId: badRef } = await cstore.createLineage(USER, badCardId, "created", 1000);
  await cstore.addPointer(USER, badCardId, "created", 1000);
  check("malformed card: omitted from listCharacters (not thrown)", !(await listCharacters(USER)).some((c) => c.id === badRef));
  check("malformed card: getCharacterById returns null (fails cleanly)", (await getCharacterById(USER, badLineageId)) === null);
  // A well-formed sibling still lists — one bad row doesn't nuke the library.
  check("malformed card: valid character still resolves alongside it", (await getCharacterById(USER, lineageId)) !== null);
  await cstore.deleteLineage(USER, badLineageId);
  await cstore.removePointer(USER, badCardId);

  // --- delete: TWO doors, and they are not the same shape -------------------
  // `?keep=chats` (deleteChats:false) TOMBSTONES the lineage instead of dropping
  // it. The row has to survive or the conversations it promised to keep become
  // unopenable — a chat is addressed `/chats/<characterRef>/<chatRef>` and that
  // page resolves the character segment. This is the regression this block
  // exists to catch: it went unnoticed because nothing covered `keep=chats`.
  const chats = await import("../src/lib/chat/chats.ts");
  const keptChat = await chats.getOrCreateActiveChat(USER, lineageId, cardId, {
    seedFirstMessage: "hi",
  });
  await chats.appendMessage(USER, keptChat.id, { role: "user", content: "keep me" });

  await deleteCharacterCard(USER, lineageId, { deleteChats: false });
  check("keep=chats: gone from the library", !(await listCharacters(USER)).some((c) => c.id === ref));
  check(
    "keep=chats: the editor/publish door REFUSES the ref (fail closed)",
    (await cstore.resolveLineageRef(USER, ref)) === null,
  );
  check(
    "keep=chats: the chat page still resolves it (explicit opt-in)",
    (await cstore.resolveLineageRef(USER, ref, { includeDeleted: true }))?.id === lineageId,
  );
  const tombstoned = await getCharacterById(USER, lineageId);
  check("keep=chats: the character still resolves, flagged deleted", tombstoned?.deleted === true);
  check(
    "keep=chats: the conversation is intact and readable",
    (await chats.readChatById(USER, keptChat.id))?.messages.length === 2,
  );
  check(
    "keep=chats: and it is still addressable by ref (what /chats renders)",
    (await cstore.lineageRefsById(USER)).get(lineageId) === ref,
  );

  // The other door: a real delete takes the conversations with it (the
  // chat.lineage_id FK cascade IS that contract since 0065).
  const doomed = await createCharacterCard(USER, input, null);
  const doomedChat = await chats.getOrCreateActiveChat(USER, doomed.lineageId, doomed.cardId, {
    seedFirstMessage: "hi",
  });
  await deleteCharacterCard(USER, doomed.lineageId);
  check("delete: get returns null", (await getCharacterById(USER, doomed.lineageId)) === null);
  check("delete: gone from list", !(await listCharacters(USER)).some((c) => c.id === doomed.ref));
  check("delete: its chats went with it", (await chats.readChatById(USER, doomedChat.id)) === null);
  check(
    "delete: the tombstoned sibling is NOT collateral",
    (await chats.readChatById(USER, keptChat.id)) !== null,
  );

  await wipeUsers(pgPool, [USER, USER_B]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
