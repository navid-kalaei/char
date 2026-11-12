"use client";

// In-chat character gallery (Nav Hi-Fi 10a–10c / 11a–11b): the count chip on
// the portrait opens this panel in the same right-hand slot as memory (desktop,
// below the header, no scrim — only one of the two is open at a time); mobile
// takes the whole screen. Two segments, because the available actions differ
// (11a): "Card art" is the art shipped with the character — today that is the
// card art, the one character image that exists (frame 10's character_image
// plumbing is net-new and hasn't shipped) — and "Yours" is the viewer's own
// private generations for this character, read through the SAME
// `GET /api/images` the studio/library use. ✨ Generate is the first cell of
// Yours, in the same shape as its results. Inside the room generation happens
// IN PLACE (audit P3): the tile closes the panel and flips the composer bar
// (`onGenerate` = the chat's `visualize`), and the lightbox pill prefills that
// bar with the image's prompt (`onRegenerate`). This panel never generates and
// never navigates to do it — the studio is one explicit "Open in Studio ↗" link
// away (footer + beside the pill). "Use as chat portrait" swaps the portrait art
// for THIS SESSION only (the frame's caption; nothing is persisted). The ⋯ menu
// holds the per-image actions — portrait swap, download, delete (red only on
// confirm).

import * as React from "react";
import Link from "next/link";
import {
  Download,
  Image as ImageIcon,
  Images,
  MoreHorizontal,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiSend } from "@/lib/api-client";
import { imageDownloadName } from "@/lib/images/urls";
import { cardArtImages } from "./gallery-segments";
import { ReasonPopover } from "./private-chat-ui";
import { avatarDeleteWarning } from "@/components/images/avatar-delete-warning";
import type { GeneratedImageView } from "@/lib/validators";
import { cn } from "@/lib/utils";
import { imageApi } from "@/lib/api-urls";

type Segment = "character" | "mine";

const SEGMENT_KEY = (characterRef: string) => `char:chat-gallery-seg:${characterRef}`;

/** "Yours" is the default: the panel is opened to see what you generated (the
 *  filmstrip and its NEW tags are what send you here); card art is the one
 *  image you already have on screen behind the panel. */
function readStoredSegment(characterRef: string): Segment {
  if (typeof window === "undefined") return "mine";
  const raw = window.localStorage.getItem(SEGMENT_KEY(characterRef));
  // Closed set — anything else (old value, tampering) falls back to the default.
  return raw === "character" ? "character" : "mine";
}

/** One gallery entry, whichever segment it came from. */
interface GalleryImage {
  /** The master — the image's identity: the "use as portrait" swap and its
   *  current-portrait comparison. */
  src: string;
  /** The ~1200 px WebP the LIGHTBOX opens (`/img/<hash>?view=1`). Card art comes
   *  off the avatar route and has none, so the lightbox falls back to `src`. */
  view?: string;
  /** The ~40 KB WebP the GRID renders (`/img/<hash>?tile=1`), when the image has
   *  one. Card art comes off the avatar route and has none, so this is optional
   *  and the grid falls back to `src` — the same fallback the serving route
   *  already makes for every image generated before tiles existed. Without it a
   *  panel of 14 tiles pulled ~18 MB of full-size PNG to draw 150 px squares. */
  thumb?: string;
  /** Set only for the viewer's own generations — enables ⋯ (delete etc.). */
  own?: GeneratedImageView;
}

export interface GalleryData {
  images: GeneratedImageView[];
  /** The list fetch FAILED — its own state, never "no images" (rule 13). */
  error: boolean;
  loading: boolean;
  retry: () => void;
}

