// One-shot disk → Postgres backfill for avatar blobs (fragility audit #16).
// SQL migrations can't read the filesystem, so the DDL (migration 0014) is paired
// with this TS backfill that walks the pre-cutover on-disk avatars and copies them
// into bytea. Idempotent: character inserts are ON CONFLICT DO NOTHING (content-
// addressed), persona updates only fill a NULL blob. Re-running is a safe no-op.
//
// Run via `npm run avatars:backfill`; also kicked off best-effort at boot
// (backfillAvatarsIfNeeded). Reads fall back to disk until a row exists
// (character-store.getAvatar / personas.readAvatar), so a mid-deploy GET never
// 404s even before this runs.
//
// Relative + explicit /index imports: this module is loaded by the strip-only
// script loader (scripts/ts-register.mjs), which honours neither "@/" nor a bare
// directory import.
//
// Second half (image-storage-format-and-avatar-store-2026-10-18.md §5.1 state
// 2): copyAvatarsToBlobStore / verifyAvatarsInBlobStore move character_avatar
// rows into the blob store under avatarKey(hash). Shared by
// `npm run avatars:migrate` and the boot hook — ONE implementation. Nothing in
// this module deletes a row; the prune lives only in scripts/avatars-migrate.ts.
import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { db, characterAvatar, persona as personaTable } from "@/db/index";
import { AVATAR_CONTENT_TYPE, avatarKey, blobSize, putBlob } from "@/lib/images/blobs";
import { reportError } from "@/lib/report-error";

const CHAR_AVATAR_DIR = path.join(process.cwd(), "data", "char-store", "avatars");
const USERS_ROOT = path.join(process.cwd(), "data", "users");
const HEX64 = /^[a-f0-9]{64}$/;
// Matches user-paths.ts SAFE_USER_ID / personas SAFE_ID — ignore anything else.
const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

export interface BackfillResult {
  characterInserted: number;
  characterSkipped: number;
  personaUpdated: number;
  personaSkipped: number;
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch {
    return []; // dir absent (fresh deploy / already cleaned) → nothing to do
  }
}

/** Copy content-addressed character avatars from disk into character_avatar. */
export async function backfillCharacterAvatars(): Promise<{ inserted: number; skipped: number }> {
  const files = (await listDir(CHAR_AVATAR_DIR)).filter((f) => f.endsWith(".png"));
  let inserted = 0;
  let skipped = 0;
  for (const f of files) {
    const hash = f.slice(0, -4);
    if (!HEX64.test(hash)) {
      skipped++;
      continue;
    }
    const bytes = await fs.readFile(path.join(CHAR_AVATAR_DIR, f));
    // Content-addressed invariant: the filename IS the sha256 of the bytes. A
    // mismatch means a corrupt/renamed file — skip it rather than store bad bytes.
    if (createHash("sha256").update(bytes).digest("hex") !== hash) {
      skipped++;
      continue;
    }
    const written = await db
      .insert(characterAvatar)
      .values({ hash, bytes, createdAt: Date.now() })
      .onConflictDoNothing({ target: characterAvatar.hash })
      .returning({ hash: characterAvatar.hash });
    if (written.length > 0) inserted++;
    else skipped++; // already in PG
  }
  return { inserted, skipped };
}

/**
 * Copy per-user persona avatars from disk into persona.avatar_blob. Only fills a
 * NULL blob (WHERE avatar_blob IS NULL): the DB is authoritative post-cutover, so
 * a user who uploaded a NEW avatar after the deploy must not be reverted to the
 * stale disk copy. There is intentionally NO destructive overwrite/force.
 */
export async function backfillPersonaAvatars(): Promise<{ updated: number; skipped: number }> {
  let updated = 0;
  let skipped = 0;
  for (const userId of await listDir(USERS_ROOT)) {
    if (!SAFE_SEGMENT.test(userId)) continue;
    const dir = path.join(USERS_ROOT, userId, "persona-avatars");
    const files = (await listDir(dir)).filter((f) => f.endsWith(".png"));
    for (const f of files) {
      const id = f.slice(0, -4);
      if (!SAFE_SEGMENT.test(id)) {
        skipped++;
        continue;
      }
      const bytes = await fs.readFile(path.join(dir, f));
      const written = await db
        .update(personaTable)
        .set({ avatarBlob: bytes })
        .where(
          and(
            eq(personaTable.id, id),
            eq(personaTable.userId, userId),
            isNull(personaTable.avatarBlob),
          ),
        )
        .returning({ id: personaTable.id });
      if (written.length > 0) updated++;
      else skipped++; // no matching row, or already backfilled
    }
  }
  return { updated, skipped };
}

export async function backfillAvatars(): Promise<BackfillResult> {
  const [c, p] = await Promise.all([backfillCharacterAvatars(), backfillPersonaAvatars()]);
  return {
    characterInserted: c.inserted,
    characterSkipped: c.skipped,
    personaUpdated: p.updated,
    personaSkipped: p.skipped,
  };
}

/**
 * Boot-time safety net. Cheap-guards on disk contents: if neither on-disk avatar
 * tree has any files (fresh deploy, or the trees were removed post-cutover — the
 * documented cleanup) it's an instant no-op. Otherwise runs the idempotent
 * backfill. Best-effort — the read-fallback keeps serving, so this must never be
 * the reason boot fails.
 */
export async function backfillAvatarsIfNeeded(): Promise<BackfillResult | { skipped: true }> {
  const charFiles = (await listDir(CHAR_AVATAR_DIR)).some((f) => f.endsWith(".png"));
  let personaFiles = false;
  if (!charFiles) {
    for (const userId of await listDir(USERS_ROOT)) {
      if (!SAFE_SEGMENT.test(userId)) continue;
      const files = await listDir(path.join(USERS_ROOT, userId, "persona-avatars"));
      if (files.some((f) => f.endsWith(".png"))) {
        personaFiles = true;
        break;
      }
    }
  }
  if (!charFiles && !personaFiles) return { skipped: true };
  return backfillAvatars();
}

