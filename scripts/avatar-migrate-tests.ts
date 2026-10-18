// Character avatars move from the `character_avatar` bytea table into the blob
// store (image-storage-format-and-avatar-store-2026-10-18.md §5.1 states 1–3).
// Every intermediate state must serve every avatar, so this suite proves:
//   a. a bytea-only row (no blob) still serves through getAvatar / fetchAvatar
//   b. `avatars:migrate --copy` moves it (blob size = row length); a re-run copies 0
//   c. a row whose bytes do not hash to its key is reported and NOT copied
//   d. `--verify` exits non-zero when a blob is missing, zero otherwise (+ ledger)
//   e. `--prune` refuses without --i-have-a-backup, deletes a verified row, KEEPS
//      an unverified one; the pruned avatar still serves (from the blob)
//   f. a new putAvatar writes ONLY the blob — no bytea row — and serves
//   g. the §10.3 crossover stores the exact generation bytes under
//      avatarKey(generation hash); avatarIsGenerated: owner true, other user false
// plus what the old test:avatar:replica covered and still applies: persona
// round-trip + isolation (persona avatars stay bytea, out of scope), the shared
// upload validator, and the item-#16 disk → Postgres fallbacks.
//
// The CLI is run as a real subprocess (exit codes are its contract), always
// scoped with `--hashes` to THIS suite's rows — it never prunes anything else.
//
//   npm run test:avatar:migrate   (needs DATABASE_URL / .env.local + migrated DB)

import { spawnSync } from "node:child_process";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { createHash, randomBytes, randomUUID } from "crypto";
import sharp from "sharp";
import { ensureDatabaseUrl, setTestModerationConfig, wipeUsers, testUploadContext } from "./test-support.ts";

ensureDatabaseUrl();
// readValidatedImage runs the CSAM upload screen, which reads the mandatory
// moderation posture; an in-process suite states its own (fake provider).
setTestModerationConfig();

const RUN = randomBytes(4).toString("hex");
const USER_A = "avatar-test-a";
const USER_B = "avatar-test-b";
const CHAR_AVATAR_DIR = path.join(process.cwd(), "data", "char-store", "avatars");
const personaDir = (u: string) => path.join(process.cwd(), "data", "users", u, "persona-avatars");

// A valid PNG magic-byte header so the bytes pass looksLikeImage where it matters.
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pngBytes(tag: string): Buffer {
  return Buffer.concat([PNG_HEADER, Buffer.from(tag), randomBytes(16)]);
}
function sha256(b: Buffer | Uint8Array): string {
  return createHash("sha256").update(b).digest("hex");
}
function fileFromBytes(bytes: Buffer, name: string, type = "image/png"): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

let pass = 0;
let fail = 0;
const hashesToClean = new Set<string>();
const cardsToClean = new Set<string>();
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

