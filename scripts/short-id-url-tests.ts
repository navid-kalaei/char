// Integration tests for the humane short-id URLs (community architecture §7.1
// extended to the private surfaces; legacy UUID URLs retired by owner decision
// 2026-08-03). Needs DATABASE_URL. Covers, for all four aliased tables
// (character_lineage, chat, persona, lorebook):
//   - a create mints a well-formed short id (the short-id.ts alphabet/length)
//     and hands it back on the object the caller gets
//   - resolve*Ref resolves the SHORT id — and does NOT resolve the internal
//     UUID (the whole point of retiring legacy URLs)
//   - cross-user isolation: someone else's ref resolves to null (fragility
//     rule 6 — this, not the auth wrapper, is what catches an IDOR)
//   - garbage refs resolve to null
//   - the chat upsert (writeChatMeta) never rotates an existing chat's alias
//
//   npm run test:short-ids

import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";
import { testShortId } from "./lib/test-ids.mjs";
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

const USER_A = "shortid-test-a";
const USER_B = "shortid-test-b";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { isPublicId } = await import("../src/lib/short-id.ts");
  const store = await import("../src/lib/characters/character-store.ts");
  const chats = await import("../src/lib/chat/chats.ts");
  const personas = await import("../src/lib/personas/personas.ts");
  const lorebooks = await import("../src/lib/lorebooks/lorebooks.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER_A, USER_B]);

  // --- character lineage ----------------------------------------------------
  const avatarHash = await store.putAvatar(Buffer.from("shortid-test-avatar"));
  const cardId = await store.putCard(
    { name: "Ref Test", description: "d", first_mes: "hi" },
    avatarHash,
    1000,
  );
  const lineageId = await store.createLineage(USER_A, cardId, "created", 1000);
  await store.addPointer(USER_A, cardId, "created", 1000);
  const lineage = await store.getLineage(USER_A, lineageId);
  check("lineage: mints a humane short id", lineage != null && isPublicId(lineage.shortId));
  if (lineage) {
    const byShort = await store.resolveLineageRef(USER_A, lineage.shortId);
    check("lineage: short id resolves", byShort?.id === lineageId);
    check(
      "lineage: the internal UUID does NOT resolve (legacy URLs retired)",
      (await store.resolveLineageRef(USER_A, lineageId)) === null,
    );
    check(
      "lineage isolation: B cannot resolve A's short id",
      (await store.resolveLineageRef(USER_B, lineage.shortId)) === null,
    );
  }
  check("lineage: garbage ref → null", (await store.resolveLineageRef(USER_A, "nope")) === null);
  check(
    "lineage: listLineages carries the alias",
    (await store.listLineages(USER_A)).every((l) => isPublicId(l.shortId)),
  );

  // --- chat -----------------------------------------------------------------
  const chat = await chats.startNewChat(USER_A, lineageId, cardId);
  check(
    "chat: the created session carries a humane short id",
    chat.shortId !== undefined && isPublicId(chat.shortId),
  );
  if (chat.shortId) {
    const byShort = await chats.resolveChatRef(USER_A, chat.shortId);
    check("chat: short id resolves", byShort?.id === chat.id);
    check(
      "chat: the internal UUID does NOT resolve (legacy URLs retired)",
      (await chats.resolveChatRef(USER_A, chat.id)) === null,
    );
    check(
      "chat isolation: B cannot resolve A's short id",
      (await chats.resolveChatRef(USER_B, chat.shortId)) === null,
    );
    // The chat metadata write path is an UPSERT that mints a candidate alias on
    // every call — it must only land on genuine INSERT, never rotate.
    await chats.renameChat(USER_A, chat.id, "renamed");
    const after = await chats.resolveChatRef(USER_A, chat.shortId);
    check("chat: alias survives a metadata write (upsert)", after?.id === chat.id);
    const listed = (await chats.listChats(USER_A)).find((c) => c.id === chat.id);
    check("chat: store reads carry the alias", listed?.shortId === chat.shortId);
  }

  // --- persona --------------------------------------------------------------
  const persona = await personas.createPersona(USER_A, { name: "Ref Persona" });
  check(
    "persona: create returns a humane short id",
    persona.shortId !== undefined && isPublicId(persona.shortId),
  );
  if (persona.shortId) {
    const byShort = await personas.resolvePersonaRef(USER_A, persona.shortId);
    check("persona: short id resolves", byShort?.id === persona.id);
    check(
      "persona: the internal UUID does NOT resolve (legacy URLs retired)",
      (await personas.resolvePersonaRef(USER_A, persona.id)) === null,
    );
    check(
      "persona isolation: B cannot resolve A's short id",
      (await personas.resolvePersonaRef(USER_B, persona.shortId)) === null,
    );
    const read = await personas.getPersona(USER_A, persona.id);
    check("persona: read rows carry the alias", read?.shortId === persona.shortId);
  }

  // --- lorebook -------------------------------------------------------------
  const book = await lorebooks.createLorebook(USER_A, { name: "Ref Book" });
  check(
    "lorebook: create returns a humane short id",
    book.shortId !== undefined && isPublicId(book.shortId),
  );
  if (book.shortId) {
    const byShort = await lorebooks.resolveLorebookRef(USER_A, book.shortId);
    check("lorebook: short id resolves", byShort?.id === book.id);
    check(
      "lorebook: the internal UUID does NOT resolve (legacy URLs retired)",
      (await lorebooks.resolveLorebookRef(USER_A, book.id)) === null,
    );
    check(
      "lorebook isolation: B cannot resolve A's short id",
      (await lorebooks.resolveLorebookRef(USER_B, book.shortId)) === null,
    );
    const read = await lorebooks.getLorebook(USER_A, book.id);
    check("lorebook: read rows carry the alias", read?.shortId === book.shortId);
  }

  // Drift guard (fragility rule 3): `scripts/lib/test-ids.mjs` duplicates the
  // short-id alphabet because the `.mjs` suites cannot import src. This pins the
  // copy to the original — if the alphabet or the length moves in
  // src/lib/short-id.ts, every fixture id stops conforming and this fails here
  // rather than as a mysterious 404 inside some other suite.
  check(
    "test fixture ids conform to the real isPublicId (alphabet has not drifted)",
    Array.from({ length: 200 }, () => testShortId()).every(isPublicId),
  );

  await wipeUsers(pgPool, [USER_A, USER_B]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
