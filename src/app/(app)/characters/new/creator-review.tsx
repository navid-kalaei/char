"use client";

// The creator's form surface — the design's two-column review screen.
//
// It is the same card the old create page edited; what changed is the presentation
// (inline wand pills, an avatar rail, chip tags) and that everything the design
// omits now lives in two `<details>` collapsibles instead of being dropped:
// alternate greetings (with its append-only wand) and Advanced (system prompt,
// post-history, Character's Note, creativity, metadata).

import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { TokenBadge, useTokenCounts } from "@/components/token-count";
import { CharCount } from "@/components/char-count";
import { GenerateWand } from "@/components/generate-wand";
import { DEPTH_PROMPT_ROLES, type CharacterCardInput } from "@/lib/characters/character-card";
import {
  ALTERNATE_GREETING_TASK,
  alternateGreetingVariables,
  CHARACTER_FIELDS,
  needsDescriptionHint,
  type CharacterFieldKey,
} from "@/lib/characters/character-fields";
import type { LoreDraft } from "@/lib/characters/creator-mock";
import { Field, GreetingsSection, SamplingSection } from "../character-form-sections";
import { CreatorField } from "./creator-field";
import { CreatorLorebook } from "./creator-lorebook";
import { AvatarRail, type AvatarCandidate } from "./avatar-rail";
import { TagChipEditor } from "./tag-chips";

/** A shared `<details>` disclosure matching the design's `▸ Section` rows. */
function Disclosure({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <details className="group rounded-xl border bg-background/40">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-3">
        <span className="text-muted-foreground transition group-open:rotate-90" aria-hidden="true">
          ▸
        </span>
        <span className="text-sm font-semibold">{title}</span>
        <span className="text-xs text-muted-foreground">{note}</span>
      </summary>
      <div className="space-y-4 border-t px-4 py-4">{children}</div>
    </details>
  );
}

