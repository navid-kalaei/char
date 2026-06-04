"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { TokenBadge, useTokenCounts } from "@/components/token-count";
import {
  ENTRY_POSITION,
  SELECTIVE_LOGIC,
  type EntryPosition,
  type SelectiveLogic,
  type Lorebook,
  type LorebookEntry,
} from "@/lib/lorebook-types";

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
  const [characterIds, setCharacterIds] = useState<string[]>(book.characterIds);
  const [bookBusy, setBookBusy] = useState(false);
  const [bookError, setBookError] = useState<string | null>(null);
  const [bookSaved, setBookSaved] = useState(false);

  async function saveBook() {
    setBookBusy(true);
    setBookError(null);
    try {
      const res = await fetch(`/api/lorebooks/${book.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description, globallyEnabled, characterIds }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Save failed (${res.status})`);
      }
      setBookSaved(true);
      router.refresh();
    } catch (err) {
      setBookError(err instanceof Error ? err.message : "Network error");
    } finally {
      setBookBusy(false);
    }
  }

  function toggleCharacter(id: string) {
    setBookSaved(false);
    setCharacterIds((cur) =>
      cur.includes(id) ? cur.filter((c) => c !== id) : [...cur, id]
    );
  }

  return (
    <div className="space-y-8">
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
            <label className="flex items-center gap-2 text-sm sm:mt-7">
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
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={characterIds.includes(c.id)}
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
          {bookError ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {bookError}
            </div>
          ) : null}
          <div className="flex justify-end gap-3">
            {bookSaved ? (
              <span className="self-center text-sm text-muted-foreground">Saved.</span>
            ) : null}
            <Button onClick={saveBook} disabled={bookBusy}>
              {bookBusy ? "Saving…" : "Save lorebook"}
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
            Each entry is injected into the prompt when its keywords appear in
            the recent chat, or always if marked constant.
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
  const [busy, setBusy] = useState(false);

  async function add() {
    setBusy(true);
    try {
      const res = await fetch(`/api/lorebooks/${bookId}/entries`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "New entry" }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Failed (${res.status})`);
      }
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button onClick={add} disabled={busy}>
      {busy ? "Adding…" : "+ Add entry"}
    </Button>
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
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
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

  async function save() {
    setBusy("save");
    setError(null);
    try {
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
      const res = await fetch(
        `/api/lorebooks/${bookId}/entries/${entry.id}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Save failed (${res.status})`);
      }
      setSaved(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!confirm("Delete this entry?")) return;
    setBusy("delete");
    try {
      const res = await fetch(
        `/api/lorebooks/${bookId}/entries/${entry.id}`,
        { method: "DELETE" }
      );
      if (!res.ok) throw new Error(`Delete failed (${res.status})`);
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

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
              <span className="ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5 text-xs text-emerald-300">
                constant
              </span>
            ) : null}
          </span>
          <span className="text-xs text-muted-foreground">
            keys: {draft.keys || "—"}
          </span>
        </summary>
        <div className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Labelled label="Title">
              <Input value={draft.title} onChange={(e) => update("title", e.target.value)} />
            </Labelled>
            <Labelled label="Priority (higher = first)">
              <Input
                type="number"
                value={draft.priority}
                onChange={(e) => update("priority", Number(e.target.value))}
              />
            </Labelled>
            <Labelled label="Keys (comma separated)">
              <Input value={draft.keys} onChange={(e) => update("keys", e.target.value)} />
            </Labelled>
            <Labelled label="Secondary keys (optional)">
              <Input
                value={draft.secondaryKeys}
                onChange={(e) => update("secondaryKeys", e.target.value)}
              />
            </Labelled>
            <Labelled label="Secondary logic">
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
            <Labelled label="Position">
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
            <Labelled label="Depth (for At-Depth)">
              <Input
                type="number"
                value={draft.depth}
                onChange={(e) => update("depth", Number(e.target.value))}
              />
            </Labelled>
            <Labelled label="Scan depth (msgs back)">
              <Input
                type="number"
                value={draft.scanDepth}
                onChange={(e) => update("scanDepth", Number(e.target.value))}
              />
            </Labelled>
          </div>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="flex items-baseline justify-between gap-2">
              <Label>Content (gets injected)</Label>
              <TokenBadge tokens={counts?.[0]} exact={exact} />
            </span>
            <Textarea
              value={draft.content}
              onChange={(e) => update("content", e.target.value)}
              rows={4}
            />
          </label>
          <div className="flex flex-wrap gap-4 text-sm">
            <CheckLine
              label="Enabled"
              checked={draft.enabled}
              onChange={(v) => update("enabled", v)}
            />
            <CheckLine
              label="Constant (always include)"
              checked={draft.constant}
              onChange={(v) => update("constant", v)}
            />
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
              <label className="flex items-center gap-2">
                <span>Chance %</span>
                <Input
                  type="number"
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
          {error ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">
              {error}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {saved ? (
              <span className="text-xs text-muted-foreground">Saved.</span>
            ) : null}
            <Button onClick={save} disabled={busy !== null}>
              {busy === "save" ? "Saving…" : "Save entry"}
            </Button>
            <Button
              variant="ghost"
              onClick={remove}
              disabled={busy !== null}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              {busy === "delete" ? "…" : "Delete"}
            </Button>
          </div>
        </div>
      </details>
    </li>
  );
}

function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <Label>{label}</Label>
      {children}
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
    <label className="flex items-center gap-2">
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
