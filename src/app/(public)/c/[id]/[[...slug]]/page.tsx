import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound, permanentRedirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import {
  getPublishedCharacterRow,
  listCharacterVersions,
  type PublishedCharacterRow,
} from "@/lib/characters/published-catalog";
import { getCard } from "@/lib/characters/character-store";
import { publicCardToCharacter, type Character } from "@/lib/characters/characters";
import { attributionUsers } from "@/lib/community/profiles";
import { readReactions } from "@/lib/community/reactions";
import { isFavorited } from "@/lib/community/favorites";
import { recordView, viewContext } from "@/lib/community/views";
import { listPublishedChatsForCharacter } from "@/lib/community/published-chats";
import {
  familyStats,
  lineageAncestors,
  listRemixes,
  LINEAGE_VISIBLE,
} from "@/lib/community/remix";
import {
  countGalleryImages,
  getPublishedImage,
  listGalleryImages,
  type PublishedImageRow,
} from "@/lib/community/published-images";
import {
  listHighlights,
  parseHighlightSort,
  HIGHLIGHT_SORTS,
  HIGHLIGHT_SORT_LABELS,
} from "@/lib/community/highlights";
import { findLineageByAnyCard } from "@/lib/characters/character-store";
import { getActivePersona } from "@/lib/personas/personas";
import { readReactionsForTargets, EMPTY_REACTIONS } from "@/lib/community/reactions";
import {
  characterImageUrl,
  characterUrl,
  ogImageUrl,
  publishedChatUrl,
  slugify,
  startChatUrl,
} from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import type { EntityViewProps } from "@/lib/community/analytics";
import { ShareSheet } from "@/components/community/share-sheet";
import {
  PUBLISHED_CHAT_SORTS,
  PUBLISHED_CHAT_SORT_LABELS,
  type CommentSort,
} from "@/lib/community/types";
import { parseCommentSort, parsePublishedChatSort } from "@/lib/community/validators";
import { BranchFromHere } from "@/components/community/fork-chat";
import { DeletePublishedImage, ImageHideToggle } from "@/components/community/image-controls";
import { assertNever } from "@/lib/utils";
import { PublicShell } from "@/components/public-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { FavoriteStar } from "@/components/community/favorite-star";
import { AttributionChip, type Attribution } from "@/components/community/attribution-chip";
import { Tombstone } from "@/components/community/tombstone";
import { ReactionBar } from "@/components/community/reaction-bar";
import { RemixBadge } from "@/components/community/remix-badge";
import { RemixCta } from "@/components/community/remix-character";
import { ReportMenu } from "@/components/community/report-modal";
import { Comments } from "@/components/community/comments";
import { TagChip } from "@/components/community/tag-chip";
import { displayTags } from "@/lib/community/tags";

/**
 * The public character page — `/c/[id]` (community §3.1/§7, character wireframe
 * §01–§03), on the slice-1b public-page template: (public) route group (18+
 * lockout → onboarding gates + the root ConsentGate overlay inherited), ALL
 * content server-rendered (§8.1 — this is the long-tail text that ranks),
 * id-canonical metadata, TrackEntityView.
 *
 * It is the anchor surface: the wireframe's whole reading order exists to get a
 * visitor into a chat within ten seconds, so identity + Start chat come first and
 * the archival material (versions) comes last.
 *
 * Slice 5a builds hero → about → public chats → versions → comments. Deliberately
 * ABSENT rather than stubbed: the gallery and message highlights (5c), and the
 * remix CTA, remix badge and lineage shelf (5b) — an empty section that can't be
 * filled yet teaches nothing and reads as broken.
 */

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ id: string; slug?: string[] }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

/** The published row, INCLUDING tombstoned ones (the page renders their stub). */
const resolveCharacter = cache(async (rawParam: string): Promise<PublishedCharacterRow | null> => {
  let raw: string;
  try {
    raw = decodeURIComponent(rawParam);
  } catch {
    return null; // crawler garbage must 404, not URIError into a 500
  }
  return getPublishedCharacterRow(raw);
});

/** The card a live publication currently points at, as a display Character. */
const resolveCard = cache(async (row: PublishedCharacterRow): Promise<Character | null> => {
  const record = await getCard(row.cardId);
  if (!record) return null;
  return publicCardToCharacter(record, {
    publicId: row.publicId,
    tagsOverride: row.tagsOverride,
    publishedAt: row.publishedAt,
  });
});

/** The `?img=` lightbox's subject, when the URL names one that belongs to THIS
 *  character. A foreign or unknown id is nothing — the page 404s rather than
 *  quietly showing the character page, so a bad share link says so. */
const resolveLightbox = cache(
  async (characterPublicId: string, imageId: string | undefined) => {
    if (!imageId) return null;
    const image = await getPublishedImage(imageId);
    return image && image.characterPublicId === characterPublicId ? image : null;
  },
);

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { id } = await props.params;
  const row = await resolveCharacter(id);
  // notFound() HERE, not only in the page body — the public-page template's
  // streaming rule (community-profile.md): the status line must be decided
  // before the first flush.
  if (!row || row.archived) notFound();
  if (row.removedKind !== null) {
    // §8.1: tombstones are the thin-content noindex case.
    return {
      title: "Removed character · Char",
      robots: { index: false },
      alternates: { canonical: characterUrl(row.publicId) },
    };
  }
  const character = await resolveCard(row);
  if (!character) notFound();
  const blurb = character.shortDescription || character.summary.blurb || character.description;

  // The lightbox is a VIEW of this page (§3.3 has no image route), so it carries
  // its own canonical and title — otherwise every shared image URL would declare
  // the character page as its canonical and collapse into one result.
  const image = await resolveLightbox(row.publicId, firstValue((await props.searchParams).img));
  if (image) {
    return {
      title: `Image of ${character.name} · Char`,
      description: blurb.length > 160 ? `${blurb.slice(0, 157)}…` : blurb,
      alternates: { canonical: characterImageUrl(row.publicId, image.publicId, character.name) },
      // §8.1: a tombstone is the thin-content noindex case, here as everywhere —
      // and it gets NO card either, so a removed image unfurls the site default
      // rather than a preview of what was taken down.
      ...(image.removedKind !== null
        ? { robots: { index: false } }
        : ogMetadata("i", image.publicId)),
    };
  }

  return {
    title: `${character.name} — Character · Char`,
    description: blurb.length > 160 ? `${blurb.slice(0, 157)}…` : blurb,
    alternates: { canonical: characterUrl(row.publicId, character.name) },
    ...ogMetadata("c", row.publicId),
  };
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric" });
const DATE_FORMAT_FULL = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact" });

