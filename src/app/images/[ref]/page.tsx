import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSession, requireUserId } from "@/lib/auth/current-user";
import { findUserImage, listUserImages } from "@/lib/images/library";
import { imageViewPath } from "@/lib/images/urls";
import { avatarPathOrNull, getCharacterById, type Character } from "@/lib/characters/characters";
import { getPersonaById } from "@/lib/personas/personas";
import { publicCharacterForLineage } from "@/lib/community/published-images";
import { readReactions } from "@/lib/community/reactions";
import { findStudioSessionForImage } from "@/lib/studio/sessions";
import { parseCommentSort } from "@/lib/community/validators";
import {
  MY_IMAGES_PATH,
  chatUrl,
  characterEditorUrl,
  myImageUrl,
  personaEditorUrl,
  STUDIO_IMAGE_PARAM,
  studioUrl,
} from "@/lib/app-urls";
import { characterUrl, ogImageUrl, publishedImageUrl } from "@/lib/community/urls";
import { firstValue, withParam } from "@/lib/url-params";
import { formatRelativeTime } from "@/lib/relative-time";
import type { EntityViewProps } from "@/lib/community/analytics";
import type { GeneratedImageView } from "@/lib/validators";
import { usdFromMicro } from "@/components/images/price";
import { LightboxKeys } from "@/components/community/lightbox-keys";
import { LightboxArt } from "@/components/community/lightbox-touch";
import { LightboxRail } from "@/components/community/lightbox-rail";
import {
  LightboxDesktopControls,
  LightboxFilmstrip,
  LightboxFunnelHeader,
  LightboxScrim,
  type FunnelAction,
} from "@/components/community/lightbox-stage";
import { ReactionBar } from "@/components/community/reaction-bar";
import { ShareSheet } from "@/components/community/share-sheet";
import { Comments } from "@/components/community/comments";
import { PublishImageButton } from "@/components/community/publish-image";
import { MarkImagesSeen } from "@/components/images/mark-images-seen";
import { avatarSized } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";

/**
 * The private image viewer — `/images/<ref>` (UI URL scheme §11 R1: identity in
 * the path; `ref` = generated_image.short_id, the same humane ref
 * `GeneratedImageView.id` carries and `/api/images/<ref>` takes).
 *
 * It replaced My images' in-page modal: a tile is a real link, so an image has
 * an address, the back button works, and ✕ returns to the grid. Only the OWNER
 * can open it — `findUserImage` / `listUserImages` are userId-scoped, so a
 * foreign ref, an unknown ref and a refused image are the same 404 (rule 6).
 *
 * The SAME stage and rail as the public `/i/<id>`, with the OWNER's content in
 * the rail: the subject + the CTA pair (Studio first — this image IS Studio
 * output — then Chat), the "made with" provenance, and the publication zone —
 * a PUBLISHED image mounts the real reactions + comments against its public id
 * (one thread, seen from both pages) and links out to the public page; an
 * unpublished one gets the Publish door instead. The SHELF is the My images
 * grid itself: the same `listUserImages` read, in the same order, so ‹ ›, the
 * filmstrip and the grid can never disagree (image-neighbourhood.ts rule 1 —
 * here without a `?from=`, because this page has exactly one shelf).
 *
 * Gates: `../layout.tsx` (auth · 18+ · onboarding); `requireUserId()` below is
 * the same defence in depth the index page keeps. Shell: `[ref]/layout.tsx`
 * mounts the rail, so this body sits in flow beside it exactly as the signed-in
 * `/i/<id>` does, and `AppFooter` skips the page (`isMyImagePage`).
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your image · Char",
  // Private page — never indexed, and it is behind a session anyway.
  robots: { index: false },
};

type PageProps = {
  params: Promise<{ ref: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact" });

/** The rail's header data for whatever this image is OF. */
interface Subject {
  name: string;
  avatarUrl: string | null;
  href: string;
  primary: FunnelAction;
  secondary?: FunnelAction;
  /** Where a "reuse this prompt" lands — the subject's studio, when it has one. */
  studioHref: string | null;
  /** The character's name for the Publish modal; null when the image can't be
   *  published at all (persona-rooted, or the character is gone). */
  publishableAs: string | null;
  /** The resolved character, when the image is of one — what the "publish the
   *  character first" door needs. */
  character: Character | null;
}

