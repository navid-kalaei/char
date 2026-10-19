/**
 * The image page's NEIGHBOURHOOD — the ONE resolver behind `/i/<id>`'s ‹ ›, its
 * filmstrip and its ✕ (`ImageOrigin` in types.ts is the vocabulary; `?from=` is
 * the wire).
 *
 * All three of those are questions about the SHELF the reader came from, not
 * about the image, and they must agree with each other AND with the grid that
 * was tapped. Before this module the page answered all three from the
 * character's gallery no matter where you arrived from, so opening an image
 * from `/i` and pressing ✕ dropped you on a character page you had never seen,
 * and ‹ › paged a set that wasn't on screen a moment ago. One resolver, one
 * ordered list, one back href — the three cannot drift apart.
 *
 * Two rules hold every branch together:
 *
 *  1. **Each branch runs the SAME read, with the same order, as the surface it
 *     names.** A shelf that reorders (`/i`'s six sorts, the profile tab's
 *     Top | New) carries its order in the param, because a filmstrip in a
 *     different order from the grid is the same bug in a smaller frame.
 *  2. **Falling back is always allowed, failing is not** (rule 13's shape). If
 *     the named shelf can't be read, is gated off, or simply doesn't contain
 *     this image — a hidden image on a public shelf, one past a feed cap, a
 *     stale link — the character's own gallery answers instead. The reader
 *     always gets working arrows and a working ✕; they just get the default
 *     ones.
 */

import { listGalleryImages, listPublishedImagesForUser } from "@/lib/community/published-images";
import { readReactionsForTargets } from "@/lib/community/reactions";
import { getPublicProfile } from "@/lib/community/profiles";
import { listPublicCharacters } from "@/lib/characters/public-library";
import { hasTagKey } from "@/lib/community/tags";
import {
  GALLERY_PATH,
  characterGalleryUrl,
  profileUrl,
  publishedImageUrl,
  tagUrl,
} from "@/lib/community/urls";
import {
  galleryEnabled,
  listGallery,
  listGalleryForCharacters,
  type GalleryTile,
} from "@/lib/community/gallery";
import { MY_IMAGES_PATH } from "@/lib/app-urls";
import { IMAGE_LIST_LIMIT } from "@/lib/images/library";
import { withParam } from "@/lib/url-params";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";
import { CHARACTER_ORIGIN, lovedTotal, type ImageOrigin } from "@/lib/community/types";

/** The tag page's own caps, single-sourced HERE because `listTagImages` below is
 *  what both it and this module call (rule 3 — the page used to own them). */
export const TAG_CHARACTER_CAP = 60;
export const TAG_IMAGE_CAP = 60;

/** One filmstrip cell / one ‹ › stop. The minimum an ordered shelf owes the
 *  page: who to link to, and what to draw. */
export interface Neighbour {
  publicId: string;
  /** `/img/<hash>?tile=1` — the filmstrip cell. Content-addressed, so the
   *  thumb needs no cache-buster. */
  tileUrl: string;
  /** `/img/<hash>?view=1` — the ‹ › preload (the stage's own tier). */
  viewUrl: string;
}

export interface Neighbourhood {
  /** The shelf ACTUALLY used — the requested one, or `character` after a
   *  fallback. Every link the page emits carries this back, so paging inside a
   *  fallen-back shelf stays in the shelf the reader is really seeing. */
  origin: ImageOrigin;
  /** The shelf in the surface's own order. Possibly empty (a shelf of one). */
  items: Neighbour[];
  /** Where ✕ / Esc / swipe-down land: the surface the reader came from. */
  closeHref: string;
}

export interface NeighbourhoodContext {
  imagePublicId: string;
  character: { publicId: string; name: string };
  /** Signed-in viewer, or null. Only `mine` needs it. */
  viewerId: string | null;
  /** The character's creator sees their HIDDEN images on their own gallery, so
   *  the arrows must not skip past a slot they can see (`/c/[id]`'s rule). */
  isCharacterCreator: boolean;
}

/**
 * Resolve the shelf, with the character gallery as the floor.
 *
 * The named shelf is attempted first and validated by MEMBERSHIP: a list that
 * doesn't contain this image is not this image's shelf, whatever the URL said.
 */
export async function resolveNeighbourhood(
  origin: ImageOrigin,
  ctx: NeighbourhoodContext,
): Promise<Neighbourhood> {
  if (origin.kind !== "character") {
    const attempt = await readShelf(origin, ctx);
    if (attempt && attempt.items.some((i) => i.publicId === ctx.imagePublicId)) return attempt;
  }
  const gallery = await listGalleryImages(ctx.character.publicId, ctx.isCharacterCreator);
  return {
    origin: CHARACTER_ORIGIN,
    items: gallery.map(toNeighbour),
    // The shelf this image sits in, which is what the reader was looking at —
    // and the anchor puts them back at the grid rather than the page top.
    closeHref: characterGalleryUrl(ctx.character.publicId, ctx.character.name),
  };
}

