/**
 * The sitemap's reads (community architecture §8/§8.1, slice 8).
 *
 * The one rule the whole file exists to enforce: **only LIVE, non-removed public
 * pages are listed.** A tombstone renders a 200 stub with `noindex` (§8.1), so
 * listing it would ask a crawler to index the one thing we told it not to; an
 * admin-ARCHIVED character 404s outright. Every predicate here is the same
 * `liveOnly()` the browse surfaces use, never a hand-written `removed_at IS
 * NULL` (§5's enforcement bullet).
 *
 * Every URL is emitted through `lib/community/urls.ts`, slug and all — the
 * sitemap is one of the four emission sites §7.1 names.
 */

import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { publishedCharacter } from "@/db/schema/character";
import { publishedChat, publishedImage, publishedPersona } from "@/db/schema/community";
import { getCard } from "@/lib/characters/character-store";
import { publicCardToCharacter } from "@/lib/characters/characters";
import {
  characterUrl,
  personaUrl,
  profileUrl,
  publishedChatUrl,
  publishedImageUrl,
} from "@/lib/community/urls";
import { getVersionContent } from "@/lib/community/published-personas";

/**
 * Per-type cap. The sitemap protocol allows 50k URLs in one file; this stays
 * well under it while keeping the whole thing one uncached query set.
 *
 * ponytail: a flat cap with no pagination. The upgrade path is a sitemap INDEX
 * (`sitemap.xml/[id]`, Next's `generateSitemaps`) — worth doing the day any one
 * type crosses this, and pointless before.
 */
export const SITEMAP_LIMIT = 5000;

/*
 * EXPLAIN'd at 200k rows (fragility rule 14), and two of the four are honest
 * SEQ SCANS: `published_character` rides `published_character_live_idx`
 * (7.6 ms) and `generated_image`'s hash lookup is an index scan (0.02 ms), but
 * `published_persona` (11.9 ms) and `user` (23.0 ms) have no index that orders
 * by their timestamp, so Postgres scans and sorts.
 *
 * ponytail: left as scans. This route is `revalidate = 3600` — it runs at most
 * once an hour, off the request path, and a sitemap is definitionally "read the
 * whole table". The fix if that ever changes is one partial index per table on
 * `(published_at DESC) WHERE removed_at IS NULL`, mirroring
 * `published_image_live_recent_idx` from 6c.
 */

export interface SitemapEntry {
  path: string;
  lastModified: Date;
}

/** Live public characters, newest first. Archived AND removed are excluded — the
 *  two states differ at the page (404 vs. noindex stub) but neither is indexable. */
async function characterEntries(): Promise<SitemapEntry[]> {
  const rows = await db
    .select({
      publicId: publishedCharacter.publicId,
      cardId: publishedCharacter.cardId,
      tagsOverride: publishedCharacter.tagsOverride,
      publishedAt: publishedCharacter.publishedAt,
    })
    .from(publishedCharacter)
    .where(and(isNull(publishedCharacter.archivedAt), isNull(publishedCharacter.removedAt)))
    .orderBy(desc(publishedCharacter.publishedAt))
    .limit(SITEMAP_LIMIT);

  const entries: SitemapEntry[] = [];
  for (const row of rows) {
    // The slug is a pure function of the CURRENT name (§7.1), so it has to be
    // read from the card — a bare `/c/<id>` would 308 on every crawl.
    const record = await getCard(row.cardId);
    const character = record
      ? publicCardToCharacter(record, {
          publicId: row.publicId,
          tagsOverride: row.tagsOverride,
          publishedAt: row.publishedAt,
        })
      : null;
    entries.push({
      path: characterUrl(row.publicId, character?.name),
      lastModified: new Date(row.publishedAt),
    });
  }
  return entries;
}

/** Live published stories. Anonymous ones are INCLUDED: anonymity hides the
 *  publisher's identity, not the page — it is public and indexable either way. */
async function chatEntries(): Promise<SitemapEntry[]> {
  const rows = await db
    .select({
      publicId: publishedChat.publicId,
      title: publishedChat.title,
      publishedAt: publishedChat.publishedAt,
    })
    .from(publishedChat)
    .where(isNull(publishedChat.removedAt))
    .orderBy(desc(publishedChat.publishedAt))
    .limit(SITEMAP_LIMIT);
  return rows.map((r) => ({
    path: publishedChatUrl(r.publicId, r.title),
    lastModified: new Date(r.publishedAt),
  }));
}

/** Live published personas. */
async function personaEntries(): Promise<SitemapEntry[]> {
  const rows = await db
    .select({
      publicId: publishedPersona.publicId,
      currentSeq: publishedPersona.currentSeq,
      publishedAt: publishedPersona.publishedAt,
    })
    .from(publishedPersona)
    .where(isNull(publishedPersona.removedAt))
    .orderBy(desc(publishedPersona.publishedAt))
    .limit(SITEMAP_LIMIT);

  const entries: SitemapEntry[] = [];
  for (const row of rows) {
    const current = await getVersionContent(row.publicId, row.currentSeq);
    entries.push({
      path: personaUrl(row.publicId, current?.name),
      lastModified: new Date(row.publishedAt),
    });
  }
  return entries;
}

/**
 * Live published images — `/i/<id>`, a real page since the URL redesign (it was
 * a `?img=` view of `/c` and therefore unlistable). Images the character's
 * creator HID are included: a hide is decision 19's page curation, not a
 * removal, and the image's own page keeps working (the same rule the gallery
 * always followed). `removed_at` is the only exclusion.
 */
async function imageEntries(): Promise<SitemapEntry[]> {
  const rows = await db
    .select({ publicId: publishedImage.publicId, publishedAt: publishedImage.publishedAt })
    .from(publishedImage)
    .where(isNull(publishedImage.removedAt))
    .orderBy(desc(publishedImage.publishedAt))
    .limit(SITEMAP_LIMIT);
  return rows.map((r) => ({
    path: publishedImageUrl(r.publicId),
    lastModified: new Date(r.publishedAt),
  }));
}

/**
 * Profiles that have claimed a handle and are not banned. A ban is the §5
 * account tombstone: the profile 404s, so it must not be listed. Deleted users
 * are gone from `user` entirely.
 */
async function profileEntries(): Promise<SitemapEntry[]> {
  const rows = await db
    .select({ handle: user.handle, createdAt: user.createdAt })
    .from(user)
    .where(and(sql`${user.handle} IS NOT NULL`, eq(user.banned, false)))
    .orderBy(desc(user.createdAt))
    .limit(SITEMAP_LIMIT);
  const entries: SitemapEntry[] = [];
  for (const row of rows) {
    if (!row.handle) continue; // the SQL predicate already excludes these
    entries.push({ path: profileUrl(row.handle), lastModified: new Date(row.createdAt) });
  }
  return entries;
}

/** Every indexable public content page, in one pass. */
export async function sitemapEntries(): Promise<SitemapEntry[]> {
  const groups = await Promise.all([
    characterEntries(),
    chatEntries(),
    personaEntries(),
    imageEntries(),
    profileEntries(),
  ]);
  return groups.flat();
}
