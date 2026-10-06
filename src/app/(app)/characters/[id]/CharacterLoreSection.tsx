"use client";

import { useState } from "react";
import { lorebookEditorUrl } from "@/lib/app-urls";
import Link from "next/link";
import { BookOpen, Plus, X } from "lucide-react";
import { apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { LorebookBindingPaths } from "@/components/lorebook-binding-paths";
import type { CharacterLoreView } from "@/lib/lorebooks/lorebooks";
import { characterLorebooksApi } from "@/lib/api-urls";
import { CharacterLoreCreatedResponseSchema, CharacterLoreViewSchema } from "@/lib/validators";

// `/api/characters/[id]/lorebooks` returns the server type verbatim — alias it so
// the wire shape can't drift from the producer (type-only: erased at build).
type LoreView = CharacterLoreView;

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
  lineageRef,
  initial,
  importedWorld,
}: {
  /** The character's humane SHORT ref — the same one the page URL carries, and
   *  since §10 A2 the same one the API takes. The internal lineage uuid no
   *  longer crosses to the client. */
  lineageRef: string;
  initial: LoreView;
  /** The card's `world` metadata — offered as a one-click "create & attach". */
  importedWorld: string;
}) {
  const [view, setView] = useState<LoreView>(initial);
  const [picker, setPicker] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The single "add a book" affordance is collapsed by default — one entry
  // point instead of a dropdown + a name field + a button all competing.
  const [adding, setAdding] = useState(false);

  const base = characterLorebooksApi(lineageRef);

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

  function setLinks(refs: string[]) {
    return run(() => apiSend("PUT", base, { lorebookRefs: refs }, CharacterLoreViewSchema));
  }

  function attach(ref: string) {
    if (!ref) return;
    setPicker("");
    return setLinks([...view.attached.map((b) => b.ref), ref]);
  }

  function detach(ref: string) {
    return setLinks(view.attached.map((b) => b.ref).filter((x) => x !== ref));
  }

  function create(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    return run(async () => {
      // The route returns the new book's humane `ref` (§10 A2) — the old
      // `id` annotation was the pre-refactor shape.
      const res = await apiSend("POST", base, { name: trimmed }, CharacterLoreCreatedResponseSchema);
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
        <h2 className="text-lg font-semibold">Lore — what this character knows</h2>
        <p className="text-sm text-muted-foreground">
          Books attached here inject their entries when their keywords come up in chat. Open a book
          to write its entries. Changes save immediately.
        </p>
      </div>

      <LorebookBindingPaths />

      {/* Attached books — compact rows. Entries (the actual lore text + keywords)
          live in the book editor, so each row carries an "edit" link and an empty
          book prompts for its first entry (roadmap §7.0 point 4). */}
      {view.attached.length > 0 ? (
        <ul className="divide-y rounded-lg border">
          {view.attached.map((b) => (
            <li key={b.ref} className="group flex items-center gap-2.5 px-3 py-2 text-sm">
              <BookOpen className="h-4 w-4 shrink-0 text-muted-foreground" />
              <Link
                href={lorebookEditorUrl(b.ref)}
                className="truncate font-medium hover:underline"
              >
                {b.name}
              </Link>
              <span className="shrink-0 text-xs text-muted-foreground">
                {b.entryCount === 0
                  ? "empty"
                  : `${b.entryCount} ${b.entryCount === 1 ? "entry" : "entries"}`}
              </span>
              <Link
                href={lorebookEditorUrl(b.ref)}
                className="touch-zone ml-auto shrink-0 text-xs font-medium text-muted-foreground hover:text-primary hover:underline"
              >
                {b.entryCount === 0 ? "add an entry →" : "edit →"}
              </Link>
              <button
                type="button"
                onClick={() => detach(b.ref)}
                disabled={busy}
                aria-label={`Remove ${b.name}`}
                title={`Remove ${b.name}`}
                className="touch-zone shrink-0 rounded text-muted-foreground hover:text-destructive disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed bg-muted/20 px-4 py-6 text-center text-sm text-muted-foreground">
          No lore attached yet. Add a book below to get started.
        </p>
      )}

      {/* One combined add control — a full-width affordance that reads as part of
          the list, expanding in place to both "attach an existing book" and
          "create a new one". No standalone "Done": the panel closes via its ✕,
          and "Create" stays disabled until there's a name. */}
      {adding ? (
        <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">Add a book</span>
            <button
              type="button"
              onClick={() => setAdding(false)}
              disabled={busy}
              aria-label="Close"
              className="rounded text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {view.available.length > 0 ? (
            <Select
              value={picker}
              onChange={(e) => attach(e.target.value)}
              disabled={busy}
              className="w-full"
              aria-label="Attach an existing lore book"
            >
              <option value="">Attach an existing book…</option>
              {view.available.map((b) => (
                <option key={b.ref} value={b.ref}>
                  {b.name}
                </option>
              ))}
            </Select>
          ) : null}
          <div className="flex items-center gap-2">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  create(newName);
                }
              }}
              placeholder={view.available.length > 0 ? "…or new book name" : "New book name"}
              enterKeyHint="done"
              disabled={busy}
              className="min-w-0 flex-1"
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => create(newName)}
              disabled={busy || !newName.trim()}
            >
              Create
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="flex w-full items-center gap-1.5 rounded-lg border border-dashed bg-muted/10 px-3 py-2 text-sm text-muted-foreground transition-colors hover:border-border hover:text-foreground"
        >
          <Plus className="h-4 w-4" />
          <span>{view.available.length > 0 ? "Attach or create a book" : "Add a book"}</span>
        </button>
      )}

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
            Create & attach “{worldName}”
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
