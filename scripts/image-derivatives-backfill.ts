// Backfill the WebP derivatives of every pre-existing generated image (tile +
// view) and every REACHABLE character avatar (160 + 400) beside their untouched
// PNG masters — image-derivatives-webp-2026-10-18.md §3.5, §4.7 pitfall 5.
//
//   npm run images:derivatives:backfill                     # --dry-run (default)
//   npm run images:derivatives:backfill -- --write
//   npm run images:derivatives:backfill -- --only avatars --write
//
// What it NEVER does: hash anything, call putAvatar, putBlob under a bare hash,
// write Postgres, deleteBlob, or touch a persona table. Every object it writes
// is `<hash>.tile|.view|.avatar160|.avatar400` encoded from the master's bytes,
// so the identity key (sha256 of the master) is untouched by construction.
// Idempotent: a derivative that already exists is skipped (blobSize), so a
// second --write writes 0. A reachable hash whose master is gone is
// `missingMaster` — counted, never fixed, never a failure (a Session-1-era
// inconsistency this script must not paper over).
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { statfs } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { pgPool } from "../src/lib/auth/db.ts";
import {
  AVATAR_DERIVATIVE_CONTENT_TYPE,
  AVATAR_SIZES,
  avatarKey,
  blobSize,
  getBlob,
  putBlob,
  TILE_CONTENT_TYPE,
  tileKey,
  usingR2,
  VIEW_CONTENT_TYPE,
  viewKey,
} from "../src/lib/images/blobs.ts";
// sharp reaches this script only through the shared module (2-thread cap).
import { encodeAvatarDerivative, encodeTile, encodeView } from "../src/lib/images/derivatives.ts";

const KINDS = ["images", "avatars"] as const;
type Kind = (typeof KINDS)[number];

const PAGE = 500;
const CONCURRENCY = 2; // libvips is pinned to 2 threads; each worker holds ONE master
const PROGRESS_EVERY = 100;
const MIN_FREE_BYTES = 10 * 1024 ** 3; // +1.2 GB expected; refuse to start a bulk write on a tight disk

/** One missing derivative of a master: its key, encoder and content type. */
type Derived = { key: string; encode: (master: Uint8Array) => Promise<Uint8Array>; contentType: string };

function derivedOf(kind: Kind, hash: string): Derived[] {
  if (kind === "images") {
    return [
      { key: tileKey(hash), encode: encodeTile, contentType: TILE_CONTENT_TYPE },
      { key: viewKey(hash), encode: encodeView, contentType: VIEW_CONTENT_TYPE },
    ];
  }
  return AVATAR_SIZES.map((width) => ({
    key: avatarKey(hash, width),
    encode: (b: Uint8Array) => encodeAvatarDerivative(b, width),
    contentType: AVATAR_DERIVATIVE_CONTENT_TYPE,
  }));
}

/** The master's key: the bare hash for an image, `<hash>.avatar` for an avatar. */
const masterKey = (kind: Kind, hash: string) => (kind === "images" ? hash : avatarKey(hash));

const HashRows = z.array(z.object({ hash: z.string() }));

// Distinct non-refused image hashes, keyset-paged by hash.
const IMAGE_PAGE_SQL = `
  SELECT hash FROM generated_image
  WHERE screen_verdict <> 'refuse' AND hash > $1
  GROUP BY hash ORDER BY hash LIMIT $2`;

// Distinct avatar hashes of REACHABLE cards: a card is reachable when any row
// that renders or pins a character snapshot points at it. Every FK onto
// character_card in src/db/schema is here (a chat stays pinned to its snapshot,
// so "current card" alone misses avatars that render every day). The ~3 100
// orphan card rows with no pointer at all are suite residue and skipped silently.
const AVATAR_PAGE_SQL = `
  WITH reachable AS (
    SELECT current_card_id AS card_id FROM character_lineage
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
  WHERE c.avatar_hash IS NOT NULL AND c.avatar_hash > $1
  ORDER BY 1 LIMIT $2`;

async function* hashesOf(kind: Kind): AsyncGenerator<string> {
  const sqlText = kind === "images" ? IMAGE_PAGE_SQL : AVATAR_PAGE_SQL;
  let after = "";
  for (;;) {
    const res = await pgPool.query(sqlText, [after, PAGE]);
    const rows = HashRows.safeParse(res.rows);
    if (!rows.success) throw new Error(`unexpected row shape from ${kind} page: ${rows.error.message}`);
    if (rows.data.length === 0) return;
    for (const r of rows.data) yield r.hash;
    const last = rows.data.at(-1);
    if (!last) return;
    after = last.hash;
  }
}

type Summary = { written: number; skipped: number; missingMaster: number; failed: number; objects: number };

