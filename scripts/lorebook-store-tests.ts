// Integration tests for the NORMALIZED lorebook store (N3): lorebook +
// lorebook_entry + lorebook_character. Proves CRUD, the character junction,
// entry assembly, ON DELETE CASCADE, and per-user ownership scoping. The pure
// matching engine (selectEntries) is covered by scripts/lorebook-matching-tests.ts.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/lorebook-store-tests.ts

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
  const lb = await import("../src/lib/lorebooks/lorebooks.ts");
  const { createCharacterCard } = await import("../src/lib/characters/characters.ts");
  const { emptyCharacterCard } = await import("../src/lib/characters/character-card.ts");

  const userA = "lbUserA00";
  const userB = "lbUserB00";
  await wipeUsers(pgPool, [userA, userB]);

  // REAL characters, not synthetic ids: create/updateLorebook now verify that
  // every characterRefs entry is a lineage the caller owns (L1), so a made-up
  // ref is a 404 here exactly as it is for a hostile caller. The book speaks
  // refs (§10 A2); the junction underneath still keys on the lineage uuid.
  async function makeChar(userId: string, name: string) {
    const card = emptyCharacterCard();
    card.name = name;
    card.firstMessage = "hi";
    const avatar = new File([Buffer.from("AV")], "a.png", { type: "image/png" });
    const made = await createCharacterCard(userId, card, avatar);
    return { id: made.lineageId, ref: made.ref };
  }
  const a = await makeChar(userA, "Char A");
  const b = await makeChar(userA, "Char B");
  const charA = a.ref;
  const charB = b.ref;

  console.log("\nLorebook store — CRUD + relations");

  // Create a book bound to charA, add an entry.
  const book = await lb.createLorebook(userA, { name: "World", description: "d", characterRefs: [charA] });
  check("createLorebook returns an id + linked character", !!book.id && book.characterRefs.includes(charA));
  const entry = await lb.addEntry(userA, book.id, { keys: ["dragon"], content: "Dragons are real." });
  check("addEntry returns an entry id", typeof entry.id === "string");

  let got = await lb.getLorebook(userA, book.id);
  check("getLorebook assembles entry + characterRefs", got?.entries.length === 1 && got.entries[0]?.keys.includes("dragon") === true && got.characterRefs.includes(charA));

  // Update the entry.
  await lb.updateEntry(userA, book.id, entry.id, { content: "Dragons breathe fire." });
  got = await lb.getLorebook(userA, book.id);
  check("updateEntry persists", got?.entries[0]?.content === "Dragons breathe fire.");

  // Character routing.
  let forA = await lb.lorebooksForCharacter(userA, a.id);
  let forB = await lb.lorebooksForCharacter(userA, b.id);
  check("lorebooksForCharacter matches the linked char", forA.some((b) => b.id === book.id) && !forB.some((b) => b.id === book.id));

  // Re-point the link to charB via updateLorebook.
  await lb.updateLorebook(userA, book.id, { characterRefs: [charB] });
  forA = await lb.lorebooksForCharacter(userA, a.id);
  forB = await lb.lorebooksForCharacter(userA, b.id);
  check("updateLorebook replaces character links", !forA.some((b) => b.id === book.id) && forB.some((b) => b.id === book.id));

  // Globally-enabled book shows for any character.
  const global = await lb.createLorebook(userA, { name: "Global", globallyEnabled: true });
  const forZ = await lb.lorebooksForCharacter(userA, "charZ");
  check("globally-enabled book matches every character", forZ.some((b) => b.id === global.id));

  // Resolve by name (lorebookByRef).
  const byName = await lb.lorebookByRef(userA, "world");
  check("lorebookByRef resolves by case-insensitive name", byName?.id === book.id);

  // Ownership scoping.
  check("getLorebook is user-scoped (B can't read A's)", (await lb.getLorebook(userB, book.id)) === null);

  // Delete entry.
  await lb.deleteEntry(userA, book.id, entry.id);
  got = await lb.getLorebook(userA, book.id);
  check("deleteEntry removes it", got?.entries.length === 0);

  // Delete book → entries + links cascade.
  const e2 = await lb.addEntry(userA, book.id, { keys: ["x"], content: "y" });
  await lb.deleteLorebook(userA, book.id);
  check("deleteLorebook removes the book", (await lb.getLorebook(userA, book.id)) === null);
  const orphanEntries = await pgPool.query(`SELECT 1 FROM lorebook_entry WHERE id = $1`, [e2.id]);
  const orphanLinks = await pgPool.query(`SELECT 1 FROM lorebook_character WHERE lorebook_id = $1`, [book.id]);
  check("ON DELETE CASCADE removed child entries", orphanEntries.rows.length === 0);
  check("ON DELETE CASCADE removed character links", orphanLinks.rows.length === 0);

  // listLorebooks reflects remaining (the global one).
  const list = await lb.listLorebooks(userA);
  check("listLorebooks returns remaining books", list.length === 1 && list[0]?.id === global.id);

  await wipeUsers(pgPool, [userA, userB]);
  await pgPool.end().catch(() => {});

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();
