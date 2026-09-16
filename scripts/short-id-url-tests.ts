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
    null,
  );
  // createLineage hands back BOTH ids, so nothing re-reads the row to find the ref.
  const { id: lineageId, shortId: lineageRef } = await store.createLineage(USER_A, cardId, "created", 1000);
  await store.addPointer(USER_A, cardId, "created", 1000);
  const lineage = await store.getLineage(USER_A, lineageId);
  check("lineage: mints a humane short id", lineage != null && isPublicId(lineage.shortId));
  check("lineage: createLineage returns that same ref", lineage?.shortId === lineageRef);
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
  // §10 A2: `Persona.id` IS the short ref — there is no second id to check
  // against, which is the point. The uuid is reachable only via the resolver.
  const persona = await personas.createPersona(USER_A, { name: "Ref Persona" });
  check("persona: create returns a humane short id as its id", isPublicId(persona.id));
  const personaRow = await personas.resolvePersonaRef(USER_A, persona.id);
  check("persona: the ref resolves to a row", personaRow !== null);
  check(
    "persona: the internal UUID does NOT resolve (legacy URLs retired)",
    personaRow !== null && (await personas.resolvePersonaRef(USER_A, personaRow.id)) === null,
  );
  check(
    "persona: the internal UUID is not a store key either",
    personaRow !== null && (await personas.getPersona(USER_A, personaRow.id)) === null,
  );
  check(
    "persona isolation: B cannot resolve A's short id",
    (await personas.resolvePersonaRef(USER_B, persona.id)) === null,
  );
  check(
    "persona isolation: B's read of A's real ref is the same null as an unknown one (A10)",
    (await personas.getPersona(USER_B, persona.id)) === null &&
      (await personas.getPersona(USER_B, "zzzzzzzzzzzz")) === null,
  );
  check("persona: the ref reads back its own row", (await personas.getPersona(USER_A, persona.id))?.id === persona.id);

  // --- lorebook + entry -----------------------------------------------------
  const book = await lorebooks.createLorebook(USER_A, { name: "Ref Book" });
  check("lorebook: create returns a humane short id as its id", isPublicId(book.id));
  const bookRow = await lorebooks.resolveLorebookRef(USER_A, book.id);
  check("lorebook: the ref resolves to a row", bookRow !== null);
  check(
    "lorebook: the internal UUID does NOT resolve (legacy URLs retired)",
    bookRow !== null && (await lorebooks.resolveLorebookRef(USER_A, bookRow.id)) === null,
  );
  check(
    "lorebook: the internal UUID is not a store key either",
    bookRow !== null && (await lorebooks.getLorebook(USER_A, bookRow.id)) === null,
  );
  check(
    "lorebook isolation: B cannot resolve A's short id",
    (await lorebooks.resolveLorebookRef(USER_B, book.id)) === null,
  );
  check(
    "lorebook isolation: B's read of A's real ref is the same null as an unknown one (A10)",
    (await lorebooks.getLorebook(USER_B, book.id)) === null &&
      (await lorebooks.getLorebook(USER_B, "zzzzzzzzzzzz")) === null,
  );

  // An entry is addressed by (book ref, entry ref) — the owned-parent shape, so
  // B's write against A's real entry ref must fail on the BOOK, not the entry.
  const entry = await lorebooks.addEntry(USER_A, book.id, { title: "Ref Entry", content: "x" });
  check("lorebook entry: create returns a humane short id as its id", isPublicId(entry.id));
  check(
    "lorebook entry: the ref round-trips through the book",
    (await lorebooks.getLorebook(USER_A, book.id))?.entries[0]?.id === entry.id,
  );
  check(
    "lorebook entry isolation: B cannot delete A's entry through A's book ref",
    await lorebooks
      .deleteEntry(USER_B, book.id, entry.id)
      .then(() => false)
      .catch(() => true),
  );
  check(
    "lorebook entry: A's entry survived that attempt",
    (await lorebooks.getLorebook(USER_A, book.id))?.entries.length === 1,
  );

  // Drift guard (fragility rule 3): `scripts/lib/test-ids.mjs` duplicates the
  // short-id alphabet because the `.mjs` suites cannot import src. This pins the
  // copy to the original — if the alphabet or the length moves in
  // src/lib/short-id.ts, every fixture id stops conforming and this fails here
  // rather than as a mysterious 404 inside some other suite.
  check(
    "test fixture ids conform to the real isPublicId (alphabet has not drifted)",
    Array.from({ length: 200 }, () => testShortId()).every(isPublicId),
  );

  // ── the script loader's Next stubs (url-redesign-backlog #9) ──────────────
  // `lib/auth/current-user.ts` imports `next/headers`, which plain node cannot
  // resolve — so ANY module a `.ts` suite imports that transitively reaches it
  // used to die at IMPORT time (this killed test:moderation-queue during the
  // URL cutover, invisible to typecheck and lint). The loader now stubs it.
  // Both halves are pinned here: the import must SUCCEED, and calling a
  // session function must THROW — a stub that quietly answered "no session"
  // would let a suite exercise an auth path and pass vacuously.
  const currentUser = await import("../src/lib/auth/current-user.ts").catch(
    (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
  );
  check(
    "script loader: importing lib/auth/current-user.ts (next/headers) succeeds",
    !(currentUser instanceof Error),
    currentUser instanceof Error ? currentUser.message : "",
  );
  if (!(currentUser instanceof Error)) {
    const threw = await currentUser
      .requireUserId()
      .then(() => null)
      .catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    check(
      "script loader: the next/headers stub THROWS on use (never a vacuous pass)",
      typeof threw === "string" && threw.includes("not available under the script loader"),
      String(threw),
    );
  }
  // The addressing half must stay reachable WITHOUT a request context — that is
  // why user-refs.ts exists as its own module (see current-user.ts's header).
  const userRefs = await import("../src/lib/auth/user-refs.ts");
  check(
    "lib/auth/user-refs.ts resolves a ref with no request context",
    (await userRefs.resolveUserRef("qqqqqqqqqqqq")) === null,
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
