"use client";

// The canvas stage (design 5a, "converged studio — no header"): the selected
// image framed on a near-black band, ← back floating top-left, the action
// pills top-right (always visible, dimmed at rest — Hi-Fi rule: dim, never
// hide). Delete is the quiet last glyph, red only on hover. ←/→ keys walk the
// library; ⛶ opens the lightbox. No counter anywhere (owner call 2026-08-23).

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Download, Maximize2, Trash2, UserSquare } from "lucide-react";
import { GLASS_PILL } from "@/components/images/image-studio";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { PublishImageButton } from "@/components/community/publish-image";
import { apiSend } from "@/lib/api-client";
import { imageDownloadName } from "@/lib/images/urls";
import { cn } from "@/lib/utils";
import { avatarDeleteWarning } from "@/components/images/avatar-delete-warning";
import type { GeneratedImageView } from "@/lib/validators";
import type { StudioReference } from "@/components/studio/use-studio-thread";
import { avatarSized, imageApi, imageAvatarApi } from "@/lib/api-urls";
import { AVATAR_TILE_WIDTH } from "@/lib/images/avatar-sizes";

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
  onReference: (image: StudioReference) => void;
  /** Library fetch failed — say so; never render it as "nothing here yet". */
  loadError: boolean;
}) {
  const shownIndex = selectedId ? images.findIndex((i) => i.id === selectedId) : 0;
  const index = shownIndex >= 0 ? shownIndex : 0;
  const shown = images[index];
  const router = useRouter();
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
    <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black/90 px-16 py-6">
      {/* 5a: no page header — ← is the stage's own, top-left. A cold open
          (pasted link, fresh tab) has nothing to go back to — send those home
          (the chat header's rule). */}
      <button
        type="button"
        onClick={() => {
          if (window.history.length > 1) router.back();
          else router.push("/");
        }}
        aria-label="Back"
        className={cn(GLASS_PILL, "absolute left-3 top-3 w-8 justify-center !px-0")}
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
      </button>
      {shown ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route */}
          <img
            src={shown.viewUrl}
            alt={`Image of ${characterName}`}
            className="max-h-full max-w-full rounded-md object-contain shadow-2xl shadow-black/60"
          />

          {/* ONE aligned row (hi-fi v3 §01 → 5a): Set avatar · Publish · ↓ · ⌫.
              Delete is last and quiet (neutral glyph, red only on hover); the
              ConfirmDialog below is the real gate. */}
          <div className="absolute right-3 top-3 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void setAvatar()}
              disabled={busy || isAvatar}
              data-attr="studio:set-avatar"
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
                url={shown.viewUrl}
                characterName={characterName}
                explicit={shown.explicit}
                characterPublic={publish.characterPublic}
                imagesAllowed={publish.imagesAllowed}
                characterUrl={publish.characterUrl}
                className={GLASS_PILL}
              />
            )}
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
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              disabled={busy}
              aria-label="Delete image"
              data-attr="studio:delete"
              title="Delete"
              className={cn(
                GLASS_PILL,
                "w-8 justify-center !px-0 text-white/60 hover:text-red-300 focus-visible:text-red-300",
              )}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          </div>

          <ConfirmDialog
            open={confirmDelete}
            title="Delete this image?"
            description={[
              shown.published
                ? "This image is published — deleting it also takes it down from the public gallery, permanently (it can never be republished)."
                : "This can't be undone — the image leaves your library permanently.",
              // `isAvatar` covers a portrait set in THIS session, before the
              // list has refetched `avatarFor`.
              avatarDeleteWarning([
                isAvatar && !shown.avatarFor.includes(characterName)
                  ? { avatarFor: [...shown.avatarFor, characterName] }
                  : shown,
              ]),
            ]
              .filter(Boolean)
              .join(" ")}
            confirmLabel="Delete"
            destructive
            busy={busy}
            onConfirm={() => void deleteShown()}
            onCancel={() => setConfirmDelete(false)}
          />

          <button
            type="button"
            onClick={() => setZoomed(true)}
            aria-label="Fullscreen"
            data-attr="studio:zoom"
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
            src={shown.viewUrl}
            alt={`Image of ${characterName}`}
            open={zoomed}
            onClose={() => setZoomed(false)}
            nav={
              images.length > 1
                ? {
                    index,
                    urls: images.map((img) => img.viewUrl),
                    onSelect: (i) => step(i - index),
                  }
                : undefined
            }
            action={
              <button
                type="button"
                onClick={() => {
                  onReference({ id: shown.id, url: shown.url, tileUrl: shown.tileUrl, viewUrl: shown.viewUrl });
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
          {/* 92 px — just past the peek band, so the tile. */}
          {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
          <img
            src={avatarSized(avatarPath, AVATAR_TILE_WIDTH)}
            alt=""
            className="h-[92px] w-[92px] rounded-full border-[1.5px] border-dashed border-white/25 object-cover opacity-35"
          />
          {loadError ? (
            <p className="max-w-[260px] text-sm text-white/60">
              Couldn’t load the library — check your connection and try again.
            </p>
          ) : (
            <>
              <p className="text-sm font-semibold text-white/60">Nothing here yet</p>
              <p className="max-w-[260px] text-xs leading-relaxed text-white/50">
                Describe your first image in the chat — it will appear here, full size.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
