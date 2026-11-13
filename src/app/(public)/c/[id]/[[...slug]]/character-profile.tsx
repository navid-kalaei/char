import { ChevronLeft, Pencil } from "lucide-react";
import { characterEditorUrl, studioUrl } from "@/lib/app-urls";
import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import { redirectToCanonical } from "@/lib/community/canonical";
import { firstValue, withParam } from "@/lib/url-params";
import { prefetchSession } from "@/lib/auth/current-user";
import {
  getPublishedCharacterRow,
  listCharacterVersions,
  type PublishedCharacterRow,
} from "@/lib/characters/published-catalog";
import { getCard } from "@/lib/characters/character-store";
import { publicCardToCharacter, publicTagline, type Character } from "@/lib/characters/characters";
import { attributionUsers } from "@/lib/community/profiles";
import { readReactions } from "@/lib/community/reactions";
import { isFavorited } from "@/lib/community/favorites";
import { recordView, viewContext } from "@/lib/community/views";
import {
  countPublishedChatsForCharacter,
  listPublishedChatsForCharacter,
} from "@/lib/community/published-chats";
import {
  familyStats,
  lineageAncestors,
  listRemixes,
  LINEAGE_VISIBLE,
} from "@/lib/community/remix";
import {
  countGalleryImages,
  listGalleryImages,
} from "@/lib/community/published-images";
import {
  listHighlights,
  parseHighlightSort,
  HIGHLIGHT_SORTS,
  HIGHLIGHT_SORT_LABELS,
} from "@/lib/community/highlights";
import { findLineageByAnyCard, getLineage } from "@/lib/characters/character-store";
import { getActivePersona } from "@/lib/personas/personas";
import { readReactionsForTargets, EMPTY_REACTIONS } from "@/lib/community/reactions";
import { loginPath } from "@/lib/auth/gate-redirects";
import { canUseCharacter } from "@/lib/community/character-unlocks";
import { formatPriceUsd } from "@/lib/community/character-pricing";
import { CharacterUnlockGate } from "@/components/community/character-unlock-dialog";
import {
  CHARACTER_GALLERY_ANCHOR,
  characterUnlockUrl,
  characterUrl,
  ogImageUrl,
  publishedImageUrl,
  slugify,
  startChatUrl,
  startUrl,
} from "@/lib/community/urls";
import type { EntityViewProps } from "@/lib/community/analytics";
import {
  CharacterHeroArt,
  CharacterHeroBanner,
  type GenerateDoor,
} from "@/components/community/character-hero-art";
import { ShareSheet } from "@/components/community/share-sheet";
import { PUBLISHED_CHAT_SORTS, PUBLISHED_CHAT_SORT_LABELS, lovedTotal } from "@/lib/community/types";
import { parseCommentSort, parsePublishedChatSort } from "@/lib/community/validators";
import { BranchFromHere } from "@/components/community/fork-chat";
import { ImageHideToggle } from "@/components/community/image-controls";
import { assertNever, cn, TOUCH_ICON } from "@/lib/utils";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { FavoriteStar } from "@/components/community/favorite-star";
import { AttributionChip, type Attribution } from "@/components/community/attribution-chip";
import { Tombstone, tombstoneLabel } from "@/components/community/tombstone";
import { ReactionBar } from "@/components/community/reaction-bar";
import { ReactionCount } from "@/components/community/reaction-count";
import { GuestStrip } from "@/components/community/guest-strip";
import { StartFromIdea } from "@/components/community/start-from-idea";
import { IdeaQuote } from "@/app/(app)/ideas/creator-states";
import { RemixBadge } from "@/components/community/remix-badge";
import { CharacterCtaDock, CharacterHeroCtas } from "@/components/community/character-hero-ctas";
import { ReportMenu } from "@/components/community/report-modal";
import { Comments } from "@/components/community/comments";
import { TagChip } from "@/components/community/tag-chip";
import { SortSwitch } from "@/components/community/sort-switch";
import { StoryRows } from "@/components/community/story-rows";
import { MessageContent } from "@/components/message-content";
import { displayTags } from "@/lib/community/tags";
import { formatRelativeTime } from "@/lib/relative-time";
import { applyTemplating } from "@/lib/prompts/templating";
import { publicAvatarApi } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH, AVATAR_TILE_WIDTH, AVATAR_VIEW_WIDTH } from "@/lib/images/avatar-sizes";
import { RouteModalClose } from "@/components/community/route-modal";

/**
 * The public character PROFILE — the body of `/c/[id]` (community §3.1/§7,
 * character wireframe §01–§03), on the slice-1b public-page template: (public)
 * route group (18+ lockout → onboarding gates + the root ConsentGate overlay
 * inherited), ALL content server-rendered (§8.1 — this is the long-tail text
 * that ranks), TrackEntityView.
 *
 * ONE body, TWO containers (2026-09-13): `page.tsx` beside this file wraps it in
 * `PublicShell` for a hard load / shared link, and the intercepting route
 * `(public)/@modal/(.)c/[id]/[[...slug]]` renders the SAME component inside
 * `RouteModal` when a Discover card is tapped — the grid stays mounted behind
 * the overlay and Esc / back closes it. `presentation` is the only thing that
 * differs: the mobile "‹" is a link home on the page and a close in the overlay.
 * There is deliberately no second "peek" payload to keep in sync with this one.
 *
 * It is the anchor surface: the wireframe's whole reading order exists to get a
 * visitor into a chat within ten seconds, so identity + Start chat come first and
 * the archival material (versions) comes last.
 */

