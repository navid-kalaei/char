// Fragility audit #16 — avatar blobs moved OFF local disk INTO Postgres bytea.
// The bug: at 2+ replicas an upload lands on replica A's disk, and a GET load-
// balanced to replica B fs.readFile's a missing path → 404 / broken image. bytea
// makes the bytes cross-replica and folds them into pg_dump.
//
// Covers (failure paths are paramount):
//   1. upload → read round-trip (character + persona) through the store layer
//   2. the cross-REPLICA read (the exact bug) — a 2nd OS process reads what the
//      first wrote, purely through shared Postgres (no in-process state)
//   3. per-user isolation — user B cannot read/overwrite user A's persona avatar
//   4. the shared upload validator: oversized / bad-content-type rejection, and
//      the re-encode — a polyglot's appended payload and a header-only fake do
//      NOT reach storage (backlog #5)
//   5. disk → PG fallback during rollout — a disk-only blob still serves, then
//      backfills into PG and serves from PG after the disk file is gone
//
// Honest limitation (same as test:catalog:replica / test:concurrency): two OS
// processes SIMULATE two replicas — not a real load-balanced deployment.
//
//   npm run test:avatar:replica   (needs DATABASE_URL / .env.local + migrated DB)

import { fork } from "node:child_process";
import { promises as fs } from "fs";
import path from "path";
import { createHash, randomBytes } from "crypto";
import sharp from "sharp";
import { ensureDatabaseUrl, setTestModerationConfig, wipeUsers, testUploadContext } from "./test-support.ts";

ensureDatabaseUrl();
// readValidatedImage runs the CSAM upload screen, which reads the mandatory
// moderation posture; an in-process suite states its own (fake provider).
setTestModerationConfig();

const USER_A = "avatar-test-a";
const USER_B = "avatar-test-b";
const CHAR_AVATAR_DIR = path.join(process.cwd(), "data", "char-store", "avatars");
const personaDir = (u: string) => path.join(process.cwd(), "data", "users", u, "persona-avatars");

// A valid PNG magic-byte header so the bytes pass looksLikeImage where it matters.
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pngBytes(tag: string): Buffer {
  return Buffer.concat([PNG_HEADER, Buffer.from(tag), randomBytes(16)]);
}
function sha256(b: Buffer): string {
  return createHash("sha256").update(b).digest("hex");
}
function fileFromBytes(bytes: Buffer, name: string, type = "image/png"): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

