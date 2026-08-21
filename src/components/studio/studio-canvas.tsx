"use client";

// The canvas stage — the selected image full-bleed on a near-black band, with
// the action pills floating ON the artwork (always visible, dimmed at rest —
// Hi-Fi rule: dim, never hide). Delete is red, last, and separated from the
// constructive cluster. ←/→ walk the library; ⛶ opens the lightbox.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  Sparkles,
  Trash2,
  UserSquare,
} from "lucide-react";
import { GLASS_PILL } from "@/components/images/image-studio";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { PublishImageButton } from "@/components/community/publish-image";
import { apiSend } from "@/lib/api-client";
import { imageDownloadName } from "@/lib/images/urls";
import { cn } from "@/lib/utils";
import type { GeneratedImageView } from "@/lib/validators";
import { imageApi, imageAvatarApi } from "@/lib/api-urls";

export function StudioCanvas({
  images,
  selectedId,
  onSelect,
  characterName,
  avatarPath,
  avatarHash,
  lineageRef,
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
  /** sha256 of the character's current avatar — an image whose `hash` matches
   *  already IS the avatar, so its pill shows state instead of an action. */
  avatarHash: string | null;
  /** The character's humane SHORT ref — what the §10.3 avatar crossover names
   *  its target by since §10 A2. */
  lineageRef: string;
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
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Server prop + this-session override: a successful "Set avatar" updates the
  // pill immediately without refetching the room.
  const [appliedAvatarHash, setAppliedAvatarHash] = useState<string | null>(null);
  const isAvatar = shown ? shown.hash === (appliedAvatarHash ?? avatarHash) : false;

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
    if (!shown || busy || isAvatar) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiSend("POST", imageAvatarApi(shown.id), {
        characterRef: lineageRef,
      });
      setAppliedAvatarHash(shown.hash);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Couldn't set the avatar.");
    } finally {
      setBusy(false);
    }
  }, [shown, busy, isAvatar, lineageRef]);

  const deleteShown = useCallback(async () => {
    if (!shown) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiSend("DELETE", imageApi(shown.id));
      setConfirmDelete(false);
      onDeleted(shown.id);
    } catch (err) {
      setConfirmDelete(false);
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

          {/* ONE aligned row (hi-fi v3 §01): the CONSTRUCTIVE cluster only —
              Delete is exiled to the bottom-left corner (owner call
              2026-08-13: a red pill in the action row reads as an invitation;
              destructive never sits beside constructive). */}
          <div className="absolute right-3 top-3 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void setAvatar()}
              disabled={busy || isAvatar}
              className={GLASS_PILL}
            >
              <UserSquare className="h-3.5 w-3.5" aria-hidden />
              {isAvatar ? "Avatar ✓" : busy ? "…" : "Set avatar"}
            </button>
            {shown.published ? (
              // Once-and-forever: a published image shows its state (and the
              // way to its public page) where Publish would otherwise sit.
              <Link href={shown.published.url} className={GLASS_PILL}>
                Published ✓
                {shown.published.reactions + shown.published.comments > 0
                  ? ` · ${shown.published.reactions + shown.published.comments}`
                  : ""}
              </Link>
            ) : (
              <PublishImageButton
                imageId={shown.id}
                url={shown.url}
                characterName={characterName}
                explicit={shown.explicit}
                characterPublic={publish.characterPublic}
                imagesAllowed={publish.imagesAllowed}
                characterUrl={publish.characterUrl}
                className={GLASS_PILL}
              />
            )}
            {/* The core-loop driver, remix violet on glass (remix-deep = the
                on-artwork backdrop) — outcome wording, not mechanism ("Ref"):
                the pill exists to invite the next generation. */}
            <button
              type="button"
              onClick={() => onReference({ id: shown.id, url: shown.url })}
              aria-label="Generate more like this image"
              className={cn(GLASS_PILL, "border-remix/50 !bg-remix-deep/80 hover:!bg-remix-deep")}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden />
              More like this
            </button>
            <a
              href={shown.url}
              download={imageDownloadName(characterName, shown.hash)}
              className={cn(GLASS_PILL, "w-8 justify-center !px-0")}
              aria-label="Download image"
              title="Download"
            >
              {/* Icon-only pills carry a full-size glyph — a label-less 14px
                  icon reads as a speck on the artwork. */}
              <Download className="h-4 w-4" aria-hidden />
            </a>
          </div>

          {/* Delete: alone in the bottom-left — diagonal from the constructive
              cluster, away from ⛶. Quiet neutral glyph at rest, red only at
              the destructive moment (the image-library grid's rule); the
              ConfirmDialog below is the real gate. */}
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            disabled={busy}
            aria-label="Delete image"
            title="Delete"
            className={cn(
              GLASS_PILL,
              "absolute bottom-3 left-3 w-8 justify-center !px-0 opacity-50 hover:text-red-300 focus-visible:text-red-300",
            )}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </button>

          <ConfirmDialog
            open={confirmDelete}
            title="Delete this image?"
            description={
              shown.published
                ? "This image is published — deleting it also takes it down from the public gallery, permanently (it can never be republished)."
                : "This can't be undone — the image leaves your library permanently."
            }
            confirmLabel="Delete"
            destructive
            busy={busy}
            onConfirm={() => void deleteShown()}
            onCancel={() => setConfirmDelete(false)}
          />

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
                ✨ More like this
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