export default async function CharacterPage(props: PageProps) {
  const { id, slug } = await props.params;
  const row = await resolveCharacter(id);
  // An admin-ARCHIVED row 404s rather than rendering a stub: unpublishing
  // predates the tombstone contract (§3.1 — it is retired as an action) and was
  // never announced to anyone, so there is no chain to keep a link in.
  if (!row || row.archived) notFound();

  if (row.removedKind !== null) {
    return <TombstonedCharacter row={row} removedKind={row.removedKind} />;
  }

  const character = await resolveCard(row);
  if (!character) notFound();

  // §7.1 canonical slug: a pure function of the CURRENT name (a rename moves the
  // canonical; old links 308 here). Query params ride through untouched.
  const expectedSlug = slugify(character.name);
  const givenSlug = (slug ?? []).join("/");
  const canonicalPath = characterUrl(row.publicId, character.name);
  const searchParams = await props.searchParams;
  if (givenSlug !== expectedSlug) permanentRedirect(canonicalPath + queryString(searchParams));

  const chatSort = parsePublishedChatSort(firstValue(searchParams.t));
  const commentSort = parseCommentSort(firstValue(searchParams.c));
  const highlightSort = parseHighlightSort(firstValue(searchParams.h));

  const [versions, creators, session] = await Promise.all([
    listCharacterVersions(row.publicId),
    attributionUsers([row.sourceUserId]),
    getSession(),
  ]);
  const viewerId = session?.user?.id ?? null;

  // The creator sees their HIDDEN images too — that is the A4 management view
  // (decision 19), merged into the page itself rather than living on a separate
  // "Manage gallery" screen: the same grid, plus a toggle per tile.
  const isOwn = viewerId === row.sourceUserId;

  // ── The lightbox (wireframe §04) is a VIEW of this page, keyed by `?img=`.
  //    Deliberately NOT a JS overlay: rendered server-side it is one shareable
  //    URL, crawlable (its comments are the §8.1 long tail), needs no focus trap
  //    to be accessible, and inherits this page's gates and tombstone posture.
  //    An id that isn't one of THIS character's images 404s — a bad share link
  //    must say so rather than silently show the character page.
  //    ponytail: no ‹ › keyboard paging (the wireframe's arrow keys); the prev/
  //    next links are server-rendered <a>s. Add a key handler if readers ask.
  const imageParam = firstValue(searchParams.img);
  if (imageParam !== undefined) {
    const image = await resolveLightbox(row.publicId, imageParam);
    if (!image) notFound();
    return (
      <ImageLightbox
        image={image}
        character={{ name: character.name, publicId: row.publicId, cardId: row.cardId }}
        canonicalPath={canonicalPath}
        viewerId={viewerId}
        isCharacterCreator={isOwn}
        commentSort={commentSort}
      />
    );
  }

  // Slice 6a: the §4 view counter — one per (viewer, character) per 24 h, the
  // creator's own views excluded. Recorded during this render (the page is
  // force-dynamic), which is why "Most viewed" and the stats row below finally
  // read something other than 0.
  const [saved] = await Promise.all([
    isFavorited(viewerId, { kind: "character", id: row.publicId }),
    recordView("character", row.publicId, row.sourceUserId, await viewContext(viewerId)),
  ]);

  const [reactions, chats, ancestors, remixes, family, gallery, galleryTotal, highlights] =
    await Promise.all([
    // Keyed to the CHARACTER, not the version being viewed — same rule as the
    // persona page: a version is a lens on one published thing, and splitting
    // the ranking currency across a timeline nobody browses would fragment it.
      readReactions({ kind: "character", id: row.publicId }, viewerId),
      listPublishedChatsForCharacter(row.publicId, chatSort),
      // Slice 5b (H4): the cross-user tree, distinct from the version history
      // below it (which is this creator's own edits over time).
      lineageAncestors(row.publicId),
      listRemixes(row.publicId),
      familyStats([row.publicId]),
      // Slice 5c: the gallery (§3.3) and the most-reacted moments across this
      // character's public stories (wireframe §01).
      listGalleryImages(row.publicId, isOwn),
      countGalleryImages(row.publicId, isOwn),
      listHighlights(row.publicId, highlightSort),
    ]);
  // Everything the two new sections need, batched: the gallery's per-image
  // reaction totals (one query for the whole grid), the viewer's active persona
  // (whose name the highlights' Branch-from-here confirm shows), and the
  // viewer's own copy of this character — which is what the Publish entry point
  // needs, since publishing an image starts in the STUDIO, and a holder may sit
  // on an older version than the current one.
  const [imageReactions, viewerPersona, viewerLineage] = await Promise.all([
    readReactionsForTargets("image", gallery.map((g) => g.publicId), viewerId),
    viewerId && highlights.length > 0 ? getActivePersona(viewerId) : Promise.resolve(null),
    viewerId && !isOwn
      ? findLineageByAnyCard(viewerId, versions.map((v) => v.cardId))
      : Promise.resolve(null),
  ]);
  const hiddenCount = gallery.filter((g) => g.hidden).length;
  // Tag chips became doorways in 6c; stoplisted platform tags are dropped, so
  // this page and Discover agree on what counts as a browsable tag.
  const browsableTags = displayTags(character.tags);
  const ownLineageId = isOwn ? row.sourceLineageId : (viewerLineage?.id ?? null);
  const studioPath = ownLineageId
    ? `/characters/${encodeURIComponent(ownLineageId)}/images`
    : null;

  // ONE batch lookup for every identity this page renders: story publishers, the
  // remix creators in the shelf, and the original's creator for the badge.
  const others = await attributionUsers([
    ...chats.map((c) => c.publisherUserId).filter((cid): cid is string => cid !== null),
    ...remixes.map((r) => r.sourceUserId),
    ...ancestors.map((a) => a.sourceUserId).filter((uid): uid is string => uid !== null),
  ]);
  const chatPublishers = others;
  /** A handle to credit, or null (missing/banned/handle-less → the name-only or
   *  bare form, never a live link to a 404 profile). */
  const handleOf = (userId: string | null): string | null => {
    if (!userId) return null;
    const u = others.get(userId);
    return u && !u.banned ? u.handle : null;
  };
  // The direct parent — the badge's subject. Deeper ancestors only exist to
  // render the chain.
  const remixOf = ancestors[0] ?? null;

  // Same variant mapping as Discover (§3.1/§5): missing or banned → deleted;
  // no handle yet → legacy, name only.
  const creator = creators.get(row.sourceUserId);
  const attribution: Attribution =
    !creator || creator.banned
      ? { kind: "deleted" }
      : !creator.handle
        ? { kind: "legacy", name: creator.name }
        : { kind: "user", name: creator.name, handle: creator.handle, avatarUrl: creator.avatarUrl };

  const reactionTotal = Object.values(reactions.counts).reduce((a, b) => a + b, 0);
  const stats = (
    [
      // Slice 6a: views are counted now (§4), so the stat is real and joins the
      // row. It leads because it is the broadest signal — every other number
      // here is a subset of the people who looked.
      [row.viewCount, row.viewCount === 1 ? "view" : "views"],
      [row.chatStartedCount, row.chatStartedCount === 1 ? "chat" : "chats"],
      [reactionTotal, reactionTotal === 1 ? "reaction" : "reactions"],
      [chats.length, chats.length === 1 ? "published story" : "published stories"],
    ] as Array<[number, string]>
  ).filter(([n]) => n > 0);
  const tagline = character.shortDescription || character.summary.blurb;
  // The wireframe's "About" is a CURATED view, not the raw prompt card: the
  // headline fields render open, and everything prompt-shaped hides behind the
  // native <details> expander (zero JS, and its content is still in the HTML a
  // crawler reads — the §8.1 requirement a client-side accordion would break).
  const aboutSections: Array<[string, string]> = (
    [
      ["Who they are", character.description],
      ["Personality", character.personality],
      ["Scenario", character.scenario],
      ["Example dialogue", character.messageExample],
      ["Creator's notes", character.creatorNotes],
    ] as Array<[string, string | undefined]>
  ).filter((s): s is [string, string] => Boolean(s[1]?.trim()));
  const [firstAbout, ...restAbout] = aboutSections;

  // The §9 entity contract, hoisted so TrackEntityView and ShareSheet aggregate
  // on ONE key rather than two hand-built objects (rule 11).
  const entity: EntityViewProps = {
    entity_kind: "character",
    entity_id: row.publicId,
    entity_name: character.name,
    creator_handle: creator && !creator.banned ? creator.handle : null,
  };

  return (
    <PublicShell>
      <TrackEntityView entity={entity} />
      <main className="mx-auto w-full max-w-3xl px-4 pb-12 pt-8 lg:px-8">
        {/* ── Hero (wireframe §01): portrait · name · tagline · attribution ·
            tags · stats · Start chat. Everything above the fold. ── */}
        <section className="flex flex-col gap-6 sm:flex-row sm:items-start">
          {/* Plain <img>, not Radix AvatarImage (which renders nothing in SSR):
              a public page's hero must be in the crawlable HTML. Served by the
              public-avatar route, whose gate now accepts any published version. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/public-avatar/${encodeURIComponent(row.cardId)}`}
            alt={`${character.name} portrait`}
            width={192}
            height={256}
            className="mx-auto aspect-3/4 w-40 shrink-0 rounded-xl border border-border object-cover sm:mx-0 sm:w-44"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
              {/* H3: the remix badge sits ABOVE the name (wireframe §01) and is
                  non-optional — it is the credit the original creator was
                  promised, and the funnel back up the chain. */}
              {remixOf ? (
                <RemixBadge
                  className="self-start"
                  source={{
                    name: remixOf.name,
                    url: remixOf.url,
                    handle: handleOf(remixOf.sourceUserId),
                  }}
                />
              ) : null}
              <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
                <h1 className="min-w-0 flex-1 text-2xl font-semibold -tracking-[0.02em]">
                  {character.name}
                </h1>
                {/* The private ☆ sits HERE, trailing the title — deliberately at
                    the opposite end of the hero from the ♥ reaction bar below
                    (retention wireframe §2a: never adjacent, never confusable). */}
                <FavoriteStar
                  targetKind="character"
                  targetId={row.publicId}
                  favorited={saved}
                  signedIn={!!viewerId}
                  returnTo={canonicalPath}
                />
                {/* Share is offered to EVERYONE including the creator (unlike the
                    ⋯ below) — sharing your own character is the whole growth
                    loop. Retention wireframe §5e. */}
                <ShareSheet
                  path={canonicalPath}
                  ogPath={ogImageUrl("c", row.publicId)}
                  title={character.name}
                  label="character"
                  entity={entity}
                />
                {/* The quiet ⋯ (wireframe §01): "everything public carries a ⋯ →
                    Report". Own content isn't reportable by its author. */}
                {!isOwn ? (
                  <ReportMenu
                    targetKind="character"
                    targetId={row.publicId}
                    targetLabel="character"
                    signedIn={!!viewerId}
                    returnTo={canonicalPath}
                  />
                ) : null}
              </div>
              {tagline ? (
                <p className="text-[15px] leading-relaxed text-muted-foreground">{tagline}</p>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground/70">
                created by
              </span>
              <AttributionChip attribution={attribution} size="compact" />
            </div>

            {browsableTags.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {/* Slice 6c: every chip is a doorway to /t/[tag]. Stoplisted
                    platform noise ("ROOT", "GPT4") is dropped rather than
                    linked — Discover already refuses to offer those as chips,
                    and a tag page for one is a page nobody wants. */}
                {browsableTags.slice(0, 12).map((t) => (
                  <li key={t}>
                    <TagChip tag={t} />
                  </li>
                ))}
                {/* The overflow REVEALS the rest rather than just counting them —
                    "+7 more" with no way to see the 7 is a dead end. A native
                    <details> keeps this a server component: no client JS, and it
                    works with JS off like the rest of this page. */}
                {browsableTags.length > 12 ? (
                  <li>
                    <details className="inline">
                      <summary className="cursor-pointer list-none px-1 text-[11px] leading-5 text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
                        +{browsableTags.length - 12} more
                      </summary>
                      <ul className="mt-1.5 flex flex-wrap gap-1.5">
                        {browsableTags.slice(12).map((t) => (
                          <li key={t}>
                            <TagChip tag={t} />
                          </li>
                        ))}
                      </ul>
                    </details>
                  </li>
                ) : null}
              </ul>
            ) : null}

            {/* Stats. The wireframe's rule, unchanged by slice 6a adding views:
                • a zero is DROPPED, and an all-zero row disappears entirely. A
                  freshly published character would otherwise lead with three
                  zeros, which §03 calls out as reading broken rather than new;
                  the empty sections below already teach the next action. */}
            {stats.length > 0 ? (
              <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm">
                {stats.map(([n, label]) => (
                  <Stat key={label} n={n} label={label} />
                ))}
                {versions.length > 1 ? (
                  <span className="text-[11px] text-muted-foreground/60">
                    aggregated across every version
                  </span>
                ) : null}
              </dl>
            ) : null}

            <div className="flex flex-col gap-3 pt-0.5 sm:flex-row sm:items-center">
              <Link
                href={startChatUrl(row.publicId)}
                className="inline-flex h-11 items-center justify-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                Start chat →
              </Link>
              {/* Secondary, quiet, never competing with Start chat (wireframe
                  §01 annotation) — but always present: any public character is
                  remixable (decision 7 / H1). */}
              <RemixCta
                publicId={row.publicId}
                characterName={character.name}
                currentSeq={row.currentSeq}
                signedIn={!!viewerId}
                returnTo={canonicalPath}
              />
              <ReactionBar
                targetKind="character"
                targetId={row.publicId}
                counts={reactions.counts}
                mine={reactions.mine}
                signedIn={!!viewerId}
                returnTo={canonicalPath}
              />
            </div>
            {isOwn ? (
              <Link
                href={`/characters/${encodeURIComponent(row.sourceLineageId)}/edit`}
                className="self-start text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                This is yours — edit character →
              </Link>
            ) : null}
          </div>
        </section>

        {/* ── About (wireframe §01: curated, expandable) ── */}
        {firstAbout ? (
          <section className="mt-10 border-t pt-6">
            <h2 className="mb-3 text-sm font-semibold">About</h2>
            <AboutBlock heading={firstAbout[0]} body={firstAbout[1]} />
            {restAbout.length ? (
              <details className="group mt-3">
                <summary className="cursor-pointer list-none text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground">
                  Expand full description
                  <span aria-hidden className="ml-1 inline-block group-open:hidden">
                    ⌄
                  </span>
                  <span aria-hidden className="ml-1 hidden group-open:inline-block">
                    ⌃
                  </span>
                </summary>
                <div className="mt-4 flex flex-col gap-5">
                  {restAbout.map(([heading, body]) => (
                    <AboutBlock key={heading} heading={heading} body={body} />
                  ))}
                </div>
              </details>
            ) : null}
          </section>
        ) : null}

        {/* ── Gallery (wireframe §01 + §04) — generated images of this character,
            published by anyone who has it. The creator's view adds the hide
            toggle per tile and keeps hidden ones visible, muted (decision 19). ── */}
        <section id="gallery" className="mt-10 border-t pt-6">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold">
              Gallery{" "}
              <span className="ml-0.5 font-normal tabular-nums text-muted-foreground">
                {galleryTotal}
              </span>
            </h2>
            {isOwn && hiddenCount > 0 ? (
              <span className="text-[11px] text-muted-foreground/70">
                {`${hiddenCount} hidden — only you see these`}
              </span>
            ) : null}
            {studioPath ? (
              <Link
                href={studioPath}
                className="ml-auto rounded-lg border border-border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-secondary"
              >
                ＋ Publish an image
              </Link>
            ) : null}
          </div>
          {gallery.length === 0 ? (
            // §03's empty state: teaches the action, and a guest sees the same
            // copy with the button pointing at the way in.
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
              <span
                aria-hidden
                className="flex h-11 w-11 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-lg text-muted-foreground/50"
              >
                ＋
              </span>
              <div className="flex flex-col items-center gap-1">
                <p className="text-sm font-semibold text-muted-foreground">No images yet</p>
                <p className="max-w-xs text-xs leading-relaxed text-muted-foreground/70">
                  {`Generate one of ${character.name} and be the first to publish it.`}
                </p>
              </div>
              <Link
                href={studioPath ?? startChatUrl(row.publicId)}
                className="rounded-lg border border-border px-3.5 py-2 text-xs font-medium transition-colors hover:bg-secondary"
              >
                {studioPath ? "Generate an image →" : "Start chat to generate images →"}
              </Link>
            </div>
          ) : (
            <>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {gallery.map((img) => {
                  const state = imageReactions.get(img.publicId) ?? EMPTY_REACTIONS;
                  const total = Object.values(state.counts).reduce((a, b) => a + b, 0);
                  return (
                    <li key={img.publicId} className="relative">
                      <Link
                        href={characterImageUrl(row.publicId, img.publicId, character.name)}
                        className="group block overflow-hidden rounded-xl border border-border focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {/* Content-addressed bytes — immutable, no cache-buster.
                            eslint-disable-next-line @next/next/no-img-element */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={img.url}
                          alt={`${character.name} — published image`}
                          width={300}
                          height={300}
                          loading="lazy"
                          className={
                            img.hidden
                              ? "aspect-square w-full object-cover opacity-40 grayscale"
                              : "aspect-square w-full object-cover transition-transform group-hover:scale-[1.02]"
                          }
                        />
                      </Link>
                      <div className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-end justify-between gap-1">
                        {total > 0 ? (
                          <span className="rounded-full bg-background/85 px-1.5 py-0.5 text-[11px] font-medium tabular-nums backdrop-blur">
                            ♥ {total}
                          </span>
                        ) : (
                          <span />
                        )}
                        {img.hidden ? (
                          <span className="rounded-full border border-dashed border-border bg-background/85 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground backdrop-blur">
                            Hidden
                          </span>
                        ) : img.explicit ? (
                          <span className="rounded-full bg-background/85 px-1.5 py-0.5 text-[10px] font-semibold backdrop-blur">
                            18+
                          </span>
                        ) : null}
                      </div>
                      {isOwn ? (
                        <ImageHideToggle
                          publicId={img.publicId}
                          hidden={img.hidden}
                          className="absolute right-1.5 top-1.5"
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {galleryTotal > gallery.length ? (
                <p className="mt-2.5 text-[11px] text-muted-foreground/70">
                  {`Showing the ${gallery.length} newest of ${galleryTotal}.`}
                </p>
              ) : null}
            </>
          )}
        </section>

        {/* ── Public chats shelf (wireframe §01). Anonymous stories are INCLUDED
            (a content shelf, not an identity join) and render handle-less. ── */}
        <section id="stories" className="mt-10 border-t pt-6">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold">
              Public chats{" "}
              <span className="ml-0.5 font-normal tabular-nums text-muted-foreground">
                {chats.length}
              </span>
            </h2>
            <div className="ml-auto flex items-center gap-1" role="group" aria-label="Sort stories">
              {PUBLISHED_CHAT_SORTS.map((s) => (
                <Link
                  key={s}
                  href={`${canonicalPath}${s === "top" ? "" : `?t=${s}`}#stories`}
                  scroll={false}
                  aria-current={s === chatSort ? "true" : undefined}
                  className={
                    s === chatSort
                      ? "rounded-full border border-primary/50 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold"
                      : "rounded-full border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-secondary"
                  }
                >
                  {PUBLISHED_CHAT_SORT_LABELS[s]}
                </Link>
              ))}
            </div>
          </div>
          {chats.length === 0 ? (
            // Wireframe §03: the empty state doubles as a funnel back to the
            // primary action.
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
              <span
                aria-hidden
                className="flex h-11 w-11 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-lg text-muted-foreground/50"
              >
                ◱
              </span>
              <div className="flex flex-col items-center gap-1">
                <p className="text-sm font-semibold text-muted-foreground">
                  No published chats featuring {character.name} yet
                </p>
                <p className="max-w-xs text-xs leading-relaxed text-muted-foreground/70">
                  Your story could be the first.
                </p>
              </div>
              <Link
                href={startChatUrl(row.publicId)}
                className="rounded-lg border border-border px-3.5 py-2 text-xs font-medium transition-colors hover:bg-secondary"
              >
                Start chat →
              </Link>
            </div>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {chats.map((c) => {
                const publisher = c.publisherUserId
                  ? chatPublishers.get(c.publisherUserId)
                  : undefined;
                const by =
                  publisher && !publisher.banned && publisher.handle
                    ? `@${publisher.handle}`
                    : "Anonymous";
                return (
                  <li key={c.publicId}>
                    <Link
                      href={publishedChatUrl(c.publicId, c.title)}
                      className="flex items-center gap-3 rounded-xl border border-border px-4 py-3 transition-colors hover:bg-secondary/40"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{c.title}</p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          {by}
                          {` · ${c.messageCount} ${c.messageCount === 1 ? "message" : "messages"}`}
                          {c.forkCount > 0
                            ? ` · ⑂ ${c.forkCount} ${c.forkCount === 1 ? "fork" : "forks"}`
                            : ""}
                        </p>
                      </div>
                      <span aria-hidden className="text-muted-foreground/50">
                        ›
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* ── Message highlights (wireframe §01): the most-reacted moments across
            this character's public stories. Absent when nothing has been reacted
            to — an empty quote stack teaches nothing, and the shelf above
            already points at the stories. ── */}
        {highlights.length > 0 ? (
          <section id="highlights" className="mt-10 border-t pt-6">
            <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
              <h2 className="text-sm font-semibold">Message highlights</h2>
              <span className="text-xs text-muted-foreground">
                most-reacted moments across public chats
              </span>
              <div
                className="ml-auto flex items-center gap-1"
                role="group"
                aria-label="Sort highlights"
              >
                {HIGHLIGHT_SORTS.map((s) => (
                  <Link
                    key={s}
                    href={`${canonicalPath}${s === "reacted" ? "" : `?h=${s}`}#highlights`}
                    scroll={false}
                    aria-current={s === highlightSort ? "true" : undefined}
                    className={
                      s === highlightSort
                        ? "rounded-full border border-primary/50 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold"
                        : "rounded-full border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-secondary"
                    }
                  >
                    {HIGHLIGHT_SORT_LABELS[s]}
                  </Link>
                ))}
              </div>
            </div>
            <ul className="flex flex-col gap-3">
              {highlights.map((h) => (
                <li
                  key={h.targetId}
                  className="rounded-xl border border-border px-4 py-3.5"
                >
                  <blockquote className="line-clamp-4 whitespace-pre-wrap text-[15px] leading-relaxed text-foreground/90">
                    <span aria-hidden className="mr-1 text-muted-foreground/50">
                      “
                    </span>
                    {h.content}
                  </blockquote>
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                    <span className="truncate">{`from ${h.chatTitle}`}</span>
                    <span className="tabular-nums">{`♥ ${h.reactionCount}`}</span>
                    <Link
                      href={h.url}
                      className="font-medium underline underline-offset-4 hover:text-foreground"
                    >
                      Read in context ›
                    </Link>
                    {/* Highlights are PLAYABLE (wireframe annotation): the same
                        fork flow as the story page, pinned to this message. */}
                    <BranchFromHere
                      publicId={h.publishedChatId}
                      seq={h.seq}
                      messageCount={h.messageCount}
                      characterName={h.characterName}
                      personaName={viewerPersona?.name ?? null}
                      signedIn={!!viewerId}
                      returnTo={canonicalPath}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* ── Version history (wireframe §01/§03: every version chattable, the
            single-version case collapses to one row with no timeline rail). ── */}
        <section className="mt-10 border-t pt-6">
          <div className="mb-4 flex items-baseline gap-2.5">
            <h2 className="text-sm font-semibold">Version history</h2>
            <span className="text-xs text-muted-foreground">
              {versions.length === 1
                ? "one version so far"
                : `${versions.length} versions · every one chattable`}
            </span>
          </div>
          <ol className="flex flex-col">
            {versions.map((v, i) => {
              const isCurrent = v.seq === row.currentSeq;
              return (
                <li key={v.seq} className="flex gap-3.5">
                  {versions.length > 1 ? (
                    <div aria-hidden className="flex w-4 flex-col items-center">
                      <span
                        className={
                          isCurrent
                            ? "mt-1 h-3 w-3 rounded-full bg-primary"
                            : "mt-1 h-3 w-3 rounded-full border-2 border-border bg-background"
                        }
                      />
                      {i < versions.length - 1 ? <span className="w-px flex-1 bg-border" /> : null}
                    </div>
                  ) : null}
                  <div className="flex-1 pb-4">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className={isCurrent ? "font-semibold" : "font-medium text-muted-foreground"}>
                        v{v.seq}
                      </span>
                      {isCurrent ? (
                        <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                          Current
                        </span>
                      ) : null}
                      <span className="text-xs text-muted-foreground/70">
                        {DATE_FORMAT_FULL.format(new Date(v.publishedAt))}
                      </span>
                      {/* §03: with one version "Chat with this version" is
                          redundant — Start chat already covers it. */}
                      {!isCurrent ? (
                        <Link
                          href={startChatUrl(row.publicId, v.seq)}
                          className="text-xs font-medium underline underline-offset-4 hover:text-foreground"
                        >
                          Chat with this version →
                        </Link>
                      ) : versions.length > 1 ? (
                        <span className="text-[11px] text-muted-foreground/70">
                          Start chat uses this one
                        </span>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="text-[11px] leading-relaxed text-muted-foreground/60">
            Published {DATE_FORMAT.format(new Date(row.publishedAt))}. Every published version stays
            frozen and chattable — updating a character never changes anyone&apos;s existing chats.
          </p>
        </section>

        {/* ── Lineage & remixes (wireframe §01, H4/H5) — the CROSS-USER tree,
            deliberately distinct from the version history above it (one
            creator's own edits). Absent entirely when this character is neither
            a remix nor remixed: an empty family tree teaches nothing. ── */}
        {remixOf || remixes.length > 0 ? (
          <section className="mt-10 border-t pt-6">
            <div className="mb-4 flex flex-wrap items-baseline gap-2.5">
              <h2 className="text-sm font-semibold">Lineage &amp; remixes</h2>
              <span className="text-xs text-muted-foreground">
                the cross-user tree — separate from this character&rsquo;s own versions
              </span>
            </div>

            {remixOf ? (
              <ol className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
                {/* Origin and parent ALWAYS show; a deep chain collapses in the
                    middle (H4). `ancestors` is nearest-parent-first, so the
                    origin is its last entry. */}
                {(() => {
                  const origin = ancestors[ancestors.length - 1];
                  const hidden = Math.max(0, ancestors.length - LINEAGE_VISIBLE);
                  const showOrigin = origin && origin !== remixOf;
                  return (
                    <>
                      {showOrigin ? (
                        <>
                          <ChainNode label="origin" name={origin.name} href={origin.url} />
                          <Arrow />
                          {hidden > 0 ? (
                            <>
                              <span className="rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                                via {hidden} {hidden === 1 ? "remix" : "remixes"}
                              </span>
                              <Arrow />
                            </>
                          ) : null}
                        </>
                      ) : null}
                      <ChainNode
                        label="remix of"
                        name={`${remixOf.name} · v${remixOf.seq}`}
                        href={remixOf.url}
                      />
                      <Arrow />
                      <ChainNode label="this" name={character.name} />
                    </>
                  );
                })()}
              </ol>
            ) : null}

            {remixes.length > 0 ? (
              <>
                <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h3 className="text-sm font-semibold">Remixes of {character.name}</h3>
                  {/* Template strings, not `{expr}` between text: adjacent JSX
                      text nodes SSR with a <!-- --> separator, so "remixed 3×"
                      reaches the HTML in three pieces (the same trap the
                      `@{handle}` chips hit). */}
                  <span className="text-xs text-muted-foreground">
                    {`remixed ${family.remixes}×`}
                  </span>
                  {/* H5: the original creator's number. Chats across the WHOLE
                      family, this character included — "look what I started". */}
                  {family.chats > 0 ? (
                    <span className="text-xs text-muted-foreground/70">
                      {`· ${NUMBER_FORMAT.format(family.chats)} chats across the family`}
                    </span>
                  ) : null}
                </div>
                <ul className="flex flex-col gap-2.5">
                  {remixes.map((r) => {
                    const handle = handleOf(r.sourceUserId);
                    return (
                      <li key={r.publicId}>
                        <Link
                          href={r.url}
                          className="flex items-center gap-3 rounded-xl border border-border px-4 py-3 transition-colors hover:bg-secondary/40"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={`/api/public-avatar/${encodeURIComponent(r.cardId)}`}
                            alt=""
                            width={36}
                            height={48}
                            className="h-12 w-9 shrink-0 rounded-md border border-border object-cover"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold">
                              <span aria-hidden className="mr-1 text-muted-foreground">
                                ↗
                              </span>
                              {r.name}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              {handle ? `@${handle}` : "a Char creator"}
                              {r.chatStartedCount > 0
                                ? ` · ${NUMBER_FORMAT.format(r.chatStartedCount)} ${
                                    r.chatStartedCount === 1 ? "chat" : "chats"
                                  }`
                                : ""}
                            </p>
                          </div>
                          <span aria-hidden className="text-muted-foreground/50">
                            ›
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
                {family.remixes > remixes.length ? (
                  <p className="mt-2.5 text-[11px] text-muted-foreground/70">
                    {`Showing the ${remixes.length} most-chatted of ${family.remixes}.`}
                  </p>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}

        {/* ── Comments: the shared component's third mount, `character` kind. ── */}
        <Comments
          targetKind="character"
          targetId={row.publicId}
          sort={commentSort}
          viewerId={viewerId}
          basePath={canonicalPath}
        />
      </main>
    </PublicShell>
  );
}

function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="sr-only">{label}</dt>
      <dd className="text-base font-semibold tabular-nums">{NUMBER_FORMAT.format(n)}</dd>
      <span aria-hidden className="text-xs text-muted-foreground">
        {label}
      </span>
    </div>
  );
}

/** One node of the H4 lineage chain: a labelled name, linked when it has a page. */
function ChainNode({ label, name, href }: { label: string; name: string; href?: string }) {
  const body = (
    <>
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground/70">{label}</span>
      <span className="truncate font-medium">{name}</span>
    </>
  );
  return (
    <li className="min-w-0">
      {href ? (
        <Link
          href={href}
          className="flex min-w-0 items-baseline gap-1.5 rounded-full border border-border px-2.5 py-1 transition-colors hover:bg-secondary"
        >
          {body}
        </Link>
      ) : (
        <span className="flex min-w-0 items-baseline gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1">
          {body}
        </span>
      )}
    </li>
  );
}

function Arrow() {
  return (
    <li aria-hidden className="text-muted-foreground/50">
      →
    </li>
  );
}

function AboutBlock({ heading, body }: { heading: string; body: string }) {
  return (
    <div>
      <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/70">
        {heading}
      </h3>
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-foreground/90">{body}</p>
    </div>
  );
}

function firstValue(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** Carry the two sort params through the slug 308 — losing them would bounce a
 *  reader who switched sort back to the default view. */
function queryString(sp: { [key: string]: string | string[] | undefined }): string {
  const params = new URLSearchParams();
  for (const key of ["t", "c", "h", "img"] as const) {
    const value = firstValue(sp[key]);
    if (value !== undefined) params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

/**
 * The image lightbox (wireframe §04) — the image, an info rail carrying the
 * character funnel and the publisher chip, the reaction bar, a report
 * affordance, and the shared Comments component's FOURTH mount.
 *
 * Rendered as a page view rather than a JS overlay (see the call site): the
 * wireframe's "dark chrome so the image reads" survives as a dark image panel,
 * and ‹ › page the gallery as ordinary links.
 */
async function ImageLightbox({
  image,
  character,
  canonicalPath,
  viewerId,
  isCharacterCreator,
  commentSort,
}: {
  image: PublishedImageRow;
  character: { name: string; publicId: string; cardId: string };
  canonicalPath: string;
  viewerId: string | null;
  isCharacterCreator: boolean;
  commentSort: CommentSort;
}) {
  const imagePath = characterImageUrl(character.publicId, image.publicId, character.name);

  if (image.removedKind !== null) {
    const removed = image.removedKind;
    return (
      <PublicShell>
        <main className="mx-auto w-full max-w-2xl px-4 pb-12 pt-10 lg:px-8">
          <Tombstone
            title={
              removed === "moderation"
                ? "Removed by moderation"
                : "This image was removed by the person who published it"
            }
            detail={
              removed === "moderation"
                ? "This image violated the content guidelines and was removed."
                : "The image is gone. This record stays so the conversation underneath it still makes sense."
            }
          >
            <Link
              href={canonicalPath}
              className="rounded-lg border border-border bg-background px-3.5 py-2 text-xs font-medium transition-colors hover:bg-secondary"
            >
              {`Back to ${character.name} →`}
            </Link>
          </Tombstone>
        </main>
      </PublicShell>
    );
  }

  // Siblings for ‹ ›. The creator's own hidden images page too — they are the
  // only one who can see them, and skipping them would make the arrows lie.
  const [siblings, reactions, publishers, saved] = await Promise.all([
    listGalleryImages(character.publicId, isCharacterCreator),
    readReactions({ kind: "image", id: image.publicId }, viewerId),
    attributionUsers([image.publisherUserId]),
    isFavorited(viewerId, { kind: "image", id: image.publicId }),
    // Slice 6a: the lightbox IS the image's page, so this is where its view is
    // counted — the publisher's own don't (§4).
    recordView("image", image.publicId, image.publisherUserId, await viewContext(viewerId)),
  ]);
  const index = siblings.findIndex((s) => s.publicId === image.publicId);
  const prev = index > 0 ? siblings[index - 1] : undefined;
  const next = index >= 0 ? siblings[index + 1] : undefined;
  const publisher = publishers.get(image.publisherUserId);
  const publisherAttribution: Attribution =
    !publisher || publisher.banned
      ? { kind: "deleted" }
      : !publisher.handle
        ? { kind: "legacy", name: publisher.name }
        : { kind: "user", name: publisher.name, handle: publisher.handle, avatarUrl: publisher.avatarUrl };
  const isPublisher = viewerId === image.publisherUserId;

  // The lightbox's own §9 entity — the IMAGE, not the character page it renders
  // inside (slice 5c's `?img=` view is its own share target and its own funnel).
  const entity: EntityViewProps = {
    entity_kind: "image",
    entity_id: image.publicId,
    entity_name: character.name,
    creator_handle: publisher && !publisher.banned ? publisher.handle : null,
  };

  return (
    <PublicShell>
      <TrackEntityView entity={entity} />
      <main className="mx-auto w-full max-w-4xl px-4 pb-12 pt-6 lg:px-8">
        <div className="mb-3 flex items-center gap-3 text-xs">
          <Link
            href={`${canonicalPath}#gallery`}
            className="font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            ‹ Back to gallery
          </Link>
          {index >= 0 ? (
            <span className="tabular-nums text-muted-foreground/70">
              {`${index + 1} / ${siblings.length}`}
            </span>
          ) : null}
          {image.viewCount > 0 ? (
            <span className="tabular-nums text-muted-foreground/70">
              {NUMBER_FORMAT.format(image.viewCount)} {image.viewCount === 1 ? "view" : "views"}
            </span>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            {/* The private ☆ rides the top bar; the public ♥ lives in the info
                rail below (retention wireframe §2a: never adjacent). */}
            <FavoriteStar
              targetKind="image"
              targetId={image.publicId}
              favorited={saved}
              signedIn={!!viewerId}
              returnTo={imagePath}
            />
            {prev ? (
              <Link
                href={characterImageUrl(character.publicId, prev.publicId, character.name)}
                aria-label="Previous image"
                className="rounded-full border border-border px-2.5 py-1 transition-colors hover:bg-secondary"
              >
                ‹
              </Link>
            ) : null}
            {next ? (
              <Link
                href={characterImageUrl(character.publicId, next.publicId, character.name)}
                aria-label="Next image"
                className="rounded-full border border-border px-2.5 py-1 transition-colors hover:bg-secondary"
              >
                ›
              </Link>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
          {/* Dark panel so the image reads (wireframe §04). */}
          <div className="flex items-center justify-center rounded-xl bg-neutral-950 p-2 lg:flex-1">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={image.url}
              alt={`Published image of ${character.name}`}
              width={768}
              height={768}
              className="max-h-[70vh] w-auto max-w-full rounded-lg object-contain"
            />
          </div>

          {/* Info rail: every image is a funnel back into the character. */}
          <aside className="flex w-full shrink-0 flex-col gap-4 lg:w-72">
            <div className="flex items-center gap-3 rounded-xl border border-border p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/public-avatar/${encodeURIComponent(character.cardId)}`}
                alt=""
                width={44}
                height={58}
                className="h-14 w-11 shrink-0 rounded-md border border-border object-cover"
              />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <Link href={canonicalPath} className="truncate text-sm font-semibold hover:underline">
                  {character.name}
                </Link>
                <Link
                  href={startChatUrl(character.publicId)}
                  className="w-fit rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  Start chat →
                </Link>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground/70">
                published by
              </span>
              <AttributionChip attribution={publisherAttribution} size="compact" />
              {image.explicit ? (
                <span className="rounded-full border border-border px-1.5 py-0.5 text-[10px] font-semibold">
                  18+
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <ReactionBar
                targetKind="image"
                targetId={image.publicId}
                counts={reactions.counts}
                mine={reactions.mine}
                signedIn={!!viewerId}
                returnTo={imagePath}
              />
              {/* The lightbox IS the image's share target (§3.3: one URL per
                  image, no route of its own), so the sheet points at `?img=`. */}
              <ShareSheet
                path={imagePath}
                ogPath={ogImageUrl("i", image.publicId)}
                title={`Image of ${character.name}`}
                label="image"
                explicit={image.explicit}
                entity={entity}
              />
              {!isPublisher ? (
                <ReportMenu
                  targetKind="image"
                  targetId={image.publicId}
                  targetLabel="image"
                  signedIn={!!viewerId}
                  returnTo={imagePath}
                />
              ) : null}
            </div>

            {/* Management, each to whoever owns that decision (§04). */}
            {isPublisher || isCharacterCreator ? (
              <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                {isCharacterCreator ? (
                  <ImageHideToggle publicId={image.publicId} hidden={image.hidden} />
                ) : null}
                {isPublisher ? <DeletePublishedImage publicId={image.publicId} /> : null}
                {image.hidden ? (
                  <span className="text-[11px] text-muted-foreground/70">
                    Hidden from this character&rsquo;s page — still on the publisher&rsquo;s profile.
                  </span>
                ) : null}
              </div>
            ) : null}
          </aside>
        </div>

        {/* The shared component's fourth mount (§4: comments accept image). */}
        <Comments
          targetKind="image"
          targetId={image.publicId}
          sort={commentSort}
          viewerId={viewerId}
          basePath={imagePath}
        />
      </main>
    </PublicShell>
  );
}

/** Wireframe §01's tombstone treatment. Author/account removals keep the
 *  attributed chip; a moderation removal scrubs it (§5). */
async function TombstonedCharacter({
  row,
  removedKind,
}: {
  row: PublishedCharacterRow;
  removedKind: NonNullable<PublishedCharacterRow["removedKind"]>;
}) {
  let title: string;
  let detail: string;
  let showChip: boolean;
  switch (removedKind) {
    case "author":
      title = "This character was deleted by its creator";
      detail =
        "The character is gone. This record stays so published stories and forks that used it keep working.";
      showChip = true;
      break;
    case "account":
      title = "This character's creator deleted their account";
      detail =
        "The character is gone with it. This record stays so published stories and forks that used it keep working.";
      showChip = true;
      break;
    case "moderation":
      title = "Removed by moderation";
      detail = "This character violated the content guidelines and was removed.";
      showChip = false;
      break;
    default:
      return assertNever(removedKind);
  }

  let attribution: Attribution | null = null;
  if (showChip) {
    const creators = await attributionUsers([row.sourceUserId]);
    const creator = creators.get(row.sourceUserId);
    attribution =
      !creator || creator.banned
        ? { kind: "deleted" }
        : !creator.handle
          ? { kind: "legacy", name: creator.name }
          : { kind: "user", name: creator.name, handle: creator.handle, avatarUrl: creator.avatarUrl };
  }

  return (
    <PublicShell>
      <main className="mx-auto w-full max-w-2xl px-4 pb-12 pt-10 lg:px-8">
        <Tombstone title={title} detail={detail}>
          {attribution ? (
            <div className="rounded-lg border border-border bg-background px-3.5 py-2">
              <AttributionChip attribution={attribution} size="compact" />
            </div>
          ) : null}
        </Tombstone>
      </main>
    </PublicShell>
  );
}