let pass = 0;
let fail = 0;
const hashesToClean = new Set<string>();
function check(name: string, cond: boolean, detail = ""): void {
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
  const store = await import("../src/lib/characters/character-store.ts");
  const personas = await import("../src/lib/personas/personas.ts");
  const { readValidatedImage, looksLikeImage } = await import("../src/lib/image-validation.ts");
  const backfill = await import("../src/lib/characters/avatar-backfill.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER_A, USER_B]);

  // ── 1. Round-trip (same process) ────────────────────────────────────────────
  console.log("\n  round-trip:");
  const charBytes = pngBytes("rt-char");
  const charHash = await store.putAvatar(charBytes);
  hashesToClean.add(charHash);
  const charBack = await store.getAvatar(charHash);
  check("character: putAvatar → getAvatar round-trips bytes", !!charBack && charBack.equals(charBytes));
  check("character: hash is sha256 of the bytes", charHash === sha256(charBytes));

  const pA = await personas.createPersona(USER_A, { name: "Aria" });
  const personaBytes = pngBytes("rt-persona");
  await personas.saveAvatar(USER_A, pA.id, personaBytes);
  const personaBack = await personas.readAvatar(USER_A, pA.id);
  check("persona: saveAvatar → readAvatar round-trips bytes", !!personaBack && personaBack.equals(personaBytes));

  // ── 2. Cross-replica read (the #16 bug) ─────────────────────────────────────
  console.log("\n  cross-replica (2nd process, shared Postgres only):");
  const crChar = pngBytes("cross-char");
  const crCharHash = await store.putAvatar(crChar);
  hashesToClean.add(crCharHash);
  const pCR = await personas.createPersona(USER_A, { name: "Nova" });
  const crPersona = pngBytes("cross-persona");
  await personas.saveAvatar(USER_A, pCR.id, crPersona);

  const worker = fork("scripts/avatar-replica-worker.ts", [], {
    execArgv: process.execArgv, // inherit --import ./scripts/ts-register.mjs
    env: { ...process.env },
  });
  type Reply = { charHex?: string | null; personaHex?: string | null; error?: string; fatal?: string };
  let onReady: (() => void) | null = null;
  let onReply: ((r: Reply) => void) | null = null;
  const ready = new Promise<void>((r) => (onReady = r));
  worker.on("message", (m: Record<string, unknown>) => {
    if (m?.ready) onReady?.();
    else onReply?.(m);
  });
  const nextReply = () => new Promise<Reply>((resolve) => (onReply = resolve));
  await ready;

  worker.send({ cmd: "read", charHash: crCharHash, personaUserId: USER_A, personaRef: pCR.id });
  const r = await nextReply();
  worker.send({ cmd: "bye" });
  check(
    "character avatar written by process A is readable by process B (byte-identical)",
    r.charHex === crChar.toString("hex"),
    JSON.stringify(r),
  );
  check(
    "persona avatar written by process A is readable by process B (byte-identical)",
    r.personaHex === crPersona.toString("hex"),
    JSON.stringify(r),
  );

  // ── 3. Per-user isolation ───────────────────────────────────────────────────
  console.log("\n  isolation:");
  check("user B cannot READ user A's persona avatar (returns null)", (await personas.readAvatar(USER_B, pCR.id)) === null);
  let overwriteBlocked = false;
  try {
    await personas.saveAvatar(USER_B, pCR.id, pngBytes("evil"));
  } catch (err) {
    overwriteBlocked = err instanceof personas.PersonaError && err.status === 404;
  }
  check("user B cannot OVERWRITE user A's persona avatar (404)", overwriteBlocked);
  const stillA = await personas.readAvatar(USER_A, pCR.id);
  check("user A's persona avatar is unchanged after B's attempt", !!stillA && stillA.equals(crPersona));
  // Character avatars are content-addressed + shared by design: a re-put of the
  // SAME bytes is an idempotent no-op (same hash), so it can't corrupt anyone.
  check("character re-put of identical bytes → same hash (idempotent, no corruption)", (await store.putAvatar(crChar)) === crCharHash);

  // ── 4. Oversized / bad-content-type rejection (shared validator) ────────────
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
  // A magic-byte header on garbage used to pass; it is not a decodable image.
  const headerOnly = await readValidatedImage(fileFromBytes(pngBytes("fake"), "a.png"), CAP, USER_A, testUploadContext());
  check("readValidatedImage: PNG header on garbage → 415", headerOnly.ok === false && headerOnly.status === 415);
  const badType = await readValidatedImage(fileFromBytes(Buffer.from("hello, world"), "a.txt", "text/plain"), CAP, USER_A, testUploadContext());
  check("readValidatedImage: non-image → 415", badType.ok === false && badType.status === 415);
  const tooBig = await readValidatedImage(fileFromBytes(realPng, "a.png"), 8, USER_A, testUploadContext()); // 8-byte cap
  check("readValidatedImage: oversize → 413", tooBig.ok === false && tooBig.status === 413);

  // ── 5. Disk → PG fallback during rollout ────────────────────────────────────
  console.log("\n  disk → PG fallback (rollout):");
  // Character: a blob on DISK only (no PG row) — a mid-deploy GET must still serve.
  const fbChar = pngBytes("fallback-char");
  const fbCharHash = sha256(fbChar);
  hashesToClean.add(fbCharHash);
  await fs.mkdir(CHAR_AVATAR_DIR, { recursive: true });
  await fs.writeFile(path.join(CHAR_AVATAR_DIR, `${fbCharHash}.png`), fbChar);
  await pgPool.query("DELETE FROM character_avatar WHERE hash = $1", [fbCharHash]); // ensure disk-only
  const fbFromDisk = await store.getAvatar(fbCharHash);
  check("character: disk-only blob still served (no PG row) — no 404 mid-deploy", !!fbFromDisk && fbFromDisk.equals(fbChar));
  await backfill.backfillCharacterAvatars();
  await fs.rm(path.join(CHAR_AVATAR_DIR, `${fbCharHash}.png`), { force: true }); // prove PG, not disk
  const fbFromPg = await store.getAvatar(fbCharHash);
  check("character: after backfill, served from PG with the disk file gone", !!fbFromPg && fbFromPg.equals(fbChar));

  // Persona: a NULL-blob row + a disk-only file. The pre-cutover disk filename
  // is the uuid PK, while `Persona.id` is the short ref since §10 A2 — writing
  // `<ref>.png` would simply create a file nothing ever looks for, so the
  // fallback assertions below would pass while proving nothing.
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

  // ── cleanup ─────────────────────────────────────────────────────────────────
  await wipeUsers(pgPool, [USER_A, USER_B]);
  if (hashesToClean.size) {
    await pgPool.query("DELETE FROM character_avatar WHERE hash = ANY($1)", [[...hashesToClean]]);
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
