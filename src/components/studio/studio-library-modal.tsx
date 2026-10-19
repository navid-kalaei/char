"use client";

// The expanded library — a full grid over the reused ImageGridView, with the
// multi-select bulk bar: `n selected · Publish n (primary) · Download ·
// Delete (red, last) · ✕`. Batch delete confirms ONCE; publish rides the
// existing PublishImagesModal flow.

import { useState } from "react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ImageGridView } from "@/components/images/image-library";
import { PublishImagesModal } from "@/components/community/publish-image";
import { apiSend } from "@/lib/api-client";
import { imageDownloadName } from "@/lib/images/urls";
import { avatarDeleteWarning } from "@/components/images/avatar-delete-warning";
import type { GeneratedImageView } from "@/lib/validators";
import { imageApi } from "@/lib/api-urls";

export function StudioLibraryModal({
  open,
  onClose,
  characterName,
  images,
  pending,
  publish,
  onOpenImage,
  onChanged,
  onReference,
}: {
  open: boolean;
  onClose: () => void;
  characterName: string;
  images: GeneratedImageView[];
  pending: number;
  publish: { characterPublic: boolean; characterUrl?: string; imagesAllowed: boolean };
  /** Open one image on the canvas (closes the modal). */
  onOpenImage: (image: GeneratedImageView) => void;
  /** Library rows changed (batch delete) — the room revalidates. */
  onChanged: () => void;
  /** ↪ Ref on a grid thumb — loads the chip and closes the modal. */
  onReference?: (image: GeneratedImageView) => void;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [publishOpen, setPublishOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const picked = images.filter((i) => selected.has(i.id));

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function batchDelete() {
    if (picked.length === 0) return;
    setBusy(true);
    try {
      for (const img of picked) {
        await apiSend("DELETE", imageApi(img.id));
      }
      setConfirmDelete(false);
      setSelected(new Set());
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  function batchDownload() {
    // Sequential anchor clicks — the browser handles each as a normal download.
    for (const img of picked) {
      const a = document.createElement("a");
      a.href = img.url;
      a.download = imageDownloadName(characterName, img.hash);
      a.click();
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Library · ${characterName} · ${images.length}`}
      className="sm:max-w-3xl"
    >
      <div className="flex max-h-[70dvh] flex-col">
        <ImageGridView
          images={images}
          pending={pending}
          selected={selected}
          onToggleSelect={toggle}
          onOpen={(img) => {
            if (selected.size > 0) toggle(img.id);
            else {
              onOpenImage(img);
              onClose();
            }
          }}
          onReference={
            onReference
              ? (img) => {
                  onReference(img);
                  onClose();
                }
              : undefined
          }
        />
        {selected.size > 0 ? (
          <div className="flex flex-none flex-wrap items-center gap-2 border-t px-3 py-2.5">
            <span className="text-xs font-semibold">{selected.size} selected</span>
            <Button
              type="button"
              size="sm"
              onClick={() => setPublishOpen(true)}
              className="min-h-9 pointer-coarse:min-h-11"
            >
              Publish {selected.size}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={batchDownload}
              className="min-h-9 pointer-coarse:min-h-11"
            >
              Download
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setConfirmDelete(true)}
              disabled={busy}
              className="min-h-9 text-destructive hover:text-destructive pointer-coarse:min-h-11"
            >
              {busy ? "…" : "Delete"}
            </Button>
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              aria-label="Clear selection"
              className="ml-auto min-h-9 rounded-md px-2 text-sm text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
            >
              ✕
            </button>
          </div>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirmDelete}
        title={picked.length === 1 ? "Delete this image?" : `Delete ${picked.length} images?`}
        description={[
          picked.some((i) => i.published)
            ? "This can't be undone — published ones also come down from the public gallery, permanently."
            : "This can't be undone — they leave your library permanently.",
          avatarDeleteWarning(picked),
        ]
          .filter(Boolean)
          .join(" ")}
        confirmLabel={picked.length === 1 ? "Delete" : `Delete ${picked.length}`}
        destructive
        busy={busy}
        onConfirm={() => void batchDelete()}
        onCancel={() => setConfirmDelete(false)}
      />
      {publishOpen ? (
        <PublishImagesModal
          images={picked.map((i) => ({ id: i.id, url: i.url, explicit: i.explicit }))}
          characterName={characterName}
          characterPublic={publish.characterPublic}
          imagesAllowed={publish.imagesAllowed}
          characterUrl={publish.characterUrl}
          onClose={() => setPublishOpen(false)}
          onPublished={() => {
            setPublishOpen(false);
            setSelected(new Set());
            onChanged();
          }}
        />
      ) : null}
    </Modal>
  );
}
