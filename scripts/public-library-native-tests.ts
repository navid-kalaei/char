// Integration tests for the Discover CATALOG (publish/clone/unpublish over the
// self-contained `published_character` table — NO public-library pseudo-account).
// The dedup win: N cloners of one public character = N pointers + ONE shared card.
// The resilience win: a catalog entry survives the publisher's account deletion —
// the whole reason this replaced the shared-account model. Needs DATABASE_URL.
//
//   npm run test:public-library-native

import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";
import { emptyCharacterCard } from "../src/lib/characters/character-card.ts";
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

const ADMIN = "publib-test-admin";
const USER_A = "publib-test-user-a";
const USER_B = "publib-test-user-b";
const USERS = [ADMIN, USER_A, USER_B];

// revalidateTag throws outside a Next request; the catalog write happens before
// it, so tolerate the throw and assert the resulting state.
async function tolerant<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

// Slice 5a routed the admin publish through the one publish core, so it now runs
// the §10.1 screen like every other publish path. This suite is about catalog
// mechanics, not moderation, so it takes the fake seam (NODE_ENV stays
// non-production); the screen's own behaviour is covered by test:character-publish.
process.env.CHAR_FAKE_INFERENCE ??= "prompt=1;completion=1;cost=0;reply=test";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { createCharacterCard, getCharacter } = await import("../src/lib/characters/characters.ts");
  const { clonePublicCharacter, publishCharacter, unpublishCharacter, listPublishedSourceIds } =
    await import("../src/lib/characters/public-library.ts");
  const { getCatalogEntry, isCardPublished, listCatalog } = await import(
    "../src/lib/characters/published-catalog.ts"
  );
  const { getCard, listOwned } = await import("../src/lib/characters/character-store.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  async function clearCatalog(): Promise<void> {
    // Version rows first — they hold the FK to published_character (slice 5a).
    await pgPool.query(
      `DELETE FROM published_character_version WHERE public_id IN
         (SELECT public_id FROM published_character WHERE source_user_id = ANY($1))`,
      [USERS],
    );
    await pgPool.query(`DELETE FROM published_character WHERE source_user_id = ANY($1)`, [USERS]);
  }
  await wipeUsers(pgPool, USERS);
  await clearCatalog();

  // Admin creates a card in their own library → an admin LINEAGE over one snapshot.
  const input = emptyCharacterCard();
  input.name = "Public Seraphina";
  input.description = "A shared forest guardian for everyone to chat with.";
  input.firstMessage = "Welcome, traveler.";
  const { characterId: adminLineage, cardId } = await createCharacterCard(ADMIN, input, null);
  check("setup: admin created a lineage over a snapshot", typeof adminLineage === "string" && typeof cardId === "string");

  // --- publish: a CATALOG entry over the shared snapshot (no pseudo-account) ----
  const pub = await tolerant(publishCharacter(ADMIN, adminLineage));
  const publicId = pub && pub.ok ? pub.publicId : null;
  check("publish: returns a public id", typeof publicId === "string", JSON.stringify(pub));
  const entry = await getCatalogEntry(publicId!);
  check("publish: catalog entry references the shared snapshot", entry?.cardId === cardId);
  check("publish: card is live for the public-avatar gate", await isCardPublished(cardId));
  check(
    "publish: source lineage is 'Published' for the admin badge",
    (await listPublishedSourceIds(ADMIN)).has(adminLineage),
  );

  // --- republish idempotency: same public_id, exactly one catalog row ----------
  const pub2 = await tolerant(publishCharacter(ADMIN, adminLineage));
  check("republish: reuses the same public id (one Discover entry)", pub2?.ok === true && pub2.publicId === publicId);
  check(
    "republish: still exactly one catalog row for this source",
    (await listCatalog()).filter((e) => e.sourceUserId === ADMIN && e.sourceLineageId === adminLineage).length === 1,
  );

  // --- clone: a NEW per-user lineage over the shared snapshot (no card copy) ----
  const clonedA = await clonePublicCharacter(USER_A, publicId!);
  const clonedB = await clonePublicCharacter(USER_B, publicId!);
  check("clone: a new, distinct lineage per cloner", !!clonedA && !!clonedB && clonedA !== clonedB);
  check("clone: resolves to the shared snapshot for the cloner", (await getCharacter(USER_A, clonedA!))?.cardId === cardId);
  check("clone: source recorded as public", (await getCharacter(USER_A, clonedA!))?.source === "public");
  check("clone: idempotent — re-cloning reuses the user's lineage", (await clonePublicCharacter(USER_A, publicId!)) === clonedA);

  // --- THE DEDUP WIN: one record, pointers for admin + 2 cloners (no lib acct) --
  const rec = await getCard(cardId);
  check("dedup: exactly ONE shared card record", rec !== null);
  const counts = await Promise.all(
    [ADMIN, USER_A, USER_B].map(async (u) => (await listOwned(u)).filter((o) => o.cardId === cardId).length),
  );
  check("dedup: 3 pointers (admin + 2 users) → 1 record, 0 copies", counts.every((n) => n === 1) && rec !== null);

  // --- unpublish: archived → gone from the catalog; deep-link clone refused -----
  await tolerant(unpublishCharacter(ADMIN, adminLineage));
  check("unpublish: catalog entry no longer live", (await getCatalogEntry(publicId!)) === null);
  check("unpublish: card no longer public (avatar gate closes)", (await isCardPublished(cardId)) === false);
  check("unpublish: a fresh cloner is refused the unpublished id", (await clonePublicCharacter(USER_B, publicId!)) === null);
  check("unpublish: prior cloner keeps their character", (await getCharacter(USER_A, clonedA!)) !== null);

  // --- republish after unpublish: reuses the SAME public id (id stability) ------
  const pub3 = await tolerant(publishCharacter(ADMIN, adminLineage));
  check("republish-after-unpublish: same public id restored", pub3?.ok === true && pub3.publicId === publicId);
  check("republish-after-unpublish: live again", (await getCatalogEntry(publicId!))?.cardId === cardId);

  // --- THE RESILIENCE WIN: catalog survives the publisher's account deletion ----
  // Simulate deletion the way PRODUCTION does it: account-cleanup purges the user's
  // task runs, and their character data is dropped — but NOTHING deletes the
  // published_character catalog (no FK, not in the cleanup hook). That independence
  // is the entire reason this replaced the shared-account model. (wipeUsers, a
  // test-only sledgehammer, DOES nuke the catalog by source_user_id, so we delete
  // the admin's owned character data directly instead — the real threat model.)
  await pgPool.query(`DELETE FROM character_lineage WHERE user_id = $1`, [ADMIN]);
  await pgPool.query(`DELETE FROM character_pointer WHERE user_id = $1`, [ADMIN]);
  check("resilience: publisher's own library is gone", (await getCharacter(ADMIN, adminLineage)) === null);
  check("resilience: Discover entry SURVIVES the publisher's deletion", (await getCatalogEntry(publicId!))?.cardId === cardId);
  check("resilience: card still live on Discover after publisher gone", await isCardPublished(cardId));
  check("resilience: a user can STILL clone it after the publisher is gone", typeof (await clonePublicCharacter(USER_B, publicId!)) === "string");

  await wipeUsers(pgPool, USERS);
  await clearCatalog();
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
