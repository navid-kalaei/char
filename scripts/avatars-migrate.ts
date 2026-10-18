// Move character avatars from the `character_avatar` bytea table into the blob
// store (image-storage-format-and-avatar-store-2026-10-18.md §5.1 states 2–3).
//
//   npm run avatars:migrate                        # = --copy
//   npm run avatars:migrate -- --copy [--dry-run]
//   npm run avatars:migrate -- --verify [--out <ledger.csv>]
//   npm run avatars:migrate -- --prune --i-have-a-backup [--dry-run]
//   … any mode: --hashes <h1,h2,…>  scope to exact rows
//
// --copy   idempotent; a mismatched row (bytes ≠ key) is reported, never written.
//          Exit 1 if anything mismatched or failed.
// --verify every row has a blob of the same byte length (HEAD/stat, no download).
//          Exit 1 on any miss. --out writes the ledger `hash,length,ok`.
// --prune  per row: re-check the blob, then DELETE that one row. A row whose
//          blob is missing or wrong-sized is KEPT and listed. Exit 1 if any
//          kept. Refuses without --i-have-a-backup (scripts/backup.sh first).
//          This is the ONLY code that deletes a character_avatar row, and it
//          lives here on purpose — never in src/. The legal hold does not apply:
//          the bytes are not erased (they persist in the blob store) and the
//          table is not user-keyed.
//
// The copy + verify logic is shared with the boot hook
// (src/lib/characters/avatar-backfill.ts); CLI parsing and prune stay here.
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { writeFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import {
  avatarRowPages,
  copyAvatarsToBlobStore,
  verifyAvatarsInBlobStore,
} from "../src/lib/characters/avatar-backfill.ts";
import { avatarKey, blobSize, usingR2 } from "../src/lib/images/blobs.ts";
import { db, characterAvatar } from "../src/db/index.ts";
import { pgPool } from "../src/lib/auth/db.ts";
import { assertNever } from "../src/lib/utils.ts";

const MODES = ["--copy", "--verify", "--prune"] as const;
type Mode = (typeof MODES)[number];

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function prune(hashes: readonly string[] | undefined, dryRun: boolean): Promise<number> {
  let pruned = 0;
  const kept: string[] = [];
  for await (const page of avatarRowPages(hashes)) {
    for (const { hash, length } of page) {
      // Re-verify THIS row right before deleting it — never trust an old ledger.
      const size = await blobSize(avatarKey(hash));
      if (size !== length) {
        kept.push(hash);
        console.log(`  ✗ kept ${hash}: blob ${size === null ? "missing" : `${size} bytes`} ≠ row ${length}`);
        continue;
      }
      if (!dryRun) await db.delete(characterAvatar).where(eq(characterAvatar.hash, hash));
      pruned++;
    }
  }
  console.log(`${dryRun ? "[dry-run] would prune" : "pruned"} ${pruned}, kept ${kept.length}`);
  return kept.length > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  if (!process.env.DATABASE_URL) {
    console.error("avatars:migrate — DATABASE_URL not set / .env not found");
    return 1;
  }
  const args = process.argv.slice(2);
  const modes = MODES.filter((m) => args.includes(m));
  if (modes.length > 1) {
    console.error(`avatars:migrate — pick ONE of ${MODES.join(" ")}`);
    return 1;
  }
  const mode: Mode = modes[0] ?? "--copy";
  const dryRun = args.includes("--dry-run");
  // The ops wrapper (deployment.md §Avatars) runs with NODE_ENV unset, so a
  // missing CHAR_R2_* would silently select blobs.ts's local-disk fallback:
  // the copy would land in the container, --verify would pass against it, and
  // --prune would delete the only durable copy. Refuse that outside dev.
  const charEnv = process.env.CHAR_ENV || "dev";
  const target = usingR2()
    ? `R2 bucket ${process.env.CHAR_R2_BUCKET ?? "?"}`
    : `local dir ${process.env.CHAR_BLOB_DIR?.trim() || "data/blobs"} (dev fallback)`;
  console.log(`avatars:migrate ${mode}${dryRun ? " --dry-run" : ""} · CHAR_ENV=${charEnv} · blobs → ${target}`);
  if (!usingR2() && charEnv !== "dev") {
    console.error(`avatars:migrate — CHAR_ENV=${charEnv} but CHAR_R2_* is not set; refusing the local-disk fallback.`);
    return 1;
  }
  const hashesArg = argValue(args, "--hashes");
  const hashes = hashesArg ? hashesArg.split(",").filter(Boolean) : undefined;

  switch (mode) {
    case "--copy": {
      const r = await copyAvatarsToBlobStore({ hashes, dryRun, log: (l) => console.log(l) });
      console.log(
        JSON.stringify({ dryRun, copied: r.copied, skipped: r.skipped, mismatched: r.mismatched.length, failed: r.failed.length }),
      );
      for (const h of r.mismatched) console.log(`  mismatched ${h}`);
      for (const h of r.failed) console.log(`  failed ${h}`);
      return r.mismatched.length + r.failed.length > 0 ? 1 : 0;
    }
    case "--verify": {
      const ledger = await verifyAvatarsInBlobStore(hashes);
      const misses = ledger.filter((r) => !r.ok);
      for (const m of misses) console.log(`  ✗ miss ${m.hash} (row ${m.length} bytes)`);
      const out = argValue(args, "--out");
      if (out) {
        const csv = ["hash,length,ok", ...ledger.map((r) => `${r.hash},${r.length},${r.ok}`)].join("\n") + "\n";
        await writeFile(out, csv);
        console.log(`  ledger → ${out}`);
      }
      console.log(JSON.stringify({ rows: ledger.length, ok: ledger.length - misses.length, misses: misses.length }));
      return misses.length > 0 ? 1 : 0;
    }
    case "--prune": {
      if (!args.includes("--i-have-a-backup")) {
        console.error(
          "avatars:migrate --prune refuses without --i-have-a-backup. Run scripts/backup.sh " +
            "(the pg_dump with the bytea rows is the undo), then `--verify`, then re-run with the flag.",
        );
        return 1;
      }
      return prune(hashes, dryRun);
    }
    default:
      return assertNever(mode);
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error("[avatars:migrate] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
