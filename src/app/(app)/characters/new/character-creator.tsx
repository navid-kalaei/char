"use client";

// The creator orchestrator: the four-screen state machine from the design, plus the
// create submit.
//
// What is REAL here: the character create/update (unchanged multipart contracts),
// the six per-field wands, the lorebook persistence, and the AVATAR IMAGES — the
// metered image pipeline via `AvatarGenerationModal`. Generation must root in an
// owned lineage (§10.2), so the first generation EARLY-CREATES the character from
// the draft (no avatar) and the final Create becomes a PUT update. Abandoning the
// creator after that point simply leaves the avatar-less character in the library.
// What is still MOCKED: the whole-character generation, the nominee batch, and the
// lore proposals — all isolated in `@/lib/characters/creator-mock`.

import { useCallback, useEffect, useRef, useState } from "react";
import { chatUrl } from "@/lib/app-urls";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiSend } from "@/lib/api-client";
import { assertNever } from "@/lib/utils";
import {
  emptyCharacterCard,
  type CharacterCardInput,
} from "@/lib/characters/character-card";
import { CHARACTER_FIELDS, type CharacterFieldKey } from "@/lib/characters/character-fields";
import {
  mockDraftFromNominee,
  mockGenerateCharacter,
  mockGenerateNominees,
  NOMINEE_BATCH,
  suggestedAvatarPrompt,
  type CharacterDraft,
  type LoreDraft,
  type Nominee,
} from "@/lib/characters/creator-mock";
import { AvatarGenerationModal } from "@/components/images/avatar-generation-modal";
import { CreatorLanding } from "./creator-landing";
import { CreatorNominees } from "./creator-nominees";
import { CreatorReview } from "./creator-review";
import type { AvatarCandidate } from "./avatar-rail";

type Screen = "landing" | "nominees" | "review" | "created";

/** How long each generated field waits before revealing, so a whole-character pass
 *  fills the form progressively (the design's "fields fill in as they arrive"). */
const FIELD_REVEAL_MS = 420;

