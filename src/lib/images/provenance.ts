import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { generatedImage } from "@/db/schema/images";
import { isImageHash } from "@/lib/images/urls";

/**
 * The image provenance gate (community architecture §10.2).
 *
 * Every image that goes public — gallery images AND avatars — must hash-match a
 * row this user generated on the platform. Uploaded, imported, or
 * edited-after-download bytes simply aren't in the table, so they fail the
 * membership check: provenance is unforgeable server-side, and it costs one
 * indexed lookup.
 *
 * `refuse`d rows are deliberately excluded — their bytes were purged and the row
 * exists only as an abuse trail, so a refused hash must never pass the gate.
 * (Provenance proves ORIGIN, not content; the §10.1 screen is the content half.)
 */

export type OwnedImage = { id: string; hash: string; explicit: boolean };

/**
 * The user's non-refused image with this hash, or null. Scoped by `userId` at the
 * data layer (isolation rule 6): another user's identical-bytes row is invisible
 * here, which is also what makes the serving route's cross-user probe a 404.
 */
export async function findOwnedImage(userId: string, hash: string): Promise<OwnedImage | null> {
  // A malformed hash can never match a row — bail before touching the DB (and
  // before the index lookup) rather than trusting the caller to have checked.
  if (!isImageHash(hash)) return null;
  const rows = await db
    .select({
      id: generatedImage.id,
      hash: generatedImage.hash,
      explicit: generatedImage.explicit,
    })
    .from(generatedImage)
    .where(
      and(
        eq(generatedImage.hash, hash),
        eq(generatedImage.userId, userId),
        ne(generatedImage.screenVerdict, "refuse")
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The §10.2 membership check every publish path calls: may THIS user make bytes
 * with this hash public? Foreign bytes (never generated here) and another user's
 * image both answer false.
 */
export async function ownsGeneratedHash(userId: string, hash: string): Promise<boolean> {
  return (await findOwnedImage(userId, hash)) !== null;
}

/**
 * The batched form of `ownsGeneratedHash` — which of these hashes does THIS user
 * have a non-refused generated image for. One `= ANY` query for a whole library
 * page; the same userId scoping and `refuse` exclusion as the single read.
 */
export async function ownedGeneratedHashes(userId: string, hashes: string[]): Promise<Set<string>> {
  const unique = [...new Set(hashes)].filter(isImageHash);
  if (unique.length === 0) return new Set();
  const rows = await db
    .select({ hash: generatedImage.hash })
    .from(generatedImage)
    .where(
      and(
        sql`${generatedImage.hash} = ANY(${sql.param(unique)}::text[])`,
        eq(generatedImage.userId, userId),
        ne(generatedImage.screenVerdict, "refuse"),
      ),
    );
  return new Set(rows.map((r) => r.hash));
}

/**
 * Was the generation these bytes came from classified explicit? Owner-agnostic
 * on purpose — the caller is the OG card renderer (slice 8, decision 16), which
 * asks about art it is already allowed to show publicly and only needs to know
 * whether to blur it.
 *
 * The §10.3 crossover COPIES a generated image's bytes into the avatar store, so
 * an avatar's sha256 IS its generation's hash — that is what lets one lookup
 * answer "is this character/persona/profile portrait explicit" without a column
 * on any of the three. Art with no matching row (a curated import, a
 * pre-provenance legacy avatar) answers `false`: §10.2 already grandfathers that
 * content, and blurring every legacy card would say "explicit" about art nobody
 * classified.
 */
export async function isExplicitGeneratedHash(hash: string): Promise<boolean> {
  if (!isImageHash(hash)) return false;
  const rows = await db
    .select({ explicit: generatedImage.explicit })
    .from(generatedImage)
    .where(and(eq(generatedImage.hash, hash), ne(generatedImage.screenVerdict, "refuse")))
    .limit(1);
  return rows[0]?.explicit === true;
}
