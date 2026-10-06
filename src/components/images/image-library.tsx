"use client";

// The subject's PRIVATE image library (Prompt 8 §03) — the grid, the one-image
// viewer, and the empty state that teaches the studio.
//
// "private · only you" is the literal truth here, not a promise: `/api/images`
// scopes every row to the session user, and `/img/<hash>` 404s for anyone else.
// Publishing an image later (slice 5) never MOVES it out of here — the library is
// the private source, and a published image is an additional row elsewhere.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronRight, CornerUpLeft, MessageCircle } from "lucide-react";
import { ReactionCount } from "@/components/community/reaction-count";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { ImageListResponseSchema, type GeneratedImageView } from "@/lib/validators";
import { usdFromMicro } from "@/components/images/price";
import { OverflowTile, PendingImageTile } from "@/components/images/image-states";
import { PublishImageButton } from "@/components/community/publish-image";
import { cn } from "@/lib/utils";
import { imageApi, imageAvatarApi, imagesApi } from "@/lib/api-urls";
import { publishedImageUrl } from "@/lib/community/urls";

/** The images-list SWR key for one subject. Since §10 A4 the per-subject lists
 *  are sub-collections under their parent, so this is a PATH, not a query — the
 *  three competing scope params (S9) are gone. */
/** A tile's accessible name: the user's own words when the image has them. */
function tileLabel(image: GeneratedImageView): string {
  return image.prompt ? `Image generated from: ${image.prompt.slice(0, 80)}` : "Generated image";
}

export function imageListKey(
  scope:
    | { kind: "character"; lineageRef: string }
    | { kind: "persona"; personaRef: string }
    | { kind: "all" },
): string {
  return imagesApi(scope);
}