async function backfill(kind: Kind, write: boolean): Promise<Summary> {
  const s: Summary = { written: 0, skipped: 0, missingMaster: 0, failed: 0, objects: 0 };
  let seen = 0;
  const t0 = Date.now();

  const one = async (hash: string): Promise<void> => {
    const sizes = await Promise.all(derivedOf(kind, hash).map(async (d) => ({ d, size: await blobSize(d.key) })));
    const missing = sizes.filter((x) => x.size === null).map((x) => x.d);
    if (missing.length === 0) {
      s.skipped++;
      return;
    }
    // ONE master in memory per worker, read only when something is missing;
    // a dry run only stats it.
    const mk = masterKey(kind, hash);
    if (!write) {
      if ((await blobSize(mk)) === null) s.missingMaster++;
      else {
        s.objects += missing.length;
        s.written++;
      }
      return;
    }
    const master = await getBlob(mk);
    if (!master) {
      s.missingMaster++;
      return;
    }
    for (const d of missing) {
      await putBlob(d.key, await d.encode(master), d.contentType);
      s.objects++;
    }
    s.written++;
  };

  // A 2-wide pool over the keyset pages: each worker pulls the next hash as it
  // finishes, so at most CONCURRENCY masters are decoded at once.
  const it = hashesOf(kind);
  const worker = async () => {
    for (;;) {
      const next = await it.next();
      if (next.done) return;
      const hash = next.value;
      try {
        await one(hash);
      } catch (err) {
        s.failed++;
        console.error(`  ✗ ${kind} ${hash}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (++seen % PROGRESS_EVERY === 0) {
        console.log(`  ${kind}: ${seen} seen · ${JSON.stringify(s)} · ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return s;
}

function parseArgs(argv: string[]): { write: boolean; only: Kind | null } {
  const write = argv.includes("--write");
  if (write && argv.includes("--dry-run")) throw new Error("--write and --dry-run are exclusive");
  const i = argv.indexOf("--only");
  const only = i >= 0 ? argv[i + 1] : null;
  if (only !== null && !KINDS.includes(only as Kind)) throw new Error(`--only takes ${KINDS.join("|")}`);
  return { write, only: only as Kind | null };
}

async function main(): Promise<number> {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m images:derivatives:backfill — DATABASE_URL not set / .env not found");
    return 0;
  }
  const { write, only } = parseArgs(process.argv.slice(2));

  // The same guard Session 1's migrate script had: outside dev a missing
  // CHAR_R2_* would silently select the local-disk fallback and write
  // derivatives into the container, where nothing serves them durably.
  const charEnv = process.env.CHAR_ENV || "dev";
  // ponytail: mirrors blobs.ts LOCAL_DIR (not exported); only the df target.
  const blobDir = process.env.CHAR_BLOB_DIR?.trim() ? path.resolve(process.env.CHAR_BLOB_DIR.trim()) : path.join(process.cwd(), "data", "blobs");
  const target = usingR2() ? `R2 bucket ${process.env.CHAR_R2_BUCKET ?? "?"}` : `local dir ${blobDir} (dev fallback)`;
  console.log(`images:derivatives:backfill ${write ? "--write" : "--dry-run"}${only ? ` --only ${only}` : ""} · CHAR_ENV=${charEnv} · blobs → ${target}`);
  if (!usingR2()) {
    if (charEnv !== "dev") {
      console.error(`CHAR_ENV=${charEnv} but CHAR_R2_* is not set; refusing the local-disk fallback.`);
      return 1;
    }
    const fs = await statfs(blobDir);
    const free = fs.bavail * fs.bsize;
    if (free < MIN_FREE_BYTES) {
      console.error(`only ${(free / 1024 ** 3).toFixed(1)} GB free on ${blobDir}'s filesystem; need ${MIN_FREE_BYTES / 1024 ** 3} GB. Refusing to start.`);
      return 1;
    }
    console.log(`  ${(free / 1024 ** 3).toFixed(1)} GB free on ${blobDir}'s filesystem`);
  }

  let failed = 0;
  for (const kind of KINDS) {
    if (only && only !== kind) continue;
    const t0 = Date.now();
    const s = await backfill(kind, write);
    failed += s.failed;
    console.log(
      `${s.failed > 0 ? "\x1b[31m✗\x1b[0m" : "\x1b[32m✓\x1b[0m"} ${kind} ${write ? "written" : "would write"}: ` +
        `${JSON.stringify({ written: s.written, skipped: s.skipped, missingMaster: s.missingMaster, failed: s.failed })} ` +
        `(${s.objects} objects, ${((Date.now() - t0) / 1000).toFixed(0)}s)`,
    );
  }
  return failed > 0 ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error("[images:derivatives:backfill] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
