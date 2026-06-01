#!/usr/bin/env node
/**
 * One-shot migration: move the pre-auth, single-tenant data into the FIRST
 * admin's per-user namespaces, so the original user keeps everything after auth
 * is turned on.
 *
 *   loob global data/*            ->  data/users/<adminId>/*
 *   ST  data/default-user/*       ->  st/data/<stHandle(adminId)>/*   (merged)
 *
 * Safe by design:
 *   - DRY RUN by default. Pass --apply to actually move/copy.
 *   - Idempotent: writes data/.migrated and refuses to re-run (--force overrides).
 *   - NON-CLOBBER: never overwrites a file that already exists in the target
 *     (so a partially-set-up admin account isn't trampled).
 *
 * Usage:
 *   node scripts/migrate-to-multiuser.mjs                 # dry run, admin from DB
 *   node scripts/migrate-to-multiuser.mjs --apply         # do it
 *   node scripts/migrate-to-multiuser.mjs --admin-id ABC  # skip the DB lookup
 *
 * Env overrides (for testing): LOOB_DATA_DIR, ST_DATA_DIR, DATABASE_URL.
 *
 * NOTE: stHandle() below MUST stay in sync with src/lib/auth/st-provision.ts.
 */
import { promises as fs } from "fs";
import path from "path";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const FORCE = args.includes("--force");
const adminIdArg = ((i) => (i >= 0 ? args[i + 1] : null))(args.indexOf("--admin-id"));

const CWD = process.cwd();
const LOOB_DATA = process.env.LOOB_DATA_DIR ?? path.join(CWD, "data");
const ST_DATA = process.env.ST_DATA_DIR ?? path.join(CWD, "st", "data");
const MARKER = path.join(LOOB_DATA, ".migrated");

// Keep in sync with src/lib/auth/st-provision.ts.
function stHandle(userId) {
  return `loob-${userId.toLowerCase().replace(/[^a-z0-9]/g, "")}`.slice(0, 64);
}

function log(...m) {
  console.log(APPLY ? "[apply]" : "[dry-run]", ...m);
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function resolveAdminId() {
  if (adminIdArg) return adminIdArg;
  if (!process.env.DATABASE_URL) {
    throw new Error("No --admin-id given and DATABASE_URL is not set.");
  }
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { rows } = await pool.query(
      'SELECT id, email FROM "user" ORDER BY "createdAt" ASC LIMIT 1'
    );
    if (!rows.length) throw new Error('No users in the "user" table yet — register the first (admin) account first.');
    log(`first user (admin): ${rows[0].email} (${rows[0].id})`);
    return rows[0].id;
  } finally {
    await pool.end();
  }
}

/** Move a single legacy entry (file or dir) into destDir, non-clobber. */
async function moveInto(srcPath, destDir, name) {
  const src = path.join(srcPath, name);
  const dest = path.join(destDir, name);
  if (!(await exists(src))) return;
  if (await exists(dest)) {
    log(`SKIP ${name} (already exists in target)`);
    return;
  }
  log(`MOVE ${src}  ->  ${dest}`);
  if (APPLY) {
    await fs.mkdir(destDir, { recursive: true });
    await fs.rename(src, dest);
  }
}

/** Recursively copy srcDir into destDir, never overwriting existing files. */
async function mergeDir(srcDir, destDir) {
  if (!(await exists(srcDir))) return;
  log(`MERGE ${srcDir}  ->  ${destDir} (non-clobber)`);
  if (APPLY) {
    await fs.mkdir(destDir, { recursive: true });
    await fs.cp(srcDir, destDir, { recursive: true, force: false, errorOnExist: false });
  }
}

async function main() {
  if ((await exists(MARKER)) && !FORCE) {
    console.log(`Already migrated (${MARKER} exists). Use --force to re-run.`);
    return;
  }

  const adminId = await resolveAdminId();
  const userDir = path.join(LOOB_DATA, "users", adminId);
  const handle = stHandle(adminId);
  const stUserDir = path.join(ST_DATA, handle);
  log(`admin user dir : ${userDir}`);
  log(`admin ST handle: ${handle}`);

  // 1) loob global data -> per-user dir (non-clobber).
  const LEGACY = [
    "chats",
    "persona-avatars",
    "active-chats.json",
    "settings.json",
    "personas.json",
    "lorebooks.json",
    "archived-chats.json",
    "archived-characters.json",
    "deleted-chats.json",
  ];
  for (const name of LEGACY) await moveInto(LOOB_DATA, userDir, name);

  // 2) ST default-user content -> the admin's provisioned ST account (merge).
  await mergeDir(path.join(ST_DATA, "default-user"), stUserDir);

  if (APPLY) {
    await fs.mkdir(LOOB_DATA, { recursive: true });
    await fs.writeFile(MARKER, new Date().toISOString() + "\n", "utf-8");
    console.log(`\nDone. Wrote marker ${MARKER}.`);
  } else {
    console.log(`\nDry run complete. Re-run with --apply to perform the migration.`);
  }
}

main().catch((err) => {
  console.error("Migration failed:", err.message);
  process.exit(1);
});
