"use client";

// The creator review screen's center-column field stack, shared by BOTH the create
// flow (`new/creator-review.tsx`) and the edit form (`character-form.tsx`) so the two
// surfaces are field-for-field identical: same `CreatorField` wand pills + token
// badges, same chip tags, same disclosures. Only Name and the surrounding chrome
// (avatar rail vs. portrait preview, lorebook vs. pointer, submit button) differ per
// surface, so Name lives in each caller and everything below it lives here.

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
import { Field, GreetingsSection, SamplingSection } from "./character-form-sections";
import { CreatorField } from "./creator-field";
import { TagChipEditor } from "./tag-chips";
import { PhraseChips } from "./phrase-chips";

/** A shared `<details>` disclosure matching the design's `▸ Section` rows. */
export function Disclosure({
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

const NO_PENDING: ReadonlySet<CharacterFieldKey> = new Set();

/**
 * Everything in the review screen's center column below Name: the generated fields
 * (each a `CreatorField` with its inline wand + token badge), Tags, the "Alternate
 * greetings" disclosure, and the "Advanced" disclosure. Token counts are one batched
 * request whose order is DERIVED from `CHARACTER_FIELDS` then the three advanced
 * prompts — so a field reordered there can't mis-address someone else's count.
 */
export function ReviewFields({
  form,
  update,
  pendingFields = NO_PENDING,
  wandBusy,
  setFieldBusy,
  advancedNote = "system prompt · post-history · creativity · metadata — untouched by AI",
}: {
  form: CharacterCardInput;
  update: <K extends keyof CharacterCardInput>(key: K, value: CharacterCardInput[K]) => void;
  /** Fields a running whole-character generation hasn't reached yet (create only). */
  pendingFields?: ReadonlySet<CharacterFieldKey>;
  wandBusy: Record<string, boolean>;
  setFieldBusy: (key: string, busy: boolean) => void;
  /** The Advanced disclosure's subtitle — edit drops the "untouched by AI" clause. */
  advancedNote?: string;
}) {
  const advancedTexts = [form.systemPrompt, form.postHistoryInstructions, form.depthPrompt.prompt];
  const tokenTexts = [...CHARACTER_FIELDS.map((f) => form[f.key]), ...advancedTexts];
  const advancedAt = CHARACTER_FIELDS.length;
  const { counts, exact } = useTokenCounts(tokenTexts);
  const tok = (i: number) => (tokenTexts[i]?.trim() ? counts?.[i] ?? null : null);

  return (
    <>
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

      {/* Into / Not into (`data.extensions.desire`) — shown on the chat sheet
          and the cast card, stated to the model as data. Three lists, one
          field: the reader sees kinks + turn-ons as "Into". An all-empty block
          normalises to absent on save. */}
      <div className="space-y-3">
        <span className="text-sm font-medium">
          Into / not into{" "}
          <span className="text-xs font-normal text-muted-foreground">
            · optional · short phrases, shown on their sheet and told to the model
          </span>
        </span>
        <PhraseChips
          label="Kinks"
          value={form.desire?.kinks ?? []}
          onChange={(kinks) => update("desire", { kinks, turnOns: form.desire?.turnOns ?? [], turnOffs: form.desire?.turnOffs ?? [] })}
          placeholder="Kinks — Enter to add"
        />
        <PhraseChips
          label="Turn-ons"
          value={form.desire?.turnOns ?? []}
          onChange={(turnOns) => update("desire", { kinks: form.desire?.kinks ?? [], turnOns, turnOffs: form.desire?.turnOffs ?? [] })}
          placeholder="Turn-ons — Enter to add"
        />
        <PhraseChips
          label="Turn-offs"
          value={form.desire?.turnOffs ?? []}
          onChange={(turnOffs) => update("desire", { kinks: form.desire?.kinks ?? [], turnOns: form.desire?.turnOns ?? [], turnOffs })}
          placeholder="Turn-offs / limits — Enter to add"
        />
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

      <Disclosure title="Advanced" note={advancedNote}>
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
              <Label>Character’s Note (depth prompt)</Label>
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
                inputMode="numeric"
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
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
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
    </>
  );
}
