"use client";

import { useState } from "react";
import Link from "next/link";
import { apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { LorebookBindingPaths } from "@/components/lorebook-binding-paths";

interface LoreView {
  attached: { id: string; name: string; entryCount: number }[];
  available: { id: string; name: string }[];
  globalCount: number;
}

/**
 * Bind lore to a character FROM the character — the relationship the user
 * actually has in mind ("I want this character to know this lore"), which the
 * app previously only let you express backwards from the lorebook side
 * (roadmap memory doc §7.0). Rendered as its own card on the edit page, OUTSIDE
 * the versioned character form: attaching lore is immediate and must not bump a
 * character version. All mutations go through `/api/characters/[id]/lorebooks`
 * (withUser + zod + per-user isolation) and return the fresh view.
 */
export function CharacterLoreSection({
  lineageId,
  initial,
  importedWorld,
}: {
  lineageId: string;
  initial: LoreView;
  /** The card's `world` metadata — offered as a one-click "create & attach". */
  importedWorld: string;
}) {
  const [view, setView] = useState<LoreView>(initial);
  const [picker, setPicker] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const base = `/api/characters/${encodeURIComponent(lineageId)}/lorebooks`;

  async function run(fn: () => Promise<LoreView>) {
    setBusy(true);
    setError(null);
    try {
      setView(await fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  function setLinks(ids: string[]) {
    return run(() => apiSend<LoreView>("PUT", base, { lorebookIds: ids }));
  }

  function attach(id: string) {
    if (!id) return;
    setPicker("");
    return setLinks([...view.attached.map((b) => b.id), id]);
  }

  function detach(id: string) {
    return setLinks(view.attached.map((b) => b.id).filter((x) => x !== id));
  }

  function create(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    return run(async () => {
      const res = await apiSend<LoreView & { created: { id: string; name: string } }>(
        "POST",
        base,
        { name: trimmed }
      );
      setNewName("");
      return res;
    });
  }

  // The card's imported `world` name, if it doesn't already match an attached book.
  const worldName = importedWorld.trim();
  const worldAlreadyAttached =
    !!worldName &&
    view.attached.some((b) => b.name.toLowerCase() === worldName.toLowerCase());
  const showImportHint = !!worldName && !worldAlreadyAttached;

  return (
    <section className="space-y-4 rounded-xl border bg-card p-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Lore — what this character remembers</h2>
        <p className="text-sm text-muted-foreground">
          Attach lore books here and their entries get injected when their keywords come up in chat.
          Changes apply immediately — no need to save the character.
        </p>
      </div>

      <LorebookBindingPaths />

      {/* Attached books */}
      {view.attached.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {view.attached.map((b) => (
            <li
              key={b.id}
              className="flex items-center gap-2 rounded-full border bg-background px-3 py-1.5 text-sm"
            >
              <Link href={`/lorebooks/${b.id}`} className="font-medium hover:underline">
                {b.name}
              </Link>
              <span className="text-xs text-muted-foreground">
                {b.entryCount} {b.entryCount === 1 ? "entry" : "entries"}
              </span>
              <button
                type="button"
                onClick={() => detach(b.id)}
                disabled={busy}
                aria-label={`Remove ${b.name}`}
                className="rounded-full text-muted-foreground hover:text-destructive disabled:opacity-50"
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed bg-muted/20 px-4 py-6 text-center text-sm text-muted-foreground">
          No lore attached yet. Attach an existing book or create one below.
        </p>
      )}

      {/* Attach existing */}
      {view.available.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={picker}
            onChange={(e) => attach(e.target.value)}
            disabled={busy}
            className="max-w-xs"
            aria-label="Attach an existing lore book"
          >
            <option value="">Attach an existing book…</option>
            {view.available.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
      ) : null}

      {/* Create & attach new */}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              create(newName);
            }
          }}
          placeholder="New lore book name…"
          disabled={busy}
          className="max-w-xs"
        />
        <Button
          type="button"
          variant="outline"
          onClick={() => create(newName)}
          disabled={busy || !newName.trim()}
        >
          Create &amp; attach
        </Button>
      </div>

      {/* Imported-world affordance — make the dead `world` field actionable */}
      {showImportHint ? (
        <div className="rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
          This card imported a world named{" "}
          <span className="font-medium">{worldName}</span>, but no lore is attached.{" "}
          <button
            type="button"
            onClick={() => create(worldName)}
            disabled={busy}
            className="font-medium text-primary hover:underline disabled:opacity-50"
          >
            Create &amp; attach “{worldName}”
          </button>
        </div>
      ) : null}

      {/* Global books note */}
      {view.globalCount > 0 ? (
        <p className="text-xs text-muted-foreground">
          {view.globalCount} global {view.globalCount === 1 ? "book" : "books"} also inject into
          every chat.{" "}
          <Link href="/lorebooks" className="underline">
            Manage
          </Link>
        </p>
      ) : null}

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}
    </section>
  );
}