/** Where the profile is being shown — see the doc comment above. */
export type ProfilePresentation = "page" | "overlay";

export type PageProps = {
  params: Promise<{ id: string; slug?: string[] }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

/** The published row, INCLUDING tombstoned ones (the page renders their stub). */
export const resolveCharacter = cache(async (rawParam: string): Promise<PublishedCharacterRow | null> => {
  let raw: string;
  try {
    raw = decodeURIComponent(rawParam);
  } catch {
    return null; // crawler garbage must 404, not URIError into a 500
  }
  return getPublishedCharacterRow(raw);
});

/** The card a live publication currently points at, as a display Character. */
export const resolveCard = cache(async (row: PublishedCharacterRow): Promise<Character | null> => {
  const record = await getCard(row.cardId);
  if (!record) return null;
  return publicCardToCharacter(record, {
    publicId: row.publicId,
    tagsOverride: row.tagsOverride,
    publishedAt: row.publishedAt,
  });
});

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric" });
const DATE_FORMAT_FULL = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact" });
/** The About section's id — the clamped tagline's "more" jumps here (audit N3). */
const ABOUT_ANCHOR = "about";
/** The mobile art header's "‹" — one look whether it is a link home or a close. */
export const ART_BACK_CLASS = `flex h-9 w-9 items-center justify-center rounded-lg border border-border/70 bg-background/70 text-foreground backdrop-blur pointer-coarse:h-11 pointer-coarse:w-11 ${TOUCH_ICON}`;

export async function CharacterProfile({
  presentation,
  ...props
}: PageProps & { presentation: ProfilePresentation }) {
  // Started here, awaited at the Promise.all below — it depends on neither
  // resolve in between and used to wait behind both of them.
  const sessionPending = prefetchSession();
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
  // §11.9: ONE canonicalization policy — the 308 carries the whole query.
  if (givenSlug !== expectedSlug) redirectToCanonical(canonicalPath, searchParams);

  const chatSort = parsePublishedChatSort(firstValue(searchParams.stories));
  const commentSort = parseCommentSort(firstValue(searchParams.comments));
  const highlightSort = parseHighlightSort(firstValue(searchParams.highlights));

  const [versions, creators, session] = await Promise.all([
    listCharacterVersions(row.publicId),
    attributionUsers([row.sourceUserId]),
    sessionPending,
  ]);
  const viewerId = session?.user?.id ?? null;

  // The creator sees their HIDDEN images too — that is the A4 management view
  // (decision 19), merged into the page itself rather than living on a separate
  // "Manage gallery" screen: the same grid, plus a toggle per tile.
  const isOwn = viewerId === row.sourceUserId;

  // Paid characters: THE access predicate, once. A locked viewer (a guest
  // included) gets the PREVIEW — name, portrait, tagline, stats, the opening
  // line, stories, gallery, comments — and none of the definition: the About
  // sections, the original idea, Remix and the version-start links are never
  // rendered, so they are in neither the HTML nor the RSC payload.
  const access = await canUseCharacter(viewerId, row);
  const lockedPrice = access.ok ? null : access.price;

  // Slice 6a: the §4 view counter — one per (viewer, character) per 24 h, the
  // creator's own views excluded. Recorded during this render (the page is
  // force-dynamic), which is why "Most viewed" and the stats row below finally
  // read something other than 0.
  const [saved] = await Promise.all([
    isFavorited(viewerId, { kind: "character", id: row.publicId }),
    recordView("character", row.publicId, row.sourceUserId, await viewContext(viewerId)),
  ]);

  const [reactions, chats, chatTotal, ancestors, remixes, family, gallery, galleryTotal, highlights] =
    await Promise.all([
    // Keyed to the CHARACTER, not the version being viewed — same rule as the
    // persona page: a version is a lens on one published thing, and splitting
    // the ranking currency across a timeline nobody browses would fragment it.
      readReactions({ kind: "character", id: row.publicId }, viewerId),
      listPublishedChatsForCharacter(row.publicId, chatSort),
      // Open question 22 (closed): headers and stats show the TRUE story total,
      // not the ≤12 rows the shelf pages over.
      countPublishedChatsForCharacter(row.publicId),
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
  // The viewer's own copy, as BOTH keys: internal id for data loads, humane
  // short id for the links (UUID URLs no longer resolve — so the ref comes only
  // from a real lineage row, never from the uuid as a fallback).
  const ownLineage =
    isOwn && viewerId ? await getLineage(viewerId, row.sourceLineageId) : viewerLineage;
  const ownLineageId = isOwn ? row.sourceLineageId : (viewerLineage?.id ?? null);
  // LIVE lineages only: getLineage/findLineageByAnyCard return tombstoned rows,
  // but every page these refs link to (editor, studio) resolves through
  // resolveLineageRef, which refuses deleted — a ref off a tombstoned row is a
  // rendered 404. The catalog row outlives the private copy (catalog-decouple),
  // so "isOwn with no live lineage" is a real state, not an edge case.
  const liveOwnLineage = ownLineage && ownLineage.deletedAt === null ? ownLineage : null;
  const ownLineageRef = liveOwnLineage?.shortId ?? null;
  const studioPath = ownLineageRef ? studioUrl(ownLineageRef) : null;
  // The Edit affordance's target — null hides the pencil entirely. The old
  // `ownLineageRef ?? row.sourceLineageId` fallback linked the lineage UUID,
  // which no page resolves any more (this file's own comment above says so).
  const ownEditPath = ownLineageRef ? characterEditorUrl(ownLineageRef) : null;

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

  const reactionTotal = lovedTotal(reactions.counts);
  const stats = (
    [
      // Slice 6a: views are counted now (§4), so the stat is real and joins the
      // row. It leads because it is the broadest signal — every other number
      // here is a subset of the people who looked.
      [row.viewCount, row.viewCount === 1 ? "view" : "views"],
      [row.chatStartedCount, row.chatStartedCount === 1 ? "chat" : "chats"],
      [reactionTotal, reactionTotal === 1 ? "reaction" : "reactions"],
      [chatTotal, chatTotal === 1 ? "published story" : "published stories"],
    ] as Array<[number, string]>
  ).filter(([n]) => n > 0);
  const tagline = publicTagline(character);
  // The wireframe's "About" is a CURATED view, not the raw prompt card: the
  // headline fields render open, and everything prompt-shaped hides behind the
  // native <details> expander (zero JS, and its content is still in the HTML a
  // crawler reads — the §8.1 requirement a client-side accordion would break).
  const aboutSections: Array<[string, string]> = lockedPrice
    ? []
    : (
        [
          ["Who they are", character.description],
          ["Personality", character.personality],
          ["Scenario", character.scenario],
          ["Example dialogue", character.messageExample],
          ["Creator's notes", character.creatorNotes],
        ] as Array<[string, string | undefined]>
      ).filter((s): s is [string, string] => Boolean(s[1]?.trim()));
  const [firstAbout, ...restAbout] = aboutSections;
  // Audit N3: a tagline ending in "…" is the description's READ-TIME clamp
  // (`clampProse`/`shorten` in lib/characters/characters.ts — never stored).
  // About renders that description whole right below, so the hero points there
  // instead of repeating the full text in place.
  const taglineClamped = tagline.endsWith("…") && firstAbout !== undefined;
  // §01's "Opening line · preview": the greeting in chat typography. Macros
  // resolved the same way the chat does ({{user}} reads as "you" to a visitor).
  const openingLine = applyTemplating(character.firstMessage, character.name, "you").trim();

  // The §9 entity contract, hoisted so TrackEntityView and ShareSheet aggregate
  // on ONE key rather than two hand-built objects (rule 11).
  // The Start-chat / Remix pair: the hero row, and in the overlay the dock too.
  // The owner gets Edit (in the action cluster) and no Remix: their edits
  // publish as new versions, and the API refuses a self-remix anyway.
  const unlockUrl = characterUnlockUrl(row.publicId, character.name);
  const ctas = lockedPrice
    ? {
        // ONE purchase surface: this page with the unlock dialog open.
        startHref: unlockUrl,
        startLabel: `Unlock for ${formatPriceUsd(lockedPrice.priceMicro)}`,
        remix: null,
      }
    : {
    startHref: startChatUrl(row.publicId),
    remix: isOwn
      ? null
      : {
          publicId: row.publicId,
          characterName: character.name,
          currentSeq: row.currentSeq,
          signedIn: !!viewerId,
          returnTo: canonicalPath,
        },
  };
  // The hero art's viewer + strip (character-hero-art.tsx). The creator's
  // HIDDEN slots are dropped: keeping them visible is the Gallery section's
  // management view (decision 19), not something to page through up here.
  const heroImages = gallery
    .filter((img) => !img.hidden)
    .map((img) => ({ publicId: img.publicId, viewUrl: img.viewUrl, tileUrl: img.tileUrl }));
  // The ONE "make an image of this character" door for this viewer: the
  // Studio for a holder, otherwise the chat that creates a copy. The hero's ✨
  // tile, its viewer pill and the Gallery empty state all use this object, so
  // they cannot name three different doors.
  // A non-holder (a guest included) takes the `/start?to=images` door — the
  // same one `/i/[id]`'s "Open in Studio" uses: logged-out it renders the guest
  // studio (the composer, sign-in at the first send), signed-in it clones and
  // lands in the studio. It used to point at the CHAT door, which asked a
  // visitor to start a chat in order to make an image.
  const generateDoor: GenerateDoor = studioPath
    ? { href: studioPath, label: "Generate an image" }
    : { href: startUrl(row.publicId, { to: "images" }), label: "Generate an image" };
  const overlay = presentation === "overlay";

  const entity: EntityViewProps = {
    entity_kind: "character",
    entity_id: row.publicId,
    entity_name: character.name,
    creator_handle: creator && !creator.banned ? creator.handle : null,
  };

  return (
    <>
      <TrackEntityView entity={entity} />
      {/* ph-no-capture: persona/character text (audit F18). Portal dialogs
          opened from here escape it and carry their own where they show any. */}
      <main
        className={cn(
          "ph-no-capture mx-auto w-full max-w-4xl px-4 pt-4 lg:px-8",
          // Overlay (audit F6/F11): `sm:pt-16` reserves a row for RouteModal's
          // ✕ (top-3, 36px) so it never sits on the guest strip or the ☆ ·
          // Share · ⋯ cluster; and no `pb-28` — the page reserves that for its
          // fixed bar, the overlay's dock is in flow.
          overlay ? "sm:pb-6 sm:pt-16" : "pb-28 sm:pt-8",
        )}
      >
        {/* §03: the guest strip — page presentation only (audit F7). */}
        <GuestStrip signedIn={!!viewerId} overlay={overlay} returnTo={canonicalPath} />

        {/* ── Hero (hi-fi §01/§02): portrait · name · tagline · attribution ·
            tags · stats · Start chat. Everything above the fold. ── */}
        <section className="flex flex-col sm:flex-row sm:items-start sm:gap-7">
          {/* §02: on mobile the portrait IS the hero — full-bleed art with the
              overlaid back / ☆ / share / ⋯ controls and the remix badge, the
              same shape as the chat art header. */}
          <div className="relative -mx-4 h-[21rem] overflow-hidden sm:hidden">
            {/* A tap opens the viewer the wider hero opens (M-14). */}
            <CharacterHeroBanner
              avatarUrl={publicAvatarApi(row.cardId, AVATAR_VIEW_WIDTH)}
              name={character.name}
              images={heroImages}
              door={generateDoor}
            />
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 bg-linear-to-b from-background/55 via-transparent to-background"
            />
            <div className="absolute inset-x-2.5 top-2.5 flex items-start justify-between">
              {overlay ? (
                // The sheet's close below `sm` — and its focus landing there,
                // where the desktop ✕ is display:none (audit F13).
                <RouteModalClose aria-label="Back to Discover" data-autofocus className={ART_BACK_CLASS}>
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </RouteModalClose>
              ) : (
                <Link href="/" aria-label="Back to Discover" className={ART_BACK_CLASS}>
                  <ChevronLeft className="h-4 w-4" aria-hidden />
                </Link>
              )}
              <div className="flex items-start gap-1.5">
                <FavoriteStar
                  targetKind="character"
                  targetId={row.publicId}
                  favorited={saved}
                  signedIn={!!viewerId}
                  returnTo={canonicalPath}
                  variant="overlay"
                />
                <ShareSheet
                  path={canonicalPath}
                  ogPath={ogImageUrl("c", row.publicId)}
                  title={character.name}
                  label="character"
                  entity={entity}
                  // Chrome sitting ON the art — the labelled §04 button belongs
                  // in the action row below, where the desktop mount is.
                  variant="icon"
                  className="rounded-lg bg-background/80 backdrop-blur-sm"
                />
                {isOwn ? (
                  // The owner's Edit rides the same action cluster the Report
                  // menu occupies for everyone else — one slot, role-dependent.
                  // Owner with no live private copy: EMPTY slot — no pencil
                  // (its only destination is a 404), and never a Report menu
                  // for their own character.
                  ownEditPath ? (
                  <Link
                    href={ownEditPath}
                    aria-label="Edit character"
                    className={`flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background/80 text-muted-foreground backdrop-blur-sm pointer-coarse:h-11 pointer-coarse:w-11 ${TOUCH_ICON} transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring`}
                  >
                    <Pencil className="h-4 w-4" aria-hidden />
                  </Link>
                  ) : null
                ) : (
                  <ReportMenu
                    targetKind="character"
                    targetId={row.publicId}
                    targetLabel="character"
                    signedIn={!!viewerId}
                    returnTo={canonicalPath}
                    // *:m-0: the trigger's own -m-1.5 is for inline rows; here it
                    // left this chip 12px smaller than the star and Share (M-17).
                    className="rounded-lg bg-background/80 backdrop-blur-sm *:m-0"
                  />
                )}
              </div>
            </div>
            {remixOf ? (
              // The mobile art chip is the SHORT form ("remix of Astrid") — the
              // full sentence lives in the desktop hero.
              <RemixBadge
                className="absolute bottom-2.5 left-2.5 border-remix/50 bg-remix-deep/80 backdrop-blur-sm"
                source={{ name: remixOf.name, url: remixOf.url, handle: null }}
              />
            ) : null}
          </div>

          {/* A plain <img> under the hood, not Radix AvatarImage (which renders
              nothing in SSR): a public page's hero must be in the crawlable
              HTML, and a client component still server-renders its markup.
              Served by the public-avatar route, whose gate now accepts any
              published version. The art EXPANDS and pages through the gallery
              below it — see character-hero-art.tsx. */}
          <CharacterHeroArt
            avatarUrl={publicAvatarApi(row.cardId, AVATAR_VIEW_WIDTH)}
            name={character.name}
            images={heroImages}
            door={generateDoor}
            className="hidden w-56 shrink-0 sm:flex"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-3.5 pt-4 sm:pt-0">
            <div className="flex flex-col gap-2">
              {/* H3: the remix badge sits ABOVE the name (hi-fi §01) and is
                  non-optional — it is the credit the original creator was
                  promised, and the funnel back up the chain. */}
              {remixOf ? (
                <RemixBadge
                  className="self-start max-sm:hidden"
                  source={{
                    name: remixOf.name,
                    url: remixOf.url,
                    handle: handleOf(remixOf.sourceUserId),
                  }}
                />
              ) : null}
              <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
                <h1 className="min-w-0 flex-1 text-2xl font-bold leading-tight -tracking-[0.01em] sm:text-[27px]">
                  {character.name}
                </h1>
                {/* Desktop action cluster (§01): ☆ · Share · ⋯ trailing the
                    name. On mobile these ride the art header above. The private
                    ☆ stays at the opposite end of the hero from the public ♥
                    below (retention §2a: never adjacent, never confusable).
                    Share is offered to EVERYONE including the creator — sharing
                    your own character is the whole growth loop (§5e). Own
                    content isn't reportable by its author. */}
                <div className="hidden items-center gap-1.5 sm:flex">
                  <FavoriteStar
                    targetKind="character"
                    targetId={row.publicId}
                    favorited={saved}
                    signedIn={!!viewerId}
                    returnTo={canonicalPath}
                  />
                  <ShareSheet
                    path={canonicalPath}
                    ogPath={ogImageUrl("c", row.publicId)}
                    title={character.name}
                    label="character"
                    entity={entity}
                  />
                  {isOwn ? (
                    // Owner's slot in the cluster: Edit where everyone else
                    // gets Report — styled like the Share button beside it.
                    // No live copy → empty slot (see the icon cluster above).
                    ownEditPath ? (
                    <Link
                      href={ownEditPath}
                      className="flex items-center gap-1.5 rounded-9 border border-border bg-card px-3.5 py-2 text-[12.5px] font-medium text-foreground transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                    >
                      <Pencil className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                      Edit
                    </Link>
                    ) : null
                  ) : (
                    <ReportMenu
                      targetKind="character"
                      targetId={row.publicId}
                      targetLabel="character"
                      signedIn={!!viewerId}
                      returnTo={canonicalPath}
                    />
                  )}
                </div>
              </div>
              {tagline ? (
                <p className="max-w-xl text-[15px] leading-relaxed text-muted-foreground">
                  {tagline}
                  {taglineClamped ? (
                    <>
                      {" "}
                      {/* `replace`: jumping within the sheet is not a history
                          step (the F8 rule — one Escape still closes it). */}
                      <Link
                        href={`#${ABOUT_ANCHOR}`}
                        replace
                        className="whitespace-nowrap text-[13px] font-medium text-primary hover:underline"
                      >
                        more
                      </Link>
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>

            {/* The created-by chip (§01): label + identity in ONE bordered
                container, so the credit reads as a unit. */}
            <div className="flex items-center">
              <span className="flex items-center gap-2.5 rounded-lg border border-border bg-card py-1.5 pl-2 pr-3.5">
                <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                  created by
                </span>
                <AttributionChip attribution={attribution} size="compact" />
              </span>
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
            {/* Stats strip (§01): number-over-label columns between hairlines.
                The zero-drop rule is unchanged: a freshly published character
                must read as new, not broken. */}
            {stats.length > 0 ? (
              <dl className="flex flex-wrap items-center gap-x-6 gap-y-2 border-y border-border/70 py-2.5">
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

            {/* Start chat (the page's one primary blue) + the violet Remix,
                re-pinning to the sticky bottom bar on scroll (§01/§02). Any
                public character is remixable (decision 7 / H1). */}
            {lockedPrice?.saleEndsAt ? (
              <p className="text-xs text-muted-foreground">
                On sale: <s>{formatPriceUsd(lockedPrice.listPriceMicro)}</s>{" "}
                <span className="font-semibold text-foreground">{formatPriceUsd(lockedPrice.priceMicro)}</span>
                {` until ${new Date(lockedPrice.saleEndsAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`}
              </p>
            ) : access.ok && access.reason === "unlocked" ? (
              <p className="text-xs text-muted-foreground">Unlocked ✓</p>
            ) : null}
            <CharacterHeroCtas overlay={overlay} {...ctas} />
            {/* DESIGN-DEVIATION: §01's hero draws no reaction pills, but the
                character reaction bar is a live feature (its ♥ total is the
                stat above) — removing it would remove the only place to react
                to a character. It sits below the CTA row so Start chat keeps
                the stage, ♥ lead-side and far from the ☆ (retention §2a). */}
            <ReactionBar
              targetKind="character"
              targetId={row.publicId}
              counts={reactions.counts}
              mine={reactions.mine}
              signedIn={!!viewerId}
              returnTo={canonicalPath}
              // Audit F9: a fresh character's bare dashed "+" read as a leftover.
              emptyHint="React"
            />
          </div>
        </section>

        {/* ── About (hi-fi §01: curated, expandable — the headline pair rides
            two columns, the opening line previews in chat typography, and
            everything prompt-shaped stays behind the expander) ── */}
        {firstAbout || openingLine ? (
          <section id={ABOUT_ANCHOR} className="mt-10 border-t pt-6">
            <div className="mb-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <h2 className="text-sm font-semibold">About</h2>
            </div>
            {firstAbout ? (
              <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
                {aboutSections.slice(0, 2).map(([heading, body]) => (
                  <AboutBlock key={heading} heading={heading} body={body} />
                ))}
              </div>
            ) : null}
            {openingLine ? (
              <div className="mt-4 flex flex-col gap-1.5 rounded-xl border border-border bg-card/60 px-4 py-3">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                  Opening line
                </span>
                {/* The chat page's own typography (amber dialogue, italic
                    narration) — the preview must read like the product. */}
                <MessageContent
                  text={openingLine}
                  className="line-clamp-4 text-[13px] leading-relaxed"
                />
              </div>
            ) : null}
            {/* The idea the character was built under — public since 2026-09-26
                (copied onto the row at publish time). Shown like the opening
                line, with the door that makes it the VIEWER'S idea. */}
            {lockedPrice ? (
              <p className="mt-4 text-xs text-muted-foreground">
                Unlock this character to read its full description and chat with it.
              </p>
            ) : null}
            {row.originIdeaText && !lockedPrice ? (
              <div className="mt-4 flex flex-col gap-2 rounded-xl border border-border bg-card/60 px-4 py-3">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                  Original idea
                </span>
                <IdeaQuote className="text-pretty text-[13px] leading-relaxed text-foreground/90">
                  {applyTemplating(row.originIdeaText, character.name, "you")}
                </IdeaQuote>
                <StartFromIdea text={row.originIdeaText} signedIn={!!viewerId} returnTo={canonicalPath} />
              </div>
            ) : null}
            {restAbout.length > 1 ? (
              <details className="group mt-4">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-medium text-foreground/90 transition-colors hover:bg-secondary [&::-webkit-details-marker]:hidden">
                  Expand full description
                  <span aria-hidden className="inline-block group-open:hidden">
                    ⌄
                  </span>
                  <span aria-hidden className="hidden group-open:inline-block">
                    ⌃
                  </span>
                </summary>
                <div className="mt-4 flex flex-col gap-5">
                  {aboutSections.slice(2).map(([heading, body]) => (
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
        <section id={CHARACTER_GALLERY_ANCHOR} className="mt-10 border-t pt-6">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold">
              Gallery{" "}
              <span className="ml-0.5 font-mono text-xs font-normal tabular-nums text-muted-foreground">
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
                className="ml-auto rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-secondary"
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
                className="flex h-11 w-11 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-lg text-remix"
              >
                ✦
              </span>
              <div className="flex flex-col items-center gap-1">
                <p className="text-sm font-semibold text-muted-foreground">No images yet</p>
                <p className="max-w-xs text-xs leading-relaxed text-muted-foreground/70">
                  {`Generate one of ${character.name} and be the first to publish it.`}
                </p>
              </div>
              <Link
                href={generateDoor.href}
                className="rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
              >
                {`${generateDoor.label} →`}
              </Link>
            </div>
          ) : (
            <>
              <ul className="grid grid-cols-3 gap-2 sm:gap-2.5 lg:grid-cols-5">
                {gallery.map((img) => {
                  const state = imageReactions.get(img.publicId) ?? EMPTY_REACTIONS;
                  const total = lovedTotal(state.counts);
                  return (
                    <li key={img.publicId} className="relative">
                      <Link
                        href={publishedImageUrl(img.publicId)}
                        className={
                          img.hidden
                            ? // §04's tombstone language for the creator's hidden
                              // slots: dashed frame, desaturated ghost of the art.
                              "group block overflow-hidden rounded-md border-[1.5px] border-dashed border-border focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                            : "group block overflow-hidden rounded-md border border-border focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                        }
                      >
                        {/* Content-addressed bytes — immutable, no cache-buster. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={img.tileUrl}
                          alt={`${character.name} — published image`}
                          width={300}
                          height={400}
                          loading="lazy"
                          className={
                            img.hidden
                              ? "aspect-3/4 w-full object-cover opacity-25 grayscale"
                              : "aspect-3/4 w-full object-cover transition-transform group-hover:scale-[1.02]"
                          }
                        />
                        {img.hidden ? (
                          <span
                            aria-hidden
                            className="absolute inset-0 flex items-center justify-center text-lg text-muted-foreground"
                          >
                            ⊘
                          </span>
                        ) : null}
                      </Link>
                      <div className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-end justify-between gap-1">
                        {total > 0 && !img.hidden ? (
                          <ReactionCount
                            count={total}
                            className="rounded-full border border-border/60 bg-background/85 px-1.5 py-0.5 text-[11px] font-medium backdrop-blur"
                          />
                        ) : (
                          <span />
                        )}
                        {img.hidden ? (
                          <span className="rounded-full border border-dashed border-border bg-background/85 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground backdrop-blur">
                            {tombstoneLabel("hidden")}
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
                {/* §01/§04's ✦ tile — the generate-and-publish doorway holds the
                    last grid slot for anyone who can walk through it. */}
                {studioPath ? (
                  <li>
                    <Link
                      href={studioPath}
                      className="flex aspect-3/4 flex-col items-center justify-center gap-1.5 rounded-md border-[1.5px] border-dashed border-border bg-card/50 text-center transition-colors hover:bg-secondary/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span aria-hidden className="text-xl text-remix">
                        ✦
                      </span>
                      <span className="font-mono text-[10px] leading-tight text-muted-foreground">
                        generate
                        <br />
                        & publish
                      </span>
                    </Link>
                  </li>
                ) : null}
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
              <span className="ml-0.5 font-mono text-xs font-normal tabular-nums text-muted-foreground">
                {chatTotal}
              </span>
            </h2>
            <SortSwitch
              ariaLabel="Sort stories"
              options={PUBLISHED_CHAT_SORTS}
              labels={PUBLISHED_CHAT_SORT_LABELS}
              current={chatSort}
              hrefFor={(s) => `${withParam(canonicalPath, "stories", s === "top" ? null : s)}#stories`}
            />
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
                className="rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
              >
                Start chat →
              </Link>
            </div>
          ) : (
            <StoryRows
              rows={chats.map((c) => {
                const publisher = c.publisherUserId
                  ? chatPublishers.get(c.publisherUserId)
                  : undefined;
                return {
                  publicId: c.publicId,
                  title: c.title,
                  by:
                    publisher && !publisher.banned && publisher.handle
                      ? `@${publisher.handle}`
                      : "Anonymous",
                  messageCount: c.messageCount,
                  forkCount: c.forkCount,
                  viewCount: c.viewCount,
                  artCardId: row.cardId,
                };
              })}
            />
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
              <span className="text-[11px] text-muted-foreground/60">
                most-reacted moments across public chats
              </span>
              <SortSwitch
                ariaLabel="Sort highlights"
                options={HIGHLIGHT_SORTS}
                labels={HIGHLIGHT_SORT_LABELS}
                current={highlightSort}
                hrefFor={(s) => `${withParam(canonicalPath, "highlights", s === "reacted" ? null : s)}#highlights`}
              />
            </div>
            {/* grid-cols-1 = minmax(0,1fr): the implicit `auto` track would take the
                truncated "from <title>" line's full width as its minimum. */}
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {highlights.map((h) => (
                <li
                  key={h.targetId}
                  className="flex flex-col rounded-xl border border-border bg-card/60 px-4 py-3.5"
                >
                  <span aria-hidden className="h-3 text-[26px] leading-[0.4] text-primary/40">
                    “
                  </span>
                  {/* The quote in the chat page's own typography — amber
                      dialogue, italic narration (§01 draws the message
                      treatment verbatim). */}
                  <blockquote className="flex-1">
                    <MessageContent
                      text={h.content}
                      className="line-clamp-4 whitespace-pre-wrap text-[13px] leading-relaxed"
                    />
                  </blockquote>
                  <p className="mt-2 truncate font-mono text-[11px] text-muted-foreground">
                    from <span className="text-primary">{h.chatTitle}</span>
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                    <ReactionCount
                      count={h.reactionCount}
                      className="rounded-full border border-border bg-background/85 px-2 py-0.5"
                    />
                    <Link
                      href={h.url}
                      className="ml-auto font-medium text-primary hover:underline"
                    >
                      Read in context ›
                    </Link>
                    {/* Highlights are PLAYABLE (wireframe annotation): the same
                        fork flow as the story page, pinned to this message.
                        Always visible here (§01 draws it): the story page's
                        hover-reveal keys off a message `group` this card
                        doesn't have. */}
                    <BranchFromHere
                      publicId={h.publishedChatId}
                      seq={h.seq}
                      messageCount={h.messageCount}
                      characterName={h.characterName}
                      personaName={viewerPersona?.name ?? null}
                      signedIn={!!viewerId}
                      returnTo={canonicalPath}
                      className="lg:pointer-fine:opacity-100"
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
            <span className="text-[11px] text-muted-foreground/60">
              {versions.length === 1
                ? "one version so far"
                : "every version is chattable · Start chat always uses the latest"}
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
                            ? // §01: the current dot carries a soft primary halo.
                              "mt-1 h-3 w-3 rounded-full bg-primary shadow-[0_0_0_3px] shadow-primary/20"
                            : "mt-1.5 h-2.5 w-2.5 rounded-full border-2 border-muted-foreground/40 bg-background"
                        }
                      />
                      {i < versions.length - 1 ? <span className="w-px flex-1 bg-border" /> : null}
                    </div>
                  ) : null}
                  <div className="flex-1 pb-4">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className={isCurrent ? "font-bold" : "font-semibold text-muted-foreground"}>
                        v{v.seq}
                      </span>
                      {isCurrent ? (
                        <span className="rounded border border-primary/35 bg-primary/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-primary">
                          Current
                        </span>
                      ) : null}
                      {/* §01: v1 of a remix carries the violet provenance mark. */}
                      {remixOf && v.seq === 1 ? (
                        <span className="rounded border border-remix/40 bg-remix/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wide text-remix">
                          {`Remixed from ${remixOf.name} v${remixOf.seq}`}
                        </span>
                      ) : null}
                      <span className="font-mono text-[11px] text-muted-foreground/70">
                        {creator && !creator.banned ? `${creator.name} · ` : ""}
                        {formatRelativeTime(v.publishedAt)}
                      </span>
                      {/* §03: with one version "Chat with this version" is
                          redundant — Start chat already covers it. */}
                      {lockedPrice ? null : !isCurrent ? (
                        <Link
                          href={startChatUrl(row.publicId, v.seq)}
                          className="rounded-lg border border-primary/35 bg-primary/8 px-2.5 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15"
                        >
                          Chat with this version →
                        </Link>
                      ) : versions.length > 1 ? (
                        <span className="rounded-lg border border-dashed border-border px-2.5 py-1 text-[11px] text-muted-foreground/70">
                          Chatting this version — it’s the latest
                        </span>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          {versions.length === 1 ? (
            // §03: no empty rail, no fake "v0" — a dashed note teaches why the
            // timeline is absent.
            <div className="mb-3 rounded-lg border border-dashed border-border bg-card/50 px-3.5 py-2.5">
              <p className="font-mono text-[11px] leading-relaxed text-muted-foreground">
                Only one version so far. The timeline appears once there’s a second.
              </p>
            </div>
          ) : null}
          <p className="text-[11px] leading-relaxed text-muted-foreground/60">
            Published {DATE_FORMAT.format(new Date(row.publishedAt))}. Every published version stays
            frozen and chattable — updating a character never changes anyone’s existing chats.
          </p>
        </section>

        {/* ── Lineage & remixes (wireframe §01, H4/H5) — the CROSS-USER tree,
            deliberately distinct from the version history above it (one
            creator's own edits). Absent entirely when this character is neither
            a remix nor remixed: an empty family tree teaches nothing. ── */}
        {remixOf || remixes.length > 0 ? (
          <section className="mt-10 border-t pt-6">
            <div className="mb-4 flex flex-wrap items-baseline gap-2.5">
              <h2 className="text-sm font-semibold">Lineage & remixes</h2>
            </div>

            {remixOf ? (
              <ol className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md border border-border bg-card/60 px-3 py-2.5 text-xs">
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
                          <ChainNode
                            label="origin"
                            name={origin.name}
                            href={origin.url}
                            cardId={origin.cardId}
                          />
                          <Arrow />
                          {hidden > 0 ? (
                            <>
                              <span className="rounded-full border border-dashed border-border px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                                via {hidden} {hidden === 1 ? "remix" : "remixes"}
                              </span>
                              <Arrow />
                            </>
                          ) : null}
                        </>
                      ) : null}
                      <ChainNode
                        label="parent"
                        name={`${remixOf.name} · v${remixOf.seq}`}
                        href={remixOf.url}
                        cardId={remixOf.cardId}
                      />
                      <Arrow />
                      <ChainNode label="this" name={character.name} cardId={row.cardId} />
                    </>
                  );
                })()}
              </ol>
            ) : null}

            {remixes.length > 0 ? (
              <>
                <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
                  <h3 className="text-sm font-semibold">Remixes of {character.name}</h3>
                  {/* Template strings, not `{expr}` between text: adjacent JSX
                      text nodes SSR with a <!-- --> separator, so "remixed 3×"
                      reaches the HTML in three pieces (the same trap the
                      `@{handle}` chips hit). */}
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {`remixed ${family.remixes}×`}
                  </span>
                  {/* H5: the original creator's number. Chats across the WHOLE
                      family, this character included — "look what I started". */}
                  {family.chats > 0 ? (
                    <span className="ml-auto rounded-md border border-border bg-card px-2.5 py-1 font-mono text-[10px] text-muted-foreground">
                      {`family: ${family.remixes} ${family.remixes === 1 ? "remix" : "remixes"} · ${NUMBER_FORMAT.format(family.chats)} chats across the family`}
                    </span>
                  ) : null}
                </div>
                {/* §01: the same shelf pattern as chat Continuations — cards on
                    one horizontally scrolling row, never a flood. */}
                <ul className="flex gap-2.5 overflow-x-auto pb-1">
                  {remixes.map((r) => {
                    const handle = handleOf(r.sourceUserId);
                    return (
                      <li key={r.publicId} className="w-40 shrink-0">
                        <Link
                          href={r.url}
                          className="flex flex-col gap-2 rounded-xl border border-border bg-card/60 p-2 transition-colors hover:bg-secondary/40"
                        >
                          <span className="relative block overflow-hidden rounded-lg">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={publicAvatarApi(r.cardId, AVATAR_TILE_WIDTH)}
                              alt=""
                              width={144}
                              height={96}
                              className="h-24 w-full object-cover object-top"
                            />
                            <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-full border border-remix/50 bg-remix-deep/80 px-1.5 py-0.5 font-mono text-[9px] text-remix">
                              <span aria-hidden>↗</span> remix
                            </span>
                          </span>
                          <span className="flex min-w-0 flex-col gap-0.5 px-0.5 pb-0.5">
                            <span className="truncate text-xs font-semibold">{r.name}</span>
                            <span className="truncate font-mono text-[10px] text-muted-foreground">
                              {handle ? `@${handle}` : "a Char creator"}
                              {r.chatStartedCount > 0
                                ? ` · ${NUMBER_FORMAT.format(r.chatStartedCount)} ${
                                    r.chatStartedCount === 1 ? "chat" : "chats"
                                  }`
                                : ""}
                            </span>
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
        {/* Last child of <main>: the dock's sticky range is its parent. */}
        {overlay ? <CharacterCtaDock {...ctas} /> : null}
        {lockedPrice ? (
          <CharacterUnlockGate
            publicId={row.publicId}
            name={character.name}
            price={lockedPrice}
            loginHref={viewerId ? null : await loginPath(unlockUrl)}
          />
        ) : null}
      </main>
    </>
  );
}

/** §01's stat column: the number over its mono uppercase label. */
function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="sr-only">{label}</dt>
      <dd className="text-lg font-bold leading-none tabular-nums">{NUMBER_FORMAT.format(n)}</dd>
      <span
        aria-hidden
        className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground/70"
      >
        {label}
      </span>
    </div>
  );
}

/** One node of the H4 lineage chain (§01): art thumb + labelled name, linked
 *  when it has a page. The "this" node (no href) is the primary-tinted one. */
function ChainNode({
  label,
  name,
  href,
  cardId,
}: {
  label: string;
  name: string;
  href?: string;
  cardId?: string;
}) {
  const body = (
    <>
      {cardId ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={publicAvatarApi(cardId, AVATAR_PEEK_WIDTH)}
          alt=""
          width={22}
          height={28}
          className="h-7 w-[22px] shrink-0 rounded object-cover object-top"
        />
      ) : null}
      <span className="flex min-w-0 flex-col">
        <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground/70">
          {label}
        </span>
        <span className="truncate text-[11.5px] font-semibold">{name}</span>
      </span>
    </>
  );
  return (
    <li className="min-w-0">
      {href ? (
        <Link
          href={href}
          className="flex min-w-0 items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 transition-colors hover:bg-secondary"
        >
          {body}
        </Link>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5 rounded-lg border border-primary/50 bg-primary/10 px-2 py-1">
          {body}
        </span>
      )}
    </li>
  );
}

/**
 * The neutral segmented sort control — the same shape the Comments header ships
 * (step 1): a view switch, never two blue pills, so the surface keeps one
 * primary action.
 */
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
      <main className="ph-no-capture mx-auto w-full max-w-2xl px-4 pb-12 pt-6 sm:pt-10 lg:px-8">
        <Tombstone title={title} detail={detail}>
          {attribution ? (
            <div className="rounded-lg border border-border bg-background px-3.5 py-2">
              <AttributionChip attribution={attribution} size="compact" />
            </div>
          ) : null}
        </Tombstone>
      </main>
  );
}
