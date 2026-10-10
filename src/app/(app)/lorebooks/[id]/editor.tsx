"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus } from "lucide-react";
import { apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { TokenBadge, useTokenCounts } from "@/components/token-count";
import { LorebookBindingPaths } from "@/components/lorebook-binding-paths";
import { lorebookApi, lorebookEntriesApi, lorebookEntryApi } from "@/lib/api-urls";
import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  type EntryPosition,
  type SelectiveLogic,
  type Lorebook,
  type LorebookEntry,
} from "@/lib/lorebooks/lorebook-types";

interface CharRef {
  id: string;
  name: string;
}

interface Props {
  book: Lorebook;
  characters: CharRef[];
}

export function LorebookEditor({ book, characters }: Props) {
  const router = useRouter();
  const [name, setName] = useState(book.name);
  const [description, setDescription] = useState(book.description);
  const [globallyEnabled, setGloballyEnabled] = useState(book.globallyEnabled);
  const [characterRefs, setCharacterRefs] = useState<string[]>(book.characterRefs);
  const [bookSaved, setBookSaved] = useState(false);

  const saveBook = useAsyncAction(async () => {
    await apiSend("PUT", lorebookApi(book.id), {
      name,
      description,
      globallyEnabled,
      characterRefs,
    });
    setBookSaved(true);
    router.refresh();
  });

  function toggleCharacter(id: string) {
    setBookSaved(false);
    setCharacterRefs((cur) =>
      cur.includes(id) ? cur.filter((c) => c !== id) : [...cur, id]
    );
  }

  return (
    <div className="space-y-8">
      <LorebookBindingPaths />
      <Card>
        <CardHeader>
          <CardTitle>{name}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Labelled label="Name">
              <Input
                value={name}
                onChange={(e) => {
                  setBookSaved(false);
                  setName(e.target.value);
                }}
              />
            </Labelled>
            <label className="flex items-center gap-2 pointer-coarse:min-h-11 text-sm sm:mt-7">
              <input
                type="checkbox"
                checked={globallyEnabled}
                onChange={(e) => {
                  setBookSaved(false);
                  setGloballyEnabled(e.target.checked);
                }}
                className="h-4 w-4 rounded border-input bg-background accent-primary"
              />
              <span>Inject on every chat (global)</span>
            </label>
          </div>
          <Labelled label="Description">
            <Textarea
              value={description}
              onChange={(e) => {
                setBookSaved(false);
                setDescription(e.target.value);
              }}
              rows={3}
            />
          </Labelled>
          {characters.length > 0 ? (
            <div>
              <Label>Attach to characters</Label>
              <ul className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
                {characters.map((c) => (
                  <li key={c.id}>
                    <label className="flex items-center gap-2 pointer-coarse:min-h-11 text-sm">
                      <input
                        type="checkbox"
                        checked={characterRefs.includes(c.id)}
                        onChange={() => toggleCharacter(c.id)}
                        className="h-4 w-4 rounded border-input bg-background accent-primary"
                      />
                      <span>{c.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {saveBook.error ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {saveBook.error}
            </div>
          ) : null}
          <div className="flex justify-end gap-3">
            {bookSaved ? (
              <span className="self-center text-sm text-muted-foreground">Saved.</span>
            ) : null}
            <Button onClick={() => saveBook.run()} disabled={saveBook.busy}>
              {saveBook.busy ? "Saving…" : "Save lorebook"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <EntriesSection book={book} />
    </div>
  );
}

function EntriesSection({ book }: { book: Lorebook }) {
  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Entries</h2>
          <p className="text-sm text-muted-foreground">
            Each entry is a thing the story remembers. It’s fed to the model when its
            keywords come up in chat — or every message, if you mark it “Always include”.
          </p>
        </div>
        <AddEntryButton bookId={book.id} />
      </header>
      {book.entries.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-8 text-center text-sm text-muted-foreground">
          No entries yet.
        </div>
      ) : (
        <ul className="space-y-3">
          {book.entries.map((entry) => (
            <EntryRow key={entry.id} bookId={book.id} entry={entry} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AddEntryButton({ bookId }: { bookId: string }) {
  const router = useRouter();
  const add = useAsyncAction(async () => {
    await apiSend("POST", lorebookEntriesApi(bookId), { title: "New entry" });
    router.refresh();
  });

  // A failed add is a line under the button, which stays the retry (rule 13).
  return (
    <div className="flex flex-col items-end gap-1">
      <Button onClick={() => add.run()} disabled={add.busy} className="gap-2">
        {add.busy ? "Adding…" : (
          <>
            <Plus className="size-4" aria-hidden />
            Add entry
          </>
        )}
      </Button>
      {add.error ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t add an entry: {add.error}
        </p>
      ) : null}
    </div>
  );
}

function EntryRow({ bookId, entry }: { bookId: string; entry: LorebookEntry }) {
  const router = useRouter();
  const [draft, setDraft] = useState({
    title: entry.title,
    keys: entry.keys.join(", "),
    secondaryKeys: entry.secondaryKeys.join(", "),
    selectiveLogic: entry.selectiveLogic ?? SELECTIVE_LOGIC.AND_ANY,
    useProbability: entry.useProbability ?? false,
    probability: entry.probability ?? 100,
    content: entry.content,
    constant: entry.constant,
    priority: entry.priority,
    position: entry.position,
    depth: entry.depth,
    scanDepth: entry.scanDepth,
    enabled: entry.enabled,
    caseInsensitive: entry.caseInsensitive,
    matchWholeWord: entry.matchWholeWord,
  });
  const [saved, setSaved] = useState(false);
  // Count only while the entry is expanded — a big book would otherwise fire
  // one request per entry on page load for counts nobody is looking at.
  const [open, setOpen] = useState(false);
  const { counts, exact } = useTokenCounts(
    open && draft.content.trim() ? [draft.content] : []
  );

  function update<K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) {
    setSaved(false);
    setDraft((d) => ({ ...d, [key]: value }));
  }

  const saveAction = useAsyncAction(async () => {
    const payload = {
      ...draft,
      keys: draft.keys.split(",").map((k) => k.trim()).filter(Boolean),
      secondaryKeys: draft.secondaryKeys
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean),
      priority: Number(draft.priority),
      depth: Number(draft.depth),
      scanDepth: Number(draft.scanDepth),
      position: Number(draft.position) as EntryPosition,
      selectiveLogic: Number(draft.selectiveLogic) as SelectiveLogic,
      useProbability: draft.useProbability,
      probability: Number(draft.probability),
    };
    await apiSend("PUT", lorebookEntryApi(bookId, entry.id), payload);
    setSaved(true);
    router.refresh();
  });

  // A failed delete keeps the dialog open with the reason in it, so the confirm
  // button is the retry (rule 13).
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const removeAction = useAsyncAction(async () => {
    await apiSend("DELETE", lorebookEntryApi(bookId, entry.id));
    setConfirmingRemove(false);
    router.refresh();
  });

  const busy = saveAction.busy || removeAction.busy;

  return (
    <li className="rounded-xl border bg-card p-4">
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2">
          <span className="font-medium">
            {draft.title || "(untitled)"}
            {!draft.enabled ? (
              <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                disabled
              </span>
            ) : null}
            {draft.constant ? (
              <span className="ml-2 rounded bg-success/15 px-1.5 py-0.5 text-xs text-success">
                constant
              </span>
            ) : null}
          </span>
          <span className="text-xs text-muted-foreground">
            keys: {draft.keys || "—"}
          </span>
        </summary>
        <div className="mt-4 space-y-3">
          {/* Basics — what a lore entry actually is: a name, what to remember,
              and the words that bring it up. Everything else is Advanced. */}
          <Labelled label="Name" hint="Just a label for you — not sent to the model.">
            <Input value={draft.title} onChange={(e) => update("title", e.target.value)} />
          </Labelled>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="flex items-baseline justify-between gap-2">
              <Label>What to remember</Label>
              <TokenBadge tokens={counts?.[0]} exact={exact} />
            </span>
            <Textarea
              value={draft.content}
              onChange={(e) => update("content", e.target.value)}
              rows={4}
              placeholder="e.g. Marra is the gruff innkeeper of the Salt Dog. She owes the player a favor."
            />
            <span className="text-xs text-muted-foreground">
              This text is what gets injected into the prompt when this entry fires.
            </span>
          </label>
          <Labelled
            label="Bring it up when these words appear"
            hint="Comma-separated keywords — e.g. Marra, innkeeper, Salt Dog. The entry fires when one shows up in recent chat. Leave empty and turn on “Always include” to keep it in every message."
          >
            <Input
              value={draft.keys}
              onChange={(e) => update("keys", e.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          </Labelled>
          <div className="flex flex-wrap gap-4 text-sm">
            <CheckLine
              label="📌 Always include (ignore keywords)"
              checked={draft.constant}
              onChange={(v) => update("constant", v)}
            />
            <CheckLine
              label="Enabled"
              checked={draft.enabled}
              onChange={(v) => update("enabled", v)}
            />
          </div>

          {/* Advanced — the full ST keyword engine, tucked away. Authored and
              imported books keep every knob; first-timers never see them. */}
          <details className="rounded-lg border bg-muted/20 px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium text-muted-foreground">
              Advanced — matching, position & priority
            </summary>
            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Labelled
                  label="Priority"
                  hint="Higher wins when the token budget is tight. Default 100."
                >
                  <Input
                    type="number"
                    value={draft.priority}
                    onChange={(e) => update("priority", Number(e.target.value))}
                  />
                </Labelled>
                <Labelled
                  label="Scan depth (messages back)"
                  hint="How many recent messages to search for the keywords."
                >
                  <Input
                    type="number"
                    inputMode="numeric"
                    value={draft.scanDepth}
                    onChange={(e) => update("scanDepth", Number(e.target.value))}
                  />
                </Labelled>
                <Labelled
                  label="Secondary keys (optional)"
                  hint="Extra keywords combined with the rule below — for context-gating."
                >
                  <Input
                    value={draft.secondaryKeys}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(e) => update("secondaryKeys", e.target.value)}
                  />
                </Labelled>
                <Labelled
                  label="Secondary logic"
                  hint="How the secondary keys gate this entry."
                >
                  <Select
                    value={String(draft.selectiveLogic)}
                    onChange={(e) =>
                      update("selectiveLogic", Number(e.target.value) as SelectiveLogic)
                    }
                  >
                    <option value={SELECTIVE_LOGIC.AND_ANY}>Fire if ANY secondary matches</option>
                    <option value={SELECTIVE_LOGIC.AND_ALL}>Fire if ALL secondary match</option>
                    <option value={SELECTIVE_LOGIC.NOT_ANY}>Fire if NONE match</option>
                    <option value={SELECTIVE_LOGIC.NOT_ALL}>Fire if NOT ALL match</option>
                  </Select>
                </Labelled>
                <Labelled
                  label="Position"
                  hint="Where in the prompt the content is placed."
                >
                  <Select
                    value={String(draft.position)}
                    onChange={(e) => update("position", Number(e.target.value) as EntryPosition)}
                  >
                    <option value={ENTRY_POSITION.BEFORE_CHAR}>Before character info</option>
                    <option value={ENTRY_POSITION.AFTER_CHAR}>After character info</option>
                    <option value={ENTRY_POSITION.AT_DEPTH_SYSTEM}>At depth · system</option>
                    <option value={ENTRY_POSITION.AT_DEPTH_USER}>At depth · user</option>
                    <option value={ENTRY_POSITION.AT_DEPTH_ASSISTANT}>At depth · assistant</option>
                  </Select>
                </Labelled>
                <Labelled
                  label="Depth (for At-Depth positions)"
                  hint="How many messages from the end to inject, when using an At-depth position."
                >
                  <Input
                    type="number"
                    inputMode="numeric"
                    value={draft.depth}
                    onChange={(e) => update("depth", Number(e.target.value))}
                  />
                </Labelled>
              </div>
              <div className="flex flex-wrap gap-4 text-sm">
                <CheckLine
                  label="Case insensitive"
                  checked={draft.caseInsensitive}
                  onChange={(v) => update("caseInsensitive", v)}
                />
                <CheckLine
                  label="Whole word"
                  checked={draft.matchWholeWord}
                  onChange={(v) => update("matchWholeWord", v)}
                />
                <CheckLine
                  label="Use probability"
                  checked={draft.useProbability}
                  onChange={(v) => update("useProbability", v)}
                />
                {draft.useProbability ? (
                  <label className="flex items-center gap-2 pointer-coarse:min-h-11">
                    <span>Chance %</span>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={100}
                      value={draft.probability}
                      onChange={(e) => update("probability", Number(e.target.value))}
                      className="w-20"
                    />
                  </label>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                Tip: a key wrapped like <code>/lord \w+/i</code> is treated as a regex.
              </p>
            </div>
          </details>
          {saveAction.error ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">
              {saveAction.error}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {saved ? (
              <span className="text-xs text-muted-foreground">Saved.</span>
            ) : null}
            <Button onClick={() => saveAction.run()} disabled={busy}>
              {saveAction.busy ? "Saving…" : "Save entry"}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                removeAction.reset();
                setConfirmingRemove(true);
              }}
              disabled={busy}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              Delete
            </Button>
          </div>
          <ConfirmDialog
            open={confirmingRemove}
            title="Delete this entry?"
            description={
              <>
                The story stops remembering it. This can’t be undone.
                {removeAction.error ? (
                  <span role="alert" className="mt-2 block text-destructive">
                    {removeAction.error}
                  </span>
                ) : null}
              </>
            }
            confirmLabel="Delete entry"
            destructive
            busy={removeAction.busy}
            onConfirm={() => void removeAction.run()}
            onCancel={() => setConfirmingRemove(false)}
          />
        </div>
      </details>
    </li>
  );
}

function Labelled({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <Label>{label}</Label>
      {children}
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

function CheckLine({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 pointer-coarse:min-h-11">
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
