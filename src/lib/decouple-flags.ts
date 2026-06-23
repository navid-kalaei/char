/**
 * SillyTavern decoupling — capability flags.
 *
 * Phase 0 of the decoupling runbook (`docs/ST-DECOUPLING-AND-CHARACTER-STORAGE.md`
 * §5c). Each flag flips ONE capability from the SillyTavern ("ST") backend to its
 * char-native replacement, shipped behind the flag in its phase:
 *
 *   CHAR_NATIVE_SECRETS     Phase 1 — API keys live in a char store, not /api/secrets/*
 *   CHAR_NATIVE_INFERENCE   Phase 2 — generate goes direct-to-provider (AI SDK), not ST
 *   CHAR_NATIVE_VECTORS     Phase 3 — embeddings + pgvector, not /api/vector/*
 *   CHAR_NATIVE_CHARACTERS  Phase 4 — content-addressed character store, not /api/characters/*
 *
 * ALL DEFAULT OFF. With nothing set, every capability still routes through ST
 * exactly as today — this module is inert until a phase's flag is flipped to cut
 * over (data loss accepted, see §5b Option A). Once a flag has been on in prod and
 * the §3b parity gate is green, the corresponding ST call sites are deleted.
 *
 * Note: unlike CHAR_FAKE_INFERENCE (dev/test only), these are the PRODUCTION
 * migration toggles and are valid in any environment.
 */

function flag(name: string): boolean {
  const v = process.env[name];
  return v === "1" || v === "true";
}

/** Phase 1 — secrets read/written by char, not ST's encrypted store. */
export const nativeSecrets = (): boolean => flag("CHAR_NATIVE_SECRETS");

/** Phase 2 — inference calls the provider directly (AI SDK), bypassing ST. */
export const nativeInference = (): boolean => flag("CHAR_NATIVE_INFERENCE");

/** Phase 3 — vector embed/query/purge against pgvector, not ST's vectra. */
export const nativeVectors = (): boolean => flag("CHAR_NATIVE_VECTORS");

/** Phase 4 — characters/avatars resolved from the char content-addressed store. */
export const nativeCharacters = (): boolean => flag("CHAR_NATIVE_CHARACTERS");

export type DecoupleCapability = "secrets" | "inference" | "vectors" | "characters";

/** Snapshot of every capability's current routing (true = char-native). */
export function decoupleStatus(): Record<DecoupleCapability, boolean> {
  return {
    secrets: nativeSecrets(),
    inference: nativeInference(),
    vectors: nativeVectors(),
    characters: nativeCharacters(),
  };
}

/**
 * True once every capability has been cut over to char-native. At this point no
 * per-user ST state remains and the ST container should be removable (Phase 5/6).
 */
export function stFullyDecoupled(): boolean {
  return Object.values(decoupleStatus()).every(Boolean);
}
