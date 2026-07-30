"use client";

// In-chat character gallery (Nav Hi-Fi 10a–10c / 11a–11b): the count chip on
// the portrait opens this panel in the same right-hand slot as memory (desktop,
// below the header, no scrim — only one of the two is open at a time); mobile
// takes the whole screen. Two segments, because the available actions differ
// (11a): "Character" is the art shipped with the character — today that is the
// card art, the one character image that exists (frame 10's character_image
// plumbing is net-new and hasn't shipped) — and "Yours" is the viewer's own
// private generations for this character, read through the SAME
// `GET /api/images` the studio/library use. ✨ Generate is the first cell of
// Yours, in the same shape as its results; it deep-links to the studio, which
// owns generation. "Use as chat portrait" swaps the portrait art for THIS
// SESSION only (the frame's caption; nothing is persisted). Delete lives in
// the lightbox ⋯ menu only, and turns red only on the confirm step.

import * as React from "react";
import Link from "next/link";
import { Download, MoreHorizontal, Sparkles, Trash2, Wand2, X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiSend } from "@/lib/api-client";
import type { GeneratedImageView } from "@/lib/validators";
import { cn } from "@/lib/utils";

type Segment = "character" | "mine";

const SEGMENT_KEY = (lineageId: string) => `char:chat-gallery-seg:${lineageId}`;

function readStoredSegment(lineageId: string): Segment {
  if (typeof window === "undefined") return "character";
  const raw = window.localStorage.getItem(SEGMENT_KEY(lineageId));
  // Closed set — anything else (old value, tampering) falls back to the default.
  return raw === "mine" ? "mine" : "character";
}

