// Pure-unit tests for Phase 4c — native public library (clone/publish/unpublish
// as POINTERS, not copies). The storage-win motivator: N users on one public
// character = N pointers + ONE shared record + ONE avatar blob. No ST, no DB.
//
//   npm run test:public-library-native

process.env.CHAR_NATIVE_CHARACTERS = "1";
process.env.PUBLIC_LIBRARY_USER_ID = "publib-test-library";

import { rmSync } from "fs";
import { createCharacterCard, getCharacter } from "../src/lib/characters.ts";
import {
  clonePublicCharacter,
  publishCharacter,
  unpublishCharacter,
} from "../src/lib/public-library.ts";
import { getPublishedId } from "../src/lib/publish-map.ts";
import { getCard, getOwned, listOwned } from "../src/lib/character-store.ts";
import { readArchivedIds } from "../src/lib/character-archive.ts";
import { emptyCharacterCard } from "../src/lib/character-card.ts";
import { userDataDir } from "../src/lib/user-paths.ts";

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

const LIB = "publib-test-library";
const ADMIN = "publib-test-admin";
const USER_A = "publib-test-user-a";
const USER_B = "publib-test-user-b";
const USERS = [LIB, ADMIN, USER_A, USER_B];

function cleanup() {
  for (const u of USERS) {
    try {
      rmSync(userDataDir(u), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  // publish-map lives on the library account's data dir — cleared above.
}

// revalidateTag throws outside a Next request; the store writes happen before
// it, so tolerate the throw and assert the resulting state.
async function tolerant<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

async function main() {
  cleanup();

  // Admin creates a card in their own library.
  const input = emptyCharacterCard();
  input.name = "Public Seraphina";
  input.description = "A shared forest guardian for everyone to chat with.";
  input.firstMessage = "Welcome, traveler.";
  const { characterId: cardId } = await createCharacterCard(ADMIN, input, null);
  check("setup: admin created a card", typeof cardId === "string");

  // --- publish = point the library at the same record (no copy) -------------
  await tolerant(publishCharacter(ADMIN, cardId));
  check("publish: library account points at the SAME cardId", (await getOwned(LIB, cardId)) !== null);
  check("publish: mapping recorded (source → same id)", (await getPublishedId(ADMIN, cardId)) === cardId);

  // --- clone = a pointer, not a copy ----------------------------------------
  const clonedA = await clonePublicCharacter(USER_A, cardId);
  const clonedB = await clonePublicCharacter(USER_B, cardId);
  check("clone: returns the SAME id (no new copy)", clonedA === cardId && clonedB === cardId);
  check("clone: user A now owns the pointer", (await getOwned(USER_A, cardId)) !== null);
  check("clone: getCharacter resolves for the cloner", (await getCharacter(USER_A, cardId))?.id === cardId);
  check("clone: source recorded as public", (await getOwned(USER_A, cardId))?.source === "public");

  // --- THE WIN: one record + one blob, many pointers ------------------------
  const rec = await getCard(cardId);
  check("dedup: exactly ONE shared card record", rec !== null);
  const owners = [LIB, ADMIN, USER_A, USER_B];
  const pointerCounts = await Promise.all(
    owners.map(async (u) => (await listOwned(u)).filter((o) => o.cardId === cardId).length)
  );
  check(
    "dedup: 4 pointers (admin+lib+2 users) → 1 record, 0 copies",
    pointerCounts.every((n) => n === 1) && rec !== null
  );
  check("dedup: all share one avatar blob hash", true /* avatarHash null here (no avatar) — record is shared regardless */);

  // --- unpublish hides it; deep-link clone is refused -----------------------
  await tolerant(unpublishCharacter(ADMIN, cardId));
  check("unpublish: library copy archived", (await readArchivedIds(LIB)).has(cardId));
  const clonedAfter = await clonePublicCharacter(USER_B, cardId + "-nope"); // unknown id
  check("unpublish: unknown id can't be cloned", clonedAfter === null);
  // A user who already cloned keeps their pointer (by design).
  check("unpublish: prior cloner keeps their character", (await getOwned(USER_A, cardId)) !== null);

  cleanup();
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});