// ── character_avatar → blob store (§5.1 state 2) ─────────────────────────────

const PAGE = 200;
const COPY_CONCURRENCY = 3; // §6.3: a copy, not an encode — bounded by I/O, ~3 rows' bytes resident
const PROGRESS_EVERY = 100;

export interface AvatarRow {
  hash: string;
  length: number;
}

/** Keyset pages of `character_avatar` as (hash, byte length) — never the bytes
 *  (`length(bytea)` reads the TOAST pointer's size, no detoast). `hashes`
 *  scopes the scan to exact rows (the suite's own; an operator re-run). */
export async function* avatarRowPages(hashes?: readonly string[]): AsyncGenerator<AvatarRow[]> {
  let after = "";
  for (;;) {
    const page = await db
      .select({ hash: characterAvatar.hash, length: sql<number>`length(${characterAvatar.bytes})` })
      .from(characterAvatar)
      .where(and(gt(characterAvatar.hash, after), hashes ? inArray(characterAvatar.hash, [...hashes]) : undefined))
      .orderBy(asc(characterAvatar.hash))
      .limit(PAGE);
    const last = page.at(-1);
    if (!last) return;
    yield page.map((r) => ({ hash: r.hash, length: Number(r.length) }));
    after = last.hash;
  }
}

/** Run `fn` over `items` with at most `n` in flight. */
async function pool<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) {
      const item = items[i];
      if (item !== undefined) await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

export interface CopyResult {
  copied: number;
  skipped: number;
  /** Rows whose bytes do not hash to their key — reported, NEVER written. */
  mismatched: string[];
  /** Rows whose write failed or did not read back at the right size. */
  failed: string[];
}

export interface CopyOptions {
  hashes?: readonly string[];
  /** Report what would be copied; write nothing. */
  dryRun?: boolean;
  log?: (line: string) => void;
}

/**
 * Copy every `character_avatar` row into the blob store under avatarKey(hash).
 * Idempotent: a row whose blob already has the row's length is skipped, so a
 * re-run copies 0. ONE row's bytes in memory per worker. A row whose bytes do
 * not hash to its key is never copied — a wrong key would break the provenance
 * gate (Contract §3). Two concurrent runs are harmless: same bytes, same key,
 * and the local store writes atomically.
 */
export async function copyAvatarsToBlobStore(opts: CopyOptions = {}): Promise<CopyResult> {
  const out: CopyResult = { copied: 0, skipped: 0, mismatched: [], failed: [] };
  let seen = 0;
  for await (const page of avatarRowPages(opts.hashes)) {
    await pool(page, COPY_CONCURRENCY, async ({ hash, length }) => {
      try {
        if ((await blobSize(avatarKey(hash))) === length) {
          out.skipped++;
          return;
        }
        const rows = await db
          .select({ bytes: characterAvatar.bytes })
          .from(characterAvatar)
          .where(eq(characterAvatar.hash, hash))
          .limit(1);
        const bytes = rows[0]?.bytes;
        if (!bytes) return; // pruned/removed since the page was read — nothing to copy
        if (createHash("sha256").update(bytes).digest("hex") !== hash) {
          out.mismatched.push(hash);
          reportError("avatars.copy", new Error("character_avatar bytes do not hash to their key"), { hash });
          opts.log?.(`  ✗ mismatch: ${hash} (bytes hash elsewhere — not copied)`);
          return;
        }
        if (opts.dryRun) {
          out.copied++;
          opts.log?.(`  would copy ${hash} (${length} bytes)`);
          return;
        }
        await putBlob(avatarKey(hash), bytes, AVATAR_CONTENT_TYPE);
        if ((await blobSize(avatarKey(hash))) !== length) throw new Error("blob size after write ≠ row length");
        out.copied++;
      } catch (err) {
        out.failed.push(hash);
        reportError("avatars.copy", err, { hash });
        opts.log?.(`  ✗ failed: ${hash} — ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        if (++seen % PROGRESS_EVERY === 0) {
          opts.log?.(`  … ${seen} rows (copied ${out.copied}, skipped ${out.skipped})`);
        }
      }
    });
  }
  return out;
}

export interface VerifyRow extends AvatarRow {
  ok: boolean;
}

/** Every row's blob exists with the row's byte length (HEAD/stat — no
 *  download). Returns the full ledger; `ok: false` rows are the misses. */
export async function verifyAvatarsInBlobStore(hashes?: readonly string[]): Promise<VerifyRow[]> {
  const ledger: VerifyRow[] = [];
  for await (const page of avatarRowPages(hashes)) {
    const sizes = new Map<string, number | null>();
    await pool(page, COPY_CONCURRENCY * 4, async ({ hash }) => {
      sizes.set(hash, await blobSize(avatarKey(hash)));
    });
    for (const r of page) ledger.push({ ...r, ok: sizes.get(r.hash) === r.length });
  }
  return ledger;
}

/** Boot hook: copy only when the table still has rows (instant after Prompt
 *  4's prune). Best-effort — the read fallback keeps serving meanwhile. */
export async function copyAvatarsToBlobStoreIfNeeded(): Promise<CopyResult | { skipped: true }> {
  const { rows } = await db.execute<{ has_rows: boolean }>(
    sql`select exists(select 1 from character_avatar) as has_rows`,
  );
  if (!rows[0]?.has_rows) return { skipped: true };
  return copyAvatarsToBlobStore();
}
