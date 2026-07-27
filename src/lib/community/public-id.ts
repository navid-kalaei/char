// Humane public ids for share surfaces (architecture §7.1): ~12 chars from an
// unambiguous alphabet, generated randomly per replica with NO coordination.
// Uniqueness is the Postgres PK — a theoretical collision fails the INSERT and
// the publish path retries once with a fresh id. Same two-layer story as
// handles: random generation + DB unique constraint, nothing else.

/** 32 chars: lowercase a–z minus l/o (confusable with 1/0) + digits 2–9.
 *  32^12 ≈ 1.2e18 — collisions are the PK's job, not probability's. */
const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const LENGTH = 12;

// Derived, not re-typed: the validator accepts exactly what the generator emits.
const PUBLIC_ID_RE = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`);

/** Route-param guard: syntax is decided in-process, a malformed id costs no query. */
export function isPublicId(value: string): boolean {
  return PUBLIC_ID_RE.test(value);
}

export function newPublicId(): string {
  const bytes = new Uint8Array(LENGTH);
  crypto.getRandomValues(bytes);
  let id = "";
  // 256 % 32 === 0, so the modulo is exactly uniform.
  for (const b of bytes) id += ALPHABET[b % ALPHABET.length];
  return id;
}
