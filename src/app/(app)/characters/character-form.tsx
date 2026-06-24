"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { TokenBadge, useTokenCounts } from "@/components/token-count";
import {
  DEPTH_PROMPT_ROLES,
  emptyCharacterCard,
  type CharacterCardInput,
} from "@/lib/character-card";

export function CharacterForm() {
  const router = useRouter();
  const [form, setForm] = useState<CharacterCardInput>(() => emptyCharacterCard());
  const [tagsText, setTagsText] = useState("");
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  function update<K extends keyof CharacterCardInput>(key: K, value: CharacterCardInput[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function onAvatarPick(file: File | null) {
    setAvatarFile(file);
    if (!file) {
      setAvatarPreview(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setAvatarPreview(reader.result as string);
    reader.readAsDataURL(file);
  }

  // Alternate greetings — a dynamic list.
  function setGreeting(index: number, value: string) {
    setForm((prev) => {
      const next = [...prev.alternateGreetings];
      next[index] = value;
      return { ...prev, alternateGreetings: next };
    });
  }
  function addGreeting() {
    setForm((prev) => ({ ...prev, alternateGreetings: [...prev.alternateGreetings, ""] }));
  }
  function removeGreeting(index: number) {
    setForm((prev) => ({
      ...prev,
      alternateGreetings: prev.alternateGreetings.filter((_, i) => i !== index),
    }));
  }

  const initials = useMemo(
    () => form.name.trim().slice(0, 2).toUpperCase() || "?",
    [form.name]
  );

  // Per-field token counts — one batched, debounced request for the whole
  // form, counted server-side under the active connection's model.
  const tokenTexts = [
    form.description, // 0
    form.personality, // 1
    form.scenario, // 2
    form.messageExample, // 3
    form.firstMessage, // 4
    form.systemPrompt, // 5
    form.postHistoryInstructions, // 6
    form.depthPrompt.prompt, // 7
  ];
  const { counts, exact } = useTokenCounts(tokenTexts);
  const tok = (i: number) => (tokenTexts[i].trim() ? counts?.[i] ?? null : null);
  const permanentTokens =
    counts && [0, 1, 2, 3, 5, 6, 7].some((i) => tokenTexts[i].trim())
      ? [0, 1, 2, 3, 5, 6, 7].reduce((sum, i) => sum + (counts[i] ?? 0), 0)
      : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!form.name.trim()) {
      setError("Name is required.");
      return;
    }
    setSubmitting(true);
    try {
      const payload: CharacterCardInput = {
        ...form,
        name: form.name.trim(),
        tags: tagsText
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        alternateGreetings: form.alternateGreetings.filter((g) => g.trim()),
      };

      const fd = new FormData();
      fd.append("payload", JSON.stringify(payload));
      if (avatarFile) fd.append("avatar", avatarFile);

      const res = await fetch("/api/characters/create", { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as {
        characterId?: string;
        error?: string;
      };
      if (!res.ok || !data.characterId) {
        setError(data.error ?? `Request failed (${res.status})`);
        return;
      }
      router.push(`/chat/${encodeURIComponent(data.characterId)}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-8">
      {/* Identity */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Identity</h2>

        <div className="flex flex-wrap items-center gap-6">
          <Avatar className="h-28 w-24 rounded-lg">
            {avatarPreview ? (
              <AvatarImage src={avatarPreview} alt={form.name || "character"} />
            ) : null}
            <AvatarFallback className="rounded-lg">{initials}</AvatarFallback>
          </Avatar>
          <div className="flex flex-col gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => onAvatarPick(e.target.files?.[0] ?? null)}
            />
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                {avatarPreview ? "Replace avatar" : "Upload avatar"}
              </Button>
              {avatarPreview ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onAvatarPick(null)}
                >
                  Remove
                </Button>
              ) : null}
            </div>
            <span className="text-xs text-muted-foreground">
              PNG / JPG / WebP, up to 10 MB. A default is used if you skip this.
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Name" hint="The character's display name. Required.">
            <Input
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              placeholder="e.g. Seraphina"
              required
            />
          </Field>
          <Field label="Tags" hint="Comma-separated. Shown as chips and used for filtering.">
            <Input
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="e.g. fantasy, mentor, knight"
            />
          </Field>
        </div>
      </section>

      {/* Core definition */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">Character definition</h2>
          {permanentTokens != null ? (
            <span className="text-xs text-muted-foreground">
              Permanent prompt cost: <TokenBadge tokens={permanentTokens} exact={exact} />
            </span>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          The heart of the card. Use <code>{"{{char}}"}</code> for the character and{" "}
          <code>{"{{user}}"}</code> for the player anywhere below.
        </p>

        <Field
          label="Description"
          hint="Who the character is — appearance, background, the core context sent to the model."
          tokens={tok(0)}
          exact={exact}
        >
          <Textarea
            value={form.description}
            onChange={(e) => update("description", e.target.value)}
            placeholder="{{char}} is a centuries-old guardian of the Whispering Woods…"
            rows={8}
          />
        </Field>

        <Field
          label="Personality summary"
          hint="A short list or sentence of defining traits."
          tokens={tok(1)}
          exact={exact}
        >
          <Textarea
            value={form.personality}
            onChange={(e) => update("personality", e.target.value)}
            placeholder="warm, protective, quietly playful, fiercely loyal"
            rows={3}
          />
        </Field>

        <Field
          label="Scenario"
          hint="The situation or setting the conversation opens in."
          tokens={tok(2)}
          exact={exact}
        >
          <Textarea
            value={form.scenario}
            onChange={(e) => update("scenario", e.target.value)}
            placeholder="{{user}} has stumbled into the woods at dusk, lost and cold…"
            rows={3}
          />
        </Field>

        <Field
          label="Examples of dialogue"
          hint="Sample exchanges that teach the model the character's voice. Use <START> to separate examples."
          tokens={tok(3)}
          exact={exact}
        >
          <Textarea
            value={form.messageExample}
            onChange={(e) => update("messageExample", e.target.value)}
            placeholder={"<START>\n{{user}}: Who are you?\n{{char}}: *She tilts her head, eyes glinting.* \"A friend, if you'll have one.\""}
            rows={6}
            className="font-mono text-xs"
          />
        </Field>
      </section>

      {/* Greetings */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Greetings</h2>

        <Field
          label="First message"
          hint="The character's opening message that starts every new chat."
          tokens={tok(4)}
          exact={exact}
        >
          <Textarea
            value={form.firstMessage}
            onChange={(e) => update("firstMessage", e.target.value)}
            placeholder={`*A figure steps from between the trees, lantern in hand.* "You're a long way from the path, traveler."`}
            rows={5}
          />
        </Field>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <Label>Alternate greetings</Label>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Optional swipe-able alternatives to the first message.
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={addGreeting}>
              + Add greeting
            </Button>
          </div>
          {form.alternateGreetings.length === 0 ? (
            <p className="rounded-md border border-dashed px-4 py-3 text-sm text-muted-foreground">
              No alternate greetings yet.
            </p>
          ) : (
            <div className="space-y-3">
              {form.alternateGreetings.map((greeting, i) => (
                <div key={i} className="flex gap-2">
                  <Textarea
                    value={greeting}
                    onChange={(e) => setGreeting(i, e.target.value)}
                    placeholder={`Alternate greeting #${i + 1}`}
                    rows={3}
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => removeGreeting(i)}
                    aria-label={`Remove greeting ${i + 1}`}
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Advanced prompts */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Advanced prompts</h2>
        <p className="text-sm text-muted-foreground">
          Optional overrides. Leave blank to use your global defaults.
        </p>

        <Field
          label="Main prompt override (system prompt)"
          hint="Replaces the system prompt for this character when set."
          tokens={tok(5)}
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
          tokens={tok(6)}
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
              <TokenBadge tokens={tok(7)} exact={exact} />
            </span>
            <p className="mt-0.5 text-xs text-muted-foreground">
              A note injected at a fixed depth in the chat to keep key facts fresh.
            </p>
          </div>
          <Textarea
            value={form.depthPrompt.prompt}
            onChange={(e) =>
              update("depthPrompt", { ...form.depthPrompt, prompt: e.target.value })
            }
            placeholder="Remember: {{char}} is hiding a wounded arm under her cloak."
            rows={3}
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Depth" hint="How many messages from the end to inject at.">
              <Input
                type="number"
                min={0}
                value={form.depthPrompt.depth}
                onChange={(e) =>
                  update("depthPrompt", {
                    ...form.depthPrompt,
                    depth: Number(e.target.value),
                  })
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
      </section>

      {/* Metadata & behaviour */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Metadata &amp; behaviour</h2>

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
            label="Linked lorebook / world"
            hint="Name of an existing world info file to attach as this card's character book."
          >
            <Input
              value={form.world}
              onChange={(e) => update("world", e.target.value)}
              placeholder="Optional world info name"
            />
          </Field>
          <Field
            label={`Talkativeness — ${form.talkativeness.toFixed(2)}`}
            hint="In group chats, how eagerly the character jumps in (0–1)."
          >
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={form.talkativeness}
              onChange={(e) => update("talkativeness", Number(e.target.value))}
              className="h-2 w-full cursor-pointer appearance-none rounded-full bg-input accent-primary"
            />
          </Field>
        </div>

        <Field label="Creator's notes" hint="Notes shown to anyone who imports the card. Not sent to the model.">
          <Textarea
            value={form.creatorNotes}
            onChange={(e) => update("creatorNotes", e.target.value)}
            placeholder="Tips, content warnings, recommended settings…"
            rows={3}
          />
        </Field>

        <Checkbox
          label="Mark as favorite"
          checked={form.fav}
          onChange={(v) => update("fav", v)}
        />
      </section>

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      <div className="sticky bottom-0 flex items-center justify-end gap-3 border-t bg-background/80 py-4 backdrop-blur-sm">
        <Link href="/library">
          <Button type="button" variant="ghost">
            Cancel
          </Button>
        </Link>
        <Button type="submit" disabled={submitting}>
          {submitting ? "Creating…" : "Create character"}
        </Button>
      </div>
    </form>
  );
}

function Field({
  label,
  hint,
  tokens,
  exact = false,
  children,
}: {
  label: string;
  hint?: string;
  /** Optional live token count shown next to the label. */
  tokens?: number | null;
  exact?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="flex items-baseline justify-between gap-2">
        <Label>{label}</Label>
        <TokenBadge tokens={tokens} exact={exact} />
      </span>
      {children}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

function Checkbox({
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
