"use client";

// The creator's form surface — the design's two-column review screen.
//
// The center-column field stack (generated fields, chip tags, Alternate greetings +
// Advanced disclosures) is the shared `ReviewFields`, so create and edit stay
// field-for-field identical. What's create-specific lives here: the avatar candidate
// rail, the inline lorebook, and the Create button.

import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CharacterCardInput } from "@/lib/characters/character-card";
import type { CharacterFieldKey } from "@/lib/characters/character-fields";
import type { LoreDraft } from "@/lib/characters/creator-mock";
import { ReviewFields } from "../character-review-fields";
import { CreatorLorebook } from "./creator-lorebook";
import { AvatarRail, type AvatarCandidate } from "./avatar-rail";

export function CreatorReview({
  form,
  update,
  banner,
  avatars,
  primaryAvatarId,
  onPickPrimaryAvatar,
  onUploadAvatar,
  onGenerateAvatar,
  generateAvatarBusy,
  generateAvatarError,
  lore,
  onLoreChange,
  pendingFields,
  wandBusy,
  setFieldBusy,
  error,
  busy,
  onSubmit,
}: {
  form: CharacterCardInput;
  update: <K extends keyof CharacterCardInput>(key: K, value: CharacterCardInput[K]) => void;
  /** The "draft generated — review each part" strip, when an AI pass produced this. */
  banner?: React.ReactNode;
  avatars: AvatarCandidate[];
  primaryAvatarId: string | null;
  onPickPrimaryAvatar: (id: string) => void;
  onUploadAvatar: (file: File | null) => void;
  onGenerateAvatar: () => void;
  generateAvatarBusy: boolean;
  generateAvatarError: string;
  lore: LoreDraft[];
  onLoreChange: (entries: LoreDraft[]) => void;
  /** Fields a running whole-character generation hasn't reached yet. */
  pendingFields: ReadonlySet<CharacterFieldKey>;
  wandBusy: Record<string, boolean>;
  setFieldBusy: (key: string, busy: boolean) => void;
  error: string | null;
  busy: boolean;
  onSubmit: () => void;
}) {
  return (
    <div className="space-y-5">
      {banner}

      {/* The rail widens with the page so the extra width isn't all dumped into the
          text column — a 1300px-wide description textarea is a worse line length
          than a 900px one. (Underscore syntax, never a comma: a comma-bearing
          arbitrary value is what corrupted the stylesheet once already.) */}
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-[1fr_200px] sm:items-start xl:grid-cols-[1fr_260px] 2xl:gap-8 2xl:grid-cols-[1fr_320px]">
        {/* On mobile the rail comes FIRST (order-first) so the avatar isn't stranded
            below a very long field stack; at sm it returns to the right column. */}
        <div className="sm:order-last">
          <AvatarRail
            candidates={avatars}
            primaryId={primaryAvatarId}
            onPickPrimary={onPickPrimaryAvatar}
            onUpload={onUploadAvatar}
            onGenerate={onGenerateAvatar}
            generateBusy={generateAvatarBusy}
            generateError={generateAvatarError}
          />
        </div>

        <div className="min-w-0 space-y-5">
          <div className="space-y-1.5">
            <label htmlFor="field-name" className="text-sm font-medium">
              Name <span className="text-xs font-normal text-muted-foreground">· required</span>
            </label>
            <Input
              id="field-name"
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              placeholder="e.g. Seraphina"
              autoCapitalize="words"
              required
            />
          </div>

          <ReviewFields
            form={form}
            update={update}
            pendingFields={pendingFields}
            wandBusy={wandBusy}
            setFieldBusy={setFieldBusy}
          />
        </div>
      </div>

      <CreatorLorebook entries={lore} characterName={form.name} onChange={onLoreChange} />

      <div className="pt-1">
        <Button
          type="submit"
          size="lg"
          disabled={busy}
          onClick={onSubmit}
          className="w-full gap-2 text-base"
        >
          {busy ? (
            "Creating…"
          ) : (
            <>
              <Wand2 className="h-4 w-4" aria-hidden="true" />
              {lore.length ? "Create character + lorebook" : "Create character"}
            </>
          )}
        </Button>
        {error ? (
          <p role="alert" className="mt-2 text-center text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
