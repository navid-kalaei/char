import path from "path";

/**
 * Per-user data root. EVERY filesystem read/write of user content resolves
 * through here, keyed by the server-derived `userId` (from the verified
 * session — never client input). That is what makes loob's flat-JSON storage
 * tenant-isolated: user A and user B simply operate in different directories,
 * and there is no code path where one can name the other's id.
 *
 *   data/users/<userId>/
 *     chats/<chatId>.json
 *     active-chats.json
 *     settings.json
 *     personas.json
 *     persona-avatars/<id>.<ext>
 *     lorebooks.json
 *     archived-chats.json
 *     archived-characters.json
 *     deleted-chats.json
 */
const USERS_ROOT = path.join(process.cwd(), "data", "users");

// Better Auth ids are url-safe (cuid/nanoid: [A-Za-z0-9_-]). Reject anything
// else so a malformed id can never escape the users root via path traversal —
// belt-and-suspenders, since the id always comes from the session.
const SAFE_USER_ID = /^[A-Za-z0-9_-]+$/;

export function userDataDir(userId: string): string {
  if (!userId || !SAFE_USER_ID.test(userId) || userId.length > 128) {
    throw new Error("Invalid userId");
  }
  return path.join(USERS_ROOT, userId);
}

/** Absolute path to a named file inside a user's data dir. */
export function userDataPath(userId: string, ...segments: string[]): string {
  return path.join(userDataDir(userId), ...segments);
}

export const USERS_ROOT_DIR = USERS_ROOT;
