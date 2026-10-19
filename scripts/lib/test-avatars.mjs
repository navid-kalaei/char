// Fixture character avatars for suites that seed cards with raw SQL.
//
// Character avatars live in the blob store under avatarKey(hash) =
// `<hash>.avatar` (src/lib/images/blobs.ts); the `character_avatar` bytea table
// is gone (avatars-to-r2, 2026-10). Suites run against blobs.ts's local
// fallback, so a fixture avatar is a file in the same directory the server
// reads — resolved the same way (CHAR_BLOB_DIR, else data/blobs). Plain .mjs so
// the suites that run under bare `node` can import it.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

// ponytail: mirrors blobs.ts LOCAL_DIR + AVATAR_SUFFIX (a .ts module bare-node
// suites can't import); a drift makes every fixture avatar 404, loudly.
const BLOB_DIR = process.env.CHAR_BLOB_DIR?.trim()
  ? path.resolve(process.env.CHAR_BLOB_DIR.trim())
  : path.join(process.cwd(), "data", "blobs");
export const AVATAR_SUFFIX = ".avatar";
// ponytail: mirrors blobs.ts avatarKey(hash, width) = `<hash>.avatar<width>` —
// putAvatar writes WebP derivatives beside the master (image-derivatives-webp
// §3.2), so a sweep that only matched `.avatar` would leave them as residue.
// Fixtures seed MASTERS only (the routes fall back); this is for the sweeps.
export const AVATAR_DERIVATIVE_RE = /\.avatar\d+$/;
/** `<hash>.avatar` or `<hash>.avatar<digits>` — every object an avatar owns. */
export const isAvatarObjectName = (file) => file.endsWith(AVATAR_SUFFIX) || AVATAR_DERIVATIVE_RE.test(file);

const avatarPath = (hash) => path.join(BLOB_DIR, `${hash}${AVATAR_SUFFIX}`);

/** Write `bytes` as the avatar for `hash` (what putAvatar stores). */
export function seedAvatarBlob(hash, bytes) {
  mkdirSync(BLOB_DIR, { recursive: true });
  writeFileSync(avatarPath(hash), bytes);
}

export function avatarBlobExists(hash) {
  return existsSync(avatarPath(hash));
}

/** Remove the avatar objects (master + derivatives) for exactly these hashes. */
export function removeAvatarBlobs(hashes) {
  for (const h of hashes) removeAvatarBlobsWithPrefix(h);
}

/** Remove every avatar object (master + derivatives) whose hash starts with
 *  `prefix` (a suite's run prefix). An empty prefix is refused — it would match
 *  every avatar. */
export function removeAvatarBlobsWithPrefix(prefix) {
  if (!prefix) throw new Error("removeAvatarBlobsWithPrefix: empty prefix");
  if (!existsSync(BLOB_DIR)) return;
  for (const f of readdirSync(BLOB_DIR)) {
    if (f.startsWith(prefix) && isAvatarObjectName(f)) rmSync(path.join(BLOB_DIR, f), { force: true });
  }
}