function ImageTile({
  image,
  selected = false,
  /** §03 tiles are 3/4 portraits; §04's pick grids are square, and the
   *  profile-avatar variant is round — one tile, three shapes. */
  shape = "portrait",
  onClick,
}: {
  image: GeneratedImageView;
  selected?: boolean;
  shape?: "portrait" | "square" | "round";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={tileLabel(image)}
      data-attr="images:tile"
      className={cn(
        // ph-no-capture: the aria-label above carries prompt text — keep the
        // whole element out of autocapture attrs and replay snapshots.
        "ph-no-capture",
        // `w-full` is load-bearing: a <button> is inline-block, so `aspect-[3/4]`
        // with no width collapses the tile to the intrinsic image size instead of
        // filling its track. The parent (strip cell or grid column) sets the width.
        "relative w-full shrink-0 overflow-hidden border bg-muted/30 transition-shadow",
        shape === "portrait" ? "aspect-[3/4] rounded-9" : "aspect-square",
        shape === "square" && "rounded-9",
        shape === "round" && "rounded-full",
        selected
          ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
          : "opacity-90 hover:opacity-100 hover:shadow-md",
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an
          authorizing route, not an optimizable static asset. */}
      <img src={image.tileUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
      {/* No 18+ badge anywhere in the owner's private view (owner ruling): the
          whole platform is 18+, so labeling one image was misleading. The
          explicit flag still rides the data for publish time. */}
    </button>
  );
}

/**
 * §03's empty state: ONE teaching card with ONE action, naming the price floor
 * so the cost of the thing it is selling is known before the click. Doubles as
 * the strip's zero state, which is why it takes the studio href rather than
 * assuming one.
 */
export function ImageLibraryEmpty({
  subjectName,
  studioHref,
  priceFloorMicro,
}: {
  subjectName: string;
  studioHref: string;
  /** Cheapest model in the live roster. Absent ⇒ the price sentence is dropped
   *  rather than guessed — a wrong floor is worse than no floor. */
  priceFloorMicro?: number;
}) {
  return (
    <div className="flex flex-col items-center gap-2.5 rounded-xl border bg-card/40 px-4 py-6 text-center">
      <span
        aria-hidden
        className="flex size-11 items-center justify-center rounded-md border-[1.5px] border-dashed border-border text-lg text-remix"
      >
        ✦
      </span>
      <p className="text-[14.5px] font-bold">No images of {subjectName} yet</p>
      <p className="max-w-[280px] text-xs leading-relaxed text-muted-foreground">
        Generate portraits in their style
        {priceFloorMicro != null ? (
          <>
            {" "}
            — from <span className="text-success">{usdFromMicro(priceFloorMicro)}</span> an image
          </>
        ) : null}
        . Prompts are written for you from the card.
      </p>
      <Link href={studioHref}>
        <Button type="button" className="min-h-11">
          Open the studio
        </Button>
      </Link>
    </div>
  );
}

/**
 * The strip mounted on the character editor and the studio page. A 4-up grid
 * from `sm` up, a horizontally scrolling strip on a phone — §03's two shapes are
 * one list with different wrapping, not two components.
 */
export function CharacterImageLibrary({
  lineageRef,
  characterName,
  studioHref,
  priceFloorMicro,
  publish,
  pending = 0,
}: {
  /** The character's humane SHORT ref — what its images sub-collection is
   *  addressed by (§10 A2/A4). */
  lineageRef: string;
  characterName: string;
  studioHref: string;
  /** Cheapest model in the roster — §03's "from $0.02 an image". */
  priceFloorMicro?: number;
  /** Slice 5c: mount the Publish action in the viewer. See ImageStudioProps. */
  publish?: { characterPublic: boolean; characterUrl?: string; imagesAllowed: boolean };
  /** How many generations are in flight above: lead the grid with one skeleton
   *  tile per arriving image, so the wait shows where each result will land. */
  pending?: number;
}) {
  const key = imageListKey({ kind: "character", lineageRef });
  const { data, error, isLoading, mutate } = useApiQuery(key, ImageListResponseSchema);
  const [viewing, setViewing] = useState<GeneratedImageView | null>(null);

  const images = data?.images ?? [];

  const remove = useCallback(
    async (image: GeneratedImageView) => {
      await apiSend("DELETE", imageApi(image.id));
      setViewing(null);
      await mutate();
    },
    [mutate],
  );

  return (
    <section className="overflow-hidden rounded-xl border bg-card/40">
      <div className="flex flex-wrap items-center gap-2.5 border-b px-5 py-3.5">
        <h2 className="text-sm font-bold">Images</h2>
        <span className="text-xs text-muted-foreground">Private · only you</span>
        <Link href={studioHref} className="ml-auto">
          <Button type="button" variant="outline" size="sm" className="min-h-9 pointer-coarse:min-h-11">
            Open studio
          </Button>
        </Link>
      </div>

      <div className="px-5 py-4">
        {/* A failed load is its OWN state (rule 13): "couldn't load" must never
            render as "no images yet", which would push the user to pay for one
            they already have. */}
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            <span className="flex-1">Couldn’t load your images.</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
              Retry
            </Button>
          </div>
        ) : isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : images.length === 0 && pending === 0 ? (
          <ImageLibraryEmpty
            subjectName={characterName}
            studioHref={studioHref}
            {...(priceFloorMicro != null ? { priceFloorMicro } : {})}
          />
        ) : (
          <div className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1 sm:mx-0 sm:grid sm:grid-cols-4 sm:overflow-visible sm:px-0 sm:pb-0">
            {Array.from({ length: pending }, (_, i) => (
              <div key={`pending-${i}`} className="w-28 shrink-0 snap-start sm:w-auto">
                <PendingImageTile />
              </div>
            ))}
            {images.map((img) => (
              // `shrink-0` is load-bearing on the phone strip: without it a flex
              // row of 18 tiles COMPRESSES to fit instead of overflowing, so the
              // strip silently stops scrolling and every tile becomes a 42px
              // smudge. Only shows up once a real library has more than a handful.
              <div key={img.id} className="w-28 shrink-0 snap-start sm:w-auto">
                <ImageTile image={img} onClick={() => setViewing(img)} />
              </div>
            ))}
          </div>
        )}
      </div>

      <ImageViewer
        image={viewing}
        onClose={() => setViewing(null)}
        // The studio picks its model server-side per turn, so only the prompt
        // crosses the handoff.
        reusePromptHref={(img: GeneratedImageView) =>
          `${studioHref}?prompt=${encodeURIComponent(img.prompt ?? "")}`
        }
        onDelete={remove}
        publish={publish}
        characterName={characterName}
        onSetAsAvatar={async (img) => {
          // Key is `characterRef` — the route's schema requires exactly one of
          // characterRef/personaRef; the old `characterLineageRef` spelling was
          // stripped as unknown, so every Set-as-avatar from this library 400'd.
          await apiSend("POST", imageAvatarApi(img.id), {
            characterRef: lineageRef,
          });
          setViewing(null);
          // The avatar lives on a NEW card snapshot, so the surrounding editor is
          // now based on a stale cardId — a reload is the honest way to pick the
          // new version up rather than silently 409-ing the next save.
          window.location.reload();
        }}
      />
    </section>
  );
}

