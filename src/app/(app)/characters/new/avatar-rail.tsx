"use client";

// The design's right-hand avatar column plus its "generate" gallery overlay.
//
// The generator is MOCKED (`creator-mock.ts`) — it renders placeholder PNGs rather
// than calling an image provider, because we have none. It deliberately returns
// real `File`s, so a generated pick and a hand-uploaded one travel the identical
// multipart `avatar` field and swapping in a real provider changes nothing here.

import { useRef, useState } from "react";
import Image from "next/image";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/utils";
import { AVATAR_BATCH, mockGenerateAvatars } from "@/lib/characters/creator-mock";
import { Stepper } from "./stepper";

/** A generated or uploaded candidate, with the object URL used to preview it. */
export interface AvatarCandidate {
  id: string;
  file: File;
  url: string;
}

export function AvatarRail({
  candidates,
  primaryId,
  suggestedPrompt,
  onAdd,
  onPickPrimary,
  onUpload,
}: {
  candidates: AvatarCandidate[];
  primaryId: string | null;
  suggestedPrompt: string;
  onAdd: (files: File[]) => void;
  onPickPrimary: (id: string) => void;
  onUpload: (file: File | null) => void;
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
        onClick={() => setGalleryOpen(true)}
      >
        <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
        {candidates.length ? `Avatar gallery (${candidates.length})` : "Generate AI avatar"}
      </Button>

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
        suggestedPrompt={suggestedPrompt}
        onAdd={onAdd}
        onPickPrimary={onPickPrimary}
      />
    </div>
  );
}

function AvatarGallery({
  open,
  onClose,
  candidates,
  primaryId,
  suggestedPrompt,
  onAdd,
  onPickPrimary,
}: {
  open: boolean;
  onClose: () => void;
  candidates: AvatarCandidate[];
  primaryId: string | null;
  suggestedPrompt: string;
  onAdd: (files: File[]) => void;
  onPickPrimary: (id: string) => void;
}) {
  // Null until the user types: the prompt then DERIVES from the character, so it
  // stays in step with edits made before opening without an effect syncing it.
  // Closing clears the draft (an event, not an effect), so the next open re-seeds.
  const [promptDraft, setPromptDraft] = useState<string | null>(null);
  const prompt = promptDraft ?? suggestedPrompt;
  const [count, setCount] = useState<number>(AVATAR_BATCH.default);
  const [generating, setGenerating] = useState(0);
  const [error, setError] = useState("");

  function close() {
    setPromptDraft(null);
    setError("");
    onClose();
  }

  async function generate() {
    if (generating) return;
    setError("");
    setGenerating(count);
    try {
      onAdd(await mockGenerateAvatars(prompt, count));
    } catch {
      setError("Couldn't generate images. Try again.");
    } finally {
      setGenerating(0);
    }
  }

  return (
    <Modal open={open} onClose={close} title="Avatar" className="sm:max-w-2xl">
      <label htmlFor="avatar-prompt" className="text-sm font-medium">
        Image prompt{" "}
        <span className="font-normal text-muted-foreground">
          · pre-written from the character — edit before generating
        </span>
      </label>
      <Textarea
        id="avatar-prompt"
        value={prompt}
        onChange={(e) => setPromptDraft(e.target.value)}
        rows={2}
        className="mt-1.5"
      />

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => void generate()} disabled={generating > 0}>
          <Wand2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {generating
            ? "Generating…"
            : `Generate ${count}${candidates.length ? " more" : ""}`}
        </Button>
        <Stepper
          value={count}
          min={AVATAR_BATCH.min}
          max={AVATAR_BATCH.max}
          onChange={setCount}
          label="images per batch"
        />
        <span className="text-xs text-muted-foreground">
          {AVATAR_BATCH.min}–{AVATAR_BATCH.max} per batch · placeholder images, nothing is charged
        </span>
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {!candidates.length && !generating ? (
        <p className="mt-4 rounded-xl border border-dashed px-4 py-6 text-center text-sm italic text-muted-foreground">
          No images yet — edit the prompt above, pick a batch size, and generate.
        </p>
      ) : null}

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
        {Array.from({ length: generating }, (_, i) => (
          <div
            key={`pending-${i}`}
            className="flex aspect-square animate-pulse flex-col items-center justify-center gap-1 rounded-xl border border-dashed bg-muted/30"
          >
            <span className="text-xs text-muted-foreground">generating…</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}
