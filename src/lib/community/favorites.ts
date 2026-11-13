/**
 * Favorites (community architecture §4, Epic G, slice 6a) — the PRIVATE save.
 *
 * The reaction's mirror image, and the whole point is what is *missing* here:
 *
 *  1. **No count, anywhere.** There is deliberately no `countFavorites` and no
 *     "who favorited this" query in this module. A creator can never learn that
 *     their character was saved 40 times, because nothing computes it. The
 *     table's PK leads with `user_id` (unlike `reaction`, which leads with the
 *     target), so such a query would have to scan — the invariant is structural,
 *     not a rule someone has to remember.
 *  2. **No notification.** Toggling writes exactly one row and returns.
 *  3. **Every read is `userId`-scoped** (fragility rule 6) — a favorite is
 *     private user data that happens to point at a public id.
 *
 * The tab listings join back to the `published_*` tables so a tombstoned or
 * removed target drops out of the list without the row needing a cascade
 * (§5: "reactions/comments/favorites on a tombstoned target are retained rows
 * but unreachable").
 */

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, favorite, publishedChat, publishedImage, publishedCharacter } from "@/db/index";
import { publishedCardColumns, toPublishedCards } from "@/lib/characters/published-cards";
import { formatPriceUsd } from "@/lib/community/character-pricing";
import { imageTilePath } from "@/lib/images/urls";
import { publishedChatUrl, publishedImageUrl } from "@/lib/community/urls";
import { type FavoriteTargetKind } from "@/lib/community/types";
import { assertNever } from "@/lib/utils";
import { nowMs } from "@/lib/now";
import { publicAvatarApi } from "@/lib/api-urls";
import { AVATAR_TILE_WIDTH } from "@/lib/images/avatar-sizes";

export interface FavoriteTarget {
  kind: FavoriteTargetKind;
  /** The target's PUBLIC id — never a private row id. */
  id: string;
}