/**
 * One image, large, with where it came from and what to do next. "Reuse this
 * prompt" is the loop that makes the library worth keeping: it opens the studio
 * with this prompt AND this model pre-loaded rather than re-deriving one.
 */
export function ImageViewer({
  image,
  onClose,
  reusePromptHref,
  onDelete,
  onSetAsAvatar,
  publish,
  characterName,
}: {
  image: GeneratedImageView | null;
  onClose: () => void;
  reusePromptHref?: (image: GeneratedImageView) => string;
  onDelete?: (image: GeneratedImageView) => Promise<void>;
  onSetAsAvatar?: (image: GeneratedImageView) => Promise<void>;
  /** Slice 5c: the gallery-publish entry point. */
  publish?: { characterPublic: boolean; characterUrl?: string; imagesAllowed: boolean };
  characterName?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }, []);
  // Delete asks first, over the viewer. A failure stays in that dialog with the
  // reason, so its confirm button is the retry (rule 13); success closes the
  // viewer (the caller's onDelete clears `image`), and the dialog with it.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const del = useAsyncAction(async (img: GeneratedImageView) => {
    await onDelete?.(img);
    // This component outlives `image` (it renders null between images), so a
    // flag left on would reopen the dialog over the next image viewed.
    setConfirmingDelete(false);
  });

  if (!image) return null;

  return (
    <Modal
      open
      title="Image"
      onClose={onClose}
      className="sm:max-w-2xl"
    >
      <div className="flex flex-col gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route. */}
        <img
          src={image.url}
          alt="Generated image"
          className="mx-auto block max-h-[60vh] w-auto max-w-full rounded-xl border"
        />
        {/* §03's "Made with" card: the source prompt, then the provenance line —
            model · what it cost (green) · when. */}
        <div className="flex flex-col gap-1.5 rounded-md border bg-card/60 px-3 py-2.5">
          <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
            Made with
          </span>
          {/* The user's own words; none (a card-written portrait) → no line. */}
          {image.prompt ? (
            <p className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-foreground/85">
              {image.prompt}
            </p>
          ) : null}
          <span className="font-mono text-[9.5px] text-muted-foreground">
            {image.modelName}
            {image.priceMicroPerImage != null ? (
              <>
                {" · "}
                <span className="text-success">{usdFromMicro(image.priceMicroPerImage)}</span>
              </>
            ) : null}
            {" · "}
            {new Date(image.createdAt).toLocaleDateString()}
          </span>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {reusePromptHref && image.prompt ? (
            <Link href={reusePromptHref(image)} className="max-sm:w-full">
              <Button type="button" className="min-h-11 max-sm:w-full">
                Reuse this prompt
              </Button>
            </Link>
          ) : null}
          {onSetAsAvatar ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11 max-sm:flex-1"
              disabled={busy}
              onClick={() => void run(() => onSetAsAvatar(image))}
              data-attr="images:set-avatar"
            >
              {busy ? "Applying…" : "Set as avatar"}
            </Button>
          ) : null}
          {publish && characterName ? (
            image.published ? (
              // Published is FOREVER (§10.3), so the state replaces the action
              // rather than sitting beside it as a second, misleading button.
              // The link goes where the social thread lives — this viewer never
              // mounts reactions/comments itself, it only reports the tallies.
              <Link
                // `from=m`: opened from your own library, so the image page's
                // ‹ ›, filmstrip and ✕ page YOUR published images and land back
                // here — not on the character's gallery.
                href={publishedImageUrl(image.published.id, { kind: "mine" })}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 text-sm font-medium transition-colors hover:bg-secondary"
              >
                Published ✓ ·
                <ReactionCount count={image.published.reactions} />
                ·
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <MessageCircle aria-hidden className="size-3 shrink-0" strokeWidth={2.25} />
                  <span aria-hidden>{image.published.comments}</span>
                  <span className="sr-only">{`${image.published.comments} comments`}</span>
                </span>
                — view it
              </Link>
            ) : (
              <PublishImageButton
                imageId={image.id}
                url={image.url}
                characterName={characterName}
                explicit={image.explicit}
                characterPublic={publish.characterPublic}
                imagesAllowed={publish.imagesAllowed}
                characterUrl={publish.characterUrl}
              />
            )
          ) : null}
          {onDelete ? (
            // RED only at the destructive moment — the quiet text control here,
            // the real confirm behind it.
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                del.reset();
                setConfirmingDelete(true);
              }}
              data-attr="images:delete"
              className="ml-auto font-mono text-[11px] text-destructive underline-offset-4 hover:underline disabled:opacity-50 touch-zone"
            >
              Delete
            </button>
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        open={confirmingDelete}
        title="Delete this image?"
        description={
          <>
            It’s removed from your library. This can’t be undone.
            {del.error ? (
              <span role="alert" className="mt-2 block text-destructive">
                {del.error}
              </span>
            ) : null}
          </>
        }
        confirmLabel="Delete image"
        destructive
        busy={del.busy}
        onConfirm={() => void del.run(image)}
        onCancel={() => setConfirmingDelete(false)}
      />
    </Modal>
  );
}

