"use client";

// The inline avatar-generation modal (Prompt 8 §04) — the §10.2 provenance gate's
// escape hatch, built here and MOUNTED LATER: slice 3 (persona publish, profile
// avatar) and slice 5 (import/remix publish). It is deliberately shipped ahead of
// its callers so those slices mount a component that is already tested, and so
// "publishing needs a generated avatar" is never a dead end when they arrive.
//
// It is "the studio's components at modal scale — not a separate design": the
// same <ImageStudio> in `compact` mode, the same tiles, the same states. The only
// modal-specific behaviour is the two tabs and the single "Use as avatar" exit
// that applies the image and returns to the interrupted flow.
//
// ponytail: no bottom-sheet variant — `Modal` is already a full-height sheet on
// mobile and a centered card from `sm` up, which is the wireframe's two shapes.

import { useCallback, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  ImageListResponseSchema,
  ImageRosterResponseSchema,
  type GeneratedImageView,
} from "@/lib/validators";
import { ImageStudio, type StudioSubject } from "@/components/images/image-studio";
import { ImagePickerGrid, imageListKey } from "@/components/images/image-library";
import { FIELD_LABEL } from "@/components/images/image-model-picker";
import { cn } from "@/lib/utils";
import { CHARACTERS_PATH } from "@/lib/app-urls";
import { IMAGE_MODELS_API, imageAvatarApi } from "@/lib/api-urls";

export interface AvatarGenerationModalProps {
  open: boolean;
  onClose: () => void;
  /**
   * What the prompt is rooted in. Character- and persona-rooted are the two
   * variants slices 3 and 5 mount; the persona one is why
   * `image_prompt_from_persona` exists. Optional ONLY for `mode="pick"` (the
   * profile-avatar picker has no subject — it pulls from every image); the
   * Generate tab cannot render without one.
   */
  subject?: StudioSubject;
  /**
   * Which of the user's images the "Pick from existing" tab offers. Defaults to
   * the subject's own. `all` is slice 3a's profile-avatar picker, which pulls
   * from every subject.
   */
  pickScope?: "subject" | "all";
  /**
   * Pick-only (no Generate tab) — profile avatars are PICKED from existing
   * generated images, never generated fresh (§10.2). Slice 3a passes this.
   */
  mode?: "generate" | "pick";
  /** §04's profile variant: round tiles, because the thing being chosen is a
   *  round profile picture. Character avatars stay square. */
  tileShape?: "square" | "round";
  /** Why the modal opened, e.g. "Publishing needs a generated avatar". */
  reason?: string;
  title?: string;
  /** Seed the studio's prompt field. When set, the wand does NOT auto-run its
   *  metered derivation on open — the caller already has a free suggestion. */
  initialPrompt?: string;
  /** Apply the chosen image and return to the interrupted flow. Throwing shows
   *  the message in place; the modal stays open so nothing is lost. */
  onApply: (image: { id: string; hash: string; url: string }) => void | Promise<void>;
}

