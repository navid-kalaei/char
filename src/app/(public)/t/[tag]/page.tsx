import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import { redirectToCanonical } from "@/lib/community/canonical";
import { firstValue, withParam } from "@/lib/url-params";
import { listPublicCharacters } from "@/lib/characters/public-library";
import { listCatalog } from "@/lib/characters/published-catalog";
import type { Character } from "@/lib/characters/characters";
import { type GalleryTile } from "@/lib/community/gallery";
import {
  listTagImages,
  TAG_CHARACTER_CAP,
  TAG_IMAGE_CAP,
} from "@/lib/community/image-neighbourhood";
import { displayTags, hasTagKey, relatedTags, tagLabel } from "@/lib/community/tags";
import { TAG_SEGMENTS, TAG_SEGMENT_LABELS, tagKey, type TagSegment } from "@/lib/community/types";
import { compactCount } from "@/lib/utils";
import { parseTagSegment } from "@/lib/community/validators";
import { characterUrl, tagUrl } from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import { PublicShell } from "@/components/public-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { TagChip } from "@/components/community/tag-chip";
import { ImageTile } from "@/components/community/image-tile";
import { FilterChip } from "@/components/community/filter-chip";
import { avatarSized } from "@/lib/api-urls";
import { effectivePrice, type PriceView } from "@/lib/community/character-pricing";
import { PriceTag } from "@/components/community/price-tag";
import { nowMs } from "@/lib/now";
import { AVATAR_TILE_WIDTH } from "@/lib/images/avatar-sizes";

/**
 * `/t/[tag]` — tag browse (community §7, retention wireframe §4).
 *
 * Every tag chip on the platform routes here, so this page is the one that must
 * never be behind a launch flag: a flag that turned those chips into dead links
 * would be worse than not having the page (owner call 2026-07-28 — only
 * `/i` is env-gated).
 *
 * A tag has NO TABLE. It is a string on a published character's card (or its
 * catalog `tags_override`), so "what is under #tsundere" is answered by
 * filtering the already-cached public catalog — no query, no index, no write
 * path, and nothing to keep in sync. Images have no tags at all: an image is
 * under a tag because the CHARACTER it depicts is, which is also the honest
 * reading of "1.4k images" in the wireframe's header.
 *
 * Identity is `tagKey()` — lowercase, alphanumerics only — so "Sci-Fi",
 * "sci fi" and "SciFi" are one page. A URL carrying any other spelling 308s to
 * the canonical one, the same id-canonical posture §7.1 gives slugs.
 */

export const dynamic = "force-dynamic";

/** How many of each kind a tag page renders. Long-tail pages are small; a
 *  runaway tag is capped with the cap disclosed. The two caps and the image read
 *  itself now live in `image-neighbourhood.ts`, because the image page has to
 *  reproduce this EXACT shelf for its filmstrip — one function, so a cap change
 *  can never desync the grid from the strip (rule 3).
 *  ponytail: flat caps, no paging — the same call the 5c gallery and the 4b
 *  comment list made. Paging arrives when a real tag passes them. */
const CHARACTER_CAP = TAG_CHARACTER_CAP;
const IMAGE_CAP = TAG_IMAGE_CAP;

/** Below this many items a tag page is thin content — §8.1's ONE legitimate use
 *  of noindex (never for adult content, only for pages with nothing on them). */
const INDEXABLE_MIN_ITEMS = 3;