// ── The studio's filmstrip + in-place grid (Hi-Fi v2) ────────────────────────
// The private library IN the workflow: a slim strip of 48px thumbs between the
// viewer and the composer, and the "+N" overflow tile that swaps the viewer for
// a 4-up grid. Multi-select is implicit — hover (or long-press) a thumb for its
// checkbox; the studio owns the selection set and the batch bar.

/** How long a touch must hold on a thumb to start a selection (no hover there). */
const LONG_PRESS_MS = 450;

/** One selectable thumb, shared by the filmstrip (w-12) and the grid. */
function SelectableThumb({
  image,
  current = false,
  selected,
  anySelected,
  href,
  onOpen,
  onToggleSelect,
  onReference,
}: {
  image: GeneratedImageView;
  /** The image the viewer is showing — blue border + soft ring. */
  current?: boolean;
  selected: boolean;
  /** Once a selection exists, every tap toggles instead of opening. */
  anySelected: boolean;
  /** A real LINK tile (My images → `/images/<ref>`): middle-click, right-click,
   *  back button all work. Mutually exclusive with `onToggleSelect` — a link
   *  has no selection mode, so no checkbox and no long-press. */
  href?: string;
  onOpen?: () => void;
  /** Absent = this mount has no selection mode (My images): no checkbox, no
   *  long-press — a control that can't do anything must not be offered. */
  onToggleSelect?: () => void;
  /** Studio ↪ Ref: hover-revealed on the thumb (touch users get the same
   *  action in the lightbox slot — hover accelerates, never gates). */
  onReference?: (image: GeneratedImageView) => void;
}) {
  // Long-press → select (touch has no hover to reveal the checkbox). The timer
  // lives in a ref and is cleared on unmount (rule 12) and on any scroll-ish
  // move ending the press.
  const pressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressedRef = useRef(false);
  useEffect(
    () => () => {
      if (pressRef.current) clearTimeout(pressRef.current);
    },
    [],
  );

  const label = tileLabel(image);
  const tileClass = cn(
    "relative block aspect-[3/4] w-full overflow-hidden rounded-9 border bg-muted/30 transition-shadow",
    current && "border-2 border-primary ring-2 ring-primary/25",
    selected && "border-2 border-primary",
    !current && !selected && "opacity-90 hover:opacity-100",
  );
  const art = (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is
          an authorizing route, not an optimizable static asset. */}
      <img src={image.tileUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
      {image.published ? (
        // The badge carries the publication's live tallies so the private
        // library answers "how is it doing?" at a glance — the thread itself
        // stays on the public page (never a second mount of the social UI).
        <span
          title={`Published · ${image.published.reactions} reactions · ${image.published.comments} comments`}
          className="absolute bottom-0.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/15 bg-black/55 px-1 font-mono text-[9px] leading-relaxed text-white backdrop-blur-xs"
        >
          ✓
          {image.published.reactions + image.published.comments > 0
            ? ` ${image.published.reactions + image.published.comments}`
            : ""}
        </span>
      ) : null}
    </>
  );

  return (
    <span className="group relative block w-full">
      {href ? (
        // The viewer page has no loading boundary, so prefetch buys nothing and
        // would cost one request per tile entering the viewport (200 of them).
        <Link href={href} prefetch={false} aria-label={label} className={tileClass}>
          {art}
        </Link>
      ) : (
        <button
          type="button"
          aria-label={label}
          aria-pressed={selected}
          onClick={() => {
            if (longPressedRef.current) {
              longPressedRef.current = false;
              return; // the long-press already toggled — don't also open
            }
            if (anySelected && onToggleSelect) onToggleSelect();
            else onOpen?.();
          }}
          onTouchStart={() => {
            if (!onToggleSelect) return;
            longPressedRef.current = false;
            pressRef.current = setTimeout(() => {
              longPressedRef.current = true;
              onToggleSelect();
            }, LONG_PRESS_MS);
          }}
          onTouchEnd={() => {
            if (pressRef.current) clearTimeout(pressRef.current);
          }}
          onTouchMove={() => {
            if (pressRef.current) clearTimeout(pressRef.current);
          }}
          className={tileClass}
        >
          {art}
        </button>
      )}
      {/* The implicit-select checkbox: hidden until hover/focus, always visible
          once checked. A sibling of the tile button, not a child — nested
          interactive elements are invalid and unreachable to assistive tech. */}
      {onToggleSelect ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={selected ? "Deselect image" : "Select image"}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect();
          }}
          className={cn(
            "absolute left-1 top-1 z-10 flex h-4 w-4 items-center justify-center rounded border-2 border-white/50 bg-black/40 text-[10px] leading-none text-white opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100",
            selected && "border-0 bg-primary opacity-100",
            anySelected && "opacity-100",
          )}
        >
          {selected ? "✓" : null}
        </button>
      ) : null}
      {/* ↪ Ref — same sibling-not-child rule as the checkbox above. */}
      {onReference ? (
        <button
          type="button"
          aria-label="Use as reference"
          title="Use as reference"
          onClick={(e) => {
            e.stopPropagation();
            onReference(image);
          }}
          className="absolute right-1 top-1 z-10 rounded-full bg-remix-deep/90 p-1 text-white opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
        >
          <CornerUpLeft className="h-3 w-3" aria-hidden />
        </button>
      ) : null}
    </span>
  );
}

