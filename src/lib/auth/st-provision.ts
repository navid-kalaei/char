import { createHmac } from "crypto";
import { stAdmin, stForUser, type StClient } from "../st";

/**
 * Maps a char user onto an isolated SillyTavern account so their characters and
 * BYOK secrets live in ST's per-user data dir — never shared. char logs into ST
 * AS the user on every request, so ST's own per-directory isolation enforces the
 * boundary at the engine layer too.
 *
 * The per-user ST password is DERIVED from the char user id via HMAC, so char
 * never stores a second credential: it recomputes the password on demand. The
 * HMAC key (ST_USER_SECRET) lives only in char's env.
 */

/** Deterministic ST handle for a char user id. ST handles are slug-like. */
export function stHandle(userId: string): string {
  const slug = userId.toLowerCase().replace(/[^a-z0-9]/g, "");
  return `char-${slug}`.slice(0, 64);
}

/** Deterministic, never-stored ST password for a char user id. */
export function stPassword(userId: string): string {
  const secret = process.env.ST_USER_SECRET;
  if (!secret) throw new Error("ST_USER_SECRET is not set");
  return createHmac("sha256", secret).update(userId).digest("hex");
}

interface StUserEntry {
  handle: string;
}

/** Whether an ST account already exists for this handle (admin view). */
async function stUserExists(handle: string): Promise<boolean> {
  try {
    const users = await stAdmin().postJson<StUserEntry[]>("/api/users/get", {});
    return Array.isArray(users) && users.some((u) => u?.handle === handle);
  } catch {
    return false;
  }
}

/**
 * Create the user's ST account if it doesn't exist. Idempotent: a duplicate
 * handle (account already there) is treated as success.
 */
export async function ensureStUser(userId: string): Promise<void> {
  const handle = stHandle(userId);
  if (await stUserExists(handle)) return;
  try {
    await stAdmin().postJson("/api/users/create", {
      handle,
      name: handle,
      password: stPassword(userId),
      admin: false,
    });
  } catch (err) {
    // Lost a create race / handle already taken — fine if it now exists.
    if (await stUserExists(handle)) return;
    throw err;
  }
}

// Lazy-provisioning memo: once we've confirmed a user's ST account this process
// lifetime, skip the round-trip. Covers users created before the signup hook
// existed (e.g. the migrated first admin) and any hook failure.
const provisioned = new Set<string>();

/** Called from the Better Auth signup hook. Best-effort; never throws upward. */
export async function provisionStUserAfterSignup(userId: string): Promise<void> {
  await ensureStUser(userId);
  provisioned.add(userId);
}

/**
 * An ST client logged in as the given char user. Lazily ensures the ST account
 * exists first (cheap after the first confirmation this process).
 */
export async function stForCurrentUser(userId: string): Promise<StClient> {
  if (!provisioned.has(userId)) {
    await ensureStUser(userId).then(() => provisioned.add(userId));
  }
  return stForUser(stHandle(userId), stPassword(userId));
}