export function CharacterCreator() {
  const router = useRouter();
  const [screen, setScreen] = useState<Screen>("landing");
  const [form, setForm] = useState<CharacterCardInput>(() => emptyCharacterCard());
  const [dirty, setDirty] = useState(false);

  // ── landing / nominee state ──
  const [seedDescription, setSeedDescription] = useState("");
  const [nomineeCount, setNomineeCount] = useState<number>(NOMINEE_BATCH.default);
  const [nominees, setNominees] = useState<Nominee[]>([]);
  const [loadingNominees, setLoadingNominees] = useState(0);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState("");

  // ── review state ──
  const [pendingFields, setPendingFields] = useState<ReadonlySet<CharacterFieldKey>>(
    () => new Set(),
  );
  const [wandBusy, setWandBusy] = useState<Record<string, boolean>>({});
  const [avatars, setAvatars] = useState<AvatarCandidate[]>([]);
  const [primaryAvatarId, setPrimaryAvatarId] = useState<string | null>(null);
  const [lore, setLore] = useState<LoreDraft[]>([]);

  // ── avatar generation (the real, metered pipeline) ──
  // Image generation must root in an owned lineage (§10.2), so the first
  // generation creates the character from the current draft; from then on the
  // final Create is an UPDATE against this pair (cardId = the PUT's baseCardId).
  const [createdChar, setCreatedChar] = useState<{ lineageId: string; cardId: string; shortId?: string } | null>(
    null,
  );
  const [generateOpen, setGenerateOpen] = useState(false);
  const [generateBusy, setGenerateBusy] = useState(false);
  const [generateError, setGenerateError] = useState("");

  // ── submit / result ──
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: string; shortId: string; name: string; loreNote: string } | null>(
    null,
  );
  const [confirmRestart, setConfirmRestart] = useState(false);

  const revealTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const clearReveal = () => {
    revealTimers.current.forEach(clearTimeout);
    revealTimers.current = [];
  };
  useEffect(() => clearReveal, []);

  // Every object URL we mint, so unmount can revoke them all — a long session in the
  // gallery would otherwise leak a blob per generated image. Written only from event
  // handlers (never during render), so the ref stays render-safe.
  const objectUrls = useRef<string[]>([]);
  useEffect(
    () => () => {
      objectUrls.current.forEach((url) => URL.revokeObjectURL(url));
      objectUrls.current = [];
    },
    [],
  );

  // Unsaved-changes guard: kept from the old form, which the design drops.
  useEffect(() => {
    if (!dirty || saveBusy || created) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty, saveBusy, created]);

  const update = useCallback(
    <K extends keyof CharacterCardInput>(key: K, value: CharacterCardInput[K]) => {
      setForm((prev) => ({ ...prev, [key]: value }));
      setDirty(true);
      setSaveError(null);
    },
    [],
  );

  const setFieldBusy = useCallback((key: string, v: boolean) => {
    setWandBusy((prev) => ((prev[key] ?? false) === v ? prev : { ...prev, [key]: v }));
  }, []);

  /** Write a generated draft into the form and reveal its fields one at a time. */
  function applyDraft(draft: CharacterDraft) {
    clearReveal();
    setForm((prev) => ({ ...prev, ...draft }));
    setDirty(true);
    setPendingFields(new Set(CHARACTER_FIELDS.map((f) => f.key)));
    setScreen("review");
    CHARACTER_FIELDS.forEach((field, i) => {
      revealTimers.current.push(
        setTimeout(
          () =>
            setPendingFields((prev) => {
              const next = new Set(prev);
              next.delete(field.key);
              return next;
            }),
          FIELD_REVEAL_MS * (i + 1),
        ),
      );
    });
  }

  async function generateFromPanel() {
    if (aiBusy) return;
    setAiError("");
    if (!seedDescription.trim() && !form.tags.length) {
      setAiError("Write a description, or pick at least one ingredient tag.");
      return;
    }
    setAiBusy(true);
    try {
      if (seedDescription.trim()) {
        applyDraft(await mockGenerateCharacter(seedDescription, form.tags));
        return;
      }
      setScreen("nominees");
      setNominees([]);
      setLoadingNominees(nomineeCount);
      setNominees(await mockGenerateNominees(form.tags, nomineeCount));
    } catch {
      setAiError("Generation failed. Try again.");
      setScreen("landing");
    } finally {
      setLoadingNominees(0);
      setAiBusy(false);
    }
  }

  async function generateMoreNominees() {
    if (loadingNominees) return;
    setAiError("");
    setLoadingNominees(nomineeCount);
    try {
      const more = await mockGenerateNominees(
        form.tags,
        nomineeCount,
        nominees.map((n) => n.name),
      );
      if (!more.length) setAiError("No further concepts to suggest — try different ingredients.");
      setNominees((prev) => [...prev, ...more]);
    } catch {
      setAiError("Generation failed. Try again.");
    } finally {
      setLoadingNominees(0);
    }
  }

  async function expandNominee(nominee: Nominee) {
    setAiBusy(true);
    try {
      applyDraft(await mockDraftFromNominee(nominee, form.tags));
    } catch {
      setAiError("Couldn't expand that concept. Try another.");
    } finally {
      setAiBusy(false);
    }
  }

  function addAvatars(files: File[], forcePrimary = false) {
    const added = files.map((file, i) => ({
      id: `avatar-${Date.now()}-${i}`,
      file,
      url: URL.createObjectURL(file),
    }));
    const first = added[0];
    if (!first) return;
    objectUrls.current.push(...added.map((a) => a.url));
    setAvatars((prev) => [...prev, ...added]);
    // A deliberate upload always wins; a generated batch only claims the slot when
    // nothing is selected yet, so the rail is never populated-but-unselected.
    setPrimaryAvatarId((prev) => (forcePrimary || !prev ? first.id : prev));
    setDirty(true);
  }

  function uploadAvatar(file: File | null) {
    if (file) addAvatars([file], true);
  }

  /** Trim/normalize the draft the way both create and update expect it. */
  function buildPayload(): CharacterCardInput {
    return {
      ...form,
      name: form.name.trim(),
      tags: form.tags.map((t) => t.trim()).filter(Boolean),
      alternateGreetings: form.alternateGreetings.filter((g) => g.trim()),
    };
  }

  /** Open the metered generation modal, early-creating the character first so the
   *  generation has a lineage to root in (§10.2 — no subject-less generation). */
  async function openGenerate() {
    if (generateBusy) return;
    setGenerateError("");
    if (createdChar) {
      setGenerateOpen(true);
      return;
    }
    if (!form.name.trim()) {
      setGenerateError("Name your character first — generated images are saved to it.");
      return;
    }
    setGenerateBusy(true);
    try {
      const fd = new FormData();
      fd.append("payload", JSON.stringify(buildPayload()));
      const data = await apiSend<{ characterId?: string; shortId?: string; cardId?: string; error?: string }>(
        "POST",
        "/api/characters/create",
        fd,
      );
      if (!data.characterId || !data.cardId) throw new Error(data.error ?? "Request failed");
      setCreatedChar({
        lineageId: data.characterId,
        cardId: data.cardId,
        ...(data.shortId ? { shortId: data.shortId } : {}),
      });
      setDirty(true); // the draft now outlives the tab, but edits since are unsaved
      setGenerateOpen(true);
      router.refresh();
    } catch (err) {
      setGenerateError(
        err instanceof Error && err.message
          ? err.message
          : "Couldn't prepare the character for image generation. Try again.",
      );
    } finally {
      setGenerateBusy(false);
    }
  }

  /** A generated image becomes a candidate by COPYING its bytes into a `File`, so
   *  it travels the same multipart `avatar` field as an upload (§10.3: the avatar
   *  store holds bytes, never a pointer). Throwing keeps the modal open. */
  async function applyGeneratedImage(image: { url: string }) {
    const res = await fetch(image.url);
    if (!res.ok) throw new Error("Couldn't load the generated image. Try again.");
    const blob = await res.blob();
    addAvatars([new File([blob], "generated-avatar.png", { type: blob.type || "image/png" })]);
  }

  function restart() {
    clearReveal();
    objectUrls.current.forEach((url) => URL.revokeObjectURL(url));
    objectUrls.current = [];
    setConfirmRestart(false);
    setForm((prev) => ({ ...emptyCharacterCard(), tags: prev.tags }));
    setAvatars([]);
    setPrimaryAvatarId(null);
    setLore([]);
    setPendingFields(new Set());
    setNominees([]);
    setSaveError(null);
    // An early-created character is NOT deleted on restart — like abandoning the
    // tab, it stays in the library (it may already own generated images).
    setCreatedChar(null);
    setGenerateOpen(false);
    setGenerateError("");
    setDirty(false);
    setScreen("landing");
  }

  async function submit() {
    if (saveBusy) return;
    setSaveError(null);
    if (!form.name.trim()) {
      setSaveError("Name is required.");
      return;
    }
    setSaveBusy(true);
    try {
      const payload = buildPayload();
      const fd = new FormData();
      fd.append("payload", JSON.stringify(payload));
      const primary = avatars.find((a) => a.id === primaryAvatarId);
      if (primary) fd.append("avatar", primary.file);

      // After an early-create (avatar generation needed a lineage) the character
      // already exists: Create is an UPDATE of it, not a second character.
      if (createdChar) fd.append("baseCardId", createdChar.cardId);
      const data = await apiSend<{ characterId?: string; shortId?: string; cardId?: string; error?: string }>(
        createdChar ? "PUT" : "POST",
        createdChar
          ? `/api/characters/${encodeURIComponent(createdChar.lineageId)}`
          : "/api/characters/create",
        fd,
      );
      if (!data.characterId) throw new Error(data.error ?? "Request failed");
      if (createdChar && data.cardId) {
        setCreatedChar({ ...createdChar, cardId: data.cardId });
      }

      // The lorebook is a SEPARATE, post-create step — the create contract accepts
      // none. Its failure must not read as "nothing was saved" (the character WAS
      // created), nor be silently swallowed: it's reported on the success screen.
      const loreNote = await persistLore(data.characterId, payload.name, lore);

      setDirty(false);
      setCreated({
        id: data.characterId,
        // The POST path returns it directly; the early-create PUT path carries
        // it forward in `createdChar`. Bare id as last resort (link would 404 —
        // never happens on either real path).
        shortId: data.shortId ?? createdChar?.shortId ?? data.characterId,
        name: payload.name,
        loreNote,
      });
      setScreen("created");
      router.refresh();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Couldn't create the character.");
    } finally {
      setSaveBusy(false);
    }
  }

  /** The form surface — shared by the landing screen (blank, below the AI panel)
   *  and the review screen (AI-filled, under a banner) — plus the generation
   *  modal, which only mounts once the early-create minted a lineage to root in. */
  const reviewBody = (banner?: React.ReactNode) => (
    <>
      <CreatorReview
        form={form}
        update={update}
        banner={banner}
        avatars={avatars}
        primaryAvatarId={primaryAvatarId}
        onPickPrimaryAvatar={setPrimaryAvatarId}
        onUploadAvatar={uploadAvatar}
        onGenerateAvatar={() => void openGenerate()}
        generateAvatarBusy={generateBusy}
        generateAvatarError={generateError}
        lore={lore}
        onLoreChange={(entries) => {
          setLore(entries);
          setDirty(true);
        }}
        pendingFields={pendingFields}
        wandBusy={wandBusy}
        setFieldBusy={setFieldBusy}
        error={saveError}
        busy={saveBusy}
        onSubmit={() => void submit()}
      />
      {createdChar ? (
        <AvatarGenerationModal
          open={generateOpen}
          onClose={() => setGenerateOpen(false)}
          subject={{
            kind: "character",
            lineageId: createdChar.lineageId,
            name: form.name,
            description: form.description,
            personality: form.personality,
            tags: form.tags.join(", "),
          }}
          initialPrompt={suggestedAvatarPrompt(form)}
          onApply={applyGeneratedImage}
        />
      ) : null}
    </>
  );

  switch (screen) {
    case "landing":
      return (
        <>
          <CreatorLanding
            description={seedDescription}
            onDescriptionChange={setSeedDescription}
            tags={form.tags}
            onTagsChange={(t) => update("tags", t)}
            nomineeCount={nomineeCount}
            onNomineeCountChange={setNomineeCount}
            busy={aiBusy}
            error={aiError}
            onGenerate={() => void generateFromPanel()}
          />
          {reviewBody()}
        </>
      );
    case "nominees":
      return (
        <CreatorNominees
          nominees={nominees}
          loadingCount={loadingNominees}
          tags={form.tags}
          count={nomineeCount}
          onCountChange={setNomineeCount}
          onUse={(n) => void expandNominee(n)}
          onGenerateMore={() => void generateMoreNominees()}
          onEditTags={() => setScreen("landing")}
          error={aiError}
        />
      );
    case "review":
      return (
        <>
          {reviewBody(
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-l-4 border-primary/30 border-l-primary bg-primary/[0.06] px-4 py-3">
              <Wand2 className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">
                  {pendingFields.size
                    ? "Generating your character… fields fill in as they arrive"
                    : "Draft generated — review each part, then create"}
                </p>
                <p className="truncate text-sm italic text-muted-foreground">
                  {seedDescription.trim() || form.tags.join(" · ")}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmRestart(true)}
              >
                Start over
              </Button>
            </div>,
          )}
          <ConfirmDialog
            open={confirmRestart}
            title="Start over?"
            description="This discards the generated draft, the lorebook entries, and any edits you've made. Your ingredient tags are kept."
            confirmLabel="Discard & start over"
            cancelLabel="Keep editing"
            destructive
            onConfirm={restart}
            onCancel={() => setConfirmRestart(false)}
          />
        </>
      );
    case "created":
      return <CreatedScreen created={created} onAnother={restart} />;
    default:
      return assertNever(screen);
  }
}

