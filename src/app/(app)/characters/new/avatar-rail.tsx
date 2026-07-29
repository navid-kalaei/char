"use client";

// The design's right-hand avatar column plus its candidate-gallery overlay.
//
// Generation is REAL: `onGenerate` hands off to the parent, which early-creates
// the character (generation must root in an owned lineage, §10.2) and opens the
// metered `AvatarGenerationModal`. Each applied image lands back here as an
// `AvatarCandidate` `File`, so a generated pick and a hand-uploaded one travel
// the identical multipart `avatar` field on submit.

import { useRef, useState } from "react";
import Image from "next/image";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/utils";

/** A generated or uploaded candidate, with the object URL used to preview it. */
export interface AvatarCandidate {
  id: string;
  file: File;
  url: string;
}

export function AvatarRail({
  candidates,
  primaryId,
  onPickPrimary,
  onUpload,
  onGenerate,
  generateBusy,
  generateError,
}: {
  candidates: AvatarCandidate[];
  primaryId: string | null;
  onPickPrimary: (id: string) => void;
  onUpload: (file: File | null) => void;
  /** Open the real generation flow (the parent early-creates the character first). */
  onGenerate: () => void;
  /** The early-create is in flight — the modal opens when it lands. */
  generateBusy: boolean;
  /** Why generation couldn't start (missing name, create failed) — a product
   *  state, not a toast (rule 13). */
  generateError: string;
}) {
  const [galleryOpen, setGalleryOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const primary = candidates.find((c) => c.id === primaryId) ?? null;

  return (
    <div className="flex flex-col gap-3">
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => onUpload(e.target.files?.[0] ?? null)}
      />

      {primary ? (
        <div className="relative">
          <span className="absolute -top-2 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-primary px-2.5 py-0.5 text-[10px] font-bold text-primary-foreground">
            Primary ✓
          </span>
          <Image
            src={primary.url}
            alt="Selected character avatar"
            width={200}
            height={200}
            unoptimized
            className="aspect-square w-full rounded-xl border-2 border-primary object-cover"
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="flex h-[150px] flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed bg-muted/30 transition hover:border-primary/50 hover:bg-muted/50"
        >
          <span className="text-xs text-muted-foreground">Avatar</span>
          <span className="rounded-lg border bg-background px-4 py-2 text-xs font-semibold">
            Upload image
          </span>
          <span className="text-[10px] text-muted-foreground">PNG · JPG · WebP</span>
        </button>
      )}

      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5 border-primary/30 bg-primary/5 text-primary hover:bg-primary/15 hover:text-primary"
        disabled={generateBusy}
        // With candidates the button opens the pick-primary gallery; without any
        // there is nothing to pick, so it goes straight to generation.
        onClick={() => (candidates.length ? setGalleryOpen(true) : onGenerate())}
      >
        <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
        {generateBusy
          ? "Preparing…"
          : candidates.length
            ? `Avatar gallery (${candidates.length})`
            : "Generate AI avatar"}
      </Button>
      {generateError ? (
        <p role="alert" className="text-xs text-destructive">
          {generateError}
        </p>
      ) : null}

      {primary ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => fileRef.current?.click()}>
          Upload my own
        </Button>
      ) : null}

      <AvatarGallery
        open={galleryOpen}
        onClose={() => setGalleryOpen(false)}
        candidates={candidates}
        primaryId={primaryId}
        onPickPrimary={onPickPrimary}
        onGenerate={() => {
          // The generation modal replaces the gallery on screen; applied images
          // come back as candidates, so reopening the gallery shows them.
          setGalleryOpen(false);
          onGenerate();
        }}
        generateBusy={generateBusy}
      />
    </div>
  );
}

/** The candidate grid: pick the primary among everything generated or uploaded. */
function AvatarGallery({
  open,
  onClose,
  candidates,
  primaryId,
  onPickPrimary,
  onGenerate,
  generateBusy,
}: {
  open: boolean;
  onClose: () => void;
  candidates: AvatarCandidate[];
  primaryId: string | null;
  onPickPrimary: (id: string) => void;
  onGenerate: () => void;
  generateBusy: boolean;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Avatar" className="sm:max-w-2xl">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={onGenerate} disabled={generateBusy}>
          <Wand2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {generateBusy ? "Preparing…" : "Generate more"}
        </Button>
        <span className="text-xs text-muted-foreground">
          AI-generated, priced per image — click a candidate to make it the avatar
        </span>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {candidates.map((c) => {
          const isPrimary = c.id === primaryId;
          return (
            <div key={c.id} className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => onPickPrimary(c.id)}
                aria-pressed={isPrimary}
                className={cn(
                  "relative aspect-square overflow-hidden rounded-xl border-2 transition",
                  isPrimary ? "border-primary" : "border-transparent hover:border-primary/40",
                )}
              >
                {isPrimary ? (
                  <span className="absolute -top-0.5 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-primary px-2 py-0.5 text-[9px] font-bold text-primary-foreground">
                    Primary ✓
                  </span>
                ) : null}
                <Image
                  src={c.url}
                  alt=""
                  width={160}
                  height={160}
                  unoptimized
                  className="h-full w-full object-cover"
                />
              </button>
              <span className="text-center text-[10px] text-muted-foreground">
                {isPrimary ? "primary" : "click to set primary"}
              </span>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