export function AvatarGenerationModal({
  open,
  onClose,
  subject,
  pickScope = "subject",
  mode = "generate",
  tileShape = "square",
  reason,
  title,
  initialPrompt,
  onApply,
}: AvatarGenerationModalProps) {
  // No subject → nothing to root a generation in: pick-only over everything.
  const pickOnly = mode === "pick" || !subject;
  const [tab, setTab] = useState<"generate" | "pick">(pickOnly ? "pick" : "generate");
  const [selected, setSelected] = useState<GeneratedImageView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Conditional fetch: nothing loads until the modal is actually open.
  const listKey = open
    ? imageListKey(
        pickScope === "all" || !subject
          ? { kind: "all" }
          : subject.kind === "character"
            ? { kind: "character", lineageRef: subject.ref }
            : { kind: "persona", personaRef: subject.ref },
      )
    : null;
  const { data: listData, error: listError, mutate: refreshList } = useApiQuery(
    listKey,
    ImageListResponseSchema,
  );
  const existing = listData?.images ?? [];

  // The roster comes over the wire here (the modal opens inside client-side
  // flows, so there is no server component above it to pass it down).
  const { data: roster, error: rosterError } = useApiQuery(
    open && !pickOnly ? IMAGE_MODELS_API : null,
    ImageRosterResponseSchema,
  );

  // "empty grid falls back to the Generate tab" — DERIVED, not an effect, so it
  // costs no extra render. It only applies once the list has actually LOADED: an
  // errored load must not masquerade as an empty one (rule 13), so `listError`
  // keeps the user on the pick tab where the retry lives.
  const emptyPick = listData !== undefined && existing.length === 0;
  const activeTab: "generate" | "pick" =
    pickOnly ? "pick" : tab === "pick" && emptyPick ? "generate" : tab;

  const apply = useCallback(
    async (image: { id: string; hash: string; url: string }) => {
      setBusy(true);
      setError(null);
      try {
        await onApply(image);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Couldn't use this image.");
      } finally {
        setBusy(false);
      }
    },
    [onApply, onClose],
  );

  if (!open) return null;

  const heading = title ?? (subject ? `Create an avatar for ${subject.name}` : "Pick an image");

  const cancel = (
    // §04's footer: Cancel is a quiet text control on the leading edge, so the
    // one blue button in the sheet stays the action the user came for.
    <button
      type="button"
      onClick={onClose}
      className="mr-auto font-mono text-[11px] text-muted-foreground underline-offset-4 hover:underline pointer-coarse:min-h-11"
    >
      Cancel
    </button>
  );

  return (
    <Modal
      open
      title={heading}
      onClose={onClose}
      className="sm:max-w-lg"
      footer={
        activeTab === "generate" && subject ? (
          cancel
        ) : (
          <>
            {cancel}
            <Button
              type="button"
              // Muted, not translucent-blue, until something is picked — same
              // reading as the studio's Generate and step 1's publish CTA.
              className="min-h-11 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
              disabled={!selected || busy}
              onClick={() => selected && void apply(selected)}
            >
              {busy ? "Applying…" : pickOnly ? "Use" : "Use as avatar"}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3.5">
        {/* §04 puts the reason ABOVE the title as a small uppercase label. The
            modal shell owns the title row (and its aria-label needs a string), so
            it lands as the first line of the body instead. */}
        {reason ? <p className={cn("-mt-1", FIELD_LABEL)}>{reason}</p> : null}

        {pickOnly ? (
          <p className="font-mono text-[10px] text-muted-foreground">
            from images you’ve generated
          </p>
        ) : (
          <div role="tablist" className="-mx-5 flex gap-4.5 border-b px-5">
            {(["generate", "pick"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={activeTab === t}
                onClick={() => setTab(t)}
                className={cn(
                  "-mb-px border-b-2 px-1 py-2 text-[12.5px] font-semibold transition-colors pointer-coarse:min-h-11",
                  activeTab === t
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {t === "generate" ? "Generate" : "Pick from existing"}
              </button>
            ))}
          </div>
        )}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {activeTab === "generate" && subject ? (
          <ImageStudio
            subject={subject}
            models={roster?.models ?? []}
            rosterError={rosterError != null}
            initialPrompt={initialPrompt}
            onGenerated={() => void refreshList()}
            // In-modal result: ONE action, which applies and returns.
            onUse={(image) => apply(image)}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {listError ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
                <span className="flex-1">Couldn’t load your images.</span>
                <Button type="button" variant="outline" size="sm" onClick={() => void refreshList()}>
                  Retry
                </Button>
              </div>
            ) : listData === undefined ? (
              // Not loaded is not empty (rule 13, audit AV-M1): the teaching card
              // below tells a user with 50 images they have none.
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : existing.length === 0 ? (
              // "empty state points at the studio" (§04) — one teaching card with
              // one action, not a dead sentence.
              <div className="flex flex-col items-center gap-2.5 rounded-xl border border-dashed bg-card/40 px-4 py-6 text-center">
                <span
                  aria-hidden
                  className="flex size-11 items-center justify-center rounded-md border-[1.5px] border-dashed border-border text-lg text-remix"
                >
                  ✦
                </span>
                <p className="max-w-[280px] font-mono text-[11px] leading-relaxed text-muted-foreground">
                  {pickOnly
                    ? "You haven't generated any images yet. A character's image studio is where they're made."
                    : "No images of this subject yet — generate the first one."}
                </p>
                {pickOnly ? (
                  <Link href={CHARACTERS_PATH}>
                    <Button type="button" className="min-h-11">
                      Go to my characters
                    </Button>
                  </Link>
                ) : null}
              </div>
            ) : (
              <ImagePickerGrid
                images={existing}
                selectedId={selected?.id ?? null}
                onSelect={setSelected}
                shape={tileShape}
              />
            )}
            <p className="font-mono text-[10px] text-muted-foreground">
              {pickScope === "all" || !subject
                ? "every image you've generated, any subject"
                : "existing generated images of this character only"}
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * The persona-rooted variant as a one-call helper, since that is what slice 3
 * needs and it is the difference between "mount the modal" and "mount the modal
 * and remember which endpoint applies a persona avatar".
 */
export function PersonaAvatarModal({
  open,
  onClose,
  personaRef,
  name,
  description,
  reason,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  /** The persona's humane SHORT ref — §10 A2's one id: the subject the studio
   *  roots its prompt in, and its images sub-collection (§10 A4). */
  personaRef: string;
  name: string;
  description: string;
  reason?: string;
  onApplied?: () => void;
}) {
  return (
    <AvatarGenerationModal
      open={open}
      onClose={onClose}
      subject={{ kind: "persona", ref: personaRef, name, description }}
      reason={reason}
      onApply={async (image) => {
        await apiSend("POST", imageAvatarApi(image.id), { personaRef });
        onApplied?.();
      }}
    />
  );
}
