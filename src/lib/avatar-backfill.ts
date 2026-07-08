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
import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db, characterAvatar, persona as personaTable } from "../db/index";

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
