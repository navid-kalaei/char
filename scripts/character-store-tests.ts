// Integration tests for the content-addressed character store. Card records +
// ownership pointers live in Postgres (needs DATABASE_URL); avatar images live
// in the blob store under avatarKey(sha256). Covers:
//   - avatar dedup by sha256 (the ~200MB→~200KB win)
//   - immutable content-addressed card records
//   - per-user ownership pointers (add/list/remove/tag-override) + isolation
//   - the avatar blob store: putAvatar writes only avatarKey(hash); the §10.3
//     crossover keeps the generation hash (provenance) and survives the
//     generated image's deletion (design §1.3)
//   - persona avatars (bytea, out of the blob-store move): round-trip, isolation,
//     the disk backfill never reverts a newer upload
//
//   npm run test:character-store

import { promises as fs } from "fs";
import path from "path";
import { createHash, randomBytes, randomUUID } from "crypto";
import sharp from "sharp";
import { ensureDatabaseUrl, setTestModerationConfig, wipeUsers } from "./test-support.ts";
import { emptyCharacterCard } from "../src/lib/characters/character-card.ts";
ensureDatabaseUrl();
// The crossover path loads the moderation config; an in-process suite states
// its own posture.
setTestModerationConfig();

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
    const png = (s: string) => Buffer.from(s);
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

  // --- avatar blob store (avatars-to-r2 §5.1; moved from test:avatar:migrate) --
  const { AVATAR_SIZES, avatarKey, blobSize, deleteBlob, getBlob, putBlob } = await import("../src/lib/images/blobs.ts");
  const regclass = await pgPool.query<{ t: string | null }>(`SELECT to_regclass('character_avatar')::text AS t`);
  check("blob store: the character_avatar bytea table is gone", regclass.rows[0]?.t === null);
  const bNew = Buffer.concat([Buffer.from("PNG-new-upload-"), randomBytes(16)]);
  const hNew = await store.putAvatar(bNew);
  check("blob store: putAvatar returns sha256 of exactly the bytes", hNew === createHash("sha256").update(bNew).digest("hex"));
  check("blob store: …writes avatarKey(hash) at the bytes' length", (await blobSize(avatarKey(hNew))) === bNew.length);
  const streamed = await store.getAvatarStream(hNew);
  check(
    "blob store: getAvatarStream serves the bytes with their size",
    !!streamed && streamed.size === bNew.length && Buffer.from(await new Response(streamed.stream).arrayBuffer()).equals(bNew),
  );
  check("blob store: unknown hash → null (stream too)", (await store.getAvatarStream("0".repeat(64))) === null);
  check("blob store: a non-hash → null, never a path", (await store.getAvatar("../../etc/passwd")) === null);
  // Failure path of the derivatives (image-derivatives-webp §3.2): bNew is not
  // an image, so both encodes throw — reported, and the master still saved.
  for (const w of AVATAR_SIZES) {
    check(`derivatives: an unencodable master saves WITHOUT .avatar${w} (reported, never a failed save)`, (await blobSize(avatarKey(hNew, w))) === null);
  }
  check("derivatives: …and a size request falls back to the master, labelled PNG", (await store.getAvatarStream(hNew, 160))?.contentType === "image/png");
  check("derivatives: …and says it is NOT the derivative", (await store.getAvatarStream(hNew, 160))?.derived === false);
  await deleteBlob(avatarKey(hNew));

  // Happy path: a real PNG master gets both WebP derivatives at their widths; a
  // master narrower than a size is NOT enlarged. The returned hash is still
  // sha256(master) — the derivatives never touch the identity key (§4.1).
  const isWebp = (b: Uint8Array) => Buffer.from(b.subarray(0, 4)).toString("ascii") === "RIFF" && Buffer.from(b.subarray(8, 12)).toString("ascii") === "WEBP";
  const widthOf = async (b: Uint8Array) => (await sharp(b).metadata()).width;
  const noisePng = async (w: number, h: number) =>
    sharp(randomBytes(w * h * 3), { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  for (const [w, h] of [[832, 1216], [100, 140]] as const) {
    const master = await noisePng(w, h);
    const hM = await store.putAvatar(master);
    check(`derivatives(${w}w): putAvatar still returns sha256(master)`, hM === createHash("sha256").update(master).digest("hex"));
    check(`derivatives(${w}w): the .avatar master is the exact bytes`, Buffer.from((await getBlob(avatarKey(hM))) ?? []).equals(master));
    for (const size of AVATAR_SIZES) {
      const d = await getBlob(avatarKey(hM, size));
      check(`derivatives(${w}w): .avatar${size} exists and is WebP (RIFF/WEBP)`, !!d && isWebp(d));
      check(`derivatives(${w}w): .avatar${size} is ${Math.min(w, size)} px wide`, !!d && (await widthOf(d)) === Math.min(w, size));
    }
    const sized = await store.getAvatarStream(hM, 400);
    check(`derivatives(${w}w): getAvatarStream(hash, 400) serves the WebP derivative`, sized?.contentType === "image/webp" && sized.derived === true);
    const plain = await store.getAvatarStream(hM);
    check(`derivatives(${w}w): getAvatarStream(hash) serves the PNG master`, plain?.contentType === "image/png" && plain.derived === false && plain.size === master.length);
    for (const k of [avatarKey(hM), ...AVATAR_SIZES.map((s) => avatarKey(hM, s))]) await deleteBlob(k);
  }

  // §10.3 crossover: the exact generation bytes are COPIED under
  // avatarKey(generation hash); provenance (§1.4) keys on that same hash.
  const characters = await import("../src/lib/characters/characters.ts");
  const { applyImageAsAvatar, deleteUserImage } = await import("../src/lib/images/library.ts");
  const { avatarIsGenerated } = await import("../src/lib/community/published-characters.ts");
  const { isExplicitGeneratedHash } = await import("../src/lib/images/provenance.ts");
  const { newPublicId } = await import("../src/lib/short-id.ts");
  const made = await characters.createCharacterCard(USER_A, { ...emptyCharacterCard(), name: "Crossover" }, null);
  const gen = await sharp({ create: { width: 8, height: 12, channels: 3, background: "#a05030" } })
    .composite([{ input: randomBytes(8 * 12 * 3), raw: { width: 8, height: 12, channels: 3 } }])
    .png()
    .toBuffer();
  const hGen = createHash("sha256").update(gen).digest("hex");
  await putBlob(hGen, gen); // the generation master, as delivery stores it
  const imgRef = newPublicId();
  await pgPool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, user_prompt,
        negative, params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, $2, $3, $4, NULL, $5, 'realistic', 'a test portrait', 'a test portrait', NULL, '{}', false, 'allow', NULL, $6)`,
    [randomUUID(), imgRef, USER_A, made.lineageId, hGen, Date.now()],
  );
  const applied = await applyImageAsAvatar(USER_A, imgRef, { kind: "character", characterLineageId: made.lineageId });
  check("crossover: applyImageAsAvatar succeeds", applied.ok, JSON.stringify(applied));
  check("crossover: the card's avatarHash IS the generation hash", (await characters.getCharacterById(USER_A, made.lineageId))?.avatarHash === hGen);
  check("crossover: avatarKey(generation hash) holds the exact generation bytes", Buffer.from((await getBlob(avatarKey(hGen))) ?? []).equals(gen));
  check("crossover: avatarIsGenerated — owner true", await avatarIsGenerated(USER_A, hGen, null));
  check("crossover: avatarIsGenerated — another user false", !(await avatarIsGenerated(USER_B, hGen, null)));
  check("crossover: isExplicitGeneratedHash false while the row is not explicit", !(await isExplicitGeneratedHash(hGen)));
  await pgPool.query(`UPDATE generated_image SET explicit = true WHERE short_id = $1`, [imgRef]);
  check("crossover: isExplicitGeneratedHash follows the row (explicit → true)", await isExplicitGeneratedHash(hGen));
  // `avatarFor` — whose CURRENT portrait each listed image is (the delete
  // confirms warn with it). Owner-scoped: user B's card carrying the SAME
  // content-addressed hash must never leak B's character name into A's list.
  const { listUserImages } = await import("../src/lib/images/library.ts");
  const avatarForOf = async (userId: string) =>
    (await listUserImages(userId, { kind: "all" })).find((v) => v.id === imgRef)?.avatarFor;
  check("avatarFor: the owner's view names the character whose portrait it is", JSON.stringify(await avatarForOf(USER_A)) === '["Crossover"]');
  const copycat = await characters.createCharacterCard(USER_B, { ...emptyCharacterCard(), name: "Copycat" }, gen);
  check("avatarFor: (B's card really shares the hash)", (await characters.getCharacterById(USER_B, copycat.lineageId))?.avatarHash === hGen);
  check("avatarFor: isolation — B's same-hash character never appears in A's view", JSON.stringify(await avatarForOf(USER_A)) === '["Crossover"]');
  check("avatarFor: isolation — B's own list does not see A's image at all", (await avatarForOf(USER_B)) === undefined);
  const twin = await characters.createCharacterCard(USER_A, { ...emptyCharacterCard(), name: "Twin" }, gen);
  check("avatarFor: two live characters of the owner → both named", JSON.stringify((await avatarForOf(USER_A))?.slice().sort()) === '["Crossover","Twin"]');
  await store.tombstoneLineage(USER_A, twin.lineageId, Date.now());
  check("avatarFor: a deleted (tombstoned) character stops counting", JSON.stringify(await avatarForOf(USER_A)) === '["Crossover"]');
  // The crossover wrote the derivatives too (putAvatar is the one door), and
  // fetchAvatar serves the requested size — labelled by the object served.
  const crossCard = (await characters.getCharacterById(USER_A, made.lineageId))?.cardId ?? "";
  const derivedSizes = new Map<number, number | null>();
  for (const s of AVATAR_SIZES) derivedSizes.set(s, await blobSize(avatarKey(hGen, s)));
  check("crossover: both WebP derivatives exist beside the avatar copy", [...derivedSizes.values()].every((n) => n !== null && n > 0), JSON.stringify([...derivedSizes]));
  const f160 = await characters.fetchAvatar(crossCard, 160);
  check("fetchAvatar(cardId, 160) → image/webp, derived", f160?.contentType === "image/webp" && f160.derived === true && f160.size === derivedSizes.get(160));
  const fMaster = await characters.fetchAvatar(crossCard);
  check("fetchAvatar(cardId) → the PNG master, not derived", fMaster?.contentType === "image/png" && fMaster.derived === false && fMaster.size === gen.length);
  check("fetchAvatar refuses a traversal id", (await characters.fetchAvatar("../x", 160)) === null);
  // A card whose derivative was never written (every pre-backfill avatar): the
  // master is written straight into the store, no putAvatar.
  const legacy = await noisePng(64, 64);
  const hLegacy = createHash("sha256").update(legacy).digest("hex");
  await putBlob(avatarKey(hLegacy), legacy);
  const legacyCard = await store.putCard({ name: "Legacy", description: "" }, hLegacy, Date.now(), null);
  const fLegacy = await characters.fetchAvatar(legacyCard, 160);
  check(
    "fetchAvatar(cardId, 160) with no derivative → image/png, the master bytes, NOT derived",
    fLegacy?.contentType === "image/png" && fLegacy.derived === false &&
      Buffer.from(await new Response(fLegacy.stream).arrayBuffer()).equals(legacy),
  );
  await pgPool.query(`DELETE FROM character_card WHERE card_id = $1`, [legacyCard]);
  await deleteBlob(avatarKey(hLegacy));
  // §1.3: deleting the generated image purges its master, never the avatar copy.
  check("§1.3: the owner deletes the generated image", await deleteUserImage(USER_A, imgRef));
  check("§1.3: …its master object is purged", (await blobSize(hGen)) === null);
  check("§1.3: …the avatar copy keeps its size", (await blobSize(avatarKey(hGen))) === gen.length);
  for (const s of AVATAR_SIZES) {
    check(`§1.3: …and so does .avatar${s}`, (await blobSize(avatarKey(hGen, s))) === derivedSizes.get(s));
  }
  check("§1.3: …and still serves", (await store.getAvatar(hGen))?.equals(gen) === true);
  for (const k of [avatarKey(hGen), ...AVATAR_SIZES.map((s) => avatarKey(hGen, s))]) await deleteBlob(k);

  // --- persona avatars (bytea column, unchanged by avatars-to-r2) -------------
  const personas = await import("../src/lib/personas/personas.ts");
  const { backfillPersonaAvatars } = await import("../src/lib/characters/avatar-backfill.ts");
  const pA = await personas.createPersona(USER_A, { name: "Aria" });
  const personaBytes = Buffer.from("PNG-persona-round-trip");
  await personas.saveAvatar(USER_A, pA.id, personaBytes);
  check("persona: saveAvatar → readAvatar round-trips bytes", (await personas.readAvatar(USER_A, pA.id))?.equals(personaBytes) === true);
  check("persona: user B cannot READ user A's avatar", (await personas.readAvatar(USER_B, pA.id)) === null);
  let overwriteBlocked = false;
  try {
    await personas.saveAvatar(USER_B, pA.id, Buffer.from("evil"));
  } catch (err) {
    overwriteBlocked = err instanceof personas.PersonaError && err.status === 404;
  }
  check("persona: user B cannot OVERWRITE user A's avatar (404)", overwriteBlocked);
  check("persona: A's avatar unchanged after B's attempt", (await personas.readAvatar(USER_A, pA.id))?.equals(personaBytes) === true);
  // The item-#16 disk backfill only fills a NULL column: a stale disk file must
  // never revert an avatar uploaded since.
  const personaUuid = (await pgPool.query<{ id: string }>(`SELECT id FROM persona WHERE short_id = $1`, [pA.id])).rows[0]?.id ?? "";
  const personaDir = path.join(process.cwd(), "data", "users", USER_A, "persona-avatars");
  await fs.mkdir(personaDir, { recursive: true });
  await fs.writeFile(path.join(personaDir, `${personaUuid}.png`), Buffer.from("PNG-stale-disk"));
  await backfillPersonaAvatars();
  await fs.rm(path.join(process.cwd(), "data", "users", USER_A), { recursive: true, force: true });
  check("persona: backfill did NOT revert an uploaded avatar to a stale disk copy", (await personas.readAvatar(USER_A, pA.id))?.equals(personaBytes) === true);

  await wipeUsers(pgPool, [USER_A, USER_B]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
