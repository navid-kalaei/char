"use client";

// The creator orchestrator. Creator v2 (slice 4) makes the SCREEN A FUNCTION OF
// THE URL instead of component state, so reload, back/forward and the design's
// two deep links all fall out for free and nothing has to be restored by hand:
//
//   /characters/new                        → Spark (§01)
//   /characters/new?idea=<ref>             → Suggestions (§02)
//   /characters/new?idea=<ref>&edit=1      → Spark, sentence prefilled
//   /characters/new?idea=<ref>&view=cast   → Cast (§05b)
//   /characters/new?build=<characterRef>   → Build (§03/§04), or READY (§05)
//                                            once the build lands — same URL
//   /characters/new?blank                  → this file's full editor, empty
//
// The full editor below is unchanged and is now a SIDE DOOR only (?blank, and
// "Fine-tune in full editor" from Ready). What is REAL in it: the character
// create/update (unchanged multipart contracts), the six per-field wands, the
// lorebook persistence, and the AVATAR IMAGES — the metered image pipeline via
// `AvatarGenerationModal`. Generation must root in an owned lineage (§10.2), so
// the first generation EARLY-CREATES the character from the draft (no avatar) and
// the final Create becomes a PUT update.
//
// The v1 landing + nominee screens are gone from this machine; deleting their
// files (and the mock module they lean on) is slice 7's cleanup.

import { useCallback, useEffect, useRef, useState } from "react";
import { chatUrl } from "@/lib/app-urls";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiSend } from "@/lib/api-client";
import {
  emptyCharacterCard,
  type CharacterCardInput,
} from "@/lib/characters/character-card";
import { type CharacterFieldKey } from "@/lib/characters/character-fields";
import {
  suggestedAvatarPrompt,
  type LoreDraft,
} from "@/lib/characters/creator-mock";
import { AvatarGenerationModal } from "@/components/images/avatar-generation-modal";
import { CreatorReview } from "./creator-review";
import { CreatorSpark } from "./creator-spark";
import { CreatorSuggestions } from "./creator-suggestions";
import { CreatorCast } from "./creator-cast";
import { CreatorBuildPanel } from "./creator-build-panel";
import type { AvatarCandidate } from "./avatar-rail";

/** The editor's per-field "still generating" set. Always empty now: the v1
 *  whole-character mock that staggered field reveals is gone from this machine —
 *  Creator v2 writes the sheet server-side (slice 5) and the full editor is a
 *  side door onto a real, already-persisted character. */
const NO_PENDING_FIELDS: ReadonlySet<CharacterFieldKey> = new Set();

export function CharacterCreator({
  viewer,
}: {
  /** Server-resolved facts about who is looking, forwarded to the Build sheet's
   *  §05 Ready card: `name`/`handle` attribute its "Publish…" side door,
   *  `personaName` substitutes {{user}} in the first message. Nothing else on
   *  this screen reads them. */
  viewer: { name: string; handle: string | null; personaName: string };
}) {
  const router = useRouter();
  const params = useSearchParams();
  const [form, setForm] = useState<CharacterCardInput>(() => emptyCharacterCard());
  const [dirty, setDirty] = useState(false);

  // ── review state ──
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

  /** Empty the editor back to a blank form. */
  function restart() {
    objectUrls.current.forEach((url) => URL.revokeObjectURL(url));
    objectUrls.current = [];
    setConfirmRestart(false);
    setForm((prev) => ({ ...emptyCharacterCard(), tags: prev.tags }));
    setAvatars([]);
    setPrimaryAvatarId(null);
    setLore([]);
    setSaveError(null);
    setCreated(null);
    // An early-created character is NOT deleted on restart — like abandoning the
    // tab, it stays in the library (it may already own generated images).
    setCreatedChar(null);
    setGenerateOpen(false);
    setGenerateError("");
    setDirty(false);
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
        pendingFields={NO_PENDING_FIELDS}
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

  // ── the screen, derived from the URL (see the header comment) ──
  const ideaRef = params.get("idea");
  const buildRef = params.get("build");
  const editingIdea = params.get("edit") === "1";

  if (params.has("blank")) {
    return (
      <div className="rounded-2xl border bg-card p-5 shadow-lg sm:p-8">
        {created ? (
          <CreatedScreen created={created} onAnother={restart} />
        ) : (
          <>
            <header className="mb-6 space-y-1">
              <h1 className="text-3xl font-semibold tracking-tight">New character</h1>
              <p className="text-sm text-muted-foreground">
                The full form — every field, nothing generated. Only a name is required.
              </p>
            </header>
            {reviewBody()}
            <ConfirmDialog
              open={confirmRestart}
              title="Start over?"
              description="This discards the lorebook entries and any edits you've made. Your ingredient tags are kept."
              confirmLabel="Discard & start over"
              cancelLabel="Keep editing"
              destructive
              onConfirm={restart}
              onCancel={() => setConfirmRestart(false)}
            />
          </>
        )}
      </div>
    );
  }
  // The Build sheet is the one WIDE v2 surface (main column + 270px portrait
  // rail, §03); it owns its own card chrome (tab strip sits on the card edge).
  // `key` remounts on tab switch so drafts/stashes never leak across characters.
  if (buildRef) {
    return (
      <div className="mx-auto w-full max-w-[1000px]">
        <CreatorBuildPanel key={buildRef} characterRef={buildRef} viewer={viewer} />
      </div>
    );
  }
  // The v2 screens are one narrow card (760px in the design), centred.
  return (
    <div className="mx-auto w-full max-w-[760px] rounded-2xl border bg-card p-6 shadow-lg sm:px-10 sm:py-9">
      {ideaRef && params.get("view") === "cast" ? (
        <CreatorCast ideaRef={ideaRef} />
      ) : ideaRef && !editingIdea ? (
        <CreatorSuggestions ideaRef={ideaRef} />
      ) : (
        <CreatorSpark editRef={editingIdea ? ideaRef : null} />
      )}
    </div>
  );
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
