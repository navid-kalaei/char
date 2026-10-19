// Image publishing (community slice 5c — architecture §3.3, §10.2, §10.3).
//
// The one write path that puts a generated image on a character page, plus the
// reads the gallery, the lightbox and the profile tab run.
//
// What makes this the SHORTEST publish on the platform: there is no screen call.
// Images are screened at GENERATION (§10.1 — the pipeline knows prompt + model +
// bytes), so publishing copies that verdict rather than re-judging it, and §10.2
// provenance is inherent — the only thing publishable is a `generated_image` row
// the caller owns, which IS the provenance registry.
//
// Gate order (cheap → expensive):
//   1. ownership      — the image must be the caller's own, non-`refuse`d, and
//                       CHARACTER-rooted (a persona-avatar image has no gallery)
//   2. public target  — the image's character must be public RIGHT NOW; the
//                       resolution below is what lets a holder publish to someone
//                       else's page (wireframe §04: "published by @mika")
//   3. one publication per image, forever — a tombstoned one 409s (permanence is
//                       what the modal made the user agree to)

import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db, generatedImage, publishedImage } from "@/db/index";
import {
  getPublishedCharacterRow,
  livePublishedByLineage,
  publishedCharacterForCard,
} from "@/lib/characters/published-catalog";
import { getLineage } from "@/lib/characters/character-store";
import { isUniqueViolation } from "@/lib/db/errors";
import { deleteBlobIfUnreferenced } from "@/lib/images/store";
import { purgeImageCache } from "@/lib/images/purge";
import { imagePath, imageTilePath, imageViewPath } from "@/lib/images/urls";
import { newPublicId } from "@/lib/short-id";
import { publishedImageUrl } from "@/lib/community/urls";
import type { RemovalKind, ImageScreenVerdict } from "@/lib/community/types";
import { nowMs } from "@/lib/now";

/** How many gallery images one character page renders. The grid is a shelf, not
 *  a browse surface — /i (slice 6) is where everything lives.
 *  ponytail: a flat cap with the count disclosed, no paging; add paging when a
 *  real character passes it. */
export const GALLERY_LIMIT = 24;

export type PublishImageCode =
  | "not_found"
  | "character_not_public"
  | "images_not_allowed"
  | "already_published"
  | "removed";

export type PublishImageResult =
  | { ok: true; publicId: string; characterPublicId: string; url: string }
  | { ok: false; code: PublishImageCode; message: string };

/** Where a lineage's images would land publicly, and whether this user may
 *  publish NEW ones there. `imagesAllowed` is always true for the creator;
 *  for a holder it is the creator's studio opt-in (`allow_image_generation`) —
 *  un-flipping it stops new public accumulation on the creator's page while
 *  private studios on existing clones keep working. */
export interface PublicCharacterLanding {
  publicId: string;
  imagesAllowed: boolean;
  /** The CREATOR's own live publication (vs. a holder's clone of someone
   *  else's). The editor locks portrait uploads on an own publication: a
   *  public character's portrait is generated here (§10.2), and an upload
   *  would only be a surprise at the next republish. */
  own: boolean;
}

/**
 * Which PUBLIC character an image belongs to. Two hops, both cheap, and between
 * them they cover every legitimate publisher:
 *
 *  • the CREATOR — their lineage has its own live publication, even if they have
 *    since edited the character past the published card;
 *  • a HOLDER — their lineage is an unedited clone (or a remix that has since
 *    published), so its current card IS a published version of a live character.
 *    `publishedCharacterForCard` is the ONE "is this card any published version"
 *    predicate (5a) — never a second hand-rolled WHERE.
 *
 * An edited-but-unpublished copy resolves to nothing, which is the honest answer:
 * the thing on screen isn't a public character.
 */
export async function publicCharacterForLineage(
  userId: string,
  lineageId: string,
): Promise<PublicCharacterLanding | null> {
  const lineage = await getLineage(userId, lineageId);
  if (!lineage) return null;
  const own = (await livePublishedByLineage(userId)).get(lineageId);
  if (own) return { publicId: own.publicId, imagesAllowed: true, own: true };
  const held = await publishedCharacterForCard(lineage.currentCardId);
  return held ? { publicId: held.publicId, imagesAllowed: held.allowImageGeneration, own: false } : null;
}

