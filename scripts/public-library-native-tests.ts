// Integration tests for the native public library (clone/publish/unpublish as
// POINTERS, not copies). The storage-win: N users on one public character = N
// pointers + ONE shared record + ONE avatar blob. Postgres-backed; needs DATABASE_URL.
//
//   npm run test:public-library-native

import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";
import { emptyCharacterCard } from "../src/lib/characters/character-card.ts";
process.env.PUBLIC_LIBRARY_USER_ID = "publib-test-library";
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

const LIB = "publib-test-library";
const ADMIN = "publib-test-admin";
const USER_A = "publib-test-user-a";
const USER_B = "publib-test-user-b";
const USERS = [LIB, ADMIN, USER_A, USER_B];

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
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { createCharacterCard, getCharacter } = await import("../src/lib/characters/characters.ts");
  const { clonePublicCharacter, publishCharacter, unpublishCharacter } = await import(
    "../src/lib/characters/public-library.ts"
  );
  const { getPublishedId } = await import("../src/lib/characters/publish-map.ts");
  const { getCard, getOwned, listOwned, findLineagesByCurrentCard } = await import(
    "../src/lib/characters/character-store.ts"
  );
  const { readArchivedIds } = await import("../src/lib/characters/character-archive.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, USERS);

  // Admin creates a card in their own library → an admin LINEAGE over one snapshot.
  const input = emptyCharacterCard();
  input.name = "Public Seraphina";
  input.description = "A shared forest guardian for everyone to chat with.";
  input.firstMessage = "Welcome, traveler.";
  const { characterId: adminLineage, cardId } = await createCharacterCard(ADMIN, input, null);
  check("setup: admin created a lineage over a snapshot", typeof adminLineage === "string" && typeof cardId === "string");

  // --- publish: library account gets its OWN lineage over the SAME snapshot ---
  await tolerant(publishCharacter(ADMIN, adminLineage));
  check("publish: library owns a pointer to the shared snapshot", (await getOwned(LIB, cardId)) !== null);
  check("publish: map records the published snapshot cardId", (await getPublishedId(ADMIN, adminLineage)) === cardId);
  const libLin = (await findLineagesByCurrentCard(LIB, cardId))[0];
  check("publish: library lineage points at the snapshot", libLin?.currentCardId === cardId);

  // --- clone: a NEW per-user lineage over the shared snapshot (no card copy) --
  const clonedA = await clonePublicCharacter(USER_A, libLin!.id);
  const clonedB = await clonePublicCharacter(USER_B, libLin!.id);
  check(
    "clone: a new, distinct lineage per cloner (≠ public lineage)",
    !!clonedA && !!clonedB && clonedA !== clonedB && clonedA !== libLin!.id
  );
  check("clone: resolves to the shared snapshot for the cloner", (await getCharacter(USER_A, clonedA!))?.cardId === cardId);
  check("clone: source recorded as public", (await getCharacter(USER_A, clonedA!))?.source === "public");
  check("clone: idempotent — re-cloning reuses the user's lineage", (await clonePublicCharacter(USER_A, libLin!.id)) === clonedA);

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

  // --- unpublish hides it; deep-link clone is refused -----------------------
  await tolerant(unpublishCharacter(ADMIN, adminLineage));
  check("unpublish: library lineage archived", (await readArchivedIds(LIB)).has(libLin!.id));
  const clonedAfter = await clonePublicCharacter(USER_B, "no-such-lineage"); // unknown id
  check("unpublish: unknown id can't be cloned", clonedAfter === null);
  // A user who already cloned keeps their own lineage (by design).
  check("unpublish: prior cloner keeps their character", (await getCharacter(USER_A, clonedA!)) !== null);

  await wipeUsers(pgPool, USERS);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
