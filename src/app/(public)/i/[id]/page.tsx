import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import { prefetchSession } from "@/lib/auth/current-user";
import { getPublishedCharacterRow } from "@/lib/characters/published-catalog";
import { getCard } from "@/lib/characters/character-store";
import { publicCardToCharacter } from "@/lib/characters/characters";
import { attributionUsers } from "@/lib/community/profiles";
import { readReactions } from "@/lib/community/reactions";
import { isFavorited } from "@/lib/community/favorites";
import { recordView, viewContext } from "@/lib/community/views";
import {
  getPublishedImage,
  type PublishedImageRow,
} from "@/lib/community/published-images";
import { countComments } from "@/lib/community/comments";
import { parseCommentSort, parseImageOrigin } from "@/lib/community/validators";
import {
  neighbourHref,
  resolveNeighbourhood,
} from "@/lib/community/image-neighbourhood";
import {
  characterUrl,
  ogImageUrl,
  publishedImageUrl,
  startChatUrl,
  startUrl,
} from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import { firstValue } from "@/lib/url-params";
import { cn } from "@/lib/utils";
import { displayTags } from "@/lib/community/tags";
import { formatRelativeTime } from "@/lib/relative-time";
import type { EntityViewProps } from "@/lib/community/analytics";
import { PublicShell } from "@/components/public-shell";
import { RailShell } from "@/components/rail-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import {
  AttributionChip,
  type Attribution,
} from "@/components/community/attribution-chip";
import { Tombstone } from "@/components/community/tombstone";
import { ReactionBar } from "@/components/community/reaction-bar";
import { FavoriteStar } from "@/components/community/favorite-star";
import { ShareSheet } from "@/components/community/share-sheet";
import { Comments } from "@/components/community/comments";
import { TagChip } from "@/components/community/tag-chip";
import { LightboxClose } from "@/components/community/lightbox-close";
import { LightboxKeys } from "@/components/community/lightbox-keys";
import { LightboxMenu } from "@/components/community/lightbox-menu";
import { LightboxRail } from "@/components/community/lightbox-rail";
import { LightboxTouch } from "@/components/community/lightbox-touch";
import { publicAvatarApi } from "@/lib/api-urls";

/**
 * The published-image page — `/i/[id]` (UI URL scheme §11.6, §14; community
 * §3.3, character wireframe §04).
 *
 * It was `\/c/[id]/[slug]?img=<imageId>` until the URL redesign: two ids in one
 * URL that had to agree, a canonical and an OG card grafted onto another page's
 * `generateMetadata`, and OG kind `i` with no page namespace behind it. A
 * conditional render with its own canonical identity is a ROUTE (§11.6), so it
 * became one — and the image→character edge, which was already single-sourced
 * server-side, moved out of the URL and into the page body where it belongs
 * (§15.1). No slug: an image has no name.
 *
 * Same (public) route group as `/c` and the same posture: 18+/onboarding gates
 * and the root ConsentGate inherited from the layouts, all content
 * server-rendered, tombstones render their stub, prev/next are ordinary links.
 */

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact" });

/** Canvas-3 §3a: ☆ ↗ ⋯ float ON the stage now that the footer is a filmstrip,
 *  so their triggers need the ✕ pill's plane instead of the in-bar chip's.
 *  `className` lands on each component's wrapper, hence the child selector —
 *  `>button` is the trigger only, never the popover/menu rows nested deeper.
 *  (FavoriteStar has its own `overlay` variant for exactly this and keeps its
 *  gold saved-state, so it is NOT given this.) */
const STAGE_FLOAT =
  "[&>button]:border-border [&>button]:bg-card/90 [&>button]:text-foreground [&>button]:backdrop-blur";

/** The publication INCLUDING tombstoned ones (this page renders their stub). */
const resolveImage = cache(
  async (rawParam: string): Promise<PublishedImageRow | null> => {
    let raw: string;
    try {
      raw = decodeURIComponent(rawParam);
    } catch {
      return null; // crawler garbage must 404, not URIError into a 500
    }
    return getPublishedImage(raw);
  },
);

/**
 * The character this image hangs off — the funnel the whole page exists to be.
 * Resolved from the image ROW (§15.1), never from the URL, which is what
 * retired the two-ids-that-must-agree failure mode.
 *
 * A missing or archived character means there is no public context left, so the
 * image page 404s with it — the same answer `/c/<id>` gives for that character.
 */
