/**
 * Tags, as a browse dimension (community slice 6c, retention wireframe §4).
 *
 * PURE and client-safe on purpose: a tag has no table. It is a string on a
 * published character's card (or its catalog `tags_override`), so "what is under
 * #tsundere" is answered by filtering the already-cached public catalog rather
 * than by a query — and everything here is therefore testable without a
 * database, and importable from a client chip.
 *
 * Identity is `tagKey()` (types.ts): lowercase, alphanumerics only. One tag, one
 * URL, one page — see `tagUrl()`.
 */

import { tagKey } from "@/lib/community/types";

/**
 * Platform / format / model tags that ride along on imported cards but make poor
 * discovery doorways (a "ROOT" or "GPT4" chip tells a browser nothing). Matched
 * on the normalized key.
 *
 * Moved here from the Discover page in 6c: it now governs THREE surfaces (which
 * chips Discover offers, which tags a character page links, and which tags get a
 * `/t/[tag]` page worth indexing), and three copies of a stoplist is three ways
 * to disagree about what a tag is for.
 */
export const TAG_STOPLIST = new Set([
  "tavern",
  "root",
  "oai",
  "cai",
  "gpt4",
  "gpt",
  "sfw",
  "nsfw",
  "meta",
  "helpers",
  "english",
  "ai",
  "v2alternategreetings",
  "expressions",
]);

/** True when a tag is a real discovery doorway (non-empty, not stoplisted). */
export function isBrowsableTag(raw: string): boolean {
  const key = tagKey(raw);
  return Boolean(key) && !TAG_STOPLIST.has(key);
}

/** A card's display-worthy tags — the stoplisted platform noise dropped. */
export function displayTags(tags: string[]): string[] {
  return tags.filter(isBrowsableTag);
}

/** Anything carrying tags that a tag page can group over. */
export interface Taggable {
  tags: string[];
}

/** Whether an item carries a given tag key (any spelling). */
export function hasTagKey(item: Taggable, key: string): boolean {
  return item.tags.some((t) => tagKey(t) === key);
}

/**
 * The display spelling for a tag key: the most common spelling among the items
 * that carry it, ties broken alphabetically so the header is stable between
 * renders. Nothing is stored — a tag page for a key nobody uses falls back to
 * the key itself, which is exactly what an empty tag should show.
 */
export function tagLabel(key: string, items: Taggable[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const t of item.tags) {
      if (tagKey(t) !== key) continue;
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return best?.[0] ?? key;
}

/**
 * The most-used browsable tags across a set of items, most popular first —
 * Discover's filter chip row, and the tag page's "related tags" when it is given
 * the items that CO-OCCUR with a tag (`exclude` drops the tag itself).
 *
 * Counted once per ITEM: a card that spells the same tag twice ("Sci-Fi",
 * "sci fi") is one vote, not two, or a sloppily-tagged card outranks a popular
 * theme. The label is the first spelling seen — display never normalizes.
 */
export function popularTags(items: Taggable[], limit: number, exclude?: string): string[] {
  const counts = new Map<string, { label: string; n: number }>();
  for (const item of items) {
    const seen = new Set<string>();
    for (const t of item.tags) {
      const k = tagKey(t);
      if (!k || k === exclude || TAG_STOPLIST.has(k) || seen.has(k)) continue;
      seen.add(k);
      const bucket = counts.get(k);
      if (bucket) bucket.n += 1;
      else counts.set(k, { label: t, n: 1 });
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map((b) => b.label);
}

/**
 * Related tags for the sparse-tag state (wireframe §4b): the tags that co-occur
 * most often with this one, so a dead end offers a live neighbour instead of a
 * shrug. Falls back to the platform's most-used tags when the tag has nothing to
 * co-occur with (a fully-empty tag — §4b's "0/0" case).
 */
export function relatedTags(key: string, matched: Taggable[], all: Taggable[], limit = 6): string[] {
  return popularTags(matched.length > 0 ? matched : all, limit, key);
}