export async function publishImage(userId: string, imageRef: string): Promise<PublishImageResult> {
  // 1. Ownership + eligibility. userId-scoped, so a foreign or unknown id is the
  // SAME miss (rule 6). `refuse`d rows are not part of the provenance registry
  // and their bytes are already purged.
  const rows = await db
    .select({
      id: generatedImage.id,
      hash: generatedImage.hash,
      explicit: generatedImage.explicit,
      screenVerdict: generatedImage.screenVerdict,
      characterLineageId: generatedImage.characterLineageId,
    })
    .from(generatedImage)
    .where(
      and(
        // §10 A2: an image is named by its humane short ref everywhere a client
        // can name one — the listing hands out the same id this accepts.
        eq(generatedImage.shortId, imageRef),
        eq(generatedImage.userId, userId),
        ne(generatedImage.screenVerdict, "refuse"),
      ),
    )
    .limit(1);
  const image = rows[0];
  // A persona-rooted image has no character page to land on — the same miss, not
  // a special error: the UI never offers Publish there.
  if (!image?.characterLineageId) {
    return { ok: false, code: "not_found", message: "Image not found." };
  }

  // 2. The character must be public right now — and a HOLDER may only add to
  // the creator's gallery while the creator's studio opt-in is on. The creator
  // themselves is never gated (imagesAllowed is true on the own-publication hop).
  const landing = await publicCharacterForLineage(userId, image.characterLineageId);
  if (!landing) {
    return {
      ok: false,
      code: "character_not_public",
      message: "Publish this character first — gallery images live on its public page.",
    };
  }
  if (!landing.imagesAllowed) {
    return {
      ok: false,
      code: "images_not_allowed",
      message: "The creator hasn't enabled community image publishing for this character.",
    };
  }
  const characterPublicId = landing.publicId;

  // 3. One publication per image, forever (the unique index is the authority).
  const existing = await db
    .select({ publicId: publishedImage.publicId, removedAt: publishedImage.removedAt })
    .from(publishedImage)
    .where(eq(publishedImage.sourceImageId, image.id))
    .limit(1);
  const prior = existing[0];
  if (prior) {
    return prior.removedAt !== null
      ? {
          ok: false,
          code: "removed",
          message: "This image was removed from the gallery and can't be published again.",
        }
      : { ok: false, code: "already_published", message: "This image is already published." };
  }

  for (let attempt = 0; ; attempt++) {
    const publicId = newPublicId();
    try {
      await db.insert(publishedImage).values({
        publicId,
        sourceImageId: image.id,
        publisherUserId: userId,
        characterPublicId,
        sourceCharacterLineageId: image.characterLineageId,
        hash: image.hash,
        explicit: image.explicit,
        // allow|flag — `refuse` was filtered out above, so the CHECK can't fire.
        screenVerdict: image.screenVerdict,
        publishedAt: nowMs(),
      });
      return {
        ok: true,
        publicId,
        characterPublicId,
        url: publishedImageUrl(publicId),
      };
    } catch (err) {
      // Two different unique indexes can fire: a §7.1 public-id collision (retry
      // with a fresh id) or a concurrent double-tap on the SAME image, which the
      // source index arbitrates — report that as the ordinary already-published
      // answer rather than a 500.
      if (isUniqueViolation(err) && attempt < 2) {
        const dup = await db
          .select({ publicId: publishedImage.publicId })
          .from(publishedImage)
          .where(eq(publishedImage.sourceImageId, image.id))
          .limit(1);
        if (dup[0]) {
          return { ok: false, code: "already_published", message: "This image is already published." };
        }
        continue;
      }
      throw err;
    }
  }
}

/** §5's per-table liveness predicate: every list read and tombstone write on
 *  `published_image` filters through this, never an ad-hoc
 *  `removed_at IS NULL`. (Single-row stub reads deliberately don't.) */
export const liveOnly = () => isNull(publishedImage.removedAt);

export interface GalleryImage {
  publicId: string;
  /** The character page this publication lives on — the lightbox URL's other
   *  half, so a caller never has to carry it separately. */
  characterPublicId: string;
  /** `/img/<hash>` — served by the route's published branch (public, cacheable). */
  url: string;
  /** `/img/<hash>?tile=1` — the WebP tile for grid renders (`lib/images/derivatives.ts`). */
  tileUrl: string;
  /** `/img/<hash>?view=1` — the 1200 px WebP the lightbox opens (same module). */
  viewUrl: string;
  hash: string;
  publisherUserId: string;
  explicit: boolean;
  hidden: boolean;
  publishedAt: number;
  /** §4 view counter — real since slice 6a (0 for everything published before). */
  viewCount: number;
}

/**
 * A character page's gallery. `includeHidden` is TRUE only for the character's
 * own creator — that is the A4 management view (decision 19): hidden images stay
 * visible to them, muted, with the toggle to bring them back.
 */
