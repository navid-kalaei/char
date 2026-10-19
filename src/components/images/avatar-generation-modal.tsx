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
import { Button, buttonVariants } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { ApiError, apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import {
  CardPortraitResponseSchema,
  ImageListResponseSchema,
  ImageRosterResponseSchema,
  type CardPortraitResponse,
  type GeneratedImageView,
} from "@/lib/validators";
import { ImageStudio, type StudioSubject } from "@/components/images/image-studio";
import { ImagePickerGrid, imageListKey } from "@/components/images/image-library";
import { FIELD_LABEL } from "@/components/images/image-model-picker";
import { cn } from "@/lib/utils";
import { CHARACTERS_PATH } from "@/lib/app-urls";
import { IMAGE_MODELS_API, characterPortraitApi, imageAvatarApi } from "@/lib/api-urls";
import { usdFromMicro } from "@/components/images/price";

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
  /**
   * The character's CURRENT portrait, for the why-card: `uploaded` is the
   * §10.2 GATE variant — the portrait's provenance can't be proven (an upload,
   * an import, OR a copy of a generation since deleted from the library, whose
   * row the gate needed), so it can't go public — and renders what the rule
   * is and what it protects with that portrait beside it.
   */
  portrait?: { url: string; uploaded: boolean };
  /**
   * The PUBLISH-FLOW variant (2026-09-20): instead of the studio form (a free
   * prompt, a model picker), ONE button — "Create a portrait" — that runs
   * `POST /api/characters/[ref]/portrait`: a prompt written from the card,
   * rendered on the default model, screened, and set as the portrait, all
   * server-side. No prompt ever crosses the client, so a publish flow has no
   * free-text lever; the studio (and its editable prompt) stays where private
   * images are made. "Pick one you made" remains beside it. The server has
   * already applied the portrait when `onApplied` fires — the caller only
   * updates what it shows.
   */
  create?: { characterRef: string; onApplied: (res: CardPortraitResponse) => void | Promise<void> };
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
  portrait,
  create,
  title,
  initialPrompt,
  onApply,
}: AvatarGenerationModalProps) {
  // No subject → nothing to root a generation in: pick-only over everything.
  const pickOnly = mode === "pick" || !subject;
  // Null = the user hasn't chosen: the opening tab is DERIVED from the list
  // below (pick when there is something to pick, generate when there isn't),
  // and nothing renders until the list has answered — the Generate tab's wand
  // derives (and meters) on mount, so it must not flash up for a user who was
  // about to be shown their existing images instead.
  const [tab, setTab] = useState<"generate" | "pick" | null>(pickOnly ? "pick" : null);
  const [selected, setSelected] = useState<GeneratedImageView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The one-click create: its own busy/error, since it runs beside the pick
  // list rather than in a tab of its own.
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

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
  // keeps the user on the pick tab where the retry lives. Before any choice,
  // the list decides: images to pick from → pick (cheaper than a render, and
  // "choose between them" is what a returning user expects); none → generate;
  // still loading → neither (null).
  const emptyPick = listData !== undefined && existing.length === 0;
  const activeTab: "generate" | "pick" | null = pickOnly
    ? "pick"
    : tab === "pick" && emptyPick
      ? "generate"
      : tab !== null
        ? tab
        : listError
          ? "pick"
          : listData === undefined
            ? null
            : existing.length > 0
              ? "pick"
              : "generate";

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

  const runCreate = useCallback(async () => {
    if (!create) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await apiSend("POST", characterPortraitApi(create.characterRef), undefined, CardPortraitResponseSchema);
      await create.onApplied(res);
      onClose();
    } catch (err) {
      setCreateError(
        err instanceof ApiError || err instanceof Error ? err.message : "Couldn't create a portrait. Try again.",
      );
      setCreating(false);
    }
  }, [create, onClose]);

  if (!open) return null;

  // The default model — catalog order, first enabled row — names the style and
  // the price the one-click button promises. `~`: the wand run rides on top.
  const defaultModel = roster?.models[0] ?? null;

  const heading = title ?? (subject ? `Create an avatar for ${subject.name}` : "Pick an image");

  const cancel = (
    // §04's footer: Cancel is a quiet text control on the leading edge, so the
    // one blue button in the sheet stays the action the user came for.
    <button
      type="button"
      onClick={onClose}
      className="mr-auto font-mono text-[11px] text-muted-foreground underline-offset-4 hover:underline touch-zone"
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
        !create && ((activeTab === "generate" && subject) || activeTab === null) ? (
          cancel
        ) : (
          <>
            {cancel}
            <Button
              type="button"
              // Muted, not translucent-blue, until something is picked — same
              // reading as the studio's Generate and step 1's publish CTA.
              className="min-h-11 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
              disabled={!selected || busy || creating}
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

        {portrait?.uploaded && subject ? (
          // The why-card: the rule, what it protects, and the two ways through —
          // said once, plainly, with the portrait it is about right there. This
          // is the copy that used to be one sentence on a modal with a single
          // "Generate or pick" button in front of THIS modal.
          <div className="flex items-start gap-3 rounded-lg border border-warning/35 bg-warning/8 p-3">
            <span className="relative shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element -- the avatar route, previewed as-is */}
              <img
                src={portrait.url}
                alt=""
                width={44}
                height={60}
                className="h-[60px] w-11 rounded-md border border-border object-cover"
              />
              <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 rounded border border-border bg-background px-1 font-mono text-[9px] uppercase tracking-wide text-muted-foreground">
                unverified
              </span>
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-[12.5px] font-semibold leading-snug">
                Char can’t confirm {subject.name}’s portrait was made here, so it can’t go public
                yet.
              </p>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                Char only publishes art made here. That keeps other people’s photos and other
                artists’ work off public pages, and every image made here is checked before
                anyone sees it. An uploaded or imported portrait can’t be confirmed, and neither
                can one whose original image was deleted from your library. Pick one of{" "}
                {subject.name}’s generated images, or create one from the card.
              </p>
            </div>
          </div>
        ) : null}

        {create && subject ? (
          <div className="space-y-2.5 rounded-lg border bg-card/60 p-3">
            <p className="text-[12.5px] font-semibold">Create a portrait</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              A prompt is written from {subject.name}’s card
              {defaultModel ? ` and rendered in the ${defaultModel.name} style` : ""}, then checked and
              set as the portrait. Nothing to type.
            </p>
            {rosterError ? (
              <p role="alert" className="text-[11px] text-destructive">
                Couldn’t load the image models — the button still works; the server picks the style.
              </p>
            ) : null}
            {createError ? (
              <p role="alert" className="text-sm text-destructive">
                {createError}
              </p>
            ) : null}
            <Button
              type="button"
              className="min-h-11 w-full shadow-lg shadow-primary/25 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none"
              disabled={creating || busy}
              onClick={() => void runCreate()}
            >
              {creating ? (
                <span className="flex items-center gap-2">
                  <span aria-hidden className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-primary-foreground/40 border-t-primary-foreground" />
                  Creating… this can take up to a minute
                </span>
              ) : defaultModel ? (
                `Create a portrait — ~${usdFromMicro(defaultModel.priceMicroPerImage)}`
              ) : (
                "Create a portrait"
              )}
            </Button>
          </div>
        ) : null}

        {create ? (
          <p className={FIELD_LABEL}>
            Or pick one you made
            {listData !== undefined ? ` · ${existing.length}` : ""}
          </p>
        ) : pickOnly ? (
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
                {t === "pick" && listData !== undefined ? (
                  <span
                    className={cn(
                      "ml-1.5 rounded-full border px-1.5 py-px font-mono text-[10px] font-normal",
                      activeTab === t ? "border-primary/40 text-foreground" : "border-border",
                    )}
                  >
                    {existing.length}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        )}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {!create && activeTab === null ? (
          // Deciding which tab to open (rule 13: this is "not loaded", never
          // "nothing to pick").
          <p role="status" className="text-sm text-muted-foreground">
            Loading…
          </p>
        ) : !create && activeTab === "generate" && subject ? (
          <ImageStudio
            subject={subject}
            models={roster?.models ?? []}
            rosterError={rosterError != null}
            rosterLoading={roster === undefined && rosterError == null}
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
            ) : existing.length === 0 && create ? (
              <p className="font-mono text-[10px] text-muted-foreground">
                none yet — the button above makes the first one
              </p>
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
                  <Link href={CHARACTERS_PATH} className={cn(buttonVariants(), "min-h-11")}>Go to my characters</Link>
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
