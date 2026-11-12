"use client";

// The edit surface — the creator's review screen minus whole-character generation
// (no landing, nominees, or avatar candidate rail), plus edit-only affordances:
// History·versions, the version note, the clone banner, and 409 conflict handling.
//
// The center-column field stack is the SAME `ReviewFields` create renders, so the two
// surfaces are field-for-field identical. Saving stores a NEW snapshot (the lineage's
// current pointer moves); existing chats stay pinned to their own snapshot until the
// chat's "use latest" chip is tapped.

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Info, X } from "lucide-react";
import { apiSend, ApiError } from "@/lib/api-client";
import { takeCopiedToEdit } from "@/lib/copied-to-edit";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { CharacterCardInput } from "@/lib/characters/character-card";
import { ReviewFields } from "./character-review-fields";
import { CharacterHistory } from "./character-history";
import { CharacterImageLibrary } from "@/components/images/image-library";
import { CHARACTERS_PATH } from "@/lib/app-urls";
import { characterApi, imageAvatarApi } from "@/lib/api-urls";
import { CharacterAvatarAppliedSchema, CharacterSaveResponseSchema } from "@/lib/validators";
import { AvatarGenerationModal } from "@/components/images/avatar-generation-modal";
import {
  AvatarFocalResponseSchema,
  DEFAULT_AVATAR_FOCAL_Y,
  avatarObjectPosition,
} from "@/lib/characters/avatar-focal";

