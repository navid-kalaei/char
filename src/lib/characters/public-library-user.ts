// Single source for the configured public-library account id (audit #14a). A leaf
// (reads only process.env) so BOTH public-library.ts and publish-map.ts import it
// without the module cycle that previously forced a duplicated env read — the two
// copies could silently disagree if one flipped to a different default.
//
// Relative + explicit path (no "@/" alias / dir import) so the strip-only script
// loader (scripts/ts-register.mjs) can load consumers of this module too.

/** The configured public-library account id, or null when unconfigured. Pinned by
 *  env, NEVER request input (the isolation boundary for the public library). */
export function publicLibraryUserId(): string | null {
  return process.env.PUBLIC_LIBRARY_USER_ID || null;
}