export function GalleryPanel({
  open,
  onClose,
  characterName,
  characterRef,
  cardArt,
  currentPortrait,
  onUsePortrait,
  onGenerate,
  onRegenerate,
  studioHref,
  data,
  openImageId = null,
}: {
  open: boolean;
  onClose: () => void;
  characterName: string;
  characterRef: string;
  /** The character's card art — display-only; null = the character has none. */
  cardArt: string | null;
  /** What the portrait panel currently shows (session override or card art). */
  currentPortrait: string | null;
  /** Session-only portrait swap (10a caption). */
  onUsePortrait: (src: string) => void;
  /** Flip the composer bar into image mode from the scene (`visualize`). */
  onGenerate: () => void;
  /** Flip the composer bar with this prompt already in the field. */
  onRegenerate: (prompt: string) => void;
  /** The explicit "Open in Studio ↗" door — never the in-room generate path. */
  studioHref: string;
  /** The viewer's own generations, fetched once by chat-panel (it also drives
   *  the header door's count). */
  data: GalleryData;
  /** Open straight onto this image of the "Yours" segment (4a: a filmstrip
   *  thumb opens the panel ON that image), or null for the grid. */
  openImageId?: string | null;
}) {
  const [segment, setSegment] = React.useState<Segment>(() => readStoredSegment(characterRef));
  const [viewIdx, setViewIdx] = React.useState<number | null>(null);
  // Opening ON an image (a filmstrip thumb) forces the "Yours" segment and the
  // lightbox in one go. Adjusted during render off a request token rather than
  // in an effect, so the panel never paints the grid for a frame first.
  const [openedFor, setOpenedFor] = React.useState<string | null>(null);
  if (open && openImageId && openImageId !== openedFor) {
    setOpenedFor(openImageId);
    const at = data.images.findIndex((i) => i.id === openImageId);
    if (at >= 0) {
      setSegment("mine");
      setViewIdx(at);
    }
  }
  if (!open && openedFor !== null) setOpenedFor(null);
  const [confirmDelete, setConfirmDelete] = React.useState<GeneratedImageView | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  // Remembers your last segment per character (11a).
  function pickSegment(next: Segment) {
    setSegment(next);
    setViewIdx(null);
    try {
      window.localStorage.setItem(SEGMENT_KEY(characterRef), next);
    } catch {
      /* storage full/blocked — the preference just doesn't stick */
    }
  }

  // Escape closes the panel — unless the lightbox or confirm is on top (they
  // own Escape while open).
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && viewIdx === null && !confirmDelete) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose, viewIdx, confirmDelete]);

  if (!open) return null;

  const characterImages: GalleryImage[] = cardArtImages(cardArt);
  const mineImages: GalleryImage[] = data.images.map((img) => ({
    src: img.url,
    view: img.viewUrl,
    thumb: img.tileUrl,
    own: img,
  }));
  const shown = segment === "character" ? characterImages : mineImages;
  const totalCount = characterImages.length + mineImages.length;

  const viewing = viewIdx !== null ? shown[viewIdx] : undefined;
  const cycle = (delta: number) => {
    setViewIdx((i) => {
      if (i === null || shown.length === 0) return i;
      return (i + delta + shown.length) % shown.length;
    });
  };

  async function deleteImage(img: GeneratedImageView) {
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiSend("DELETE", imageApi(img.id));
      setConfirmDelete(null);
      setViewIdx(null);
      data.retry();
    } catch {
      setDeleteError("Couldn’t delete that image. Try again.");
    } finally {
      setDeleting(false);
    }
  }

  // The panel (and its lightbox) closes first so the flipped bar is visible —
  // on mobile the panel covers the whole screen.
  const generateHere = (prompt?: string) => {
    onClose();
    if (prompt) onRegenerate(prompt);
    else onGenerate();
  };
  const studioLink = (href: string, className: string) => (
    <Link href={href} className={className}>
      {"Open in Studio \u2197"}
    </Link>
  );

  const segTab = (active: boolean) =>
    cn(
      "flex-1 whitespace-nowrap rounded-7 px-2 py-1.5 text-center text-[11.5px] font-medium transition-colors",
      active ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"
    );

  return (
    <aside
      aria-label={`${characterName} — gallery`}
      role="dialog"
      className={cn(
        "flex flex-col overflow-y-auto bg-background duration-200 animate-in fade-in",
        // Mobile (10c): full-screen grid sheet, ✕ leads the header.
        "max-lg:fixed max-lg:inset-0 max-lg:z-50 max-lg:slide-in-from-bottom-4",
        // Desktop (10a): the memory slot — below the header, no scrim.
        "lg:absolute lg:inset-y-0 lg:right-0 lg:z-30 lg:w-80 lg:border-l lg:shadow-2xl lg:slide-in-from-right-8"
      )}
    >
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/95 px-3.5 py-3 backdrop-blur">
        <IconButton aria-label="Close gallery" className="-ml-1 lg:hidden" onClick={onClose}>
          <X className="h-4 w-4" />
        </IconButton>
        <span className="text-sm font-semibold">{"Gallery"}</span>
        <span className="text-[10.5px] text-muted-foreground">
          {totalCount === 1 ? "1 image" : `${totalCount} images`}
        </span>
        <IconButton aria-label="Close gallery" className="ml-auto max-lg:hidden" onClick={onClose}>
          <X className="h-4 w-4" />
        </IconButton>
      </header>

      <div className="flex flex-1 flex-col px-3.5 py-3">
        {/* Two segments beat one mixed grid with corner badges (11a): the
            actions genuinely differ, and counts live in the labels. */}
        <div className="flex gap-[3px] rounded-9 border bg-card p-[3px]">
          <button
            type="button"
            onClick={() => pickSegment("mine")}
            aria-pressed={segment === "mine"}
            className={segTab(segment === "mine")}
          >
            {`Yours ${mineImages.length}`}
          </button>
          <button
            type="button"
            onClick={() => pickSegment("character")}
            aria-pressed={segment === "character"}
            className={segTab(segment === "character")}
          >
            {`Card art ${characterImages.length}`}
          </button>
        </div>

        <p className="mb-2.5 mt-2.5 text-[10.5px] leading-[1.45] text-muted-foreground">
          {segment === "character"
            ? `Part of ${characterName}’s card · anyone who chats with them sees it.`
            : "Made by you · private — nobody else sees them, and they follow the character across your chats."}
        </p>

        {segment === "mine" && data.error ? (
          // A failed load is its OWN state — never "no images yet" (rule 13).
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed p-3 text-xs">
            <span className="text-destructive">{"Couldn’t load your images."}</span>
            <button
              type="button"
              onClick={data.retry}
              className="font-medium text-primary underline-offset-2 hover:underline"
            >
              {"Retry"}
            </button>
          </div>
        ) : segment === "mine" && data.loading ? (
          <p className="text-xs text-muted-foreground">{"Loading…"}</p>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {segment === "mine" ? (
              // Generate leads the grid — an action in the same shape as its
              // results (11a). Violet = the AI wand. It is a door to the
              // composer bar, same as the filmstrip ✨ tile (audit I1).
              <button
                type="button"
                onClick={() => generateHere()}
                // Same filled violet tile as the filmstrip's "Make image" (I3):
                // one generate-tile look in the room, not a dashed placeholder.
                className="flex aspect-[3/4] flex-col items-center justify-center gap-1 rounded-11 border border-remix/50 bg-remix-deep/90 text-center text-[10px] font-semibold text-white transition-colors hover:bg-remix-deep"
              >
                <Wand2 className="h-4 w-4" aria-hidden />
                {"Generate"}
              </button>
            ) : null}
            {shown.map((img, i) => {
              const inChat = img.src === currentPortrait;
              return (
                <div key={img.own?.id ?? `card-${i}`} className="group/tile relative">
                  <button
                    type="button"
                    onClick={() => setViewIdx(i)}
                    aria-label={
                      img.own
                        ? `View your image ${i + 1} of ${shown.length}`
                        : `View ${characterName}'s image`
                    }
                    className={cn(
                      "block aspect-[3/4] w-full overflow-hidden rounded-11 border bg-muted/30",
                      inChat && "border-2 border-primary"
                    )}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- avatar/img routes authorize per-user */}
                    <img src={img.thumb ?? img.src} alt="" loading="lazy" className="h-full w-full object-cover" />
                  </button>
                  {inChat ? (
                    <span className="pointer-events-none absolute inset-x-1 bottom-1 rounded-5 bg-background/80 py-px text-center text-[9px] text-primary">
                      {"in chat"}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onUsePortrait(img.src)}
                      className="absolute inset-x-1 bottom-1 hidden rounded-5 border border-border/60 bg-background/85 py-0.5 text-center text-[9px] text-foreground/90 hover:text-foreground lg:group-hover/tile:block"
                    >
                      {"Use as portrait"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-auto border-t pt-2.5 text-[10.5px] leading-[1.5] text-muted-foreground">
          <p className="mt-1.5">
            {"Tap any image to view it large · "}
            <span className="text-foreground/80">{"Use as chat portrait"}</span>
            {" swaps the portrait for this session."}
          </p>
          {segment === "mine" ? (
            <p className="mt-1 text-muted-foreground/70">
              {"Generations count against your image credits · portrait, download and delete live in the viewer's ⋯ menu"}
            </p>
          ) : (
            <p className="mt-1 text-muted-foreground/70">
              {"No delete here — this art belongs to the character card."}
            </p>
          )}
          {studioLink(
            studioHref,
            "mt-2 inline-block font-medium text-foreground/80 underline-offset-2 hover:text-foreground hover:underline",
          )}
        </div>
      </div>

      {viewing ? (
        <ImageLightbox
          src={viewing.view ?? viewing.src}
          alt={viewing.own ? "Your generated image" : characterName}
          open
          onClose={() => setViewIdx(null)}
          nav={
            shown.length > 1 && viewIdx !== null
              ? {
                  index: viewIdx,
                  urls: shown.map((img) => img.view ?? img.src),
                  onSelect: setViewIdx,
                }
              : undefined
          }
          badge={
            viewing.own ? (
              // Provenance, stated once (11b): violet for your private
              // generations. The card art carries no chip — it has no
              // publisher handle to attribute.
              <span className="flex items-center gap-1 rounded-full border border-remix/50 bg-remix/15 px-2.5 py-0.5 text-[10px] text-remix backdrop-blur-xs">
                <Sparkles className="h-2.5 w-2.5" aria-hidden />
                {"yours · private"}
              </span>
            ) : undefined
          }
          // The bottom pill is the GENERATE action, and in the room that means
          // the composer bar (audit I2): your image's prompt prefilled, or a
          // fresh scene-derived one for card art. The studio is the small
          // secondary link beside it. Portrait/download/delete live in ⋯.
          action={
            <span className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => generateHere(viewing.own?.prompt ?? undefined)}
                className="inline-flex min-h-11 items-center rounded-full border border-remix/50 bg-remix-deep/90 px-4 text-xs font-medium text-white transition-colors hover:bg-remix-deep"
              >
                {viewing.own ? "\u2728 Regenerate here" : "\u2728 Make an image"}
              </button>
              {studioLink(
                viewing.own?.prompt
                  ? `${studioHref}?prompt=${encodeURIComponent(viewing.own.prompt)}`
                  : studioHref,
                "text-xs text-white/75 underline-offset-2 hover:text-white hover:underline",
              )}
            </span>
          }
          topExtra={
            <LightboxMenu
              image={viewing.own}
              characterName={characterName}
              isPortrait={viewing.src === currentPortrait}
              onUsePortrait={() => {
                onUsePortrait(viewing.src);
                setViewIdx(null);
              }}
              onDelete={() => setConfirmDelete(viewing.own ?? null)}
            />
          }
        />
      ) : null}

      <ConfirmDialog
        open={confirmDelete !== null}
        title="Delete this image?"
        description={
          <>
            {"It disappears from your private gallery for good. "}
            {confirmDelete ? avatarDeleteWarning([confirmDelete]) : null}
            {deleteError ? <span className="text-destructive">{deleteError}</span> : null}
          </>
        }
        confirmLabel="Delete image"
        destructive
        busy={deleting}
        onConfirm={() => {
          if (confirmDelete) void deleteImage(confirmDelete);
        }}
        onCancel={() => {
          setConfirmDelete(null);
          setDeleteError(null);
        }}
      />
    </aside>
  );
}

/** The lightbox ⋯ menu (11b): Use as chat portrait for any image, plus
 *  Download · Delete image for the viewer's OWN generations — grey here, red
 *  only on the confirm. Generation is the bottom pill, not a row here. */
function LightboxMenu({
  image,
  characterName,
  isPortrait,
  onUsePortrait,
  onDelete,
}: {
  /** Absent for the character's card art — it has no file to download or delete. */
  image?: GeneratedImageView;
  characterName: string;
  isPortrait: boolean;
  onUsePortrait: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const row =
    "flex min-h-9 w-full items-center gap-2.5 whitespace-nowrap rounded-7 px-2.5 text-left text-xs text-foreground/90 transition-colors hover:bg-accent pointer-coarse:min-h-11";
  return (
    <span className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Image actions"
        aria-expanded={open}
        className="flex size-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
      >
        <MoreHorizontal className="size-5" />
      </button>
      {open ? (
        <>
          <span className="fixed inset-0 z-10" onClick={() => setOpen(false)} aria-hidden />
          <span className="absolute right-0 top-full z-20 mt-1.5 flex w-48 flex-col rounded-md border bg-card p-1 shadow-xl">
            {isPortrait ? (
              <span className={cn(row, "text-muted-foreground")}>
                <ImageIcon className="h-3.5 w-3.5" /> {"Current chat portrait"}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onUsePortrait();
                }}
                className={row}
              >
                <ImageIcon className="h-3.5 w-3.5" /> {"Use as chat portrait"}
              </button>
            )}
            {image ? (
              <>
                <a
                  href={image.url}
                  download={imageDownloadName(characterName, image.hash)}
                  className={row}
                  onClick={() => setOpen(false)}
                >
                  <Download className="h-3.5 w-3.5" /> {"Download"}
                </a>
                <span className="mx-1 my-1 border-t" />
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onDelete();
                  }}
                  className={cn(row, "text-muted-foreground hover:text-foreground")}
                >
                  <Trash2 className="h-3.5 w-3.5" /> {"Delete image"}
                </button>
              </>
            ) : null}
          </span>
        </>
      ) : null}
    </span>
  );
}

/**
 * The DESKTOP gallery door (4b) — one of the header's icon buttons, beside
 * Memory. It replaced the ▤ chip that used to float on the portrait's corner:
 * the portrait band now ends in the filmstrip.
 *
 * Neutral, not violet (audit H5): opening the gallery generates nothing, and
 * violet is reserved for the ✨ generate surfaces. The count is a neutral badge;
 * the accent dot marks finished renders the viewer hasn't looked at yet and
 * clears the moment it opens.
 */
export function GalleryDoor({
  count,
  unseen,
  open,
  onClick,
  disabledReason,
}: {
  /** Set for a private chat: the door stays, dimmed, and says why on hover/tap. */
  disabledReason?: string;
  /** Total images (character art + yours); null while the list is still loading
   *  or failed — the door then shows no badge, never a fake 0. */
  count: number | null;
  /** Finished renders since the last open. */
  unseen: number;
  open: boolean;
  onClick: () => void;
}) {
  const label =
    unseen > 0
      ? `Gallery — ${unseen} new`
      : count === null
        ? "Gallery"
        : `Gallery — ${count} images`;
  if (disabledReason) {
    return (
      <ReasonPopover reason={disabledReason}>
        <IconButton variant="header" aria-label="Gallery — unavailable in private chats">
          <ImageIcon className="h-4 w-4" aria-hidden />
        </IconButton>
      </ReasonPopover>
    );
  }
  return (
    <IconButton
      variant="header"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-expanded={open}
    >
      {/* Anchored to the glyph, not the button box (M-18). */}
      <span className="relative flex">
        <ImageIcon className="h-4 w-4" aria-hidden />
        {count !== null ? (
          <span
            aria-hidden
            className="absolute -bottom-1.5 -right-2.5 min-w-4 rounded-full border bg-card px-1 font-mono text-[9px] font-semibold leading-[14px] tabular-nums text-muted-foreground"
          >
            {count}
          </span>
        ) : null}
        {unseen > 0 ? (
          <span
            aria-hidden
            className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-primary ring-2 ring-background"
          />
        ) : null}
      </span>
    </IconButton>
  );
}

/**
 * The MOBILE gallery door (4c) — bottom-right of the art header against the
 * scrim: the newest image AS the button (the chat-app "media" shortcut), the
 * count as a corner badge, a primary dot when renders are unseen. A 44px
 * square tile, not a pill: the old pill (a "▤" text glyph + count + 22px
 * stamp) read as a list menu, three things in one control (M-21). No newest
 * image (card art only) → the lucide Images glyph on the same glass tile.
 * Neutral badge, like the desktop door (H5, M-18).
 */
export function MobileGalleryPill({
  count,
  newestUrl,
  unseen,
  onClick,
  disabledReason,
}: {
  /** Set for a private chat: the tile stays, dimmed, and says why on hover/tap. */
  disabledReason?: string;
  count: number | null;
  /** The newest image's 400 px tile (`tileUrl` — a 44 px cell), or null when the
   *  gallery is only card art. */
  newestUrl: string | null;
  unseen: number;
  onClick: () => void;
}) {
  const label =
    unseen > 0 ? `Gallery — ${unseen} new` : count === null ? "Gallery" : `Gallery — ${count} images`;
  if (disabledReason) {
    return (
      <ReasonPopover reason={disabledReason}>
        <button
          type="button"
          aria-label="Gallery — unavailable in private chats"
          className="relative flex size-11 shrink-0 items-center justify-center rounded-lg border border-white/20 bg-background/60 text-foreground shadow-md backdrop-blur-sm"
        >
          <Images className="size-5" aria-hidden />
        </button>
      </ReasonPopover>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      // Positioned by its host (the art header's bottom scrim lays it out in
      // flow beside the title, audit M3) — the tile itself carries no offsets.
      className="relative flex size-11 shrink-0 items-center justify-center rounded-lg border border-white/20 bg-background/60 text-foreground shadow-md backdrop-blur-sm transition-transform active:scale-95 motion-reduce:transition-none"
    >
      {newestUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- authorizing route
        <img src={newestUrl} alt="" className="size-full rounded-[7px] object-cover" />
      ) : (
        <Images className="size-5" aria-hidden />
      )}
      {count !== null ? (
        <span
          aria-hidden
          className="absolute -bottom-1.5 -right-1.5 min-w-4 rounded-full border bg-card px-1 font-mono text-[9px] font-semibold leading-[14px] tabular-nums text-muted-foreground"
        >
          {count}
        </span>
      ) : null}
      {unseen > 0 ? (
        <span
          aria-hidden
          className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-background"
        />
      ) : null}
    </button>
  );
}
