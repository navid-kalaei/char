// One-shot disk → Postgres backfill for PERSONA avatar blobs (fragility audit
// #16). SQL migrations can't read the filesystem, so the DDL (migration 0014) is
// paired with this TS backfill that walks the pre-cutover on-disk persona
// avatars and copies them into `persona.avatar_blob`. Idempotent: an update only
// fills a NULL blob. Re-running is a safe no-op.
//
// Run via `npm run avatars:backfill`; also kicked off best-effort at boot
// (backfillAvatarsIfNeeded). personas.readAvatar falls back to disk until the
// column is set, so a mid-deploy GET never 404s even before this runs.
//
// Character avatars are not here: they live in the blob store (avatars-to-r2,
// 2026-10; migration 0106 dropped `character_avatar`).
//
// Relative + explicit /index imports: this module is loaded by the strip-only
// script loader (scripts/ts-register.mjs), which honours neither "@/" nor a bare
// directory import.
import { promises as fs } from "fs";
import path from "path";
import { and, eq, isNull } from "drizzle-orm";
import { db, persona as personaTable } from "@/db/index";

const USERS_ROOT = path.join(process.cwd(), "data", "users");
// Matches user-paths.ts SAFE_USER_ID / personas SAFE_ID — ignore anything else.
const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

export interface BackfillResult {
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
  const p = await backfillPersonaAvatars();
  return { personaUpdated: p.updated, personaSkipped: p.skipped };
}

/**
 * Boot-time safety net. Cheap-guards on disk contents: if no user has an
 * on-disk persona avatar (fresh deploy, or the trees were removed post-cutover —
 * the documented cleanup) it's an instant no-op. Otherwise runs the idempotent
 * backfill. Best-effort — the read-fallback keeps serving, so this must never be
 * the reason boot fails.
 */
export async function backfillAvatarsIfNeeded(): Promise<BackfillResult | { skipped: true }> {
  for (const userId of await listDir(USERS_ROOT)) {
    if (!SAFE_SEGMENT.test(userId)) continue;
    const files = await listDir(path.join(USERS_ROOT, userId, "persona-avatars"));
    if (files.some((f) => f.endsWith(".png"))) return backfillAvatars();
  }
  return { skipped: true };
}
