"use client";

// The design's create-time lorebook: entries authored (or AI-proposed) BEFORE the
// character exists.
//
// Conflict with how lorebooks actually work here, resolved deliberately: a lorebook
// binds relationally to a saved character (the `lorebook_character` junction), and
// `POST /api/characters` accepts no lorebook — that contract is frozen. So these
// entries are held in local state and persisted by the orchestrator AFTER create,
// through the existing `POST /api/lorebooks` (which binds via `characterIds`) and
// `POST /api/lorebooks/[id]/entries`. A failure there is surfaced, never swallowed.
//
// The PROPOSE action is mocked; the entries themselves are real and persist.

import { useState } from "react";
import { Trash2, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { IconButton } from "@/components/ui/icon-button";
import { mockProposeLore, type LoreDraft } from "@/lib/characters/creator-mock";

export function CreatorLorebook({
  entries,
  characterName,
  onChange,
}: {
  entries: LoreDraft[];
  characterName: string;
  onChange: (entries: LoreDraft[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  function patch(id: string, next: Partial<LoreDraft>) {
    onChange(entries.map((e) => (e.id === id ? { ...e, ...next } : e)));
  }

  async function propose() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const added = await mockProposeLore(
        { name: characterName },
        entries.map((e) => e.title),
      );
      if (!added.length) {
        setError("No new entries to suggest — edit or add one yourself.");
        return;
      }
      onChange([...entries, ...added]);
      setOpenId(added[0]?.id ?? null);
    } catch {
      setError("Couldn't propose entries. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function addBlank() {
    const entry: LoreDraft = {
      id: `new-${Date.now()}`,
      title: "New entry",
      keys: [],
      content: "",
    };
    onChange([...entries, entry]);
    setOpenId(entry.id);
  }

  return (
    <section className="border-t pt-5">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">
          Lorebook{" "}
          <span className="text-xs font-normal text-muted-foreground">
            · {entries.length ? `${entries.length} entries` : "no entries yet"}
          </span>
        </h2>
        <div className="ml-auto flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void propose()}
            className="gap-1.5 border-primary/30 bg-primary/5 text-primary hover:bg-primary/15 hover:text-primary"
          >
            <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
            {busy ? "Proposing…" : entries.length ? "Propose more" : "Generate entries"}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={addBlank}>
            + Add entry
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="mb-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {!entries.length ? (
        <p className="rounded-xl border border-dashed px-4 py-4 text-center text-sm italic text-muted-foreground">
          World facts, places, people — entries are injected into chat when their
          keywords come up.
        </p>
      ) : (
        <ul className="space-y-2">
          {entries.map((entry) => {
            const open = openId === entry.id;
            return (
              <li key={entry.id} className="rounded-xl border bg-background/40">
                <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                  <button
                    type="button"
                    onClick={() => setOpenId(open ? null : entry.id)}
                    aria-expanded={open}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span
                      className={`text-muted-foreground transition ${open ? "rotate-90" : ""}`}
                      aria-hidden="true"
                    >
                      ▸
                    </span>
                    <span className="truncate text-sm font-medium">{entry.title}</span>
                  </button>
                  <span className="flex flex-wrap gap-1">
                    {entry.keys.slice(0, 3).map((k) => (
                      <span
                        key={k}
                        className="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground"
                      >
                        {k}
                      </span>
                    ))}
                  </span>
                  <IconButton
                    variant="muted"
                    aria-label={`Delete entry ${entry.title}`}
                    onClick={() => onChange(entries.filter((e) => e.id !== entry.id))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                </div>
                {open ? (
                  <div className="space-y-2 border-t px-3 py-3">
                    <Input
                      value={entry.title}
                      onChange={(e) => patch(entry.id, { title: e.target.value })}
                      placeholder="Entry title"
                      aria-label="Entry title"
                    />
                    <KeywordsInput
                      keys={entry.keys}
                      onChange={(keys) => patch(entry.id, { keys })}
                    />
                    <Textarea
                      value={entry.content}
                      onChange={(e) => patch(entry.id, { content: e.target.value })}
                      placeholder="Entry content…"
                      rows={3}
                      aria-label="Entry content"
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * The comma-separated keywords box keeps its own text: rebuilding it from the
 * parsed list on every keystroke (`keys.join(", ")`) ate a typed comma, so a
 * second keyword could never be typed.
 */
export function KeywordsInput({
  keys,
  onChange,
}: {
  keys: string[];
  onChange: (keys: string[]) => void;
}) {
  const [text, setText] = useState(() => keys.join(", "));
  return (
    <Input
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(
          e.target.value
            .split(",")
            .map((k) => k.trim())
            .filter(Boolean),
        );
      }}
      placeholder="Trigger keywords, comma-separated"
      aria-label="Trigger keywords"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
    />
  );
}