type PageProps = {
  params: Promise<{ tag: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

interface TagView {
  key: string;
  label: string;
  characters: Character[];
  images: GalleryTile[];
  related: string[];
  /** Total live public characters — the "related tags" fallback pool. */
  characterTotal: number;
  /** Chats started per public id — §4a's character-cell stat. The catalog row
   *  carries it; `listPublicCharacters` maps it away, so this is the same live
   *  catalog scan read once more, not a new query. */
  chatCounts: Map<string, number>;
  /** What each PAID character costs right now, by public id (free ones are
   *  absent) — from the same catalog scan. */
  prices: Map<string, PriceView>;
}

/**
 * Everything the page and its metadata need, resolved once per request.
 * `null` = the path segment was not a usable tag key (crawler garbage), which
 * is a 404 rather than an empty tag page: an empty tag page is a real answer
 * about a real tag, and "%E0%A4%A" is not a tag.
 */
const resolveTag = cache(async (rawParam: string): Promise<TagView | null> => {
  let raw: string;
  try {
    raw = decodeURIComponent(rawParam);
  } catch {
    return null; // crawler garbage must 404, not URIError into a 500
  }
  const key = tagKey(raw);
  if (!key) return null;

  const all = await listPublicCharacters();
  const characters = all.filter((c) => hasTagKey(c, key)).slice(0, CHARACTER_CAP);
  // Images ride the characters (one indexed read, not a tag → image join no
  // schema supports) — and through the SAME function the image page's filmstrip
  // calls, so the strip is this grid.
  const [images, catalog] = await Promise.all([listTagImages(key), listCatalog()]);
  const now = nowMs();
  return {
    chatCounts: new Map(catalog.map((e) => [e.publicId, e.chatStartedCount])),
    // Paid characters only: what each costs right now.
    prices: new Map(
      catalog.flatMap((e) => {
        const price = effectivePrice(e, now);
        return price ? [[e.publicId, price] as const] : [];
      }),
    ),
    key,
    label: tagLabel(key, characters.length > 0 ? characters : all),
    characters,
    images,
    related: relatedTags(key, characters, all),
    characterTotal: all.length,
  };
});

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const view = await resolveTag((await props.params).tag);
  if (!view) return { title: "Tag · Char" };
  const items = view.characters.length + view.images.length;
  return {
    title: `#${view.label} · Char`,
    description: `Public characters and images tagged ${view.label}.`,
    alternates: { canonical: tagUrl(view.key) },
    // §8.1: noindex is a THIN-CONTENT tool here, never a content-rating one.
    ...(items < INDEXABLE_MIN_ITEMS ? { robots: { index: false } } : {}),
    // A sparse tag still gets a card: `noindex` is about SEARCH, a card is about
    // the link someone just pasted. A tag matching nothing resolves to no card
    // at all inside the route (slice 8).
    ...ogMetadata("t", view.key),
  };
}

export default async function TagPage(props: PageProps) {
  const { tag } = await props.params;
  const view = await resolveTag(tag);
  if (!view) notFound();
  // One tag, one URL: any other spelling (mixed case, punctuation, an encoded
  // space) redirects to the canonical key instead of rendering a duplicate.
  // §11.9: the normalization 308 carries the whole query — `/t/Sci-Fi?tab=images`
  // used to land on `/t/sci-fi` silently reset to "all".
  const searchParams = await props.searchParams;
  if (tag !== view.key) redirectToCanonical(tagUrl(view.key), searchParams);

  const segment = parseTagSegment(firstValue(searchParams.tab));

  const showCharacters = segment !== "images";
  const showImages = segment !== "characters";
  const cells = interleave(
    showCharacters ? view.characters : [],
    showImages ? view.images : [],
  );

  return (
    <PublicShell>
      <TrackEntityView
        entity={{
          entity_kind: "tag",
          entity_id: view.key,
          entity_name: view.label,
          creator_handle: null,
        }}
      />
      <main className="mx-auto w-full max-w-6xl px-4 pb-16 pt-6 sm:pt-8 lg:px-8">
        <Link
          href="/"
          className="font-mono text-[10px] text-muted-foreground/70 transition-colors hover:text-foreground"
        >
          ‹ back to Discover
        </Link>

        {/* §4a: the tag name in the link blue — a tag is a place you arrived at by
            following one, and the blue is what says so. */}
        <header className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-primary">#{view.label}</h1>
          <p className="font-mono text-[10px] text-muted-foreground/70">
            {/* One text node: React splits interpolations with comment markers,
                which a screen reader reads as three fragments. */}
            {`${count(view.characters.length, "character")} · ${count(view.images.length, "image")}`}
          </p>
        </header>

        <nav aria-label="Filter" className="mt-4 flex gap-2 border-b border-border pb-3">
          {TAG_SEGMENTS.map((option) => (
            <FilterChip
              key={option}
              href={
                withParam(tagUrl(view.key), "tab", option === "all" ? null : option)
              }
              active={option === segment}
              // §4b: a segment with nothing behind it DIMS rather than lying —
              // and stays clickable, so its own honest empty state is reachable.
              dim={
                (option === "characters" && view.characters.length === 0) ||
                (option === "images" && view.images.length === 0)
              }
            >
              {TAG_SEGMENT_LABELS[option]}
            </FilterChip>
          ))}
        </nav>

        {cells.length > 0 ? (
          <div className="mt-6 columns-2 gap-3 sm:columns-3 lg:columns-4">
            {cells.map((cell) =>
              cell.kind === "character" ? (
                <CharacterCell
                  key={`c:${cell.character.id}`}
                  character={cell.character}
                  chats={view.chatCounts.get(cell.character.id) ?? 0}
                  price={view.prices.get(cell.character.id) ?? null}
                />
              ) : (
                <ImageTile
                  key={`i:${cell.tile.publicId}`}
                  tile={cell.tile}
                  name={nameFor(cell.tile, view.characters)}
                  origin={{ kind: "tag", tag: view.key }}
                />
              ),
            )}
          </div>
        ) : null}

        {/* Wireframe §4b: a sparse tag shows what it HAS, is honest about what it
            lacks, and offers a live neighbour instead of a dead end. */}
        {isSparse(view, segment) ? (
          <div className="mt-6 rounded-xl border border-dashed border-border bg-secondary/20 px-6 py-8 text-center">
            <p className="mx-auto max-w-sm text-sm leading-relaxed text-muted-foreground">
              {sparseCopy(view, segment)}
            </p>
            {view.related.length > 0 ? (
              <ul className="mt-4 flex flex-wrap justify-center gap-1.5">
                {view.related.map((t) => (
                  <li key={t}>
                    <TagChip tag={t} />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {view.characters.length === CHARACTER_CAP || view.images.length === IMAGE_CAP ? (
          <p className="mt-4 text-[11px] text-muted-foreground/70">
            Showing the top {CHARACTER_CAP} characters and {IMAGE_CAP} images for this tag.
          </p>
        ) : null}
      </main>
    </PublicShell>
  );
}

// ── Mixed grid (wireframe §4a: "a tag reads as a place, not two lists") ───────

type Cell =
  | { kind: "character"; character: Character }
  | { kind: "image"; tile: GalleryTile };

/**
 * Interleave characters and images into ONE masonry — roughly one character per
 * two images while both last, then whatever remains. Deterministic (no
 * randomness: the same URL must render the same page for a crawler and for the
 * visitor it sent).
 */
function interleave(characters: Character[], images: GalleryTile[]): Cell[] {
  const cells: Cell[] = [];
  let ci = 0;
  let ii = 0;
  while (ci < characters.length || ii < images.length) {
    const character = characters[ci];
    if (character) {
      cells.push({ kind: "character", character });
      ci += 1;
    }
    for (let k = 0; k < 2; k++) {
      const tile = images[ii];
      if (!tile) break;
      cells.push({ kind: "image", tile });
      ii += 1;
    }
  }
  return cells;
}

function nameFor(tile: GalleryTile, characters: Character[]): string | undefined {
  return characters.find((c) => c.id === tile.characterPublicId)?.name;
}

/** Characters are BORDERED with a name and a stat; images are borderless art
 *  (§4a) — the border is what tells the two apart at a glance in one mixed
 *  grid, and the "char ·" meta line names which is which in words. */
function CharacterCell({
  character,
  chats,
  price,
}: {
  character: Character;
  chats: number;
  price: PriceView | null;
}) {
  const tags = displayTags(character.tags).slice(0, 2);
  return (
    <Link
      href={characterUrl(character.id, character.name)}
      className="relative mb-3 block break-inside-avoid overflow-hidden rounded-md border border-border bg-card transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      {price ? <PriceTag price={price} className="absolute right-1.5 top-1.5" /> : null}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={avatarSized(character.avatarPath, AVATAR_TILE_WIDTH)}
        alt={character.name}
        loading="lazy"
        className="aspect-3/4 w-full object-cover object-top"
      />
      <div className="p-2">
        <p className="truncate text-[11.5px] font-semibold">{character.name}</p>
        <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
          {chats > 0
            ? `char · ${compactCount(chats)} ${chats === 1 ? "chat" : "chats"}`
            : tags.length
              ? `char · ${tags.join(" · ")}`
              : "char"}
        </p>
      </div>
    </Link>
  );
}

function count(n: number, noun: string): string {
  return `${n} ${n === 1 ? noun : `${noun}s`}`;
}

/** The sparse block shows whenever the ACTIVE segment has a hole to explain —
 *  including a fully-empty tag, where it is the only thing on the page. */
function isSparse(view: TagView, segment: TagSegment): boolean {
  switch (segment) {
    case "characters":
      return view.characters.length === 0;
    case "images":
      return view.images.length === 0;
    case "all":
      return view.characters.length === 0 || view.images.length === 0;
  }
}

function sparseCopy(view: TagView, segment: TagSegment): string {
  const tag = `#${view.label}`;
  if (view.characters.length === 0 && view.images.length === 0) {
    return `Nothing under ${tag} yet. Publish a character with this tag to start it off, or explore a related one.`;
  }
  if (segment === "characters") return `No characters under ${tag} yet — but its images are worth a look.`;
  if (segment === "images" || view.images.length === 0) {
    return `Not much under ${tag} yet — no images at all. Be the first to publish one, or explore a related tag.`;
  }
  return `No characters under ${tag} yet. Explore a related tag.`;
}