const resolveContext = cache(
  async (
    image: PublishedImageRow,
  ): Promise<{
    character: {
      name: string;
      publicId: string;
      cardId: string;
      tags: string[];
    };
    characterCreatorId: string;
  } | null> => {
    const row = await getPublishedCharacterRow(image.characterPublicId);
    if (!row || row.archived) return null;
    const record = await getCard(row.cardId);
    if (!record) return null;
    const card = publicCardToCharacter(record, {
      publicId: row.publicId,
      tagsOverride: row.tagsOverride,
      publishedAt: row.publishedAt,
    });
    if (!card) return null;
    return {
      character: {
        name: card.name,
        publicId: row.publicId,
        cardId: row.cardId,
        tags: displayTags(card.tags),
      },
      characterCreatorId: row.sourceUserId,
    };
  },
);

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { id } = await props.params;
  const image = await resolveImage(id);
  // notFound() HERE, not only in the page body — the public-page template's
  // streaming rule: the status line must be decided before the first flush.
  if (!image) notFound();
  const context = await resolveContext(image);
  if (!context) notFound();
  const { character } = context;

  return {
    title: `Image of ${character.name} · Char`,
    description: `A published image of ${character.name} on Char.`,
    alternates: { canonical: publishedImageUrl(image.publicId) },
    // §8.1: a tombstone is the thin-content noindex case, here as everywhere —
    // and it gets NO card either, so a removed image unfurls the site default
    // rather than a preview of what was taken down.
    ...(image.removedKind !== null
      ? { robots: { index: false } }
      : ogMetadata("i", image.publicId)),
  };
}