export function EditCharacterForm({
  lineageId,
  lineageRef,
  initial,
  initialAvatarUrl,
  initialAvatarFocalY,
  portrait,
  baseCardId,
  currentVersion,
  lore,
  library,
  privateChatsEnabled,
}: {
  /** Server-read launch switch, forwarded to history's "Private" chat start. */
  privateChatsEnabled: boolean;
  lineageId: string;
  /** Humane URL ref (short id), forwarded to history's chat push. */
  lineageRef: string;
  initial: CharacterCardInput;
  /** Existing avatar to show as the portrait preview; reused unless replaced. */
  initialAvatarUrl: string | null;
  /** Saved focal point for the chat room's art crops (null = default). */
  initialAvatarFocalY: number | null;
  /**
   * The portrait controls' policy, server-derived. `uploadLocked`: the
   * character has the creator's own live public page, so the portrait is
   * generated on Char (§10.2) and the upload control is gone — the save route
   * refuses an upload for it too. `generated`: whether the CURRENT portrait
   * passes §10.2; false shows the "uploaded" note and lets the picker explain
   * the rule (and seed from that portrait) instead of surprising the user at
   * publish time.
   */
  portrait: { uploadLocked: boolean; generated: boolean };
  /** The snapshot this edit is based on (optimistic concurrency). */
  baseCardId: string;
  /** Current version number, for the "Saves as version {n+1}" note. Null → omit it. */
  currentVersion: number | null;
  /** Just-forked public character → show the clone-to-edit banner. */
  /** Server-derived rows placed between History and Save — the lore pointer and
   *  the character's private image library (slice 2c). DATA, not JSX: a JSX
   *  subtree handed across the RSC→client prop boundary trips React's dev key
   *  warning on the deserialized child arrays (keys don't silence it), so the
   *  rows render HERE and the page sends only what they need. */
  lore: { summary: string; href: string };
  library: Omit<React.ComponentProps<typeof CharacterImageLibrary>, "lineageRef">;
}) {
  const router = useRouter();
  const [form, setForm] = useState<CharacterCardInput>(() => initial);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(initialAvatarUrl);
  // A character saved without an uploaded image has an avatar path that 404s. The
  // portrait is this screen's visual anchor, so degrade to the initials fallback
  // instead of rendering a broken image.
  const [avatarFailed, setAvatarFailed] = useState(false);
  // The generate/pick picker (the same §10.2 modal the publish flows mount).
  const [pickerOpen, setPickerOpen] = useState(false);
  // §10.2 as the form knows it: server-derived at mount, true once a generated
  // portrait is applied, false again the moment a fresh upload is staged.
  const [avatarGenerated, setAvatarGenerated] = useState(portrait.generated);
  // Where the face sits (audit M1). Saved with the form but NOT a version: the
  // PATCH writes the lineage, so moving the crop never bumps chats' "v7 is
  // available" banner. `savedFocalY` is what the server holds.
  const [focalY, setFocalY] = useState<number>(initialAvatarFocalY ?? DEFAULT_AVATAR_FOCAL_Y);
  const [savedFocalY, setSavedFocalY] = useState<number | null>(initialAvatarFocalY);
  const [dirty, setDirty] = useState(false);
  // Cancel with unsaved edits asks first; the dialog's answer navigates or not.
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // In-place confirmations. `success`/`error` clear the moment the user edits again;
  // `conflict` persists until the next save attempt (the edits stay in the form).
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  // The clone-to-edit arrival note. Read from the one-shot sessionStorage
  // handoff rather than a `?copied=1` URL flag (§11.10) — see lib/copied-to-edit.
  // In an effect, not during render: sessionStorage is unavailable during SSR,
  // and reading it in the initializer would hydrate-mismatch.
  const [showClone, setShowClone] = useState(false);
  useEffect(() => {
    // A ONE-SHOT read of an external store (sessionStorage) that exists only on
    // the client — the "subscribe to an external system" case the rule's own text
    // blesses; it cannot tell a single mount-time read from a render cascade.
    // Reading it in the useState initializer instead would hydrate-mismatch AND
    // burn the flag on a render React may discard.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
    if (takeCopiedToEdit(lineageRef)) setShowClone(true);
  }, [lineageRef]);
  const [saveBusy, setSaveBusy] = useState(false);
  // Per-field wand busy map: while a field's wand generates, THAT textarea is held
  // non-editable until Accept. Keyed by field so concurrent wands never collide.
  const [wandBusy, setWandBusy] = useState<Record<string, boolean>>({});
  const setFieldBusy = useCallback((key: string, v: boolean) => {
    setWandBusy((prev) => ((prev[key] ?? false) === v ? prev : { ...prev, [key]: v }));
  }, []);
  // The snapshot each save is based on. We stay on the page after saving, so this
  // MUST advance to the new snapshot — otherwise the next save would 409 against a
  // stale base. `shownVersion` mirrors it so the version note stays accurate.
  const [base, setBase] = useState(baseCardId);
  const [shownVersion, setShownVersion] = useState<number | null>(currentVersion);
  // Bumped after each save so History reloads (without opening). `openHistory` is
  // bumped by the 409 strip to open + reload History.
  const [savedAt, setSavedAt] = useState(0);
  const [openHistory, setOpenHistory] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const update = useCallback(
    <K extends keyof CharacterCardInput>(key: K, value: CharacterCardInput[K]) => {
      setForm((prev) => ({ ...prev, [key]: value }));
      setDirty(true);
      setSuccess(null);
      setError(null);
    },
    [],
  );

  function replaceAvatar(file: File) {
    setAvatarFile(file);
    setAvatarFailed(false);
    setAvatarGenerated(false);
    setDirty(true);
    setSuccess(null);
    const reader = new FileReader();
    reader.onload = () => setAvatarPreview(reader.result as string);
    reader.readAsDataURL(file);
  }

  // Unsaved-changes guard: warn before a hard reload/close once the form is dirty.
  useEffect(() => {
    if (!dirty || saveBusy) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty, saveBusy]);

  async function save() {
    if (saveBusy) return;
    if (!form.name.trim()) {
      setError("Name is required.");
      return;
    }
    setSaveBusy(true);
    setError(null);
    setSuccess(null);
    setConflict(false);
    try {
      const payload: CharacterCardInput = {
        ...form,
        name: form.name.trim(),
        tags: form.tags.map((t) => t.trim()).filter(Boolean),
        alternateGreetings: form.alternateGreetings.filter((g) => g.trim()),
      };
      // The crop first: it's a small PATCH, and a card that didn't change still
      // needs "saved" to mean the slider stuck.
      const focalChanged = focalY !== (savedFocalY ?? DEFAULT_AVATAR_FOCAL_Y);
      if (focalChanged) {
        const saved = await apiSend(
          "PATCH",
          characterApi(lineageRef),
          { avatarFocalY: focalY },
          AvatarFocalResponseSchema,
        );
        setSavedFocalY(saved.avatarFocalY);
      }
      const fd = new FormData();
      fd.append("payload", JSON.stringify(payload));
      fd.append("baseCardId", base);
      // An unchanged avatar keeps reusing the existing blob — only send a replacement.
      if (avatarFile) fd.append("avatar", avatarFile);
      // Rule 11: the PUT's shape has ONE declaration (validators.ts), runtime-
      // validated at the boundary — the old inline copy still checked the
      // pre-refactor `characterId` key, so every SUCCESSFUL save threw
      // "Save failed".
      const data = await apiSend("PUT", characterApi(lineageRef), fd, CharacterSaveResponseSchema);
      setBase(data.cardId); // advance the base for the next save
      if (data.version != null) setShownVersion(data.version);
      setDirty(false);
      setSavedAt((n) => n + 1); // refresh History (versions stay secondary)
      setSuccess(
        data.changed === false
          ? focalChanged
            ? "Saved the chat crop."
            : "No changes to save."
          : data.version != null
            ? `Saved as version ${data.version}. Existing chats keep their version — new chats use this one.`
            : "Saved. Existing chats keep their version — new chats use this one.",
      );
      router.refresh(); // keep the library + other server views fresh
    } catch (err) {
      // 409 = someone saved from another tab. NEVER discard the in-form edits or
      // auto-overwrite: surface the conflict strip and let the user review History.
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
      } else {
        setError(err instanceof Error ? err.message : "Couldn't save changes.");
      }
    } finally {
      setSaveBusy(false);
    }
  }

  const initials = form.name.trim().slice(0, 2).toUpperCase() || "?";
  // During a conflict the lineage has moved on, so our version number is known-stale
  // — say "a new version" rather than assert a number we know is wrong.
  const versionNote =
    shownVersion != null && !conflict
      ? `Saves as version ${shownVersion + 1} · your existing chats are unaffected`
      : "Saves as a new version · your existing chats are unaffected";

  return (
    <div className="space-y-5">
      {showClone ? (
        <div className="flex items-start gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            This is your private copy of a public character. Edits here never change the original.
          </p>
          <button
            type="button"
            onClick={() => setShowClone(false)}
            aria-label="Dismiss"
            className="shrink-0 text-muted-foreground transition hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {conflict ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>This character changed since you opened it.</span>
          <button
            type="button"
            onClick={() => setOpenHistory((n) => n + 1)}
            className="font-medium underline underline-offset-2"
          >
            Review the newest version
          </button>
          <span>— your edits stay in the form.</span>
        </div>
      ) : null}

      <div className="grid grid-cols-[min-content_minmax(0,1fr)] gap-x-6 gap-y-5 sm:grid-cols-[1fr_200px] sm:items-start xl:grid-cols-[1fr_260px] 2xl:grid-cols-[1fr_320px] 2xl:gap-x-8">
        {/* Portrait: right column on desktop; on mobile it shares row 1 with Name so
            the image isn't stranded above a long field stack (7c). The mobile
            track is `min-content` (its widest button), never `auto`: `auto`
            grew to the hint line's and the crop preview's max-content and left
            Name ~45px (VT-016). */}
        {/* M-17: on a phone the cell takes the full row and is its own little
            grid — thumbnail left, its buttons beside it, the chat-crop preview
            full width below. Sharing row 1 with Name left Name floating beside
            a column as tall as thumbnail + buttons + crop. */}
        <div className="col-start-1 row-start-1 space-y-2 max-sm:col-span-2 max-sm:grid max-sm:grid-cols-[6rem_minmax(0,1fr)] max-sm:content-start max-sm:justify-items-start max-sm:gap-x-4 max-sm:gap-y-2 max-sm:space-y-0 sm:col-start-2 sm:row-span-2 sm:order-last">
          <Avatar className="aspect-[3/4] h-auto w-24 rounded-xl border max-sm:row-span-3 sm:w-full">
            {avatarPreview && !avatarFailed ? (
              <AvatarImage
                src={avatarPreview}
                alt={form.name || "character"}
                className="aspect-[3/4]"
                onError={() => setAvatarFailed(true)}
                ref={(el) => {
                  // The <img> is server-rendered, so a 404 resolves before hydration
                  // and onError never fires — catch the already-failed load on mount.
                  if (el?.complete && el.naturalWidth === 0) setAvatarFailed(true);
                }}
              />
            ) : null}
            <AvatarFallback className="rounded-xl text-2xl font-semibold text-muted-foreground">
              {initials}
            </AvatarFallback>
          </Avatar>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="sm:w-full"
            onClick={() => setPickerOpen(true)}
          >
            Generate or pick…
          </Button>
          {portrait.uploadLocked ? (
            // The upload control is gone, and the note says why in one line —
            // the server refuses the upload too (`avatar_locked`).
            <p className="text-[11px] leading-snug text-muted-foreground">
              {form.name.trim() || "This character"} is public, so its portrait is made on Char.
            </p>
          ) : (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) replaceAvatar(f);
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="sm:w-full"
                onClick={() => fileInputRef.current?.click()}
              >
                Upload image…
              </Button>
              {!avatarGenerated && avatarPreview && !avatarFailed ? (
                // Said here, where the upload happens, rather than at publish
                // time: an uploaded portrait stays private.
                <p className="text-[11px] leading-snug text-muted-foreground">
                  Uploaded portrait — fine privately. Publishing needs one made on Char.
                </p>
              ) : null}
            </>
          )}
          <AvatarGenerationModal
            open={pickerOpen}
            onClose={() => setPickerOpen(false)}
            subject={{
              kind: "character",
              ref: lineageRef,
              name: form.name.trim() || "this character",
              description: form.description,
              personality: form.personality,
              tags: form.tags.join(", "),
            }}
            title={`A portrait for ${form.name.trim() || "this character"}`}
            portrait={
              avatarPreview && !avatarFailed ? { url: avatarPreview, uploaded: !avatarGenerated } : undefined
            }
            onApply={async (image) => {
              // The §10.3 crossover: bytes copied into the avatar store as a NEW
              // card snapshot — so the form's concurrency base advances to it,
              // exactly as a save would, and a staged upload is superseded.
              let applied;
              try {
                applied = await apiSend(
                  "POST",
                  imageAvatarApi(image.id),
                  { characterRef: lineageRef },
                  CharacterAvatarAppliedSchema,
                );
              } catch (err) {
                if (err instanceof ApiError && err.status === 409) {
                  setConflict(true);
                  throw new Error("This character changed in another tab — review History, then try again.");
                }
                throw err;
              }
              setAvatarFile(null);
              setAvatarPreview(applied.avatarUrl);
              setAvatarFailed(false);
              setAvatarGenerated(true);
              setBase(applied.cardId);
              if (applied.version != null) setShownVersion(applied.version);
              setSavedAt((n) => n + 1);
              setError(null);
              const pending = dirty ? " Your other edits are still unsaved." : "";
              setSuccess(
                applied.changed
                  ? applied.version != null
                    ? `Portrait set — saved as version ${applied.version}.${pending}`
                    : `Portrait set.${pending}`
                  : "That image is already the portrait.",
              );
              router.refresh();
            }}
          />
          {avatarPreview && !avatarFailed ? (
            <div className="space-y-1.5 pt-1 max-sm:col-span-2 max-sm:w-full">
              <label htmlFor="edit-focal-y" className="text-xs font-medium">
                Chat crop
              </label>
              {/* The phone chat header shows a short band of the art: preview
                  that band at its real proportion (390×210). */}
              <div className="aspect-[390/210] w-full overflow-hidden rounded-lg border">
                {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL or the avatar route, previewed as-is */}
                <img
                  src={avatarPreview}
                  alt=""
                  className="h-full w-full object-cover"
                  style={{ objectPosition: avatarObjectPosition(focalY) }}
                />
              </div>
              <input
                id="edit-focal-y"
                type="range"
                min={0}
                max={100}
                step={1}
                value={Math.round(focalY * 100)}
                onChange={(e) => {
                  setFocalY(Number(e.target.value) / 100);
                  setDirty(true);
                  setSuccess(null);
                }}
                aria-describedby="edit-focal-y-hint"
                className="h-6 w-full accent-primary"
              />
              <p id="edit-focal-y-hint" className="text-[11px] text-muted-foreground">
                Slide until the face sits in the band. Not a new version.
              </p>
            </div>
          ) : null}
        </div>

        {/* Name — left column top; on mobile it shares row 1 with the portrait. */}
        <div className="col-span-2 row-start-2 space-y-1.5 sm:col-span-1 sm:col-start-1 sm:row-start-1">
          <label htmlFor="edit-name" className="text-sm font-medium">
            Name <span className="text-xs font-normal text-muted-foreground">· required</span>
          </label>
          <Input
            id="edit-name"
            value={form.name}
            onChange={(e) => update("name", e.target.value)}
            placeholder="e.g. Seraphina"
            autoCapitalize="words"
            required
          />
        </div>

        {/* The shared field stack — full width on mobile, left column on desktop. */}
        <div className="col-span-2 row-start-3 min-w-0 space-y-5 sm:col-span-1 sm:col-start-1 sm:row-start-2">
          <ReviewFields
            form={form}
            update={update}
            wandBusy={wandBusy}
            setFieldBusy={setFieldBusy}
            advancedNote="system prompt · post-history · creativity · metadata"
          />
        </div>
      </div>

      <CharacterHistory
        lineageRef={lineageRef}
        reloadSignal={savedAt}
        openSignal={openHistory}
        privateChatsEnabled={privateChatsEnabled}
      />

      {/* Lore stays on its own page (the versioned card form doesn't edit it) and
          so does the image studio; these are the compact pointer rows between
          History and Save. */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background/40 px-4 py-3">
          <div className="min-w-0 text-sm">
            <span className="font-semibold">Lore — what this character knows</span>
            <span className="ml-2 text-xs text-muted-foreground">{lore.summary}</span>
          </div>
          <Link href={lore.href} className={buttonVariants({ variant: "outline", size: "sm" })}>Manage lore →</Link>
        </div>
        <CharacterImageLibrary lineageRef={lineageRef} {...library} />
      </div>

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}
      {success ? (
        <div
          role="status"
          className="rounded-md border border-success/40 bg-success/10 px-4 py-3 text-sm text-success"
        >
          {success}
        </div>
      ) : null}

      {/* Sticky at EVERY width so the primary action stays reachable: a
          character's image grid alone put Save ~2,500px below the fields at
          744px and up (VT-028). The version note rides along under it. 44px tap
          target. Below `lg` the offset clears the mobile tab bar (`AppNav`'s
          fixed nav) via the ONE `--tab-bar-clearance` (globals.css); from `lg`
          there is no tab bar. The negative margins match `container`'s gutter.
          On a phone it is ONE row — Cancel · Save — and the version note is
          dropped (the page header says the same thing): two rows plus the tab
          bar left a form ~175px of fixed chrome to be edited under (M-17). */}
      <div className="sticky bottom-(--tab-bar-clearance) z-10 -mx-4 space-y-2 border-t bg-background/90 px-4 py-3 backdrop-blur-sm max-sm:flex max-sm:flex-row-reverse max-sm:items-center max-sm:gap-2 max-sm:space-y-0 lg:bottom-0 lg:-mx-8 lg:px-8">
        <Button
          type="button"
          size="lg"
          disabled={saveBusy || !dirty}
          onClick={() => void save()}
          className="min-h-11 w-full text-base max-sm:flex-1"
        >
          {saveBusy ? "Saving…" : "Save changes"}
        </Button>
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground max-sm:hidden">{versionNote}</span>
          <Link
            href={CHARACTERS_PATH}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
            onClick={(e) => {
              if (!dirty) return;
              e.preventDefault();
              setConfirmingDiscard(true);
            }}
          >
            Cancel
          </Link>
        </div>
        <ConfirmDialog
          open={confirmingDiscard}
          title="Discard your changes?"
          description="Your edits to this character haven’t been saved."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          destructive
          onConfirm={() => {
            setConfirmingDiscard(false);
            router.push(CHARACTERS_PATH);
          }}
          onCancel={() => setConfirmingDiscard(false)}
        />
      </div>
    </div>
  );
}