export async function listGalleryImages(
  characterPublicId: string,
  includeHidden: boolean,
): Promise<GalleryImage[]> {
  const rows = await db
    .select()
    .from(publishedImage)
    .where(
      and(
        eq(publishedImage.characterPublicId, characterPublicId),
        liveOnly(),
        ...(includeHidden ? [] : [eq(publishedImage.hiddenByCharacterCreator, false)]),
      ),
    )
    .orderBy(desc(publishedImage.publishedAt))
    .limit(GALLERY_LIMIT);
  return rows.map(toGalleryImage);
}

function toGalleryImage(r: typeof publishedImage.$inferSelect): GalleryImage {
  return {
    publicId: r.publicId,
    characterPublicId: r.characterPublicId,
    url: imagePath(r.hash),
    tileUrl: imageTilePath(r.hash),
    viewUrl: imageViewPath(r.hash),
    hash: r.hash,
    publisherUserId: r.publisherUserId,
    explicit: r.explicit,
    hidden: r.hiddenByCharacterCreator,
    publishedAt: r.publishedAt,
    viewCount: r.viewCount,
  };
}

/** Total live publications for a character — the header count, which is NOT the
 *  page's rendered length once the cap or a hide bites. */
export async function countGalleryImages(
  characterPublicId: string,
  includeHidden: boolean,
): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(publishedImage)
    .where(
      and(
        eq(publishedImage.characterPublicId, characterPublicId),
        liveOnly(),
        ...(includeHidden ? [] : [eq(publishedImage.hiddenByCharacterCreator, false)]),
      ),
    );
  return rows[0]?.n ?? 0;
}

export interface PublishedImageRow extends GalleryImage {
  removedKind: RemovalKind | null;
  screenVerdict: ImageScreenVerdict;
}

/** One publication INCLUDING tombstoned ones (the lightbox renders their stub). */
export async function getPublishedImage(publicId: string): Promise<PublishedImageRow | null> {
  const rows = await db
    .select()
    .from(publishedImage)
    .where(eq(publishedImage.publicId, publicId))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return {
    ...toGalleryImage(r),
    removedKind: (r.removedKind as RemovalKind | null) ?? null,
    screenVerdict: r.screenVerdict as ImageScreenVerdict,
  };
}

/** The §4 target resolver's answer for `image`: live, and not a stub. Hidden
 *  images stay valid targets — a hide removes them from ONE page, not from the
 *  platform, so the reactions and comments they already carry stay reachable. */
export async function publishedImageExists(publicId: string): Promise<boolean> {
  const rows = await db
    .select({ one: sql`1` })
    .from(publishedImage)
    .where(and(eq(publishedImage.publicId, publicId), liveOnly()))
    .limit(1);
  return rows.length > 0;
}

/** /img/[hash]'s published branch: are these bytes live public gallery content?
 *  A hidden image still serves — see `publishedImageExists`. */
export async function isPublishedImageHash(hash: string): Promise<boolean> {
  const rows = await db
    .select({ one: sql`1` })
    .from(publishedImage)
    .where(and(eq(publishedImage.hash, hash), liveOnly()))
    .limit(1);
  return rows.length > 0;
}

/** One live publication of the caller's own image — enough to name it and to
 *  build its public page URL (`publishedImageUrl`). */
export interface OwnPublication {
  publicId: string;
  characterPublicId: string;
}

/** Which of the caller's own generated images are already published — the
 *  studio's per-image state (Publish vs. "Published ✓"), one batched query. */
export async function publishedImageIdsFor(
  userId: string,
  imageIds: string[],
): Promise<Map<string, OwnPublication>> {
  if (imageIds.length === 0) return new Map();
  const rows = await db
    .select({
      sourceImageId: publishedImage.sourceImageId,
      publicId: publishedImage.publicId,
      characterPublicId: publishedImage.characterPublicId,
    })
    .from(publishedImage)
    .where(
      and(
        eq(publishedImage.publisherUserId, userId),
        inArray(publishedImage.sourceImageId, imageIds),
        liveOnly(),
      ),
    );
  return new Map(
    rows.map((r) => [
      r.sourceImageId,
      { publicId: r.publicId, characterPublicId: r.characterPublicId },
    ]),
  );
}

/** The profile's images tab — live publications, hidden ones INCLUDED: a hide is
 *  the character creator's page curation and must never reach into the
 *  publisher's own profile (decision 19). */
export async function listPublishedImagesForUser(
  userId: string,
  // The `mine` shelf passes the private library's own cap (IMAGE_LIST_LIMIT), so
  // every published image My images can show is a member of its own shelf.
  limit: number = GALLERY_LIMIT,
): Promise<GalleryImage[]> {
  const rows = await db
    .select()
    .from(publishedImage)
    .where(and(eq(publishedImage.publisherUserId, userId), liveOnly()))
    .orderBy(desc(publishedImage.publishedAt))
    .limit(limit);
  return rows.map(toGalleryImage);
}

