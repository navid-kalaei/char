import path from "path";

/**
 * Per-user BLOB root. All structured data now lives in Postgres; the only
 * per-user content left on disk is binary blobs that don't belong in the DB —
 * currently persona avatar images. Every such read/write resolves through here,
 * keyed by the server-derived `userId` (from the verified session — never
 * client input), so user A and user B operate in different directories and no
 * code path lets one name the other's id.
 *
 *   data/users/<userId>/
 *     persona-avatars/<id>.png
 */
const USERS_ROOT = path.join(process.cwd(), "data", "users");

// Better Auth ids are url-safe (cuid/nanoid: [A-Za-z0-9_-]). Reject anything
// else so a malformed id can never escape the users root via path traversal —
// belt-and-suspenders, since the id always comes from the session.
const SAFE_USER_ID = /^[A-Za-z0-9_-]+$/;

function userDataDir(userId: string): string {
  if (!userId || !SAFE_USER_ID.test(userId) || userId.length > 128) {
    throw new Error("Invalid userId");
  }
  return path.join(USERS_ROOT, userId);
}

/** Absolute path to a named blob inside a user's data dir. */
export function userDataPath(userId: string, ...segments: string[]): string {
  return path.join(userDataDir(userId), ...segments);
}