/** Every non-character shelf. Returns null when the shelf can't answer — gated
 *  off, unknown handle, signed out, or a read that threw. */
async function readShelf(
  origin: ImageOrigin,
  ctx: NeighbourhoodContext,
): Promise<Neighbourhood | null> {
  try {
    switch (origin.kind) {
      case "character":
        return null; // handled by the caller's floor
      case "gallery": {
        // The launch gate is checked here too: a shelf that 404s for the reader
        // is not a shelf to hand them a ✕ back to.
        if (!galleryEnabled()) return null;
        const tiles = await listGallery(origin.sort);
        return {
          origin,
          items: tiles.map(toNeighbour),
          // The default sort is the bare path — the chips' own `hrefFor`.
          closeHref: withParam(
            GALLERY_PATH,
            "sort",
            origin.sort === "trending" ? null : origin.sort,
          ),
        };
      }
      case "tag": {
        const tiles = await listTagImages(origin.tag);
        return { origin, items: tiles.map(toNeighbour), closeHref: tagUrl(origin.tag) };
      }
      case "user": {
        const profile = await getPublicProfile(origin.handle);
        if (!profile) return null;
        const images = await listPublishedImagesForUser(profile.id);
        return {
          origin,
          items: (await rankProfileImages(images, origin.sort)).map(toNeighbour),
          // Back to the IMAGES tab, not the profile's default one.
          closeHref: withParam(profileUrl(profile.handle), "tab", "images"),
        };
      }
      case "mine": {
        if (!ctx.viewerId) return null;
        // My images lists up to IMAGE_LIST_LIMIT rows, so its published subset
        // needs the same cap — at GALLERY_LIMIT the 25th publication failed the
        // membership check and silently fell back to the character gallery.
        // ponytail: this shelf is "my PUBLISHED images, newest published first",
        // not the library itself (mostly unpublished rows with no /i page) — the
        // private viewer at /images/<ref> is the faithful shelf for the library.
        const images = await listPublishedImagesForUser(ctx.viewerId, IMAGE_LIST_LIMIT);
        return { origin, items: images.map(toNeighbour), closeHref: MY_IMAGES_PATH };
      }
      default:
        return assertNever(origin);
    }
  } catch (err) {
    // A broken shelf read must never take the image page down with it — the
    // character gallery still answers.
    reportError("image.neighbourhood", err, { origin: origin.kind });
    return null;
  }
}

/**
 * The tag page's image half — the read BOTH `/t/[tag]` and the shelf above run,
 * so the strip is the grid.
 *
 * Images carry no tags of their own; an image is under #tsundere because the
 * CHARACTER it depicts is, which is why this resolves characters first.
 */
export async function listTagImages(key: string): Promise<GalleryTile[]> {
  const all = await listPublicCharacters();
  const characters = all.filter((c) => hasTagKey(c, key)).slice(0, TAG_CHARACTER_CAP);
  return listGalleryForCharacters(
    characters.map((c) => c.id),
    "top",
    TAG_IMAGE_CAP,
  );
}

/**
 * The profile tab's Top | New, server-side.
 *
 * `new` is a no-op — every list read is already newest-first, so "New" is the
 * query's own order rather than a re-sort that could disagree with it. `top`
 * mirrors the tab's `ranked()`: descending by all-time reaction total, and
 * because `Array.prototype.sort` is stable, ties stay newest-first exactly as
 * they do on the profile.
 */
async function rankProfileImages<T extends { publicId: string }>(
  images: T[],
  sort: "top" | "new",
): Promise<T[]> {
  if (sort === "new" || images.length === 0) return images;
  const state = await readReactionsForTargets(
    "image",
    images.map((i) => i.publicId),
    null,
  );
  const total = (publicId: string): number =>
    lovedTotal(state.get(publicId)?.counts ?? {});
  return [...images].sort((a, b) => total(b.publicId) - total(a.publicId));
}

function toNeighbour(row: { publicId: string; tileUrl: string; viewUrl: string }): Neighbour {
  return { publicId: row.publicId, tileUrl: row.tileUrl, viewUrl: row.viewUrl };
}

/** The filmstrip's / arrows' link for one neighbour — the origin rides along so
 *  paging never silently changes shelves. */
export function neighbourHref(publicId: string, origin: ImageOrigin): string {
  return publishedImageUrl(publicId, origin);
}