/**
 * Character-rooted → its own lineage, straight to the OWNED studio / chat (no
 * `/start` clone hop: the reader IS the owner). Persona-rooted → the persona
 * editor; the Studio door still opens (the picker), because "make more" is the
 * next step either way. A subject that no longer resolves keeps the Studio door
 * and nothing else — an image outlives the thing it was made for.
 */
async function resolveSubject(
  userId: string,
  owned: { id: string; characterLineageId: string | null; personaId: string | null },
  imageRef: string,
  characterRef: string | null,
): Promise<Subject> {
  if (owned.characterLineageId) {
    const lineageId = owned.characterLineageId;
    const [character, session] = await Promise.all([
      getCharacterById(userId, lineageId),
      findStudioSessionForImage(userId, owned.id),
    ]);
    const ref = character?.id ?? characterRef;
    const name = character?.name || "Your character";
    if (ref) {
      // M-29: a Studio image goes back to the session that MADE it, with the
      // image on the canvas — not to whichever session happens to be active.
      // Anything else (a chat/portrait image, a deleted session) keeps the
      // character's studio.
      const madeIn = session?.characterLineageId === lineageId ? session : null;
      const studioHref = madeIn ? studioUrl(ref, madeIn.shortId) : studioUrl(ref);
      return {
        name,
        // The funnel header's 36×44 box (lightbox-stage.tsx): the peek tier.
        avatarUrl: character ? avatarSized(character.avatarPath, AVATAR_PEEK_WIDTH) : null,
        href: characterEditorUrl(ref),
        primary: {
          href: madeIn ? withParam(studioHref, STUDIO_IMAGE_PARAM, imageRef) : studioHref,
          label: "Open in Studio",
          studio: true,
        },
        secondary: { href: chatUrl(ref), label: "Chat" },
        studioHref,
        publishableAs: name,
        character,
      };
    }
  } else if (owned.personaId) {
    const persona = await getPersonaById(userId, owned.personaId);
    if (persona) {
      return {
        name: persona.name,
        avatarUrl: persona.avatarPath,
        href: personaEditorUrl(persona.id),
        primary: { href: studioUrl(), label: "Open Studio", studio: true },
        secondary: { href: personaEditorUrl(persona.id), label: "Edit persona" },
        studioHref: null,
        publishableAs: null,
        character: null,
      };
    }
  }
  return {
    name: "Your image",
    avatarUrl: null,
    href: MY_IMAGES_PATH,
    primary: { href: studioUrl(), label: "Open Studio", studio: true },
    studioHref: null,
    publishableAs: null,
    character: null,
  };
}