/** Is this target in the viewer's favorites? `null` viewer = never. */
export async function isFavorited(
  userId: string | null,
  target: FavoriteTarget,
): Promise<boolean> {
  if (!userId) return false;
  const rows = await db
    .select({ one: sql`1` })
    .from(favorite)
    .where(
      and(
        eq(favorite.userId, userId),
        eq(favorite.targetKind, target.kind),
        eq(favorite.targetId, target.id),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Which of these targets the viewer has already saved — one indexed read for a
 * whole grid (Discover's card menus need "Save for later" vs "Saved" per card,
 * and N round-trips for N cards is not a browse page).
 *
 * Still every-read-is-userId-scoped (rule 6) and still countless: it answers
 * only about the CALLER's own rows, and the PK leads with `user_id`, so this is
 * a prefix scan of one user's favorites, never a scan of a target's savers.
 */
export async function favoritedTargetIds(
  userId: string | null,
  kind: FavoriteTargetKind,
  ids: string[],
): Promise<Set<string>> {
  if (!userId || ids.length === 0) return new Set();
  const rows = await db
    .select({ targetId: favorite.targetId })
    .from(favorite)
    .where(
      and(
        eq(favorite.userId, userId),
        eq(favorite.targetKind, kind),
        inArray(favorite.targetId, ids),
      ),
    );
  return new Set(rows.map((r) => r.targetId));
}

/**
 * Toggle one (viewer, target) favorite; returns the resulting state. Same
 * insert-or-delete shape as `toggleReaction`: the INSERT's own conflict is what
 * says "already saved", so two taps can never both decide "not saved yet".
 */
export async function toggleFavorite(
  userId: string,
  target: FavoriteTarget,
): Promise<{ favorited: boolean }> {
  const inserted = await db
    .insert(favorite)
    .values({ userId, targetKind: target.kind, targetId: target.id, at: nowMs() })
    .onConflictDoNothing()
    .returning({ at: favorite.at });

  if (inserted.length > 0) return { favorited: true };

  await db
    .delete(favorite)
    .where(
      and(
        eq(favorite.userId, userId),
        eq(favorite.targetKind, target.kind),
        eq(favorite.targetId, target.id),
      ),
    );
  return { favorited: false };
}

/** One card on the /favorites page — the same shape whatever the tab. */
export interface FavoriteCard {
  targetId: string;
  title: string;
  /** Second line: the creator-ish context ("by @…" is resolved by the page). */
  subtitle: string;
  /** Where the card goes. */
  href: string;
  /** Art, when the kind has any. */
  imageUrl: string | null;
  savedAt: number;
}

/**
 * How many of one kind the tab shows. Deliberately capped and DISCLOSED by the
 * page rather than paginated in v1 — same posture as the gallery's 24 and the
 * comment root's 100.
 */
export const FAVORITES_PER_TAB = 60;

/**
 * One tab's cards, newest-saved first, LIVE targets only. One query per kind:
 * an index scan of this user's rows of that kind (favorite_user_recent_idx)
 * joined to the target table, which both resolves the display fields and drops
 * anything tombstoned/archived — so a removed item silently leaves the list.
 */
export async function listFavorites(
  userId: string,
  kind: FavoriteTargetKind,
): Promise<FavoriteCard[]> {
  switch (kind) {
    case "character": {
      // Same shape every "list of published characters" surface uses — the name
      // lives in the card bytes, so `toPublishedCards` resolves it (and drops a
      // row whose card is missing, exactly as Discover and the profile do).
      const rows = await db
        .select({ ...publishedCardColumns, savedAt: favorite.at })
        .from(favorite)
        .innerJoin(publishedCharacter, eq(publishedCharacter.publicId, favorite.targetId))
        .where(
          and(
            eq(favorite.userId, userId),
            eq(favorite.targetKind, "character"),
            isNull(publishedCharacter.removedAt),
            isNull(publishedCharacter.archivedAt),
          ),
        )
        .orderBy(desc(favorite.at))
        .limit(FAVORITES_PER_TAB);
      const savedAt = new Map(rows.map((r) => [r.publicId, r.savedAt]));
      const cards = await toPublishedCards(rows);
      return cards.map((c) => ({
        targetId: c.publicId,
        title: c.name,
        // A paid character says so first; the cell has one line of text.
        subtitle: [
          c.price ? formatPriceUsd(c.price.priceMicro) : "",
          c.chatStartedCount > 0 ? `${c.chatStartedCount} chats` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        href: c.url,
        // Polymorphic `imageUrl` (the cell can't tell an avatar from an image);
        // the favorites cell is a fixed 200×150 box, so the tier is chosen
        // here: the tile.
        imageUrl: publicAvatarApi(c.cardId, AVATAR_TILE_WIDTH),
        savedAt: savedAt.get(c.publicId) ?? c.publishedAt,
      }));
    }
    case "chat": {
      const rows = await db
        .select({
          targetId: favorite.targetId,
          savedAt: favorite.at,
          title: publishedChat.title,
          characterName: publishedChat.characterName,
          messageCount: publishedChat.messageCount,
        })
        .from(favorite)
        .innerJoin(publishedChat, eq(publishedChat.publicId, favorite.targetId))
        .where(
          and(
            eq(favorite.userId, userId),
            eq(favorite.targetKind, "chat"),
            isNull(publishedChat.removedAt),
          ),
        )
        .orderBy(desc(favorite.at))
        .limit(FAVORITES_PER_TAB);
      return rows.map((r) => ({
        targetId: r.targetId,
        title: r.title,
        subtitle: `${r.characterName} · ${r.messageCount} ${r.messageCount === 1 ? "message" : "messages"}`,
        href: publishedChatUrl(r.targetId, r.title),
        imageUrl: null,
        savedAt: r.savedAt,
      }));
    }
    case "image": {
      const rows = await db
        .select({
          targetId: favorite.targetId,
          savedAt: favorite.at,
          hash: publishedImage.hash,
          characterPublicId: publishedImage.characterPublicId,
        })
        .from(favorite)
        .innerJoin(publishedImage, eq(publishedImage.publicId, favorite.targetId))
        .where(
          and(
            eq(favorite.userId, userId),
            eq(favorite.targetKind, "image"),
            isNull(publishedImage.removedAt),
          ),
        )
        .orderBy(desc(favorite.at))
        .limit(FAVORITES_PER_TAB);
      return rows.map((r) => ({
        targetId: r.targetId,
        title: "Image",
        subtitle: "",
        // The lightbox is a VIEW of the character page (§3.3), not its own route.
        href: publishedImageUrl(r.targetId),
        // RELATIVE tile path (the 200×150 favorites cell): the absolute master
        // `imageUrl()` broke on any host that differs from the configured
        // origin (the inbox had the same bug) and shipped a ~6 MB PNG per cell.
        imageUrl: imageTilePath(r.hash),
        savedAt: r.savedAt,
      }));
    }
    default:
      return assertNever(kind);
  }
}
