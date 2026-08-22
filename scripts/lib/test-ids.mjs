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

/**
 * Read a row's humane short ref back from the database.
 *
 * Test glue that seeds rows with raw SQL holds internal ids, but since §10 A2 the
 * API only accepts refs — so the fixture has to look one up rather than guess it.
 * Deliberately a QUERY and not a derivation: `shortIdSql()` ids are derived from
 * the row id, but a row created through the real API gets a random `newPublicId()`
 * instead, and a helper that recomputed the derived form would silently produce a
 * wrong ref for exactly those rows.
 *
 * `table` is interpolated, so it must be a literal from the caller — never
 * anything a test reads from the database or the environment.
 */
export async function shortIdOf(pool, table, id) {
  const { rows } = await pool.query(`SELECT short_id FROM ${table} WHERE id = $1`, [id]);
  return rows[0]?.short_id ?? null;
}

/**
 * The ADMIN-surface ref for a user (§10 A2): every `/admin/users/<id>` page and
 * `/api/admin/users/<id>/…` route names an account by `user.short_id`, never by
 * the Better Auth uuid the suites hold. `"user"` needs the quotes — it is a
 * reserved word in Postgres.
 */
export async function userRefOf(pool, userId) {
  const ref = await shortIdOf(pool, '"user"', userId);
  if (!ref) throw new Error(`no user row for id ${userId}`);
  return ref;
}

/**
 * Seed a REAL `character_lineage` row for a fixture's synthetic id.
 *
 * `chat.lineage_id` is FK-backed since migration 0065, so a suite can no longer
 * invent a lineage id and hang a chat off it — the insert fails with a 23503.
 * That constraint exists because a chat whose character does not resolve is
 * unreachable in the product (`/chats/<characterRef>/<chatRef>` resolves the
 * character segment), which is exactly the state those fixtures were creating.
 *
 * The card is deliberately NOT seeded: nothing FKs `current_card_id`, and a
 * suite that only exercises the chat tree has no character to resolve. A suite
 * that DOES resolve one should build it through `createCharacterCard` instead.
 *
 * Idempotent, so a helper called per-chat is safe.
 */
export async function seedLineage(pool, userId, lineageId, cardId = `${lineageId}-card`) {
  // The card comes first: `character_lineage.current_card_id` is FK'd to it
  // since 0066. A minimal card is enough — a fixture that needs a REAL character
  // (name, greeting, avatar) should go through `createCharacterCard` instead of
  // this helper, which exists only to give a chat tree something to hang off.
  await pool.query(
    `INSERT INTO character_card (card_id, card, created_at)
     VALUES ($1, $2::jsonb, 1000) ON CONFLICT (card_id) DO NOTHING`,
    [cardId, JSON.stringify({ name: "Fixture character", description: "" })],
  );
  await pool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, added_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, 'created', 1000)
     ON CONFLICT (id) DO NOTHING`,
    [lineageId, userId, cardId],
  );
  return lineageId;
}
