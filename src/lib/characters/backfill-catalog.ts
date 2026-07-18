import { listLineages } from "@/lib/characters/character-store";
import { readArchivedIds } from "@/lib/characters/character-archive";
import { listCatalog, upsertPublished } from "@/lib/characters/published-catalog";

/**
 * One-time migration bridge: seed the `published_character` catalog from the OLD
 * public-library account (the pre-decoupling model, pinned by the transitional
 * `PUBLIC_LIBRARY_USER_ID` env). For each non-archived lineage that account owns,
 * create a catalog row whose `public_id` = the library lineage id — so every
 * existing `/start/<lineageId>` Discover link and prior clone keeps resolving.
 *
 * Idempotent and safe to run on every boot:
 *   • no `PUBLIC_LIBRARY_USER_ID` set   → nothing to migrate (fresh installs).
 *   • catalog already has rows          → already migrated; skip.
 *   • otherwise                         → backfill once.
 * Runs unlocked: `upsertPublished` is keyed by the (source_user_id,
 * source_lineage_id) unique index with a deterministic `public_id`, so two
 * replicas racing just converge on the same rows.
 *
 * After a deploy confirms the catalog is populated, the env var + this bridge can
 * be removed (a follow-up) — publishing no longer needs the account.
 */
export async function backfillPublishedCatalogIfNeeded(): Promise<{
  backfilled: number;
  reason: string;
}> {
  const libraryId = (process.env.PUBLIC_LIBRARY_USER_ID ?? "").trim();
  if (!libraryId) return { backfilled: 0, reason: "no PUBLIC_LIBRARY_USER_ID (nothing to migrate)" };

  if ((await listCatalog()).length > 0) {
    return { backfilled: 0, reason: "catalog already populated" };
  }

  const [lineages, archived] = await Promise.all([
    listLineages(libraryId),
    readArchivedIds(libraryId),
  ]);
  const live = lineages.filter((l) => !archived.has(l.id));

  let n = 0;
  for (const l of live) {
    await upsertPublished({
      sourceUserId: libraryId,
      sourceLineageId: l.id,
      cardId: l.currentCardId,
      tagsOverride: l.tagsOverride ?? null,
      publicId: l.id, // preserve existing /start/<lineageId> links + clone idempotency
      publishedAt: l.addedAt, // preserve original publish time (Discover "newest" order)
    });
    n++;
  }
  return {
    backfilled: n,
    reason: n ? `from public-library account ${libraryId}` : "library account has no live characters",
  };
}
