"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Pencil } from "lucide-react";
import { apiGet, apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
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
import {
  Checkbox,
  Field,
  GreetingsSection,
  SamplingSection,
} from "./character-form-sections";

/**
 * The shared character form (every field, token counts, validation). Behaviour
 * that differs between creating and editing — the initial values, the submit
 * action, button labels, and any banner/footer extras — is injected by the thin
 * `CharacterForm` (create) and `EditCharacterForm` (edit) variants below, so the
 * form body is written once. (Composition over a boolean `mode` prop.)
 */
interface CharacterFormShellProps {
  initial: CharacterCardInput;
  initialTagsText: string;
  /** Existing avatar to show as the preview (edit); null for a fresh form. */
  initialAvatarUrl: string | null;
  submitLabel: string;
  submittingLabel: string;
  cancelHref: string;
  /** Optional banner above the form (e.g. the edit "applies to new chats" note). */
  banner?: React.ReactNode;
  /** Optional content below the form, above the footer (e.g. edit History). */
  belowForm?: React.ReactNode;
  /** Variant-specific submit. Throw to surface an error. Return a string to show
   *  an in-place success banner (edit stays on the page); return nothing when the
   *  variant navigates away (create). */
  onSubmit: (payload: CharacterCardInput, avatarFile: File | null) => Promise<string | void>;
}

function CharacterFormShell({
  initial,
  initialTagsText,
  initialAvatarUrl,
  submitLabel,
  submittingLabel,
  cancelHref,
  banner,
  belowForm,
  onSubmit,
}: CharacterFormShellProps) {
  const [form, setForm] = useState<CharacterCardInput>(() => initial);
  const [tagsText, setTagsText] = useState(initialTagsText);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(initialAvatarUrl);
  const [dirty, setDirty] = useState(false);
  // In-place success confirmation (edit variant). Cleared the moment the user
  // touches the form again, so it never lingers as a stale "saved" claim.
  const [success, setSuccess] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Validate, build the payload, and run the variant's submit. Throws surface in
  // `save.error`; on failure we re-arm the dirty guard. (See `submit` below.)
  const save = useAsyncAction(async () => {
    if (!form.name.trim()) throw new Error("Name is required.");
    const payload: CharacterCardInput = {
      ...form,
      name: form.name.trim(),
      tags: tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      alternateGreetings: form.alternateGreetings.filter((g) => g.trim()),
    };
    setDirty(false); // success leaves it clean; we re-arm below only on failure
    setSuccess(null);
    try {
      const message = await onSubmit(payload, avatarFile);
      if (typeof message === "string" && message) setSuccess(message);
    } catch (err) {
      setDirty(true); // stay dirty so the unsaved-changes guard re-arms
      throw err; // re-throw so useAsyncAction surfaces the message
    }
  });

  // Unsaved-changes guard: warn before a hard reload/close once the form is dirty.
  useEffect(() => {
    if (!dirty || save.busy) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty, save.busy]);

  // Mark the form dirty and retract any prior "saved" confirmation. Centralized
  // so EVERY edit path flips it — including button-driven ones (add/remove
  // greeting, sliders) that fire no native change event — which is what makes
  // gating the Save button on `dirty` safe.
  function markDirty() {
    setDirty(true);
    setSuccess(null);
  }

  function update<K extends keyof CharacterCardInput>(key: K, value: CharacterCardInput[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
    markDirty();
  }

  function onAvatarPick(file: File | null) {
    markDirty();
    setAvatarFile(file);
    if (!file) {
      setAvatarPreview(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setAvatarPreview(reader.result as string);
    reader.readAsDataURL(file);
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
  const tok = (i: number) => (tokenTexts[i]?.trim() ? counts?.[i] ?? null : null);
  const permanentTokens =
    counts && [0, 1, 2, 3, 5, 6, 7].some((i) => tokenTexts[i]?.trim())
      ? [0, 1, 2, 3, 5, 6, 7].reduce((sum, i) => sum + (counts[i] ?? 0), 0)
      : null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    void save.run();
  }

  return (
    <form onSubmit={submit} onChange={markDirty} className="space-y-8">
      {banner}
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

        <GreetingsSection
          greetings={form.alternateGreetings}
          onChange={(g) => update("alternateGreetings", g)}
        />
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

      <SamplingSection
        sampling={form.sampling}
        onChange={(s) => update("sampling", s)}
      />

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
            label="Imported world name"
            hint="Metadata from imported cards (kept for export). It does NOT inject — attach lore from the character's “Lore” section (when editing a saved character)."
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

      {belowForm}

      {save.error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {save.error}
        </div>
      ) : null}

      {success ? (
        <div
          role="status"
          className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-400"
        >
          {success}
        </div>
      ) : null}

      <div className="sticky bottom-0 flex items-center justify-end gap-3 border-t bg-background/80 py-4 backdrop-blur-sm">
        <Link href={cancelHref}>
          <Button
            type="button"
            variant="ghost"
            onClick={(e) => {
              // Guard in-app navigation too (beforeunload only covers hard
              // reload/close): confirm before throwing away unsaved edits.
              if (dirty && !window.confirm("Discard your unsaved changes?")) {
                e.preventDefault();
              }
            }}
          >
            Cancel
          </Button>
        </Link>
        <Button type="submit" disabled={save.busy || !dirty}>
          {save.busy ? submittingLabel : submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** Create variant: a blank form that POSTs a new character and opens its chat. */
export function CharacterForm() {
  const router = useRouter();
  return (
    <CharacterFormShell
      initial={emptyCharacterCard()}
      initialTagsText=""
      initialAvatarUrl={null}
      submitLabel="Create character"
      submittingLabel="Creating…"
      cancelHref="/library"
      onSubmit={async (payload, avatarFile) => {
        const fd = new FormData();
        fd.append("payload", JSON.stringify(payload));
        if (avatarFile) fd.append("avatar", avatarFile);
        const data = await apiSend<{ characterId?: string; error?: string }>(
          "POST",
          "/api/characters/create",
          fd
        );
        if (!data.characterId) throw new Error(data.error ?? "Request failed");
        router.push(`/chat/${encodeURIComponent(data.characterId)}`);
        router.refresh();
      }}
    />
  );
}

/**
 * Edit variant: the same form pre-populated from an existing snapshot. Saving
 * stores a NEW snapshot (the lineage's current pointer moves); existing chats
 * stay pinned to their own snapshot until the chat's "use latest" chip is tapped.
 * `isCopy` shows the clone-to-edit messaging for a just-forked public character.
 */
export function EditCharacterForm({
  lineageId,
  initial,
  initialTagsText,
  initialAvatarUrl,
  baseCardId,
  isCopy = false,
}: {
  lineageId: string;
  initial: CharacterCardInput;
  initialTagsText: string;
  initialAvatarUrl: string | null;
  baseCardId: string;
  isCopy?: boolean;
}) {
  const router = useRouter();
  // The snapshot each save is based on (optimistic concurrency). We now stay on
  // the page after saving, so this MUST advance to the new snapshot after every
  // successful save — otherwise the next save would 409 against a stale base.
  const [base, setBase] = useState(baseCardId);
  // Bumped on each successful save so the History panel below reloads (and
  // opens), surfacing the version that was just created.
  const [savedAt, setSavedAt] = useState(0);
  return (
    <CharacterFormShell
      initial={initial}
      initialTagsText={initialTagsText}
      initialAvatarUrl={initialAvatarUrl}
      submitLabel="Save changes"
      submittingLabel="Saving…"
      cancelHref="/library"
      banner={<EditBanner isCopy={isCopy} />}
      belowForm={<CharacterHistory lineageId={lineageId} reloadSignal={savedAt} />}
      onSubmit={async (payload, avatarFile) => {
        const fd = new FormData();
        fd.append("payload", JSON.stringify(payload));
        fd.append("baseCardId", base);
        if (avatarFile) fd.append("avatar", avatarFile);
        const data = await apiSend<{
          characterId?: string;
          error?: string;
          cardId?: string;
          version?: number | null;
          changed?: boolean;
        }>("PUT", `/api/characters/${encodeURIComponent(lineageId)}`, fd);
        if (!data.characterId) throw new Error(data.error ?? "Save failed");
        if (data.cardId) setBase(data.cardId); // advance the base for the next save
        setSavedAt((n) => n + 1); // refresh History (versions stay secondary)
        router.refresh(); // keep the library + other server views fresh for later
        // Plain confirmation — a normal user thinks "saved", not "version 3".
        // The version detail lives quietly in the History panel for the curious.
        return data.changed === false ? "No changes to save." : "Changes saved.";
      }}
    />
  );
}

function EditBanner({ isCopy }: { isCopy: boolean }) {
  return (
    <div className="rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
      {isCopy ? (
        <>
          <span className="font-medium">Editing your private copy.</span> The original public
          character is unchanged — your changes are saved to your library only.
        </>
      ) : (
        <>
          <span className="font-medium">Changes apply to new chats.</span> Your existing chats
          stay on the version they started with — open one and tap{" "}
          <span className="font-medium">“Use latest”</span> to update it.
        </>
      )}
    </div>
  );
}

interface HistoryEntry {
  cardId: string;
  version: number;
  seq: number;
  at: number;
  name: string;
  label: string | null;
  isCurrent: boolean;
}

/**
 * History & versions: a low-prominence, collapsed-by-default list of this
 * character's distinct versions (the append-only log collapsed by snapshot, so a
 * revert just moves the "Current" badge — no duplicate rows). Each version can be
 * renamed inline, made current ("Use"), or opened in a fresh chat ("Chat →")
 * pinned to that version. Loaded lazily on first open (the Google-Docs model).
 */
function CharacterHistory({
  lineageId,
  reloadSignal = 0,
}: {
  lineageId: string;
  /** Bumped by the edit form on each successful save: open + reload the list so
   *  the just-created version shows up with its "Current" badge. */
  reloadSignal?: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  // Which row's Use/Chat button is mid-flight (drives the per-row spinner; the
  // boolean `.busy` flags disable every row's buttons at once).
  const [busyId, setBusyId] = useState<string | null>(null);
  // The version being renamed (its cardId) + the in-progress name.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const load = useAsyncAction(async () => {
    const data = await apiGet<{ entries: HistoryEntry[] }>(
      `/api/characters/${encodeURIComponent(lineageId)}/history`
    );
    setEntries(data.entries);
  });

  // "Use" = make this version current. Still append-only underneath; the list
  // re-renders with the badge moved (no new row, thanks to the distinct-version view).
  const makeCurrent = useAsyncAction(async (cardId: string) => {
    setBusyId(cardId);
    try {
      await apiSend("POST", `/api/characters/${encodeURIComponent(lineageId)}/history`, { cardId });
      await load.run();
      router.refresh();
    } finally {
      setBusyId(null);
    }
  });

  // "Chat →" = start a fresh chat pinned to this exact version.
  const chatFrom = useAsyncAction(async (cardId: string) => {
    setBusyId(cardId);
    try {
      const data = await apiSend<{ chat?: { id?: string } }>(
        "POST",
        `/api/chats/${encodeURIComponent(lineageId)}`,
        { action: "new", cardId }
      );
      const newId = data.chat?.id;
      if (newId) {
        router.push(`/chat/${encodeURIComponent(lineageId)}/${encodeURIComponent(newId)}`);
      } else {
        router.refresh();
      }
    } finally {
      setBusyId(null);
    }
  });

  const rename = useAsyncAction(async (cardId: string, label: string) => {
    await apiSend("PATCH", `/api/characters/${encodeURIComponent(lineageId)}/history`, { cardId, label });
    setEditingId(null);
    await load.run();
  });

  // On each successful save upstream, open the panel and reload so the new
  // version appears. (load.run is recreated per render; we key only on the
  // signal on purpose.)
  useEffect(() => {
    if (reloadSignal === 0) return; // nothing saved yet on this mount
    // A new version exists. Keep versions secondary: DON'T pop the panel open.
    // Invalidate the cached list so the next open is fresh, and refresh in place
    // only if the user happens to be viewing it right now.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEntries(null);
    if (open) void load.run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSignal]);

  const error = load.error ?? makeCurrent.error ?? chatFrom.error ?? rename.error;
  const rowBusy = makeCurrent.busy || chatFrom.busy;

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && entries === null) void load.run();
  }

  function startEdit(e: HistoryEntry) {
    setEditingId(e.cardId);
    setDraft(e.label ?? "");
  }

  return (
    <section className="rounded-xl border bg-card/50 p-4">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between text-sm text-muted-foreground hover:text-foreground"
      >
        <span>{open ? "▾" : "▸"} History &amp; versions</span>
        <span className="text-xs">Name, restore, or chat with any version</span>
      </button>

      {open ? (
        <div className="mt-3 space-y-2">
          {load.busy && entries === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : entries && entries.length > 0 ? (
            <ul className="divide-y rounded-md border">
              {entries.map((e) => (
                <li key={e.seq} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">v{e.version}</span>
                      {editingId === e.cardId ? (
                        <span className="flex items-center gap-1">
                          <Input
                            value={draft}
                            onChange={(ev) => setDraft(ev.target.value)}
                            onKeyDown={(ev) => {
                              if (ev.key === "Enter") {
                                ev.preventDefault();
                                void rename.run(e.cardId, draft);
                              } else if (ev.key === "Escape") {
                                setEditingId(null);
                              }
                            }}
                            maxLength={80}
                            autoFocus
                            placeholder="Name this version"
                            className="h-7 w-48"
                            aria-label={`Name for version ${e.version}`}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={rename.busy}
                            onClick={() => void rename.run(e.cardId, draft)}
                          >
                            Save
                          </Button>
                          <Button type="button" size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => startEdit(e)}
                          className="group flex items-center gap-1 text-left"
                          title="Rename this version"
                        >
                          <span className={e.label ? "text-foreground" : "italic text-muted-foreground"}>
                            {e.label ?? "Unnamed"}
                          </span>
                          <Pencil className="h-3 w-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                        </button>
                      )}
                      {e.isCurrent ? (
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">
                          Current
                        </span>
                      ) : null}
                    </div>
                    <time dateTime={new Date(e.at).toISOString()} className="text-xs text-muted-foreground">
                      {new Date(e.at).toLocaleString()}
                    </time>
                  </div>
                  {e.isCurrent ? null : (
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={rowBusy}
                        onClick={() => void makeCurrent.run(e.cardId)}
                        title="Make this the current version"
                      >
                        {makeCurrent.busy && busyId === e.cardId ? "…" : "Use"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={rowBusy}
                        onClick={() => void chatFrom.run(e.cardId)}
                        title="Start a new chat with this version"
                      >
                        {chatFrom.busy && busyId === e.cardId ? "…" : "Chat →"}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No versions yet.</p>
          )}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