export function CreatorReview({
  form,
  update,
  banner,
  avatars,
  primaryAvatarId,
  avatarPrompt,
  onAddAvatars,
  onPickPrimaryAvatar,
  onUploadAvatar,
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
  avatarPrompt: string;
  onAddAvatars: (files: File[]) => void;
  onPickPrimaryAvatar: (id: string) => void;
  onUploadAvatar: (file: File | null) => void;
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
  // Same derivation as the edit form: field order comes from CHARACTER_FIELDS, the
  // three advanced prompts follow, so no index is hand-maintained.
  const advancedTexts = [form.systemPrompt, form.postHistoryInstructions, form.depthPrompt.prompt];
  const tokenTexts = [...CHARACTER_FIELDS.map((f) => form[f.key]), ...advancedTexts];
  const advancedAt = CHARACTER_FIELDS.length;
  const { counts, exact } = useTokenCounts(tokenTexts);
  const tok = (i: number) => (tokenTexts[i]?.trim() ? counts?.[i] ?? null : null);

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
            suggestedPrompt={avatarPrompt}
            onAdd={onAddAvatars}
            onPickPrimary={onPickPrimaryAvatar}
            onUpload={onUploadAvatar}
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
              required
            />
          </div>

          {CHARACTER_FIELDS.map((field, i) => (
            <CreatorField
              key={field.key}
              field={field}
              form={form}
              tokens={tok(i)}
              exact={exact}
              busy={!!wandBusy[field.key]}
              pending={pendingFields.has(field.key)}
              onChange={(v) => update(field.key, v)}
              onGeneratingChange={(v) => setFieldBusy(field.key, v)}
            />
          ))}

          <div className="space-y-1.5">
            <span className="text-sm font-medium">
              Tags{" "}
              <span className="text-xs font-normal text-muted-foreground">
                · optional · shown as chips and used for filtering
              </span>
            </span>
            <TagChipEditor tags={form.tags} onChange={(t) => update("tags", t)} />
          </div>

          <Disclosure
            title="Alternate greetings"
            note={`(${form.alternateGreetings.length}) · optional swipe-able openings`}
          >
            <GreetingsSection
              greetings={form.alternateGreetings}
              onChange={(g) => update("alternateGreetings", g)}
            />
            {/* Accept APPENDS a new greeting (never rewrites an existing one), so no
                readOnly lock — the existing greetings ride along as context. */}
            <GenerateWand
              task={ALTERNATE_GREETING_TASK}
              label="Generate alternate greeting"
              variables={alternateGreetingVariables(form)}
              onAccept={(text) => update("alternateGreetings", [...form.alternateGreetings, text])}
              disabledHint={needsDescriptionHint(form)}
            />
          </Disclosure>

          <Disclosure
            title="Advanced"
            note="system prompt · post-history · creativity · metadata — untouched by AI"
          >
            <Field
              label="Main prompt override (system prompt)"
              hint="Replaces the system prompt for this character when set."
              tokens={tok(advancedAt)}
              exact={exact}
            >
              <Textarea
                value={form.systemPrompt}
                onChange={(e) => update("systemPrompt", e.target.value)}
                placeholder="Write {{char}}'s next reply in a fantasy roleplay between {{char}} and {{user}}…"
                rows={4}
              />
            </Field>

            <Field
              label="Post-history instructions"
              hint="Injected after the chat history — strong, last-word guidance for the model."
              tokens={tok(advancedAt + 1)}
              exact={exact}
            >
              <Textarea
                value={form.postHistoryInstructions}
                onChange={(e) => update("postHistoryInstructions", e.target.value)}
                placeholder="Stay in character. Never break the fourth wall."
                rows={4}
              />
            </Field>

            <div className="space-y-3 rounded-lg border bg-background/40 p-4">
              <div>
                <span className="flex items-baseline justify-between gap-2">
                  <Label>Character&apos;s Note (depth prompt)</Label>
                  <TokenBadge tokens={tok(advancedAt + 2)} exact={exact} />
                </span>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  A note injected at a fixed depth in the chat to keep key facts fresh.
                </p>
              </div>
              <Textarea
                value={form.depthPrompt.prompt}
                onChange={(e) => update("depthPrompt", { ...form.depthPrompt, prompt: e.target.value })}
                placeholder="Remember: {{char}} is hiding a wounded arm under her cloak."
                rows={3}
              />
              <div className="flex justify-end">
                <CharCount value={form.depthPrompt.prompt} />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Depth" hint="How many messages from the end to inject at.">
                  <Input
                    type="number"
                    min={0}
                    value={form.depthPrompt.depth}
                    onChange={(e) =>
                      update("depthPrompt", { ...form.depthPrompt, depth: Number(e.target.value) })
                    }
                  />
                </Field>
                <Field label="Role">
                  <Select
                    value={form.depthPrompt.role}
                    onChange={(e) =>
                      update("depthPrompt", {
                        ...form.depthPrompt,
                        role: e.target.value as CharacterCardInput["depthPrompt"]["role"],
                      })
                    }
                  >
                    {DEPTH_PROMPT_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            </div>

            <SamplingSection sampling={form.sampling} onChange={(s) => update("sampling", s)} />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Creator" hint="Your name or handle (optional).">
                <Input
                  value={form.creator}
                  onChange={(e) => update("creator", e.target.value)}
                  placeholder="e.g. navid"
                />
              </Field>
              <Field label="Character version" hint="A free-form version label (optional).">
                <Input
                  value={form.characterVersion}
                  onChange={(e) => update("characterVersion", e.target.value)}
                  placeholder="e.g. 1.0"
                />
              </Field>
              <Field
                label="Imported world name"
                hint="Metadata from imported cards (kept for export). It does NOT inject — attach lore below or from the character's “Lore” section."
              >
                <Input
                  value={form.world}
                  onChange={(e) => update("world", e.target.value)}
                  placeholder="Optional world info name"
                />
              </Field>
            </div>

            <Field
              label="Creator's notes"
              hint="Notes shown to anyone who imports the card. Not sent to the model."
            >
              <Textarea
                value={form.creatorNotes}
                onChange={(e) => update("creatorNotes", e.target.value)}
                placeholder="Tips, content warnings, recommended settings…"
                rows={3}
              />
            </Field>
          </Disclosure>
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