/**
 * A4 curation (decision 19). Only the CHARACTER's creator may hide — not the
 * publisher, not an admin (genuine violations go through Report → moderation).
 * Returns false when the caller isn't that creator, which the route maps to 404.
 */
export async function setImageHidden(
  userId: string,
  publicId: string,
  hidden: boolean,
): Promise<boolean> {
  const image = await getPublishedImage(publicId);
  if (!image || image.removedKind !== null) return false;
  const character = await getPublishedCharacterRow(image.characterPublicId);
  if (!character || character.sourceUserId !== userId) return false;
  await db
    .update(publishedImage)
    .set({ hiddenByCharacterCreator: hidden })
    .where(eq(publishedImage.publicId, publicId));
  return true;
}

/**
 * §10.3 delete → tombstone. The row survives (its comments and reactions keep an
 * anchor, and the direct URL renders a stub); the BYTES go only if nothing else
 * references them — another publication of the same content, the publisher's own
 * private row, or a twin generated by someone else. That check is what keeps a
 * card version's avatar alive after its gallery publication is deleted: the
 * §10.3 crossover COPIED those bytes into the avatar store, so the avatar never
 * depended on this object in the first place, and the copy in `generated_image`
 * still pins it while the private image exists.
 */
export async function tombstoneOwnPublishedImage(
  userId: string,
  publicId: string,
): Promise<boolean> {
  const rows = await db
    .update(publishedImage)
    .set({ removedAt: nowMs(), removedKind: "author" satisfies RemovalKind })
    .where(
      and(
        eq(publishedImage.publicId, publicId),
        eq(publishedImage.publisherUserId, userId),
        liveOnly(),
      ),
    )
    .returning({ hash: publishedImage.hash });
  const hash = rows[0]?.hash;
  if (!hash) return false;
  await purgeRemovedImages([hash]);
  return true;
}

/**
 * The edge + storage half of every removal (§5): purge the CDN so a takedown is
 * immediate at the edge, then drop the object iff nothing live still references
 * it. Never throws — a removal must complete even when the CDN API is down (the
 * purge helper reports its own failures).
 */
export async function purgeRemovedImages(hashes: string[]): Promise<string[]> {
  const unique = [...new Set(hashes)];
  if (unique.length === 0) return [];
  const urls = await purgeImageCache(unique);
  // allSettled, not a sequential loop: a moderation cascade over a large gallery
  // is one reference-count query + one R2 delete PER HASH, and this function may
  // never throw — so a slow R2 has to widen, not lengthen, the removal.
  await Promise.allSettled(unique.map((hash) => deleteBlobIfUnreferenced(hash)));
  return urls;
}

/** What an image tombstone sweep touched — the ids feed the §5 cascade audit,
 *  the URLs are its purge receipts. */
export interface TombstonedImages {
  publicIds: string[];
  purgedUrls: string[];
}

/** §5 account deletion: tombstone every image this user published. */
export async function tombstoneUserImages(userId: string): Promise<TombstonedImages> {
  const rows = await db
    .update(publishedImage)
    .set({ removedAt: nowMs(), removedKind: "account" satisfies RemovalKind })
    .where(and(eq(publishedImage.publisherUserId, userId), liveOnly()))
    .returning({ publicId: publishedImage.publicId, hash: publishedImage.hash });
  const purgedUrls = await purgeRemovedImages(rows.map((r) => r.hash));
  return { publicIds: rows.map((r) => r.publicId), purgedUrls };
}

/**
 * §5 cascade: removing a CHARACTER removes its published images — the page they
 * live on is gone, and an image whose only context is a tombstone is orphaned
 * content. Other publishers' images go with it; that is what the matrix says,
 * and their bytes stay in their private library either way.
 */
export async function tombstoneImagesForCharacter(
  characterPublicId: string,
  kind: RemovalKind,
): Promise<TombstonedImages> {
  const rows = await db
    .update(publishedImage)
    .set({ removedAt: nowMs(), removedKind: kind })
    .where(
      and(
        eq(publishedImage.characterPublicId, characterPublicId),
        liveOnly(),
      ),
    )
    .returning({ publicId: publishedImage.publicId, hash: publishedImage.hash });
  const purgedUrls = await purgeRemovedImages(rows.map((r) => r.hash));
  return { publicIds: rows.map((r) => r.publicId), purgedUrls };
}
