"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { CharCount } from "@/components/char-count";
import {
  PERSONA_POSITION,
  PERSONA_ROLE,
  type PersonaPosition,
  type PersonaRole,
} from "@/lib/personas/persona-types";
import type { AppSettings } from "@/lib/settings/settings";
import { AppSettingsSchema } from "@/lib/settings/settings-schema";
import { MemoryModelField } from "./memory-model-field";
import { SETTINGS_API } from "@/lib/api-urls";
import { z } from "zod";

// PUT /api/settings replies with the redacted effective settings (plus a
// `secrets` flag map this form doesn't read — zod strips it). The payload half
// is THE settings declaration, so the wire shape can't drift from the doc.
const SettingsResponseSchema = z.object({ settings: AppSettingsSchema });

/**
 * isAdmin gates the instance-wide knobs (operator prompts, model/engine
 * overrides, context budget): regular users never see them, and the server
 * drops those keys from their saves regardless — see /api/settings.
 */
export function SettingsForm({
  initial,
  isAdmin,
  nsfwConfigured,
}: {
  initial: AppSettings;
  isAdmin: boolean;
  // True when the operator has authored the NSFW addendum text. Non-admins can't
  // see that text (it's redacted), so this boolean gates whether the toggle —
  // which is inert without operator text — is worth showing them.
  nsfwConfigured: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState<AppSettings>(initial);
  const [saved, setSaved] = useState(false);

  function update<K extends keyof AppSettings>(key: K, value: AppSettings[K]) {
    setSaved(false);
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  const save = useAsyncAction(async () => {
    const data = await apiSend("PUT", SETTINGS_API, form, SettingsResponseSchema);
    setForm(data.settings);
    setSaved(true);
    router.refresh();
  });

  return (
    <div className="space-y-8">
      {isAdmin ? (
        <Section
          title="System prompt"
          description="The very first message the model sees. Sets the rules of the roleplay."
          admin
        >
          <Textarea
            value={form.systemPrompt}
            onChange={(e) => update("systemPrompt", e.target.value)}
            rows={8}
          />
        </Section>
      ) : null}

      {/* Admins always see this (they author the text). Non-admins only see it
          when the operator configured the addendum — otherwise the toggle is
          inert (`nsfwEnabled && nsfwPrompt.trim()` short-circuits on empty). */}
      {isAdmin || nsfwConfigured ? (
        <Section
          title="NSFW prompt"
          description={
            isAdmin
              ? "Appended to the system prompt when a user enables it. The text is instance-wide; enabling it is each user's own choice."
              : "Appended to the system prompt when enabled."
          }
          admin={isAdmin}
        >
          <Toggle
            label="Enable NSFW addendum"
            checked={form.nsfwEnabled}
            onChange={(v) => update("nsfwEnabled", v)}
          />
          {isAdmin ? (
            <Textarea
              value={form.nsfwPrompt}
              onChange={(e) => update("nsfwPrompt", e.target.value)}
              rows={4}
            />
          ) : null}
        </Section>
      ) : null}

      {isAdmin ? (
        <Section
          title="Jailbreak"
          description="Re-injected at the END of the conversation (as a user-role nudge) to keep the model on-rails."
          admin
        >
          <Toggle
            label="Enable jailbreak"
            checked={form.jailbreakEnabled}
            onChange={(v) => update("jailbreakEnabled", v)}
          />
          <Textarea
            value={form.jailbreakPrompt}
            onChange={(e) => update("jailbreakPrompt", e.target.value)}
            rows={4}
            disabled={!form.jailbreakEnabled}
          />
        </Section>
      ) : null}

      {isAdmin ? (
        <Section
          title="Card prompt overrides"
          description="Let a character card's own Main Prompt and Post-History Instructions override the global system prompt and jailbreak (SillyTavern's “prefer character prompt”). The card's {{original}} macro expands to the global text it replaced."
          admin
        >
          <Toggle
            label="Prefer card prompts"
            checked={form.preferCardPrompts}
            onChange={(v) => update("preferCardPrompts", v)}
          />
        </Section>
      ) : null}

      <Section
        title="Author's note"
        description="Default steering note, inserted at a configurable depth like SillyTavern. Each chat can override it from its character profile panel; this text applies to chats that haven't set their own."
      >
        <Textarea
          value={form.authorsNote}
          onChange={(e) => update("authorsNote", e.target.value)}
          rows={4}
        />
        <div className="flex justify-end">
          <CharCount value={form.authorsNote} />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="Position">
            <Select
              value={String(form.authorsNotePosition)}
              onChange={(e) =>
                update("authorsNotePosition", Number(e.target.value) as PersonaPosition)
              }
            >
              <option value={PERSONA_POSITION.IN_PROMPT}>In system prompt</option>
              <option value={PERSONA_POSITION.TOP_AN}>Top of system</option>
              <option value={PERSONA_POSITION.BOTTOM_AN}>Bottom of system</option>
              <option value={PERSONA_POSITION.AT_DEPTH}>At depth in chat</option>
              <option value={PERSONA_POSITION.NONE}>Disabled</option>
            </Select>
          </Field>
          <Field label="Depth">
            <Input
              type="number"
              min={0}
              value={form.authorsNoteDepth}
              onChange={(e) => update("authorsNoteDepth", Number(e.target.value))}
              disabled={form.authorsNotePosition !== PERSONA_POSITION.AT_DEPTH}
            />
          </Field>
          <Field label="Role (at depth)">
            <Select
              value={String(form.authorsNoteRole)}
              onChange={(e) =>
                update("authorsNoteRole", Number(e.target.value) as PersonaRole)
              }
              disabled={form.authorsNotePosition !== PERSONA_POSITION.AT_DEPTH}
            >
              <option value={PERSONA_ROLE.SYSTEM}>system</option>
              <option value={PERSONA_ROLE.USER}>user</option>
              <option value={PERSONA_ROLE.ASSISTANT}>assistant</option>
            </Select>
          </Field>
        </div>
      </Section>

      <Section
        title="Reply cleanup"
        description="SillyTavern-style post-processing that keeps replies complete and on-track — stops the model writing your turn, trims dangling half-sentences, and tidies whitespace."
      >
        <Toggle
          label="Trim incomplete trailing sentence"
          checked={form.trimIncompleteSentences}
          onChange={(v) => update("trimIncompleteSentences", v)}
        />
        <Toggle
          label="Use names as stop strings (stop before the model writes your turn)"
          checked={form.namesAsStopStrings}
          onChange={(v) => update("namesAsStopStrings", v)}
        />
        <Toggle
          label="Collapse consecutive blank lines"
          checked={form.collapseNewlines}
          onChange={(v) => update("collapseNewlines", v)}
        />
        <Field label="Custom stop strings (one per line)">
          <Textarea
            value={form.customStopStrings}
            onChange={(e) => update("customStopStrings", e.target.value)}
            rows={3}
            placeholder={"---\n[END]"}
          />
        </Field>
      </Section>

      <Section
        title="Chat summarisation"
        description="When the conversation grows past the threshold, older messages get folded into a running summary; the most-recent ones stay verbatim."
      >
        <Toggle
          label="Auto-summarise long chats"
          checked={form.summaryEnabled}
          onChange={(v) => update("summaryEnabled", v)}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Threshold (messages)">
            <Input
              type="number"
              min={4}
              value={form.summaryThreshold}
              onChange={(e) => update("summaryThreshold", Number(e.target.value))}
              disabled={!form.summaryEnabled}
            />
          </Field>
          <Field label="Keep recent (verbatim)">
            <Input
              type="number"
              min={2}
              value={form.summaryKeepRecent}
              onChange={(e) => update("summaryKeepRecent", Number(e.target.value))}
              disabled={!form.summaryEnabled}
            />
          </Field>
        </div>
        <Field label="Summariser instructions">
          <Textarea
            value={form.summaryPrompt}
            onChange={(e) => update("summaryPrompt", e.target.value)}
            rows={4}
            disabled={!form.summaryEnabled}
          />
        </Field>
        {isAdmin ? (
          <Field label="Summary model override (optional · applies to all users)">
            <Input
              value={form.summaryModel}
              onChange={(e) => update("summaryModel", e.target.value)}
              placeholder="Leave blank to use the chat model"
              disabled={!form.summaryEnabled}
            />
          </Field>
        ) : null}
        <div className="rounded-lg border bg-background/50 p-4 space-y-3">
          <Toggle
            label="Semantic memory (recall relevant earlier messages)"
            checked={form.vectorMemoryEnabled}
            onChange={(v) => update("vectorMemoryEnabled", v)}
          />
          <span className="block text-xs text-muted-foreground">
            Embeds older turns and pulls the most relevant ones back into context
            each reply — so the character can remember a detail from far earlier
            even after it scrolled out of the window. Runs a local embedding model
            (no API key, no external service).
          </span>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Memories recalled per reply">
              <Input
                type="number"
                min={0}
                value={form.vectorRetrieveTopK}
                onChange={(e) => update("vectorRetrieveTopK", Number(e.target.value))}
                disabled={!form.vectorMemoryEnabled}
              />
            </Field>
            <Field label="Similarity threshold (0–1)">
              <Input
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={form.vectorScoreThreshold}
                onChange={(e) => update("vectorScoreThreshold", Number(e.target.value))}
                disabled={!form.vectorMemoryEnabled}
              />
            </Field>
            <Field label="Query window (recent messages)">
              <Input
                type="number"
                min={1}
                value={form.vectorQueryMessageCount}
                onChange={(e) => update("vectorQueryMessageCount", Number(e.target.value))}
                disabled={!form.vectorMemoryEnabled}
              />
            </Field>
            <Field label="Protect recent (kept verbatim)">
              <Input
                type="number"
                min={0}
                value={form.vectorProtectRecent}
                onChange={(e) => update("vectorProtectRecent", Number(e.target.value))}
                disabled={!form.vectorMemoryEnabled}
              />
            </Field>
          </div>
        </div>

        {isAdmin ? (
          <Field label="Context budget (tokens · applies to all users)">
            <Input
              type="number"
              min={1024}
              step={512}
              value={form.maxContextTokens}
              onChange={(e) => update("maxContextTokens", Number(e.target.value))}
            />
            <span className="text-xs text-muted-foreground">
              Hard ceiling for the assembled prompt (system + summary + history).
              Keeps the request inside the model&apos;s real context window so the
              persona and &ldquo;story so far&rdquo; are never dropped. Set at or
              below your model&apos;s context size.
            </span>
          </Field>
        ) : null}

        {isAdmin ? (
          <Field label="Metered billing (managed inference · applies to all users)">
            <Toggle
              label="Force every user onto the Char catalog default model"
              checked={form.managedInferenceEnabled}
              onChange={(v) => update("managedInferenceEnabled", v)}
            />
            <span className="text-xs text-muted-foreground">
              When on, every chat runs on char&apos;s own managed credentials and
              debits the user&apos;s wallet per token (with a pre-flight credit
              check), using the Char catalog&apos;s default branded model. Requires
              a configured catalog (data/char-models.yaml) — otherwise this has no
              effect and users stay on their own keys (BYOK). Leave off to let
              users pick the &ldquo;Char&rdquo; provider individually.
            </span>
          </Field>
        ) : null}

        {isAdmin ? (
          <Field label="Billing commission (% · applies to all users)">
            <Input
              type="number"
              min={0}
              step={1}
              value={form.commissionPercent}
              onChange={(e) => update("commissionPercent", Number(e.target.value))}
            />
            <span className="text-xs text-muted-foreground">
              Markup added on top of the provider&apos;s cost for metered
              (managed) inference. 0% = users pay exactly the provider rate. This
              is the single place the markup lives — every wallet charge reads it.
            </span>
          </Field>
        ) : null}
      </Section>

      {isAdmin && (
        <Section
          title="18+ platform copy"
          description="Public wording shown in the consent modal, footer, and exit page. Jurisdiction-dependent — set the helpline your deployment should reference."
          admin
        >
          <Field label="Helpline text (shown to everyone)">
            <Input
              value={form.helplineText}
              onChange={(e) => update("helplineText", e.target.value)}
              placeholder="988 Suicide & Crisis Lifeline — call or text 988 (US)"
            />
            <span className="text-xs text-muted-foreground">
              Name + contact of the crisis helpline for your jurisdiction. Appears in
              the 18+ consent modal, the footer, /terms, and the exit page.
            </span>
          </Field>
          <Field label="Helpline URL">
            <Input
              value={form.helplineUrl}
              onChange={(e) => update("helplineUrl", e.target.value)}
              placeholder="https://988lifeline.org"
            />
          </Field>
          <Field label="Safe-exit URL">
            <Input
              value={form.safeExitUrl}
              onChange={(e) => update("safeExitUrl", e.target.value)}
              placeholder="https://www.google.com"
            />
            <span className="text-xs text-muted-foreground">
              Where the consent modal&apos;s &ldquo;Leave&rdquo; button and the 18+
              exit page send people.
            </span>
          </Field>
        </Section>
      )}

      <Section
        title="Character memory"
        description="The self-writing memory tier reads each chat and remembers characters, places, and facts it introduces. On your own (BYOK) chats it extracts with your chat model by default; point it at a cheaper JSON-capable model to cut cost. Managed Char chats already use a dedicated extractor, so this only affects chats on your own provider."
      >
        <div className="mb-4 flex flex-col gap-1.5 text-sm">
          <Label>How often memory updates</Label>
          <Select
            value={String(form.memoryExtractionEveryNTurns)}
            onChange={(e) => update("memoryExtractionEveryNTurns", Number(e.target.value))}
          >
            <option value={1}>After every reply — most detailed, highest cost</option>
            <option value={3}>Every few messages — recommended</option>
            <option value={6}>Occasionally — cheapest, may lag behind</option>
          </Select>
          <span className="text-xs text-muted-foreground">
            How frequently the background pass reads new messages to update memory.
            You can always force an immediate update with “Update memory now” in a
            chat’s Memory panel.
          </span>
        </div>

        <div className="flex flex-col gap-1.5 text-sm">
          <Label>Memory extraction model (optional · your own chats)</Label>
          <MemoryModelField
            value={form.memoryModel}
            source={form.connection.source}
            onChange={(id) => update("memoryModel", id)}
          />
          <span className="text-xs text-muted-foreground">
            Leave unset to use your chat model — the safe default. A picked model
            that declines adult content automatically falls back to your chat
            model, so this only trades cost, never memory quality.
          </span>
        </div>

        {isAdmin ? (
          <div className="mt-4">
            <Field label="Combined memory pass (applies to all users)">
              <Toggle
                label="Run summary + entity extraction in one metered call"
                checked={form.memoryCombinedPass}
                onChange={(v) => update("memoryCombinedPass", v)}
              />
              <span className="text-xs text-muted-foreground">
                Experimental cost optimisation: one structured call per maintenance
                boundary returns both the rolling summary and the memory upserts,
                billed once, instead of a separate summariser + extractor. Requires a
                structured-output-capable extractor; leave OFF until validated against
                the two-call path (the probe:combined-memory A/B).
              </span>
            </Field>
          </div>
        ) : null}

        {isAdmin ? (
          <Field label="Auto-extraction failure breaker (applies to all users)">
            <Input
              type="number"
              min={1}
              max={20}
              step={1}
              value={form.extractionFailureBreaker}
              onChange={(e) => update("extractionFailureBreaker", Number(e.target.value))}
            />
            <span className="text-xs text-muted-foreground">
              After this many consecutive extractor failures on a chat, background
              memory updates pause for that chat until a success or a message edit —
              a cost guard against a stuck extractor. A user&apos;s manual &ldquo;Update
              memory now&rdquo; always overrides it.
            </span>
          </Field>
        ) : null}
      </Section>

      {save.error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {save.error}
        </div>
      ) : null}

      <div className="flex items-center justify-end gap-3">
        {saved ? (
          <span className="text-sm text-muted-foreground">Saved.</span>
        ) : null}
        <Button onClick={() => save.run()} disabled={save.busy}>
          {save.busy ? "Saving…" : "Save settings"}
        </Button>
      </div>
    </div>
  );
}

function Section({
  title,
  description,
  children,
  admin = false,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
  /** Instance-wide knob: only rendered for admins, applies to every user. */
  admin?: boolean;
}) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-6">
      <header className="space-y-1">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          {title}
          {admin ? (
            <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning">
              Admin · all users
            </span>
          ) : null}
        </h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </header>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <Label>{label}</Label>
      {children}
    </label>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-input bg-background accent-primary"
      />
      <span>{label}</span>
    </label>
  );
}
