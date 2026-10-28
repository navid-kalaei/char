// Convert every PNG master in the LOCAL blob dir to the store's WebP master
// format IN PLACE — same key, new bytes — then verify nothing a live row points
// at is missing. The one-off half of the 2026-10-27 format change (plan:
// ~/.claude/plans/soft-jumping-cosmos.md; design: blobs.ts MASTER_CONTENT_TYPE).
//
//   npm run images:masters:webp                      # --dry-run (default): counts + bytes
//   npm run images:masters:webp -- --write           # convert, 2 at a time
//   npm run images:masters:webp -- --write --only avatars
//   npm run images:masters:webp -- --verify          # every master is WebP; every live row has its object
//
// Why in place: a card's id DERIVES from its avatar hash
// (character-store.ts `cardIdFor`), so a re-key would rewrite every card
// identity. The key stays sha256(original PNG); the bytes under it become WebP.
// Nothing reads a key back out of stored bytes (og.ts, library.ts were the two
// that did and were changed in the same slice).
//
// Why each PNG is deleted the moment ITS WebP is verified, not after a global
// pass: the owner's rule is "delete once sure" and the disk cannot hold 40 GB
// of PNG beside 3 GB of WebP. Per object: encode → decode the output and check
// its dimensions equal the source's → write to a temp file in the same dir →
// fsync → atomic rename over the key. A failed encode or a mismatch leaves the
// PNG untouched and is counted (`encodeFailed`). Undecodable objects (test
// fixtures that start with `fake`/`AVAT`/…) are listed and never touched.
// Idempotent: an object that already sniffs WebP is `skipped`, so a second
// --write converts 0.
//
// What it NEVER does: hash anything, write Postgres, touch derivatives
// (`.tile`/`.view`/`.avatar<width>` were cut from the lossless PNG — a better
// source — and stay), touch a persona table, or talk to R2.
// ponytail: local dir only (staging's 12 objects are wiped by the move plan;
// prod has no image store yet). Add an R2 walker if a bucket ever holds PNG masters.
//
// load-env MUST be the first import (DATABASE_URL for --verify's pg Pool).
import "../src/db/load-env.ts";
import { randomUUID } from "node:crypto";
import { open, readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import sharp from "../src/lib/images/sharp.ts";
import { usingR2 } from "../src/lib/images/blobs.ts";
import { encodeMaster } from "../src/lib/images/derivatives.ts";
import { imageMimeOf, type ImageMime } from "../src/lib/images/mime.ts";

/** A master key: the bare hash (generated image) or `<hash>.avatar`. */
export const MASTER_KEY_RE = /^[0-9a-f]{64}(\.avatar)?$/;
const KINDS = ["images", "avatars"] as const;
export type Kind = (typeof KINDS)[number];
const CONCURRENCY = 2; // libvips is pinned to 2 threads (sharp.ts); one master per worker
const PROGRESS_EVERY = 200;
const SNIFF_BYTES = 12;

export type Summary = {
  /** PNG masters converted (dry run: that would be). */
  converted: number;
  /** Already WebP. */
  skipped: number;
  /** Neither PNG nor WebP — listed, untouched. */
  undecodable: string[];
  /** Encode threw, or the output did not decode to the source's dimensions — PNG kept. */
  encodeFailed: string[];
  bytesBefore: number;
  bytesAfter: number;
};

/** The first 12 bytes, so a 3 MB PNG is not read just to learn it is already WebP. */
async function sniff(p: string): Promise<ImageMime | null> {
  const fh = await open(p, "r");
  try {
    const buf = new Uint8Array(SNIFF_BYTES);
    const { bytesRead } = await fh.read(buf, 0, SNIFF_BYTES, 0);
    return imageMimeOf(buf.subarray(0, bytesRead));
  } finally {
    await fh.close();
  }
}

const kindOf = (key: string): Kind => (key.endsWith(".avatar") ? "avatars" : "images");

/** One object: PNG → verified WebP → atomic replace. Returns what happened. */
async function convertOne(p: string, write: boolean): Promise<"converted" | "skipped" | "undecodable" | "encodeFailed"> {
  const mime = await sniff(p);
  if (mime === "image/webp") return "skipped";
  if (mime !== "image/png") return "undecodable";
  if (!write) return "converted";

  const png = await readFile(p);
  const src = await sharp(png).metadata();
  const webp = await encodeMaster(png);
  const out = await sharp(webp).metadata();
  if (imageMimeOf(webp) !== "image/webp" || out.width !== src.width || out.height !== src.height) return "encodeFailed";

  const tmp = `${p}.${randomUUID()}.tmp`;
  try {
    const fh = await open(tmp, "w");
    try {
      await fh.writeFile(webp);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, p);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
  return "converted";
}

export async function convertDir(
  dir: string,
  opts: { write: boolean; only: Kind | null },
  log: (line: string) => void = console.log,
): Promise<Summary> {
  const s: Summary = { converted: 0, skipped: 0, undecodable: [], encodeFailed: [], bytesBefore: 0, bytesAfter: 0 };
  const keys = (await readdir(dir)).filter((k) => MASTER_KEY_RE.test(k) && (!opts.only || kindOf(k) === opts.only)).sort();
  let next = 0;
  let seen = 0;
  const t0 = Date.now();

  const worker = async () => {
    for (;;) {
      const key = keys[next++];
      if (key === undefined) return;
      const p = path.join(dir, key);
      try {
        const before = (await stat(p)).size;
        const outcome = await convertOne(p, opts.write);
        if (outcome === "converted") {
          s.converted++;
          s.bytesBefore += before;
          s.bytesAfter += opts.write ? (await stat(p)).size : before;
        } else if (outcome === "skipped") s.skipped++;
        else if (outcome === "undecodable") s.undecodable.push(key);
        else s.encodeFailed.push(key);
      } catch (err) {
        s.encodeFailed.push(key);
        log(`  ✗ ${key}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (++seen % PROGRESS_EVERY === 0) {
        log(
          `  ${seen}/${keys.length} · converted ${s.converted} skipped ${s.skipped} undecodable ${s.undecodable.length} failed ${s.encodeFailed.length}` +
            ` · ${(s.bytesBefore / 1e9).toFixed(2)} GB → ${(s.bytesAfter / 1e9).toFixed(2)} GB · ${((Date.now() - t0) / 1000).toFixed(0)}s`,
        );
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return s;
}

/** Every master object in `dir` sniffs WebP (the ones that don't are listed). */
export async function verifyDir(dir: string): Promise<{ masters: number; notWebp: string[] }> {
  const keys = (await readdir(dir)).filter((k) => MASTER_KEY_RE.test(k));
  const notWebp: string[] = [];
  for (const key of keys) if ((await sniff(path.join(dir, key))) !== "image/webp") notWebp.push(key);
  return { masters: keys.length, notWebp };
}

const HashRows = z.array(z.object({ hash: z.string() }));

// The same reachability the derivatives backfill uses: every FK onto
// character_card. A card any row renders or pins must keep its avatar object.
const LIVE_AVATAR_SQL = `
  WITH reachable AS (
    SELECT current_card_id AS card_id FROM character_lineage WHERE deleted_at IS NULL
    UNION SELECT card_id FROM character_lineage_history
    UNION SELECT card_id FROM published_character
    UNION SELECT card_id FROM published_character_version
    UNION SELECT card_id FROM character_pointer
    UNION SELECT card_id FROM character_card_label
    UNION SELECT character_id FROM chat
    UNION SELECT character_card_id FROM published_chat
  )
  SELECT DISTINCT c.avatar_hash AS hash FROM character_card c
  JOIN reachable r ON r.card_id = c.card_id
  WHERE c.avatar_hash IS NOT NULL`;
const LIVE_IMAGE_SQL = `SELECT DISTINCT hash FROM generated_image WHERE screen_verdict <> 'refuse'`;

/** Every hash a live row points at has its master object on disk. */
async function verifyDb(dir: string): Promise<{ avatars: number; images: number; missing: string[] }> {
  const { pgPool } = await import("../src/lib/auth/db.ts");
  try {
    const missing: string[] = [];
    const exists = async (key: string) => stat(path.join(dir, key)).then(() => true, () => false);
    const avatars = HashRows.parse((await pgPool.query(LIVE_AVATAR_SQL)).rows);
    for (const r of avatars) if (!(await exists(`${r.hash}.avatar`))) missing.push(`${r.hash}.avatar`);
    const images = HashRows.parse((await pgPool.query(LIVE_IMAGE_SQL)).rows);
    for (const r of images) if (!(await exists(r.hash))) missing.push(r.hash);
    return { avatars: avatars.length, images: images.length, missing };
  } finally {
    await pgPool.end();
  }
}

type Mode = "dry-run" | "write" | "verify";

function parseArgs(argv: string[]): { mode: Mode; only: Kind | null } {
  const flags = ["--write", "--verify", "--dry-run"].filter((f) => argv.includes(f));
  if (flags.length > 1) throw new Error(`${flags.join(" and ")} are exclusive`);
  const mode: Mode = argv.includes("--write") ? "write" : argv.includes("--verify") ? "verify" : "dry-run";
  const i = argv.indexOf("--only");
  const only = i >= 0 ? argv[i + 1] : null;
  if (only !== null && !KINDS.includes(only as Kind)) throw new Error(`--only takes ${KINDS.join("|")}`);
  return { mode, only: only as Kind | null };
}

async function main(): Promise<number> {
  const { mode, only } = parseArgs(process.argv.slice(2));
  if (usingR2()) {
    console.error("CHAR_R2_* is set: this script walks the LOCAL blob dir only; refusing.");
    return 1;
  }
  // ponytail: mirrors blobs.ts LOCAL_DIR (not exported).
  const dir = process.env.CHAR_BLOB_DIR?.trim() ? path.resolve(process.env.CHAR_BLOB_DIR.trim()) : path.join(process.cwd(), "data", "blobs");
  console.log(`images:masters:webp --${mode}${only ? ` --only ${only}` : ""} · ${dir}`);

  if (mode === "verify") {
    const d = await verifyDir(dir);
    const db = await verifyDb(dir);
    const list = (xs: string[]) => (xs.length ? `\n    ${xs.slice(0, 20).join("\n    ")}${xs.length > 20 ? `\n    … +${xs.length - 20}` : ""}` : "");
    console.log(`  masters on disk: ${d.masters} · not WebP: ${d.notWebp.length}${list(d.notWebp)}`);
    console.log(`  live avatar hashes: ${db.avatars} · live image hashes: ${db.images} · MISSING objects: ${db.missing.length}${list(db.missing)}`);
    const ok = d.notWebp.length === 0 && db.missing.length === 0;
    console.log(ok ? "\x1b[32m✓ verified\x1b[0m" : "\x1b[31m✗ not clean\x1b[0m");
    return ok ? 0 : 1;
  }

  const t0 = Date.now();
  const s = await convertDir(dir, { write: mode === "write", only });
  const verb = mode === "write" ? "converted" : "would convert";
  console.log(
    `${s.encodeFailed.length ? "\x1b[31m✗\x1b[0m" : "\x1b[32m✓\x1b[0m"} ${verb} ${s.converted} · skipped (already WebP) ${s.skipped}` +
      ` · undecodable ${s.undecodable.length} · failed ${s.encodeFailed.length}` +
      ` · ${(s.bytesBefore / 1e9).toFixed(2)} GB → ${mode === "write" ? `${(s.bytesAfter / 1e9).toFixed(2)} GB` : "?"} · ${((Date.now() - t0) / 1000).toFixed(0)}s`,
  );
  if (s.undecodable.length) console.log(`  undecodable (untouched):\n    ${s.undecodable.join("\n    ")}`);
  if (s.encodeFailed.length) console.log(`  encode failed (PNG kept):\n    ${s.encodeFailed.join("\n    ")}`);
  return s.encodeFailed.length ? 1 : 0;
}

// Importable by its own test; runs only as the entry script.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error("[images:masters:webp] failed:", err);
      process.exitCode = 1;
    });
}
