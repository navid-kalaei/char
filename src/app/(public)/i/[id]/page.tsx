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
  listGalleryImages,
  type PublishedImageRow,
} from "@/lib/community/published-images";
import { countComments } from "@/lib/community/comments";
import { parseCommentSort } from "@/lib/community/validators";
import {
  characterUrl,
  ogImageUrl,
  publishedImageUrl,
  startChatUrl,
} from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import { firstValue } from "@/lib/url-params";
import { displayTags } from "@/lib/community/tags";
import { formatRelativeTime } from "@/lib/relative-time";
import type { EntityViewProps } from "@/lib/community/analytics";
import { PublicShell } from "@/components/public-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { AttributionChip, type Attribution } from "@/components/community/attribution-chip";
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

/** The publication INCLUDING tombstoned ones (this page renders their stub). */
const resolveImage = cache(async (rawParam: string): Promise<PublishedImageRow | null> => {
  let raw: string;
  try {
    raw = decodeURIComponent(rawParam);
  } catch {
    return null; // crawler garbage must 404, not URIError into a 500
  }
  return getPublishedImage(raw);
});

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
    character: { name: string; publicId: string; cardId: string; tags: string[] };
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

  const commentSort = parseCommentSort(firstValue((await props.searchParams).comments));
  const session = await sessionPending;
  const viewerId = session?.user?.id ?? null;
  const isCharacterCreator = viewerId !== null && viewerId === context.characterCreatorId;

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

  // Siblings for ‹ ›. The creator's own hidden images page too — they are the
  // only one who can see them, and skipping them would make the arrows lie.
  const [siblings, reactions, publishers, saved, commentCount] = await Promise.all([
    listGalleryImages(character.publicId, isCharacterCreator),
    readReactions({ kind: "image", id: image.publicId }, viewerId),
    attributionUsers([image.publisherUserId]),
    isFavorited(viewerId, { kind: "image", id: image.publicId }),
    // The mobile sheet's peek hint (2a: `💬 9 ↑`) — the thread itself renders
    // inside <Comments>, this is just the number.
    countComments("image", image.publicId),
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

  // ✕ / Esc / swipe-down land on the character's gallery — the shelf this image
  // sits in, which is what the reader was looking at.
  const closeHref = `${canonicalPath}#gallery`;
  const prevHref = prev ? publishedImageUrl(prev.publicId) : null;
  const nextHref = next ? publishedImageUrl(next.publicId) : null;

  return (
    <>
      <TrackEntityView entity={entity} />
      {/* §04: ‹ › / arrow keys page the gallery, Esc dismisses. */}
      <LightboxKeys prevHref={prevHref} nextHref={nextHref} closeHref={closeHref} />
      {/* Lightbox hi-fi 1b: fills the viewport — no page shell, no bordered
          card (the tombstone branch above keeps PublicShell: a dead image is a
          page, not a viewer). `fixed inset-0` makes it a true overlay: the
          root layout's AppFooter still renders in flow below, and an in-flow
          h-dvh main + that footer = 64px of page scroll that drags Start chat
          off the top. z-40 sits under every modal (Modal z-50, consent z-100).
          Stage sits on the darkest plane; the mock's 4% has no token and
          --sidebar's 6% reads the same. */}
      <main className="fixed inset-0 z-40 flex flex-col bg-sidebar lg:flex-row">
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
            {/* 2a top scrim: ✕ · counter+18+ pill · ☆ ↗ ⋯. The ↗ rides along —
                the caption's "same contents as the desktop stage footer" wins
                over the mock drawing only ☆ ⋯. */}
            <div className="absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 bg-linear-to-b from-sidebar/80 to-transparent p-3 pb-8 lg:hidden">
              <LightboxClose
                closeHref={closeHref}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-card/85 text-sm text-foreground backdrop-blur pointer-coarse:h-11 pointer-coarse:w-11"
              />
              {index >= 0 || image.explicit ? (
                <span className="mt-1.5 rounded-full bg-background/70 px-2.5 py-1 font-mono text-[10px] tabular-nums text-foreground/90 backdrop-blur">
                  {[
                    index >= 0 ? `${index + 1} / ${siblings.length}` : null,
                    image.explicit ? "18+" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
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

          {/* The 46px stage footer owns the meta: counter · views · 18+ chip
              left, ☆ ↗ ⋯ right. The private ☆ lives HERE and the public ♥ in
              the rail (retention §2a: never adjacent). The lightbox IS the
              image's share target (§3.3: one URL per image, no route of its
              own); ⋯ owns Download/Report/Hide/Delete. */}
          <div className="hidden h-[46px] shrink-0 items-center gap-3.5 border-t border-border/60 px-4 lg:flex">
            {index >= 0 ? (
              <span className="font-mono text-[10.5px] tabular-nums text-foreground/80">
                {`${index + 1} / ${siblings.length}`}
              </span>
            ) : null}
            {image.viewCount > 0 ? (
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground/70">
                {`${NUMBER_FORMAT.format(image.viewCount)} ${image.viewCount === 1 ? "view" : "views"}`}
              </span>
            ) : null}
            {image.explicit ? (
              <span className="rounded-full border border-border px-1.5 py-0.5 text-[9px] font-bold text-foreground/80">
                18+
              </span>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              <FavoriteStar
                targetKind="image"
                targetId={image.publicId}
                favorited={saved}
                signedIn={!!viewerId}
                returnTo={imagePath}
                floatPrompt="above"
              />
              <ShareSheet
                path={imagePath}
                ogPath={ogImageUrl("i", image.publicId)}
                title={`Image of ${character.name}`}
                label="image"
                explicit={image.explicit}
                entity={entity}
                variant="icon"
                placement="up"
              />
              <LightboxMenu
                imageUrl={image.url}
                publicId={image.publicId}
                hidden={image.hidden}
                isPublisher={isPublisher}
                isCharacterCreator={isCharacterCreator}
                signedIn={!!viewerId}
                returnTo={imagePath}
              />
            </div>
          </div>
        </div>

        {/* The info rail (1b) / mobile bottom sheet (2a/2b): every image is a
            funnel back into the character. Pinned zones — funnel header,
            byline + reactions — then comments own ALL remaining height with
            the composer pinned. LightboxRail wears both layouts; the content
            stays server-rendered. */}
        <LightboxRail
          pinned={
            <>
          <div className="flex flex-none items-center gap-2.5 border-b border-border/60 p-3.5">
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
            <Link
              href={startChatUrl(character.publicId)}
              className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Start chat
            </Link>
          </div>

          <div className="flex flex-none flex-col gap-2 border-b border-border/60 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10px] text-muted-foreground/70">published by</span>
              {/* handleOnly: the mock's byline is `@mika` — name + handle here
                  read as a duplicate (worst when name === handle). */}
              <AttributionChip attribution={publisherAttribution} size="compact" handleOnly />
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
              <span aria-hidden className="whitespace-nowrap font-mono text-[10px] text-muted-foreground/70 lg:hidden">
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
}