/** Cell geometry of one strip thumb — must match the `w-12` cells + `gap-2` row
 *  below. Used to fit as many thumbs as the strip's real width holds instead of
 *  a hardcoded count (which starved a desktop and overflowed a phone). */
const STRIP_THUMB_PX = 48;
const STRIP_GAP_PX = 8;
/** Pre-measure fallback (SSR / first paint / test env without ResizeObserver). */
const STRIP_FALLBACK_CELLS = 8;

/**
 * The filmstrip between viewer and composer (Hi-Fi v2 §filmstrip): label,
 * arriving-image spinner tiles at the head, 48px thumbs, the "+N" overflow tile,
 * and a trailing chevron that opens the grid.
 */
export function ImageFilmstrip({
  images,
  pending = 0,
  currentId,
  selected,
  onToggleSelect,
  onOpen,
  onOpenGrid,
  onReference,
  trailing,
}: {
  images: GeneratedImageView[];
  /** Replaces the › grid button (studio 5a: null drops it — "+N" opens the grid). */
  trailing?: React.ReactNode;
  /** In-flight generations — one spinner tile each, at the strip head. */
  pending?: number;
  currentId?: string | null;
  selected: ReadonlySet<string>;
  onToggleSelect: (id: string) => void;
  onOpen: (image: GeneratedImageView) => void;
  onOpenGrid: () => void;
  /** Studio ↪ Ref (hover-revealed per thumb). */
  onReference?: (image: GeneratedImageView) => void;
}) {
  // How many cells (pending tiles + thumbs + the "+N" card) fit the strip's
  // width, kept current by a ResizeObserver (torn down on unmount — rule 12).
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [cells, setCells] = useState(STRIP_FALLBACK_CELLS);
  // The zero state renders WITHOUT the strip div, so the observer must
  // (re)attach when content first appears — a mount-only effect would grab
  // stripRef while it's null and leave `cells` stuck on the fallback forever.
  const empty = images.length === 0 && pending === 0;
  useEffect(() => {
    const el = stripRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      setCells(
        Math.max(2, Math.floor((el.clientWidth + STRIP_GAP_PX) / (STRIP_THUMB_PX + STRIP_GAP_PX))),
      );
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [empty]);

  // Pending tiles claim their cells first; the rest hold thumbs, with the last
  // one giving way to "+N" when the library doesn't fit.
  const slots = Math.max(1, cells - pending);
  const overflow = images.length > slots ? images.length - (slots - 1) : 0;
  const shown = overflow > 0 ? images.slice(0, slots - 1) : images;

  // Zero state (hi-fi v3 §04 first run): a faded "Library · 0" label + three
  // ghost tiles make the strip's purpose legible before content exists. No
  // chevron — there is no grid to open yet.
  if (images.length === 0 && pending === 0) {
    return (
      <div className="flex flex-none items-center gap-2 border-t px-4 py-3">
        <span className="mr-1 flex-none text-xs font-semibold uppercase tracking-wide text-muted-foreground opacity-50">
          Library · 0
        </span>
        {Array.from({ length: 3 }, (_, i) => (
          <span
            key={i}
            aria-hidden
            className="aspect-[3/4] w-12 flex-none rounded-9 border-[1.5px] border-dashed border-border/70 bg-muted/20"
          />
        ))}
      </div>
    );
  }

  return (
    // No "Library" label leading the strip (owner call 2026-08-01) — the thumbs
    // speak for themselves, and the count lives on the "+N" card / grid header.
    <div className="flex flex-none items-center gap-2 border-t px-4 py-3">
      <div ref={stripRef} className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-1">
        {/* Cells flex from the 48px base up to 64px: the floor() remainder is
            shared out instead of left as a dead gutter, so the row always
            reaches the strip's edge. */}
        {Array.from({ length: pending }, (_, i) => (
          <span key={`pending-${i}`} className="min-w-12 max-w-16 flex-1">
            <PendingImageTile />
          </span>
        ))}
        {shown.map((img) => (
          <span key={img.id} className="min-w-12 max-w-16 flex-1">
            <SelectableThumb
              image={img}
              current={img.id === currentId}
              selected={selected.has(img.id)}
              anySelected={selected.size > 0}
              onOpen={() => onOpen(img)}
              onToggleSelect={() => onToggleSelect(img.id)}
              onReference={onReference}
            />
          </span>
        ))}
        {overflow > 0 ? (
          <OverflowTile
            count={overflow}
            label={`Show all ${images.length} images`}
            onClick={onOpenGrid}
            className="aspect-[3/4] min-w-12 max-w-16 flex-1 text-xs"
          />
        ) : null}
      </div>
      {trailing !== undefined ? (
        trailing
      ) : (
        <button
          type="button"
          onClick={onOpenGrid}
          aria-label="Open library grid"
          className="ml-auto flex h-8 w-8 flex-none items-center justify-center rounded-full border bg-card text-muted-foreground transition-colors hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <ChevronRight className="size-4" />
        </button>
      )}
    </div>
  );
}

/**
 * Grid mode — swaps the viewer band in place ("+N"). Same thumbs, same
 * selection; the composer stays docked and live below the caller's stack.
 */
export function ImageGridView({
  images,
  pending = 0,
  selected,
  onToggleSelect,
  href,
  onOpen,
  onBack,
  onReference,
  header = true,
  flush = false,
}: {
  images: GeneratedImageView[];
  pending?: number;
  /** The count + order strip above the grid. It is the studio PANEL's title bar;
   *  on a page (My images) the <h1> names the list and the Sort chips state the
   *  order, so the strip only repeats what is already on screen. */
  header?: boolean;
  /** Drop the side padding. The defaults are a PANEL's inner padding, right
   *  inside the studio's bordered stack; on a page (My images) they indent the
   *  strip and the tiles past the page's own gutter, so nothing on the page
   *  shares a left edge with the filter toolbar above it. */
  flush?: boolean;
  /** Absent together on a standalone library page (My images): no batch bar
   *  there, so the thumbs offer no checkbox at all. */
  selected?: ReadonlySet<string>;
  onToggleSelect?: (id: string) => void;
  /** My images: every tile is a real link to its own page (`/images/<ref>`) —
   *  given INSTEAD of `onOpen`/`onToggleSelect` (see SelectableThumb). */
  href?: (image: GeneratedImageView) => string;
  onOpen?: (image: GeneratedImageView) => void;
  /** Absent on a standalone library page (My images) — there is no viewer band
   *  behind it to go back to, and a dead "← Viewer" button is worse than none. */
  onBack?: () => void;
  /** Studio ↪ Ref (hover-revealed per thumb). */
  onReference?: (image: GeneratedImageView) => void;
}) {
  // A const, so the narrowing survives into the per-tile closure below.
  const open = onOpen;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header ? (
        <div className={`flex items-center gap-2.5 border-b py-2.5 ${flush ? "" : "px-4"}`}>
          {onBack ? (
            <Button type="button" variant="outline" size="sm" onClick={onBack} className="pointer-coarse:min-h-11">
              ← Viewer
            </Button>
          ) : null}
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Library · {images.length}
          </span>
          <span className="ml-auto text-xs text-muted-foreground">
            Newest first
            {/* Touch has no hover checkbox: selecting is a long-press, which
                nothing else on screen admits to. */}
            {onToggleSelect ? <span className="hidden pointer-coarse:inline"> · hold to select</span> : null}
          </span>
        </div>
      ) : null}
      <div
        className={`grid flex-1 grid-cols-3 content-start gap-2.5 overflow-y-auto py-3.5 sm:grid-cols-4 ${
          flush ? "" : "px-3.5"
        }`}
      >
        {Array.from({ length: pending }, (_, i) => (
          <PendingImageTile key={`pending-${i}`} />
        ))}
        {images.map((img) => (
          <SelectableThumb
            key={img.id}
            image={img}
            selected={selected?.has(img.id) ?? false}
            anySelected={(selected?.size ?? 0) > 0}
            href={href?.(img)}
            onOpen={open ? () => open(img) : undefined}
            onToggleSelect={onToggleSelect ? () => onToggleSelect(img.id) : undefined}
            onReference={onReference}
          />
        ))}
      </div>
    </div>
  );
}

/** The pick-from-existing grid, shared by the inline avatar modal and slice 3a's
 *  profile-avatar picker. Single-select blue ring; applying is the caller's move. */
export function ImagePickerGrid({
  images,
  selectedId,
  onSelect,
  shape = "square",
}: {
  images: GeneratedImageView[];
  selectedId: string | null;
  onSelect: (image: GeneratedImageView) => void;
  /** §04: square tiles for a character avatar, round for a profile picture. */
  shape?: "square" | "round";
}) {
  return (
    <div className="grid max-h-[45vh] grid-cols-3 gap-2 overflow-y-auto p-1 sm:grid-cols-4">
      {images.map((img) => (
        <ImageTile
          key={img.id}
          image={img}
          shape={shape}
          selected={img.id === selectedId}
          onClick={() => onSelect(img)}
        />
      ))}
    </div>
  );
}
