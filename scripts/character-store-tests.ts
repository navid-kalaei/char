// Integration tests for the content-addressed character store. Card records +
// ownership pointers live in Postgres (needs DATABASE_URL); avatar blobs are
// content-addressed files. Covers:
//   - avatar dedup by sha256 (the ~200MB→~200KB win)
//   - immutable content-addressed card records
//   - per-user ownership pointers (add/list/remove/tag-override) + isolation
//
//   npm run test:character-store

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

const USER_A = "charstore-test-a";
const USER_B = "charstore-test-b";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const store = await import("../src/lib/characters/character-store.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER_A, USER_B]);

  // --- avatar dedup ---------------------------------------------------------
  const imgX = Buffer.from("PNG-IMAGE-X-pretend-bytes");
  const imgY = Buffer.from("PNG-IMAGE-Y-different");
  const hX1 = await store.putAvatar(imgX);
  const hX2 = await store.putAvatar(imgX); // same bytes again
  const hY = await store.putAvatar(imgY);
  check("avatar: same bytes → same hash", hX1 === hX2);
  check("avatar: different bytes → different hash", hX1 !== hY);
  check("avatar: hash is sha256 hex", /^[a-f0-9]{64}$/.test(hX1));
  const back = await store.getAvatar(hX1);
  check("avatar: round-trips bytes", back !== null && back.equals(imgX));
  check("avatar: unknown hash → null", (await store.getAvatar("0".repeat(64))) === null);

  // --- card records (content-addressed, immutable) --------------------------
  const cardSera = { name: "Seraphina", description: "A forest guardian.", first_mes: "Hello." };
  const idSera1 = await store.putCard(cardSera, hX1, 1000, null);
  const idSera2 = await store.putCard({ ...cardSera }, hX1, 9999, null); // identical content
  check("card: identical card+avatar → same id (dedup)", idSera1 === idSera2);
  const cardOther = { ...cardSera, description: "A different guardian." };
  const idOther = await store.putCard(cardOther, hX1, 1000, null);
  check("card: different content → different id", idSera1 !== idOther);
  const rec = await store.getCard(idSera1);
  check("card: record round-trips", rec?.card.name === "Seraphina" && rec?.avatarHash === hX1);
  check("card: first-write createdAt wins (immutable)", rec?.createdAt === 1000);

  // --- ownership pointers ---------------------------------------------------
  await store.addPointer(USER_A, idSera1, "public", 2000);
  await store.addPointer(USER_A, idSera1, "public", 3000); // dup → no-op
  await store.addPointer(USER_A, idOther, "created", 2500);
  const ownedA = await store.listOwned(USER_A);
  check("pointer: dedup (one entry per card)", ownedA.filter((o) => o.cardId === idSera1).length === 1);
  check("pointer: most-recent first", ownedA[0]?.cardId === idOther);
  check("pointer: source recorded", ownedA.find((o) => o.cardId === idSera1)?.source === "public");

  // --- per-user isolation: B sees nothing, and a shared public card is a POINTER
  await store.addPointer(USER_B, idSera1, "public", 2100);
  check("isolation: B owns only its own pointer", (await store.listOwned(USER_B)).length === 1);
  check(
    "dedup win: both users point at ONE shared record (no copy)",
    (await store.getCard(idSera1))?.cardId === idSera1
  );

  // --- tag override (per-pointer, keeps the shared record immutable) --------
  await store.setTagsOverride(USER_A, idSera1, ["nsfw", "Fantasy"]);
  check("tags override: stored on the pointer", (await store.getOwned(USER_A, idSera1))?.tagsOverride?.includes("nsfw") === true);
  check("tags override: doesn't touch the shared record", (await store.getCard(idSera1))?.cardId === idSera1);
  await store.setTagsOverride(USER_A, idSera1, undefined);
  check("tags override: cleared", (await store.getOwned(USER_A, idSera1))?.tagsOverride === undefined);

  // --- remove pointer -------------------------------------------------------
  await store.removePointer(USER_A, idOther);
  check("remove: pointer gone", !(await store.listOwned(USER_A)).some((o) => o.cardId === idOther));
  check("remove: shared record untouched", (await store.getCard(idOther)) !== null);

  // --- avatar focal point (audit M1): owner-scoped, range-checked, no version --
  {
    const { id: lin } = await store.createLineage(USER_A, idSera1, "created", 4000);
    check("focal: unset reads as null", (await store.getLineage(USER_A, lin))?.avatarFocalY === null);
    check("focal: owner set returns true", await store.setLineageAvatarFocalY(USER_A, lin, 0.6));
    const after = await store.getLineage(USER_A, lin);
    check("focal: owner set persists", Math.abs((after?.avatarFocalY ?? -1) - 0.6) < 1e-6);
    check("focal: no new history row (not a version)", (await store.listLineageHistory(lin)).length === 1);
    check("focal: B cannot set A's lineage", !(await store.setLineageAvatarFocalY(USER_B, lin, 0.1)));
    const untouched = await store.getLineage(USER_A, lin);
    check("focal: A's value survives B's attempt", Math.abs((untouched?.avatarFocalY ?? -1) - 0.6) < 1e-6);
    let rangeThrew = false;
    try {
      await store.setLineageAvatarFocalY(USER_A, lin, 1.5);
    } catch {
      rangeThrew = true;
    }
    check("focal: out-of-range value rejected", rangeThrew);
    check("focal: owner clear to null", await store.setLineageAvatarFocalY(USER_A, lin, null));
    check("focal: cleared reads as null", (await store.getLineage(USER_A, lin))?.avatarFocalY === null);
    await store.tombstoneLineage(USER_A, lin, 4100);
    check("focal: a tombstoned lineage is not settable", !(await store.setLineageAvatarFocalY(USER_A, lin, 0.5)));
    await store.deleteLineage(USER_A, lin);
  }

  // --- avatar replace resets the focal point (audit L1) ----------------------
  {
    const { createCharacterCard, updateCharacterCard, revertCharacter } = await import("../src/lib/characters/characters.ts");
    const png = (s: string) => new File([Buffer.from(s)], "a.png", { type: "image/png" });
    const card = { ...emptyCharacterCard(), name: "Focal" };
    const made = await createCharacterCard(USER_A, card, png("FOCAL-AVATAR-1"));
    const lin = made.lineageId;
    await store.setLineageAvatarFocalY(USER_A, lin, 0.7);

    // Same bytes re-uploaded with a text edit: same image, crop kept.
    const kept = await updateCharacterCard(USER_A, lin, { ...card, description: "edited" }, png("FOCAL-AVATAR-1"), made.cardId);
    check("replace: same avatar bytes keep the focal point", Math.abs(((await store.getLineage(USER_A, lin))?.avatarFocalY ?? -1) - 0.7) < 1e-6);

    // Another user's replace attempt: refused, nothing moves.
    let bThrew = false;
    try {
      await updateCharacterCard(USER_B, lin, card, png("FOCAL-AVATAR-B"), kept.cardId);
    } catch {
      bThrew = true;
    }
    const afterB = await store.getLineage(USER_A, lin);
    check("replace: B's attempt on A's lineage is refused", bThrew);
    check("replace: B's attempt leaves A's focal point", Math.abs((afterB?.avatarFocalY ?? -1) - 0.7) < 1e-6);
    check("replace: B's attempt leaves A's current card", afterB?.currentCardId === kept.cardId);

    // A new image: the old crop is wrong by construction → null (default).
    const replaced = await updateCharacterCard(USER_A, lin, card, png("FOCAL-AVATAR-2"), kept.cardId);
    const afterA = await store.getLineage(USER_A, lin);
    check("replace: new avatar moved the snapshot", replaced.changed && afterA?.currentCardId === replaced.cardId);
    check("replace: new avatar resets the focal point to null", afterA?.avatarFocalY === null);

    // Revert follows the same rule: a version with a different image resets the
    // crop, one with the same image keeps it, and another user's revert is refused.
    const focal = async () => (await store.getLineage(USER_A, lin))?.avatarFocalY ?? null;
    const near = (v: number | null, x: number) => v !== null && Math.abs(v - x) < 1e-6;
    await store.setLineageAvatarFocalY(USER_A, lin, 0.4);
    let bRevertThrew = false;
    try {
      await revertCharacter(USER_B, lin, kept.cardId);
    } catch {
      bRevertThrew = true;
    }
    check("revert: B's revert of A's lineage is refused", bRevertThrew);
    check("revert: B's attempt leaves A's focal point", near(await focal(), 0.4));
    await revertCharacter(USER_A, lin, kept.cardId);
    check("revert: to a version with a different image resets to null", (await focal()) === null);
    await store.setLineageAvatarFocalY(USER_A, lin, 0.4);
    await revertCharacter(USER_A, lin, made.cardId);
    check("revert: to a version with the same image keeps the focal point", near(await focal(), 0.4));
    await store.deleteLineage(USER_A, lin);
  }

  // --- deleteLineage cross-user IDOR (fragility audit Tier 0 / item 0) -------
  // A's lineage carries history rows + a label in child tables that have NO
  // userId column and NO FK cascade. A `lineageId`-keyed delete by another user
  // must NOT wipe them.
  const { id: lineageA } = await store.createLineage(USER_A, idSera1, "created", 5000);
  await store.appendLineageHistory(lineageA, idOther, 5100); // a 2nd history row
  await store.setCardLabel(lineageA, idSera1, "v1", 5200);
  check(
    "idor: A's lineage seeded with history",
    (await store.listLineageHistory(lineageA)).length === 2
  );
  check("idor: A's lineage seeded with a label", (await store.listCardLabels(lineageA)).size === 1);

  let threw = false;
  try {
    await store.deleteLineage(USER_B, lineageA); // B attacks A's lineage
  } catch (err) {
    threw = err instanceof store.LineageNotFoundError;
  }
  check("idor: B deleting A's lineage throws LineageNotFoundError", threw);
  check(
    "idor: A's history survives B's delete attempt",
    (await store.listLineageHistory(lineageA)).length === 2
  );
  check(
    "idor: A's label survives B's delete attempt",
    (await store.listCardLabels(lineageA)).size === 1
  );
  check("idor: A's lineage row survives", (await store.getLineage(USER_A, lineageA)) !== null);

  // Owner's own delete still works and clears the child rows.
  await store.deleteLineage(USER_A, lineageA);
  check("idor: owner delete removes the lineage", (await store.getLineage(USER_A, lineageA)) === null);
  check(
    "idor: owner delete clears history",
    (await store.listLineageHistory(lineageA)).length === 0
  );
  check("idor: owner delete clears labels", (await store.listCardLabels(lineageA)).size === 0);

  await wipeUsers(pgPool, [USER_A, USER_B]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