/** One gallery entry, whichever segment it came from. */
interface GalleryImage {
  src: string;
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
  lineageId,
  cardArt,
  currentPortrait,
  onUsePortrait,
  studioHref,
  data,
}: {
  open: boolean;
  onClose: () => void;
  characterName: string;
  lineageId: string;
  /** The character's card art — display-only, always present. */
  cardArt: string;
  /** What the portrait panel currently shows (session override or card art). */
  currentPortrait: string;
  /** Session-only portrait swap (10a caption). */
  onUsePortrait: (src: string) => void;
  studioHref: string;
  /** The viewer's own generations, fetched once by chat-panel (it also drives
   *  the count chip). */
  data: GalleryData;
}) {
  const [segment, setSegment] = React.useState<Segment>(() => readStoredSegment(lineageId));
  const [viewIdx, setViewIdx] = React.useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState<GeneratedImageView | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  // Remembers your last segment per character (11a).
  function pickSegment(next: Segment) {
    setSegment(next);
    setViewIdx(null);
    try {
      window.localStorage.setItem(SEGMENT_KEY(lineageId), next);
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

  const characterImages: GalleryImage[] = [{ src: cardArt }];
  const mineImages: GalleryImage[] = data.images.map((img) => ({ src: img.url, own: img }));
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
      await apiSend("DELETE", `/api/images/${encodeURIComponent(img.id)}`);
      setConfirmDelete(null);
      setViewIdx(null);
      data.retry();
    } catch {
      setDeleteError("Couldn’t delete that image. Try again.");
    } finally {
      setDeleting(false);
    }
  }

  const segTab = (active: boolean) =>
    cn(
      "flex-1 whitespace-nowrap rounded-[7px] px-2 py-1.5 text-center text-[11.5px] font-medium transition-colors",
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
        <div className="flex gap-[3px] rounded-[9px] border bg-card p-[3px]">
          <button
            type="button"
            onClick={() => pickSegment("character")}
            aria-pressed={segment === "character"}
            className={segTab(segment === "character")}
          >
            {`Character ${characterImages.length}`}
          </button>
          <button
            type="button"
            onClick={() => pickSegment("mine")}
            aria-pressed={segment === "mine"}
            className={segTab(segment === "mine")}
          >
            {`Yours ${mineImages.length}`}
          </button>
        </div>

        <p className="mb-2.5 mt-2.5 text-[10.5px] leading-[1.45] text-muted-foreground">
          {segment === "character"
            ? "Shipped with the character · everyone who chats with them sees these."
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
              // results (11a). Violet = the AI wand.
              <Link
                href={studioHref}
                className="flex aspect-[3/4] flex-col items-center justify-center gap-1 rounded-[11px] border border-dashed border-border text-center text-[10px] text-muted-foreground transition-colors hover:border-remix/50 hover:text-foreground"
              >
                <Wand2 className="h-4 w-4 text-remix" aria-hidden />
                {"Generate"}
              </Link>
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
                      "block aspect-[3/4] w-full overflow-hidden rounded-[11px] border bg-muted/30",
                      inChat && "border-2 border-primary"
                    )}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- avatar/img routes authorize per-user */}
                    <img src={img.src} alt="" loading="lazy" className="h-full w-full object-cover" />
                  </button>
                  {inChat ? (
                    <span className="pointer-events-none absolute inset-x-1 bottom-1 rounded-[5px] bg-background/80 py-px text-center text-[9px] text-primary">
                      {"in chat"}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onUsePortrait(img.src)}
                      className="absolute inset-x-1 bottom-1 hidden rounded-[5px] border border-border/60 bg-background/85 py-0.5 text-center text-[9px] text-foreground/90 hover:text-foreground lg:group-hover/tile:block"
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
              {"Generations count against your image credits · delete lives in the viewer's ⋯ menu"}
            </p>
          ) : (
            <p className="mt-1 text-muted-foreground/70">
              {"No delete here: this art belongs to the character."}
            </p>
          )}
        </div>
      </div>

      {viewing ? (
        <ImageLightbox
          src={viewing.src}
          alt={viewing.own ? "Your generated image" : characterName}
          open
          onClose={() => setViewIdx(null)}
          nav={
            shown.length > 1 && viewIdx !== null
              ? {
                  index: viewIdx,
                  count: shown.length,
                  onPrev: () => cycle(-1),
                  onNext: () => cycle(1),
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
          action={
            viewing.src === currentPortrait ? (
              <span className="rounded-full border border-border/80 bg-background/85 px-4 py-2 text-xs text-muted-foreground">
                {"Current chat portrait"}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onUsePortrait(viewing.src);
                  setViewIdx(null);
                }}
                className="min-h-11 rounded-full border border-border/80 bg-background/85 px-4 text-xs font-medium text-foreground transition-colors hover:bg-background"
              >
                {"Use as chat portrait"}
              </button>
            )
          }
          topExtra={
            viewing.own ? (
              <LightboxMenu
                image={viewing.own}
                studioHref={studioHref}
                onDelete={() => setConfirmDelete(viewing.own ?? null)}
              />
            ) : undefined
          }
        />
      ) : null}

      <ConfirmDialog
        open={confirmDelete !== null}
        title="Delete this image?"
        description={
          <>
            {"It disappears from your private gallery for good. "}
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

/** The lightbox ⋯ menu for the viewer's OWN images (11b): Download ·
 *  Regenerate like this · Delete image — grey here, red only on the confirm. */
function LightboxMenu({
  image,
  studioHref,
  onDelete,
}: {
  image: GeneratedImageView;
  studioHref: string;
  onDelete: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const row =
    "flex min-h-9 w-full items-center gap-2.5 whitespace-nowrap rounded-[7px] px-2.5 text-left text-xs text-foreground/90 transition-colors hover:bg-accent pointer-coarse:min-h-11";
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
          <span className="absolute right-0 top-full z-20 mt-1.5 flex w-48 flex-col rounded-[10px] border bg-card p-1 shadow-xl">
            <a href={image.url} download className={row} onClick={() => setOpen(false)}>
              <Download className="h-3.5 w-3.5" /> {"Download"}
            </a>
            <Link
              href={`${studioHref}?prompt=${encodeURIComponent(image.prompt)}&model=${encodeURIComponent(image.modelId)}`}
              className={row}
              onClick={() => setOpen(false)}
            >
              <Sparkles className="h-3.5 w-3.5" /> {"Regenerate like this"}
            </Link>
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
          </span>
        </>
      ) : null}
    </span>
  );
}

/** The ▤ count chip that opens the gallery — overlaid on the desktop portrait
 *  and sitting in the mobile art-header control row (10a/10c). The portrait
 *  itself still opens the character sheet, so no affordance is stolen. */
export function GalleryChip({
  count,
  onClick,
  className,
}: {
  /** Total images (character + yours); null while the list is still loading
   *  or failed — the chip then shows the glyph alone, never a fake 0. */
  count: number | null;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={count === null ? "Gallery" : `Gallery — ${count} images`}
      className={cn(
        "flex items-center gap-1.5 rounded-full border border-border/80 bg-background/80 px-2.5 py-1 text-[11px] font-medium text-foreground backdrop-blur-xs transition-colors hover:bg-background/95 pointer-coarse:min-h-11",
        className
      )}
    >
      <span aria-hidden className="text-[10px] leading-none">{"▤"}</span>
      {count !== null ? <span className="tabular-nums leading-none">{count}</span> : null}
    </button>
  );
}
