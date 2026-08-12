"use client";

// The canvas stage — the selected image full-bleed on a near-black band, with
// the action pills floating ON the artwork (always visible, dimmed at rest —
// Hi-Fi rule: dim, never hide). Delete is red, last, and separated from the
// constructive cluster. ←/→ walk the library; ⛶ opens the lightbox.

import { useCallback, useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
  Download,
  Maximize2,
  Trash2,
  UserSquare,
} from "lucide-react";
import { GLASS_PILL } from "@/components/images/image-studio";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { PublishImageButton } from "@/components/community/publish-image";
import { apiSend } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { GeneratedImageView } from "@/lib/validators";

export function StudioCanvas({
  images,
  selectedId,
  onSelect,
  characterName,
  avatarPath,
  lineageId,
  publish,
  onDeleted,
  onReference,
  loadError,
}: {
  /** The whole library, newest first — the canvas walks all of it. */
  images: GeneratedImageView[];
  /** Null = follow the newest. */
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  characterName: string;
  avatarPath: string;
  lineageId: string;
  publish: { characterPublic: boolean; characterUrl?: string; imagesAllowed: boolean };
  onDeleted: (id: string) => void;
  /** ↪ Ref: load the shown image as the composer's reference chip. */
  onReference: (image: { id: string; url: string }) => void;
  /** Library fetch failed — say so; never render it as "nothing here yet". */
  loadError: boolean;
}) {
  const shownIndex = selectedId ? images.findIndex((i) => i.id === selectedId) : 0;
  const index = shownIndex >= 0 ? shownIndex : 0;
  const shown = images[index];
  const [zoomed, setZoomed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const step = useCallback(
    (delta: number) => {
      if (images.length === 0) return;
      const next = (index + delta + images.length) % images.length;
      const img = images[next];
      if (img) onSelect(img.id);
    },
    [images, index, onSelect],
  );

  // ←/→ walk the library — ignored while typing or while a dialog is open
  // (the lightbox owns its own keys).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (zoomed) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowLeft") step(-1);
      if (e.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, zoomed]);

  const setAvatar = useCallback(async () => {
    if (!shown) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiSend("POST", `/api/images/${encodeURIComponent(shown.id)}/avatar`, {
        characterLineageId: lineageId,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Couldn't set the avatar.");
    } finally {
      setBusy(false);
    }
  }, [shown, lineageId]);

  const deleteShown = useCallback(async () => {
    if (!shown) return;
    if (!window.confirm("Delete this image? This can't be undone.")) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiSend("DELETE", `/api/images/${encodeURIComponent(shown.id)}`);
      onDeleted(shown.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Couldn't delete this image.");
    } finally {
      setBusy(false);
    }
  }, [shown, onDeleted]);

  return (
    <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black/90">
      {shown ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route */}
          <img
            src={shown.url}
            alt={`Image of ${characterName}`}
            className="max-h-full max-w-full object-contain"
          />

          {images.length > 1 ? (
            <>
              <button
                type="button"
                onClick={() => step(-1)}
                aria-label="Previous image"
                className={cn(GLASS_PILL, "absolute left-3 top-1/2 -translate-y-1/2 !p-2")}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => step(1)}
                aria-label="Next image"
                className={cn(GLASS_PILL, "absolute right-3 top-1/2 -translate-y-1/2 !p-2")}
              >
                <ChevronRight className="h-4 w-4" aria-hidden />
              </button>
            </>
          ) : null}

          {/* Constructive cluster top-right; Delete red + separated below it. */}
          <div className="absolute right-3 top-3 flex flex-col items-end gap-2">
            <div className="flex flex-wrap justify-end gap-2">
              {/* ↪ Ref: remix violet on glass (remix-deep = the on-artwork
                  backdrop) — always visible, like every canvas pill. */}
              <button
                type="button"
                onClick={() => onReference({ id: shown.id, url: shown.url })}
                aria-label="Use as reference"
                className={cn(GLASS_PILL, "border-remix/50 !bg-remix-deep/80 hover:!bg-remix-deep")}
              >
                <CornerUpLeft className="h-3.5 w-3.5" aria-hidden />
                Ref
              </button>
              <button
                type="button"
                onClick={() => void setAvatar()}
                disabled={busy}
                className={GLASS_PILL}
              >
                <UserSquare className="h-3.5 w-3.5" aria-hidden />
                {busy ? "…" : "Set avatar"}
              </button>
              <PublishImageButton
                imageId={shown.id}
                url={shown.url}
                characterName={characterName}
                explicit={shown.explicit}
                characterPublic={publish.characterPublic}
                imagesAllowed={publish.imagesAllowed}
                characterUrl={publish.characterUrl}
                className={cn(GLASS_PILL, "!h-auto border-white/15 bg-black/55 text-white hover:bg-black/70")}
              />
              <a href={shown.url} download className={GLASS_PILL} aria-label="Download image">
                <Download className="h-3.5 w-3.5" aria-hidden />
                Download
              </a>
            </div>
            <button
              type="button"
              onClick={() => void deleteShown()}
              disabled={busy}
              aria-label="Delete image"
              className={cn(GLASS_PILL, "mt-1 text-red-300 hover:text-red-200")}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              Delete
            </button>
          </div>

          <span className={cn(GLASS_PILL, "absolute bottom-3 left-1/2 -translate-x-1/2")}>
            {index + 1} / {images.length}
          </span>
          <button
            type="button"
            onClick={() => setZoomed(true)}
            aria-label="Fullscreen"
            className={cn(GLASS_PILL, "absolute bottom-3 right-3 !p-2")}
          >
            <Maximize2 className="h-4 w-4" aria-hidden />
          </button>

          {actionError ? (
            <p
              role="alert"
              className="absolute bottom-14 left-1/2 -translate-x-1/2 rounded-md bg-black/70 px-3 py-1 text-xs text-red-300"
            >
              {actionError}
            </p>
          ) : null}

          <ImageLightbox
            src={shown.url}
            alt={`Image of ${characterName}`}
            open={zoomed}
            onClose={() => setZoomed(false)}
            nav={
              images.length > 1
                ? {
                    index,
                    count: images.length,
                    onPrev: () => step(-1),
                    onNext: () => step(1),
                  }
                : undefined
            }
            action={
              <button
                type="button"
                onClick={() => {
                  onReference({ id: shown.id, url: shown.url });
                  setZoomed(false);
                }}
                className="min-h-11 rounded-full border border-remix/50 bg-remix-deep/90 px-4 text-xs font-medium text-white transition-colors hover:bg-remix-deep"
              >
                ↪ Use as reference
              </button>
            }
          />
        </>
      ) : (
        // First-run / empty / failed-load — DISTINCT states (rule 13). Empty =
        // the hi-fi v3 §04 promise: ghosted dashed avatar, "Nothing here yet",
        // and a mono caption pointing at the chat — no CTA button.
        <div className="flex flex-col items-center gap-3 px-6 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
          <img
            src={avatarPath}
            alt=""
            className="h-[92px] w-[92px] rounded-full border-[1.5px] border-dashed border-white/25 object-cover opacity-35"
          />
          {loadError ? (
            <p className="max-w-[260px] text-sm text-white/60">
              Couldn&rsquo;t load the library — check your connection and try again.
            </p>
          ) : (
            <>
              <p className="text-sm font-semibold text-white/60">Nothing here yet</p>
              <p className="max-w-[250px] font-mono text-[10px] leading-relaxed text-white/45">
                describe your first image in the chat — it will appear here, full size
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