export default async function MyImagePage(props: PageProps) {
  const userId = await requireUserId();
  const session = await getSession();
  const { ref: rawRef } = await props.params;
  let ref: string;
  try {
    ref = decodeURIComponent(rawRef);
  } catch {
    notFound(); // garbage must 404, not URIError into a 500
  }

  // Identity + the 404 gate (owner-scoped; refused rows excluded), and THE
  // grid's read — the shelf this image is browsed inside. Both userId-scoped.
  const [owned, shelf] = await Promise.all([
    findUserImage(userId, ref),
    listUserImages(userId, { kind: "all" }),
  ]);
  if (!owned) notFound();
  const index = shelf.findIndex((v) => v.id === ref);
  // A deep link to an image past the library's cap (IMAGE_LIST_LIMIT) still
  // renders — as a shelf of one: no ‹ ›, no strip, and (the view being the only
  // producer of model/price/publication) a bare provenance line.
  const view: GeneratedImageView | undefined = index >= 0 ? shelf[index] : undefined;
  const src = view?.viewUrl ?? imageViewPath(owned.hash);
  // The user's own words only; the stored render prompt never reaches here.
  const prompt = view ? view.prompt : owned.userPrompt;
  const published = view?.published ?? null;

  const subject = await resolveSubject(userId, owned, ref, view?.characterRef ?? null);
  const pagePath = myImageUrl(ref);
  const commentSort = parseCommentSort(firstValue((await props.searchParams).comments));
  // The publication zone's data: the live reaction state for a published image,
  // or where a publish would land for one that isn't (both userId-scoped).
  const [reactions, landing] = await Promise.all([
    published ? readReactions({ kind: "image", id: published.id }, userId) : null,
    !published && owned.characterLineageId && subject.publishableAs
      ? publicCharacterForLineage(userId, owned.characterLineageId)
      : null,
  ]);

  // The character isn't public yet → the Publish door can publish it IN PLACE
  // (the same props the library's ⋯ menu hands the character publish flow),
  // then continue into the image confirm. nextSeq 1: nothing live exists —
  // the server's upsert is the authority on the real version number anyway.
  const publishCharacter =
    !published && !landing && subject.character
      ? {
          ref: subject.character.id,
          nextSeq: 1,
          allowImageGeneration: false,
          publisher: {
            name: session?.user?.name || "You",
            handle: session?.user?.handle ?? null,
          },
          target: {
            name: subject.character.name,
            description: subject.character.description,
            personality: subject.character.personality ?? "",
            tags: subject.character.tags,
            avatarPath: avatarPathOrNull(subject.character),
          },
        }
      : undefined;

  const prev = index > 0 ? shelf[index - 1] : undefined;
  const next = index >= 0 ? shelf[index + 1] : undefined;
  const prevHref = prev ? myImageUrl(prev.id) : null;
  const nextHref = next ? myImageUrl(next.id) : null;
  // ✕ / Esc / swipe-down: back to the grid (closeLightbox goes BACK when the
  // viewer was reached client-side, so scroll position survives).
  const closeHref = MY_IMAGES_PATH;

  // The §9 entity a share of the PUBLIC page aggregates on — the same object
  // `/i/<id>` hands its own ShareSheet, keyed on the published id.
  const entity: EntityViewProps | null = published
    ? {
        entity_kind: "image",
        entity_id: published.id,
        entity_name: subject.name,
        creator_handle: null,
      }
    : null;

  return (
    <>
      {/* Looking at your images IS seeing them — clears the sidebar dot. */}
      <MarkImagesSeen at={shelf[0]?.createdAt ?? 0} />
      <LightboxKeys prevHref={prevHref} nextHref={nextHref} closeHref={closeHref} />
      {/* The same stage + rail as the signed-in `/i/<id>`: in flow inside the
          rail shell's h-dvh row on desktop, a full-bleed overlay with the
          bottom sheet on phones. */}
      <main className="fixed inset-0 z-40 flex flex-col bg-sidebar lg:static lg:h-dvh lg:flex-row">
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="relative flex min-h-0 flex-1 items-center justify-center lg:px-16 lg:py-6">
            <LightboxArt
              src={src}
              alt={`Your image of ${subject.name}`}
              prev={prev && prevHref ? { href: prevHref, url: prev.viewUrl } : null}
              next={next && nextHref ? { href: nextHref, url: next.viewUrl } : null}
              closeHref={closeHref}
            />
            <LightboxScrim closeHref={closeHref} index={index} count={shelf.length} />
            <LightboxDesktopControls
              prevHref={prevHref}
              nextHref={nextHref}
              closeHref={closeHref}
            />
          </div>
          <LightboxFilmstrip
            items={shelf.map((s) => ({
              key: s.id,
              href: myImageUrl(s.id),
              url: s.tileUrl,
              current: s.id === ref,
            }))}
            alt={`Your image of ${subject.name}`}
          />
        </div>

        {/* The info rail / mobile bottom sheet — the OWNER's rail. Pinned zones:
            the funnel header, "made with", the publication zone; then comments
            own all remaining height (a published image's real thread — the
            same one the public page shows — or the reason there is none yet). */}
        <LightboxRail
          // Unpublished: up would reveal only the "no comments yet" line.
          expandable={Boolean(published)}
          pinned={
            <>
              <LightboxFunnelHeader
                avatarUrl={subject.avatarUrl}
                name={subject.name}
                href={subject.href}
                primary={subject.primary}
                secondary={subject.secondary}
              />

              {/* §03's "Made with" card as a rail zone: the source prompt (two
                  lines, tap to unfold — a native <details>), then the
                  provenance line — model · what it cost · when — and the
                  "reuse" door back into the Studio (`?prompt=` is the studio
                  composer's one-shot seed). */}
              <div className="flex flex-none flex-col gap-1.5 border-b border-border/60 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-muted-foreground/70">
                  <span>made with</span>
                  {/* A model that has left the roster yields no name — the line
                      just gets shorter, never a dangling separator. */}
                  {view?.modelName ? <span>{view.modelName}</span> : null}
                  {view?.priceMicroPerImage != null ? (
                    <span className="text-success">{usdFromMicro(view.priceMicroPerImage)}</span>
                  ) : null}
                  {view ? <span>{formatRelativeTime(view.createdAt, { suffix: false })}</span> : null}
                </div>
                {/* No user words (a card-written portrait, an older row) → no
                    prompt and no reuse door, never the render prompt. */}
                {prompt ? (
                  <details className="group">
                    <summary className="line-clamp-2 cursor-pointer list-none whitespace-pre-wrap text-[11.5px] leading-relaxed text-foreground/85 group-open:line-clamp-none [&::-webkit-details-marker]:hidden">
                      {prompt}
                    </summary>
                  </details>
                ) : null}
                {subject.studioHref && prompt ? (
                  <Link
                    href={withParam(subject.studioHref, "prompt", prompt)}
                    className="self-start font-mono text-[10.5px] text-primary hover:underline touch-zone pointer-coarse:leading-[44px]"
                  >
                    Reuse this prompt in Studio →
                  </Link>
                ) : null}
              </div>

              {published && reactions && entity ? (
                // PUBLISHED: the live social state, the same rows the public
                // page shows — reacting here is reacting there.
                <div className="flex flex-none flex-col gap-2 border-b border-border/60 px-3.5 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[10px] text-muted-foreground/70">
                      Published ✓
                    </span>
                    {/* `from=m`: the public page then pages YOUR published
                        images and ✕ lands back in My images. */}
                    <Link
                      href={publishedImageUrl(published.id, { kind: "mine" })}
                      className="font-mono text-[10px] text-primary hover:underline touch-zone pointer-coarse:leading-[44px]"
                    >
                      View public page →
                    </Link>
                    {/* The share is of the PUBLIC page — a private URL never
                        leaves this account (publish wall). */}
                    <ShareSheet
                      path={publishedImageUrl(published.id)}
                      ogPath={ogImageUrl("i", published.id)}
                      title={`Image of ${subject.name}`}
                      label="image"
                      explicit={view?.explicit ?? false}
                      entity={entity}
                      variant="icon"
                      className="ml-auto"
                    />
                  </div>
                  <div className="flex items-end justify-between gap-2">
                    <ReactionBar
                      targetKind="image"
                      targetId={published.id}
                      counts={reactions.counts}
                      mine={reactions.mine}
                      signedIn
                      returnTo={pagePath}
                      emptyHint="no reactions yet"
                    />
                    <span
                      aria-hidden
                      className="whitespace-nowrap font-mono text-[10px] text-muted-foreground/70 lg:hidden"
                    >
                      {`💬 ${NUMBER_FORMAT.format(published.comments)} ↑`}
                    </span>
                  </div>
                </div>
              ) : (
                // UNPUBLISHED: the Publish door. The button stays visible and
                // explains itself when the character isn't public yet (the
                // studio's posture for every blocked action); a persona-rooted
                // image has no character page to land on, so it says so.
                <div className="flex flex-none flex-col gap-2 border-b border-border/60 px-3.5 py-2.5">
                  <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                    {subject.publishableAs
                      ? `Only you can see this. Publish it to ${subject.publishableAs}'s gallery to get reactions and comments.`
                      : "Only you can see this. Persona images stay private — publishing is for character images."}
                  </p>
                  {subject.publishableAs ? (
                    <PublishImageButton
                      imageId={ref}
                      url={src}
                      characterName={subject.publishableAs}
                      explicit={view?.explicit ?? false}
                      characterPublic={landing !== null}
                      imagesAllowed={landing?.imagesAllowed ?? false}
                      characterUrl={
                        landing ? characterUrl(landing.publicId, subject.publishableAs) : undefined
                      }
                      publishCharacter={publishCharacter}
                      className="self-start"
                    />
                  ) : null}
                </div>
              )}
            </>
          }
          comments={
            published ? (
              /* The shared component's fifth mount, against the PUBLISHED id —
                 one thread, readable and answerable from either page. */
              <Comments
                targetKind="image"
                targetId={published.id}
                sort={commentSort}
                viewerId={userId}
                basePath={pagePath}
                layout="fill"
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                <p className="font-mono text-[10.5px] text-muted-foreground/70">
                  Comments appear here once the image is published.
                </p>
              </div>
            )
          }
        />
      </main>
    </>
  );
}