/**
 * Persist the create-time lorebook against the freshly created character, using the
 * existing routes: `POST /api/lorebooks` binds via `characterIds` in the same call,
 * then one POST per entry. Returns a note for the success screen — empty when there
 * was nothing to save, an explicit warning when it failed. Never throws: the
 * character already exists, so this must not roll the whole submit back.
 */
async function persistLore(
  characterId: string,
  characterName: string,
  entries: LoreDraft[],
): Promise<string> {
  const usable = entries.filter((e) => e.content.trim() || e.keys.length);
  if (!usable.length) return "";
  try {
    const { lorebook } = await apiSend<{ lorebook: { id: string } }>("POST", "/api/lorebooks", {
      name: `${characterName} — lore`,
      characterIds: [characterId],
    });
    for (const entry of usable) {
      await apiSend(
        "POST",
        `/api/lorebooks/${encodeURIComponent(lorebook.id)}/entries`,
        { title: entry.title, keys: entry.keys, content: entry.content },
      );
    }
    return `${usable.length} lorebook ${usable.length === 1 ? "entry" : "entries"} attached.`;
  } catch {
    // Surfaced, not swallowed (fragility rule 7): "created" must not imply the lore
    // saved when it didn't.
    return "⚠ The character was created, but its lorebook could not be saved. You can add it from the character's Lore section.";
  }
}

function CreatedScreen({
  created,
  onAnother,
}: {
  created: { id: string; shortId: string; name: string; loreNote: string } | null;
  onAnother: () => void;
}) {
  if (!created) return null;
  const failed = created.loreNote.startsWith("⚠");
  return (
    <div className="py-12 text-center">
      <Wand2 className="mx-auto h-10 w-10 text-primary" aria-hidden="true" />
      <h2 className="mt-4 text-2xl font-semibold">{created.name} is alive</h2>
      {created.loreNote ? (
        <p
          role={failed ? "alert" : undefined}
          className={`mt-2 text-sm ${failed ? "text-destructive" : "text-muted-foreground"}`}
        >
          {created.loreNote}
        </p>
      ) : null}
      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        <Link href={chatUrl(created.shortId)}>
          <Button type="button" size="lg">
            Start chatting
          </Button>
        </Link>
        <Button type="button" variant="outline" size="lg" onClick={onAnother}>
          Create another
        </Button>
      </div>
    </div>
  );
}
