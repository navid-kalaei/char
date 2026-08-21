// Fixture id generators for the test suites.
//
// Several suites seed rows with raw SQL rather than through the store (to build
// states the store will not produce — a dead reference image, an orphaned turn,
// a pre-migration row). Since the API URL redesign (url-inventory.md §10 A2)
// six more tables carry a NOT NULL + UNIQUE `short_id`, so those fixtures need
// one too, and a suite that forgets fails with a 23502 rather than a useful
// message.
//
// It lives HERE, in plain `.mjs`, because roughly half the suites are `.mjs` run
// by bare `node` with no TS loader and no `@/` alias — they cannot import
// `src/lib/short-id.ts` at all. That is the same constraint that kept the API
// URL builders out of `scripts/`.
//
// The alphabet is therefore duplicated from `src/lib/short-id.ts`, which
// fragility rule 3 allows only with a drift guard pinning the two together:
// `short-id-url-tests.ts` asserts this generator's output satisfies the real
// `isPublicId`, so the day the alphabet or the length moves in src, this fails.

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const LENGTH = 12;

/** A conforming humane short id for a test fixture. Not cryptographically
 *  uniform — fixtures only need "distinct and shaped right". */
export function testShortId() {
  let out = "";
  for (let i = 0; i < LENGTH; i++) {
    out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return out;
}

/**
 * The SQL twin, for the raw-INSERT fixtures: a conforming short id derived from
 * the row's own id, which is `$1` in every one of those statements.
 *
 * Interpolated into the VALUES list rather than passed as a parameter so adding
 * the column to an existing fixture never renumbers its placeholders — the edit
 * stays a two-token insertion instead of a rewrite of the whole call. The
 * argument is which placeholder holds the row id; a multi-row VALUES list needs
 * a different one per tuple.
 *
 * `md5` alone would NOT do: hex contains `0` and `1`, which the alphabet
 * deliberately excludes (they look like `o` and `l`), so a hex id fails
 * `isPublicId` and any test that later builds a URL from the row dies
 * confusingly. `translate` maps the 16 hex digits onto the alphabet's first 16
 * characters, keeping it deterministic per row — and therefore as unique as the
 * ids themselves.
 */
export function shortIdSql(idPlaceholder = "$1") {
  return `substr(translate(md5(${idPlaceholder}), '0123456789abcdef', 'abcdefghijkmnpqr'), 1, 12)`;
}