/** The real CLI, as an operator runs it. */
function migrate(...args: string[]): { code: number | null; out: string } {
  return migrateWith({}, ...args);
}
function migrateWith(env: Record<string, string>, ...args: string[]): { code: number | null; out: string } {
  const r = spawnSync(
    process.execPath,
    ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", "./scripts/ts-register.mjs", "scripts/avatars-migrate.ts", ...args],
    { encoding: "utf8", env: { ...process.env, ...env } },
  );
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
/** The CLI's one-line JSON summary. */
function summary(out: string): Record<string, unknown> {
  const line = out.split("\n").reverse().find((l) => l.startsWith("{"));
  return line ? (JSON.parse(line) as Record<string, unknown>) : {};
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const store = await import("../src/lib/characters/character-store.ts");
  const characters = await import("../src/lib/characters/characters.ts");
  const personas = await import("../src/lib/personas/personas.ts");
  const { readValidatedImage, looksLikeImage } = await import("../src/lib/image-validation.ts");
  const backfill = await import("../src/lib/characters/avatar-backfill.ts");
  const { avatarKey, blobSize, deleteBlob, getBlob, putBlob } = await import("../src/lib/images/blobs.ts");
  const { applyImageAsAvatar } = await import("../src/lib/images/library.ts");
  const { avatarIsGenerated } = await import("../src/lib/community/published-characters.ts");
  const { emptyCharacterCard } = await import("../src/lib/characters/character-card.ts");
  const { newPublicId } = await import("../src/lib/short-id.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER_A, USER_B]);

  /** A bytea-only row, the way every pre-cutover avatar exists. */
  const insertRow = async (hash: string, bytes: Buffer) => {
    hashesToClean.add(hash);
    await pgPool.query(
      `INSERT INTO character_avatar (hash, bytes, created_at) VALUES ($1, $2, $3) ON CONFLICT (hash) DO NOTHING`,
      [hash, bytes, Date.now()],
    );
  };
  const rowCount = async (hash: string) =>
    Number((await pgPool.query<{ n: string }>(`SELECT count(*) AS n FROM character_avatar WHERE hash = $1`, [hash])).rows[0]?.n ?? 0);
  const cardFor = async (hash: string) => {
    const cardId = await store.putCard({ name: `AvMig ${RUN}`, description: hash.slice(0, 8) }, hash, Date.now(), null);
    cardsToClean.add(cardId);
    return cardId;
  };
  const served = async (cardId: string) => {
    const res = await characters.fetchAvatar(cardId);
    return res ? { bytes: Buffer.from(await res.arrayBuffer()), length: res.headers.get("content-length") } : null;
  };

  // ── a. state 1: a bytea-only row still serves ───────────────────────────────
  console.log("\n  a. dual-read (bytea-only row, no blob):");
  const b1 = pngBytes("legacy-1");
  const h1 = sha256(b1);
  const b2 = pngBytes("legacy-2");
  const h2 = sha256(b2);
  await insertRow(h1, b1);
  await insertRow(h2, b2);
  const card1 = await cardFor(h1);
  check("precondition: no blob for the legacy row", (await blobSize(avatarKey(h1))) === null);
  check("getAvatar serves the bytea row byte-identically", (await store.getAvatar(h1))?.equals(b1) === true);
  const a1 = await served(card1);
  check("fetchAvatar streams it with Content-Length", !!a1 && a1.bytes.equals(b1) && a1.length === String(b1.length), JSON.stringify(a1?.length));

  // ── b. --copy moves it; a re-run copies 0 ───────────────────────────────────
  console.log("\n  b. --copy (idempotent):");
  const dry = migrate("--copy", "--dry-run", "--hashes", `${h1},${h2}`);
  check("--copy --dry-run exits 0 and writes nothing", dry.code === 0 && (await blobSize(avatarKey(h1))) === null, dry.out);
  const c1 = migrate("--copy", "--hashes", `${h1},${h2}`);
  const s1 = summary(c1.out);
  check("--copy exits 0 and copies both rows", c1.code === 0 && s1.copied === 2 && s1.skipped === 0, c1.out);
  check("blobSize(avatarKey) equals the row length", (await blobSize(avatarKey(h1))) === b1.length);
  check("the blob holds the exact bytes", Buffer.from((await getBlob(avatarKey(h1))) ?? []).equals(b1));
  check("the bytea row is UNTOUCHED by --copy", (await rowCount(h1)) === 1);
  const c2 = migrate("--copy", "--hashes", `${h1},${h2}`);
  const s2 = summary(c2.out);
  check("a second --copy copies 0 (skips 2)", c2.code === 0 && s2.copied === 0 && s2.skipped === 2, c2.out);

  // ── c. a row whose bytes don't hash to its key is never copied ──────────────
  console.log("\n  c. mismatched row:");
  const bBad = pngBytes("tampered");
  const hBad = sha256(pngBytes("the-key-of-other-bytes"));
  await insertRow(hBad, bBad);
  const c3 = migrate("--copy", "--hashes", hBad);
  const s3 = summary(c3.out);
  check("--copy exits non-zero and reports the mismatch", c3.code === 1 && s3.mismatched === 1 && c3.out.includes(hBad), c3.out);
  check("…and wrote NOTHING under the wrong key", (await blobSize(avatarKey(hBad))) === null);
  const inProc = await backfill.copyAvatarsToBlobStore({ hashes: [hBad] });
  check("the shared function agrees (mismatched, not failed, not copied)", inProc.mismatched.includes(hBad) && inProc.copied === 0 && inProc.failed.length === 0);

  // ── d. --verify ─────────────────────────────────────────────────────────────
  console.log("\n  d. --verify:");
  const ledgerPath = path.join(os.tmpdir(), `avatar-ledger-${RUN}.csv`);
  const v1 = migrate("--verify", "--hashes", `${h1},${h2}`, "--out", ledgerPath);
  const ledger = await fs.readFile(ledgerPath, "utf8").catch(() => "");
  check("--verify exits 0 when every blob matches", v1.code === 0 && summary(v1.out).misses === 0, v1.out);
  check(
    "…and writes the ledger hash,length,ok",
    ledger.startsWith("hash,length,ok\n") && ledger.includes(`${h1},${b1.length},true`) && ledger.includes(`${h2},${b2.length},true`),
    ledger,
  );
  await deleteBlob(avatarKey(h2));
  const v2 = migrate("--verify", "--hashes", `${h1},${h2}`);
  check("--verify exits non-zero and lists the miss when one blob is removed", v2.code === 1 && v2.out.includes(h2) && summary(v2.out).misses === 1, v2.out);
  await fs.rm(ledgerPath, { force: true });

  // ── e. --prune ──────────────────────────────────────────────────────────────
  console.log("\n  e. --prune:");
  const off = migrateWith({ CHAR_ENV: "staging", CHAR_R2_ENDPOINT: "" }, "--prune", "--i-have-a-backup", "--hashes", h1);
  check(
    "🔒 refuses the local-disk fallback when CHAR_ENV is not dev (a wrapper missing CHAR_R2_*)",
    off.code === 1 && off.out.includes("refusing the local-disk fallback") && (await rowCount(h1)) === 1,
    off.out,
  );
  const p0 = migrate("--prune", "--hashes", `${h1},${h2},${hBad}`);
  check("--prune refuses without --i-have-a-backup", p0.code === 1 && p0.out.includes("--i-have-a-backup"), p0.out);
  check("…and deleted nothing", (await rowCount(h1)) === 1 && (await rowCount(h2)) === 1 && (await rowCount(hBad)) === 1);
  const pDry = migrate("--prune", "--i-have-a-backup", "--dry-run", "--hashes", h1);
  check("--prune --dry-run deletes nothing", pDry.code === 0 && (await rowCount(h1)) === 1, pDry.out);
  const p1 = migrate("--prune", "--i-have-a-backup", "--hashes", `${h1},${h2},${hBad}`);
  check("--prune exits non-zero while any row is unverified", p1.code === 1 && p1.out.includes("pruned 1, kept 2"), p1.out);
  check("the verified row is deleted", (await rowCount(h1)) === 0);
  check("the row whose blob is missing is KEPT", (await rowCount(h2)) === 1);
  check("the mismatched row (no blob) is KEPT", (await rowCount(hBad)) === 1);
  check("the pruned avatar still serves — from the blob", (await store.getAvatar(h1))?.equals(b1) === true);
  const a1b = await served(card1);
  check("…and through fetchAvatar, with Content-Length", !!a1b && a1b.bytes.equals(b1) && a1b.length === String(b1.length));
  check("the kept row still serves from the bytea fallback", (await store.getAvatar(h2))?.equals(b2) === true);

  // ── f. new avatars go ONLY to the blob store ────────────────────────────────
  console.log("\n  f. putAvatar → blob store only:");
  const bNew = pngBytes("new-upload");
  const hNew = await store.putAvatar(bNew);
  hashesToClean.add(hNew);
  check("putAvatar returns sha256 of exactly the bytes", hNew === sha256(bNew));
  check("…writes NO character_avatar row", (await rowCount(hNew)) === 0);
  check("…writes the blob at the bytes' length", (await blobSize(avatarKey(hNew))) === bNew.length);
  check("…and serves", (await store.getAvatar(hNew))?.equals(bNew) === true);
  check("re-put of identical bytes → same hash (content-addressed, idempotent)", (await store.putAvatar(bNew)) === hNew);
  check("unknown hash → null", (await store.getAvatar("0".repeat(64))) === null && (await store.getAvatarStream("0".repeat(64))) === null);
  check("a non-hash → null, never a path", (await store.getAvatar("../../etc/passwd")) === null);

  // ── g. the §10.3 crossover ──────────────────────────────────────────────────
  console.log("\n  g. §10.3 crossover (applyImageAsAvatar):");
  const made = await characters.createCharacterCard(USER_A, { ...emptyCharacterCard(), name: `Crossover ${RUN}` }, null);
  const gen = await sharp({ create: { width: 8, height: 12, channels: 3, background: "#a05030" } })
    .png()
    .composite([{ input: randomBytes(8 * 12 * 3), raw: { width: 8, height: 12, channels: 3 } }])
    .toBuffer();
  const hGen = sha256(gen);
  hashesToClean.add(hGen);
  await putBlob(hGen, gen); // the generation master, as delivery stores it
  const imgId = randomUUID();
  const imgRef = newPublicId();
  await pgPool.query(
    `INSERT INTO generated_image
       (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, user_prompt,
        negative, params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, $2, $3, $4, NULL, $5, 'realistic', 'a test portrait', 'a test portrait', NULL, '{}', false, 'allow', NULL, $6)`,
    [imgId, imgRef, USER_A, made.lineageId, hGen, Date.now()],
  );
  const applied = await applyImageAsAvatar(USER_A, imgRef, { kind: "character", characterLineageId: made.lineageId });
  const after = await characters.getCharacterById(USER_A, made.lineageId);
  check("applyImageAsAvatar succeeds", applied.ok, JSON.stringify(applied));
  check("the card's avatarHash IS the generation hash", after?.avatarHash === hGen, String(after?.avatarHash));
  check("the exact generation bytes sit under avatarKey(generation hash)", Buffer.from((await getBlob(avatarKey(hGen))) ?? []).equals(gen));
  check("…and no bytea row was written", (await rowCount(hGen)) === 0);
  check("avatarIsGenerated: true for the owner", await avatarIsGenerated(USER_A, hGen, null));
  check("avatarIsGenerated: false for another user", !(await avatarIsGenerated(USER_B, hGen, null)));
  await deleteBlob(hGen); // the gallery master goes (§1.3) — the avatar copy must not
  check("§1.3: deleting the generation's object leaves the avatar serving", (await store.getAvatar(hGen))?.equals(gen) === true);

  // ── persona round-trip + isolation (persona avatars stay bytea) ─────────────
  console.log("\n  persona (unchanged store):");
  const pA = await personas.createPersona(USER_A, { name: "Aria" });
  const personaBytes = pngBytes("rt-persona");
  await personas.saveAvatar(USER_A, pA.id, personaBytes);
  const personaBack = await personas.readAvatar(USER_A, pA.id);
  check("persona: saveAvatar → readAvatar round-trips bytes", !!personaBack && personaBack.equals(personaBytes));
  check("user B cannot READ user A's persona avatar (returns null)", (await personas.readAvatar(USER_B, pA.id)) === null);
  let overwriteBlocked = false;
  try {
    await personas.saveAvatar(USER_B, pA.id, pngBytes("evil"));
  } catch (err) {
    overwriteBlocked = err instanceof personas.PersonaError && err.status === 404;
  }
  check("user B cannot OVERWRITE user A's persona avatar (404)", overwriteBlocked);
  const stillA = await personas.readAvatar(USER_A, pA.id);
  check("user A's persona avatar is unchanged after B's attempt", !!stillA && stillA.equals(personaBytes));

  // ── upload validation (shared validator) ────────────────────────────────────
  console.log("\n  upload validation:");
  check("looksLikeImage: PNG accepted", looksLikeImage(PNG_HEADER));
  check("looksLikeImage: JPEG accepted", looksLikeImage(Buffer.from([0xff, 0xd8, 0xff, 0x00])));
  check(
    "looksLikeImage: WebP accepted",
    looksLikeImage(Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
  );
  check("looksLikeImage: plain text rejected", !looksLikeImage(Buffer.from("not an image at all")));
  const CAP = 5 * 1024 * 1024;
  const realPng = await sharp({ create: { width: 6, height: 4, channels: 3, background: "#4080c0" } }).png().toBuffer();
  const okImg = await readValidatedImage(fileFromBytes(realPng, "a.png"), CAP, USER_A, testUploadContext());
  check("readValidatedImage: real PNG → ok", okImg.ok === true);
  // The re-encode (backlog #5): a polyglot — valid PNG + an appended payload —
  // is accepted, but what comes out is OUR PNG of the same pixels, without the
  // payload; the stored bytes are never the uploaded ones.
  const payload = Buffer.from("<script>alert('polyglot')</script>");
  const polyglot = Buffer.concat([realPng, payload]);
  const cleaned = await readValidatedImage(fileFromBytes(polyglot, "a.png"), CAP, USER_A, testUploadContext());
  const cleanedMeta = cleaned.ok ? await sharp(cleaned.bytes).metadata() : null;
  check(
    "readValidatedImage: polyglot → re-encoded PNG of the same pixels, payload gone",
    cleaned.ok && !cleaned.bytes.includes(payload) && !cleaned.bytes.equals(polyglot) &&
      cleanedMeta?.format === "png" && cleanedMeta.width === 6 && cleanedMeta.height === 4,
  );
  const headerOnly = await readValidatedImage(fileFromBytes(pngBytes("fake"), "a.png"), CAP, USER_A, testUploadContext());
  check("readValidatedImage: PNG header on garbage → 415", headerOnly.ok === false && headerOnly.status === 415);
  const badType = await readValidatedImage(fileFromBytes(Buffer.from("hello, world"), "a.txt", "text/plain"), CAP, USER_A, testUploadContext());
  check("readValidatedImage: non-image → 415", badType.ok === false && badType.status === 415);
  const tooBig = await readValidatedImage(fileFromBytes(realPng, "a.png"), 8, USER_A, testUploadContext()); // 8-byte cap
  check("readValidatedImage: oversize → 413", tooBig.ok === false && tooBig.status === 413);

  // ── item #16 disk fallbacks (the oldest tier, still read) ───────────────────
  console.log("\n  disk → PG → blob (the whole chain):");
  const fbChar = pngBytes("fallback-char");
  const fbCharHash = sha256(fbChar);
  hashesToClean.add(fbCharHash);
  await fs.mkdir(CHAR_AVATAR_DIR, { recursive: true });
  await fs.writeFile(path.join(CHAR_AVATAR_DIR, `${fbCharHash}.png`), fbChar);
  check("character: disk-only blob still served (no row, no blob)", (await store.getAvatar(fbCharHash))?.equals(fbChar) === true);
  await backfill.backfillCharacterAvatars();
  await fs.rm(path.join(CHAR_AVATAR_DIR, `${fbCharHash}.png`), { force: true }); // prove PG, not disk
  check("character: after the #16 backfill, served from PG with the disk file gone", (await store.getAvatar(fbCharHash))?.equals(fbChar) === true);
  const chain = await backfill.copyAvatarsToBlobStore({ hashes: [fbCharHash] });
  check("…then copied to the blob store", chain.copied === 1 && (await blobSize(avatarKey(fbCharHash))) === fbChar.length);

  const personaUuid = async (ref: string) =>
    (await pgPool.query<{ id: string }>(`SELECT id FROM persona WHERE short_id = $1`, [ref])).rows[0]!.id;
  const pFB = await personas.createPersona(USER_A, { name: "Echo" }); // no avatar → avatar_blob NULL
  const pFBUuid = await personaUuid(pFB.id);
  const fbPersona = pngBytes("fallback-persona");
  await fs.mkdir(personaDir(USER_A), { recursive: true });
  await fs.writeFile(path.join(personaDir(USER_A), `${pFBUuid}.png`), fbPersona);
  const pFbFromDisk = await personas.readAvatar(USER_A, pFB.id);
  check("persona: disk-only blob still served (NULL column) — no 404 mid-deploy", !!pFbFromDisk && pFbFromDisk.equals(fbPersona));
  await backfill.backfillPersonaAvatars();
  await fs.rm(path.join(personaDir(USER_A), `${pFBUuid}.png`), { force: true });
  const pFbFromPg = await personas.readAvatar(USER_A, pFB.id);
  check("persona: after backfill, served from PG with the disk file gone", !!pFbFromPg && pFbFromPg.equals(fbPersona));
  // Backfill must NOT overwrite a blob a user uploaded post-cutover (DB is
  // authoritative): a STALE disk file must not revert a newer PG avatar.
  const pUp = await personas.createPersona(USER_A, { name: "Vera" });
  const pUpUuid = await personaUuid(pUp.id);
  const uploaded = pngBytes("uploaded-new");
  await personas.saveAvatar(USER_A, pUp.id, uploaded); // → PG (avatar_blob set)
  await fs.writeFile(path.join(personaDir(USER_A), `${pUpUuid}.png`), pngBytes("stale-disk"));
  await backfill.backfillPersonaAvatars();
  await fs.rm(path.join(personaDir(USER_A), `${pUpUuid}.png`), { force: true });
  const afterBackfill = await personas.readAvatar(USER_A, pUp.id);
  check(
    "persona backfill did NOT revert a post-cutover upload to the stale disk copy",
    !!afterBackfill && afterBackfill.equals(uploaded),
  );

  // ── cleanup — this suite's own rows and objects only ────────────────────────
  await wipeUsers(pgPool, [USER_A, USER_B]);
  if (cardsToClean.size) {
    await pgPool.query("DELETE FROM character_card WHERE card_id = ANY($1)", [[...cardsToClean]]);
  }
  if (hashesToClean.size) {
    await pgPool.query("DELETE FROM character_avatar WHERE hash = ANY($1)", [[...hashesToClean]]);
  }
  for (const h of hashesToClean) {
    await deleteBlob(avatarKey(h));
    await deleteBlob(h);
  }
  await fs.rm(personaDir(USER_A), { recursive: true, force: true }).catch(() => {});
  await pgPool.end();

  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(2);
});