export default async function PublishedImagePage(props: PageProps) {
  const sessionPending = prefetchSession();
  const { id } = await props.params;
  const image = await resolveImage(id);
  if (!image) notFound();
  const context = await resolveContext(image);
  if (!context) notFound();
  const { character } = context;

  const commentSort = parseCommentSort(
    firstValue((await props.searchParams).comments),
  );
  const session = await sessionPending;
  const viewerId = session?.user?.id ?? null;
  const isCharacterCreator =
    viewerId !== null && viewerId === context.characterCreatorId;

  const imagePath = publishedImageUrl(image.publicId);
  const canonicalPath = characterUrl(character.publicId, character.name);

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

  // The SHELF this image is being browsed inside — ‹ ›, the filmstrip and ✕ all
  // come from it, so the three can never disagree with each other or with the
  // grid that was tapped. `?from=` names it; absent (a share, an OG click, a
  // notification) means the character's own gallery, which is also the floor
  // every unreadable shelf falls back to. See image-neighbourhood.ts.
  const [neighbourhood, reactions, publishers, saved, commentCount] =
    await Promise.all([
      resolveNeighbourhood(
        parseImageOrigin(firstValue((await props.searchParams).from)),
        {
          imagePublicId: image.publicId,
          character,
          viewerId,
          isCharacterCreator,
        },
      ),
      readReactions({ kind: "image", id: image.publicId }, viewerId),
      attributionUsers([image.publisherUserId]),
      isFavorited(viewerId, { kind: "image", id: image.publicId }),
      // The mobile sheet's peek hint (2a: `💬 9 ↑`) — the thread itself renders
      // inside <Comments>, this is just the number.
      countComments("image", image.publicId),
      // Slice 6a: the lightbox IS the image's page, so this is where its view is
      // counted — the publisher's own don't (§4).
      recordView(
        "image",
        image.publicId,
        image.publisherUserId,
        await viewContext(viewerId),
      ),
    ]);
  const siblings = neighbourhood.items;
  const index = siblings.findIndex((s) => s.publicId === image.publicId);
  const prev = index > 0 ? siblings[index - 1] : undefined;
  const next = index >= 0 ? siblings[index + 1] : undefined;
  const publisher = publishers.get(image.publisherUserId);
  const publisherAttribution: Attribution =
    !publisher || publisher.banned
      ? { kind: "deleted" }
      : !publisher.handle
        ? { kind: "legacy", name: publisher.name }
        : {
            kind: "user",
            name: publisher.name,
            handle: publisher.handle,
            avatarUrl: publisher.avatarUrl,
          };
  const isPublisher = viewerId === image.publisherUserId;

  // The lightbox's own §9 entity — the IMAGE, not the character page it renders
  // inside (slice 5c's `?img=` view is its own share target and its own funnel).
  const entity: EntityViewProps = {
    entity_kind: "image",
    entity_id: image.publicId,
    entity_name: character.name,
    creator_handle: publisher && !publisher.banned ? publisher.handle : null,
  };

  // ✕ / Esc / swipe-down land back on the shelf the reader came FROM — the
  // gallery, a tag, a profile, My images, or the character page. Paging keeps
  // the shelf: every neighbour link carries the resolved origin, so ‹ › never
  // silently swaps the set out from under the filmstrip.
  const closeHref = neighbourhood.closeHref;
  const hrefFor = (publicId: string): string =>
    neighbourHref(publicId, neighbourhood.origin);
  const prevHref = prev ? hrefFor(prev.publicId) : null;
  const nextHref = next ? hrefFor(next.publicId) : null;

  const body = (
    <>
      <TrackEntityView entity={entity} />
      {/* §04: ‹ › / arrow keys page the gallery, Esc dismisses. */}
      <LightboxKeys
        prevHref={prevHref}
        nextHref={nextHref}
        closeHref={closeHref}
      />
      {/* Lightbox hi-fi 1b: fills the viewport — no page shell, no bordered
          card (the tombstone branch above keeps PublicShell: a dead image is a
          page, not a viewer). `fixed inset-0` makes it a true overlay: the
          root layout's AppFooter still renders in flow below (logged out), and
          an in-flow h-dvh main + that footer = 64px of page scroll that drags
          Start chat off the top. Signed in on desktop it sits IN FLOW inside the
          RailShell instead (lg:static, h-full of the rail's h-dvh row), so the
          platform's icon rail stays beside the viewer exactly as in a chat
          room; AppFooter skips image pages for that case. z-40 sits under every
          modal (Modal z-50, consent z-100).
          Stage sits on the darkest plane; the mock's 4% has no token and
          --sidebar's 6% reads the same. */}
      <main
        className={cn(
          "fixed inset-0 z-40 flex flex-col bg-sidebar lg:flex-row",
          viewerId !== null && "lg:static lg:h-dvh",
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col">
          {/* The art carries ZERO chrome — ✕ and ‹ › float on the backdrop
              (desktop). On mobile the art is full-bleed under the 2a scrim and
              the touch layer owns swipe-page / swipe-down / tap-to-peek. */}
          <div className="relative flex min-h-0 flex-1 items-center justify-center lg:px-16 lg:py-6">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={image.url}
              alt={`Published image of ${character.name}`}
              width={768}
              height={768}
              className="h-full w-full object-cover object-top lg:h-auto lg:max-h-full lg:w-auto lg:max-w-full lg:rounded-md lg:object-contain lg:shadow-2xl lg:shadow-black/60"
            />
            <LightboxTouch
              prevHref={prevHref}
              nextHref={nextHref}
              closeHref={closeHref}
              className="absolute inset-0 lg:hidden"
            />
            {/* 2a top scrim: ✕ · counter pill · ☆ ↗ ⋯. The ↗ rides along — the
                caption's "same contents as the desktop stage footer" wins over
                the mock drawing only ☆ ⋯. No 18+ badge: the platform is 18+ by
                invariant, so it marks nothing (owner call 2026-08-22) — the
                grids keep theirs, where a mixed shelf makes it a real signal. */}
            <div className="absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 bg-linear-to-b from-sidebar/80 to-transparent p-3 pb-8 lg:hidden">
              <LightboxClose
                closeHref={closeHref}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-card/85 text-sm text-foreground backdrop-blur pointer-coarse:h-11 pointer-coarse:w-11"
              />
              {index >= 0 ? (
                <span className="mt-1.5 rounded-full bg-background/70 px-2.5 py-1 font-mono text-[10px] tabular-nums text-foreground/90 backdrop-blur">
                  {`${index + 1} / ${siblings.length}`}
                </span>
              ) : null}
              <div className="flex items-center gap-1.5">
                <FavoriteStar
                  targetKind="image"
                  targetId={image.publicId}
                  favorited={saved}
                  signedIn={!!viewerId}
                  returnTo={imagePath}
                  floatPrompt="below"
                />
                <ShareSheet
                  path={imagePath}
                  ogPath={ogImageUrl("i", image.publicId)}
                  title={`Image of ${character.name}`}
                  label="image"
                  explicit={image.explicit}
                  entity={entity}
                  variant="icon"
                />
                <LightboxMenu
                  imageUrl={image.url}
                  publicId={image.publicId}
                  hidden={image.hidden}
                  isPublisher={isPublisher}
                  isCharacterCreator={isCharacterCreator}
                  signedIn={!!viewerId}
                  returnTo={imagePath}
                  placement="down"
                />
              </div>
            </div>
            <LightboxClose
              closeHref={closeHref}
              className="absolute left-4 top-3.5 hidden h-8 w-8 items-center justify-center rounded-lg border border-border bg-card/90 text-sm text-foreground backdrop-blur transition-colors hover:bg-secondary lg:flex"
            />
            {/* §3a: the stage footer became the filmstrip, so the actions it
                used to hold float on the art opposite ✕ — the private ☆ still
                lives HERE and the public ♥ in the rail (retention §2a: never
                adjacent). ⋯ owns Download/Report/Hide/Delete. */}
            <div
              className={`absolute right-4 top-3.5 z-10 hidden items-center gap-2 lg:flex ${STAGE_FLOAT}`}
            >
              <FavoriteStar
                targetKind="image"
                targetId={image.publicId}
                favorited={saved}
                signedIn={!!viewerId}
                returnTo={imagePath}
                variant="overlay"
                floatPrompt="below"
              />
              <ShareSheet
                path={imagePath}
                ogPath={ogImageUrl("i", image.publicId)}
                title={`Image of ${character.name}`}
                label="image"
                explicit={image.explicit}
                entity={entity}
                variant="icon"
              />
              <LightboxMenu
                imageUrl={image.url}
                publicId={image.publicId}
                hidden={image.hidden}
                isPublisher={isPublisher}
                isCharacterCreator={isCharacterCreator}
                signedIn={!!viewerId}
                returnTo={imagePath}
                placement="down"
              />
            </div>
            {/* §3a: views ride the art as a quiet pill (the counter it used to
                sit beside is the filmstrip's job now). */}
            {image.viewCount > 0 ? (
              <span className="absolute bottom-3.5 left-4 hidden rounded-full border border-border bg-card/85 px-2.5 py-1 font-mono text-[10px] tabular-nums text-foreground/75 backdrop-blur lg:block">
                {`${NUMBER_FORMAT.format(image.viewCount)} ${image.viewCount === 1 ? "view" : "views"}`}
              </span>
            ) : null}
            {prevHref ? (
              <Link
                replace
                href={prevHref}
                aria-label="Previous image"
                className="absolute left-4 top-1/2 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card/85 text-foreground backdrop-blur transition-colors hover:bg-secondary lg:flex"
              >
                ‹
              </Link>
            ) : null}
            {nextHref ? (
              <Link
                replace
                href={nextHref}
                aria-label="Next image"
                className="absolute right-4 top-1/2 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card/85 text-foreground backdrop-blur transition-colors hover:bg-secondary lg:flex"
              >
                ›
              </Link>
            ) : null}
          </div>

          {/* §3a: the stage footer is the GALLERY FILMSTRIP — the shelf this
              image sits in, one tap per sibling, current one ringed. It says
              "3 / 8" better than the counter it replaces did, so the counter is
              gone from desktop (the mobile scrim still carries it: no filmstrip
              there). Same rows the ‹ › arrows page through, so the two agree by
              construction — the creator's hidden images included, for them.
              `replace` matches the arrows: paging must not stack history.
              ponytail: no scroll-into-view for the active thumb — 24 thumbs
              (GALLERY_LIMIT) fit a 1440px stage; add one if the cap rises. */}
          {siblings.length > 1 ? (
            <div className="hidden h-[68px] shrink-0 items-center justify-center border-t border-border/60 px-4 lg:flex">
              <ul className="flex max-w-full items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {siblings.map((s) => {
                  const current = s.publicId === image.publicId;
                  return (
                    <li key={s.publicId} className="shrink-0">
                      <Link
                        replace
                        href={hrefFor(s.publicId)}
                        aria-label={`Image of ${character.name}`}
                        aria-current={current ? "true" : undefined}
                        className="block"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={s.url}
                          alt=""
                          width={36}
                          height={48}
                          className={
                            current
                              ? "h-12 w-9 rounded-md object-cover object-top outline-2 outline-offset-1 outline-primary"
                              : "h-12 w-9 rounded-md border border-border object-cover object-top opacity-55 transition-opacity hover:opacity-100"
                          }
                        />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>

        {/* The info rail (1b) / mobile bottom sheet (2a/2b): every image is a
            funnel back into the character. Pinned zones — funnel header,
            byline + reactions — then comments own ALL remaining height with
            the composer pinned. LightboxRail wears both layouts; the content
            stays server-rendered. */}
        <LightboxRail
          pinned={
            <>
              <div className="flex flex-none flex-col gap-2.5 border-b border-border/60 p-3.5">
                <div className="flex items-center gap-2.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={publicAvatarApi(character.cardId)}
                    alt=""
                    width={36}
                    height={44}
                    className="h-11 w-9 shrink-0 rounded-lg border border-border object-cover object-top"
                  />
                  <div className="min-w-0 flex-1">
                    <Link
                      href={canonicalPath}
                      className="block truncate text-sm font-semibold hover:underline"
                    >
                      {character.name}
                    </Link>
                    {/* Tags demoted to the subtitle line (1b): the shared chip in
                  quiet clothes — bare mono text, no pill. */}
                    {character.tags.length ? (
                      <ul className="flex gap-1.5 overflow-hidden whitespace-nowrap">
                        {character.tags.slice(0, 3).map((t) => (
                          <li key={t} className="shrink-0">
                            <TagChip
                              tag={t}
                              className="border-0 bg-transparent p-0 text-[10px] leading-4 text-primary/70 hover:bg-transparent hover:text-primary"
                            />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </div>
                {/* §2a/§3a: the CTA PAIR. Both doors this image opens, side by
                side — chat primary, the studio (where this image came from)
                secondary. Studio generation is rooted in an OWNED lineage, so
                it takes the same `/start` entry Discover's "✨ Generate images"
                uses (`?to=images`): one place that re-runs auth/18+/onboarding
                and reuses an existing clone rather than a second copy. */}
                <div className="flex gap-2">
                  <Link
                    href={startChatUrl(character.publicId)}
                    className="flex flex-1 items-center justify-center rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 pointer-coarse:min-h-11"
                  >
                    Start chat
                  </Link>
                  <Link
                    href={startUrl(character.publicId, { to: "images" })}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground transition-colors hover:bg-secondary pointer-coarse:min-h-11"
                  >
                    <span aria-hidden className="text-[11px] text-primary">
                      ✦
                    </span>
                    Open in Studio
                  </Link>
                </div>
              </div>

              <div className="flex flex-none flex-col gap-2 border-b border-border/60 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[10px] text-muted-foreground/70">
                    published by
                  </span>
                  {/* handleOnly: the mock's byline is `@mika` — name + handle here
                  read as a duplicate (worst when name === handle). */}
                  <AttributionChip
                    attribution={publisherAttribution}
                    size="compact"
                    handleOnly
                  />
                  <span className="font-mono text-[10px] text-muted-foreground/70">
                    {`· ${formatRelativeTime(image.publishedAt, { suffix: false })}`}
                  </span>
                </div>
                <div className="flex items-end justify-between gap-2">
                  <ReactionBar
                    targetKind="image"
                    targetId={image.publicId}
                    counts={reactions.counts}
                    mine={reactions.mine}
                    signedIn={!!viewerId}
                    returnTo={imagePath}
                    emptyHint="be the first to react"
                  />
                  {/* 2a's peek hint — passive on purpose: the whole peek sheet
                  expands on tap (LightboxRail), this just says what's below. */}
                  <span
                    aria-hidden
                    className="whitespace-nowrap font-mono text-[10px] text-muted-foreground/70 lg:hidden"
                  >
                    {`💬 ${NUMBER_FORMAT.format(commentCount)} ↑`}
                  </span>
                </div>
              </div>
            </>
          }
          comments={
            /* The shared component's fourth mount (§4: comments accept image),
               in the fill layout: list scrolls, composer pinned bottom. */
            <Comments
              targetKind="image"
              targetId={image.publicId}
              sort={commentSort}
              viewerId={viewerId}
              basePath={imagePath}
              layout="fill"
            />
          }
        />
      </main>
    </>
  );

  // Signed in → the same forced icon rail as the chat room, so opening an image
  // from the gallery keeps the platform's chrome; logged out → the bare overlay.
  return viewerId !== null ? <RailShell>{body}</RailShell> : body;
}
