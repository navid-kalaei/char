"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { BookOpen, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface LorebookSummary {
  id: string;
  name: string;
  description: string;
  globallyEnabled: boolean;
  entryCount: number;
  enabledEntryCount: number;
  /** Active only because the current persona binds it (not character/global). */
  viaPersona?: boolean;
}

export interface CharacterDetailsData {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  alternateGreetings: string[];
  messageExample: string;
  creatorNotes: string;
  creator: string;
  characterVersion: string;
  tags: string[];
  /** Lorebook name written on the card itself (may not exist locally). */
  world: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  characterNote: { prompt: string; depth: number; role: string } | null;
  /** Lorebooks actually active for this character (linked or global). */
  lorebooks: LorebookSummary[];
  /** Default author's note from app settings, rendered ("" when unset). */
  authorsNote: string;
  /** The chat this panel is open for — target of the per-chat note PATCH. */
  chatId: string;
  /** This chat's own author's note, raw ("" = unset, settings default applies). */
  chatAuthorsNote: string;
}

/**
 * "View full profile" button + the dialog it opens. Shows everything the card
 * and app know about the character — full description, personality, scenario,
 * creator notes, prompt overrides, the world/lorebooks in play, and the
 * author's note — none of which fit in the chat rail's clamped preview.
 * Portal/Escape/backdrop behavior mirrors ConfirmDialog.
 */
export function CharacterDetails({ details }: { details: CharacterDetailsData }) {
  const [open, setOpen] = React.useState(false);
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const d = details;
  const meta = [
    d.creator ? `by ${d.creator}` : "",
    d.characterVersion ? `v${d.characterVersion}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-3 w-full"
        onClick={() => setOpen(true)}
      >
        <BookOpen className="mr-1.5 h-3.5 w-3.5" />
        View full profile
      </Button>

      {mounted && open
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`${d.name} — character details`}
              onClick={() => setOpen(false)}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs animate-in fade-in duration-150"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border bg-card shadow-2xl animate-in zoom-in-95 duration-150"
              >
                <header className="flex items-start justify-between gap-3 border-b px-6 py-4">
                  <div className="min-w-0">
                    <h2 className="truncate text-lg font-semibold">{d.name}</h2>
                    {meta ? (
                      <p className="text-xs text-muted-foreground">{meta}</p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close"
                    className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </header>

                <div className="flex flex-col gap-5 overflow-y-auto px-6 py-5">
                  {d.tags.length > 0 ? (
                    // Full profile = the "see everything" view; show ALL tags.
                    // (Compact cards cap to 12 + "+N more"; this panel does not.)
                    <div className="flex flex-wrap gap-1.5">
                      {d.tags.map((t) => (
                        <span
                          key={t}
                          className="rounded-full border bg-accent/40 px-2 py-0.5 text-[11px] text-muted-foreground"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  <Section title="Description" body={d.description} />
                  <Section title="Personality" body={d.personality} />
                  <Section title="Scenario" body={d.scenario} />
                  <Section title="First message" body={d.firstMessage} />
                  {d.alternateGreetings.length > 0 ? (
                    <section>
                      <SectionTitle>
                        Alternate greetings ({d.alternateGreetings.length})
                      </SectionTitle>
                      <ol className="mt-1.5 flex flex-col gap-2">
                        {d.alternateGreetings.map((g, i) => (
                          <li
                            key={i}
                            className="whitespace-pre-wrap rounded-lg border bg-accent/20 p-3 text-sm leading-relaxed"
                          >
                            {g}
                          </li>
                        ))}
                      </ol>
                    </section>
                  ) : null}
                  <Section title="Example dialogue" body={d.messageExample} />
                  <Section title="Creator's notes" body={d.creatorNotes} />
                  <Section title="Main prompt override" body={d.systemPrompt} />
                  <Section
                    title="Post-history instructions"
                    body={d.postHistoryInstructions}
                  />
                  {d.characterNote ? (
                    <section>
                      <SectionTitle>
                        Character&apos;s note
                        <span className="ml-2 font-normal normal-case tracking-normal">
                          depth {d.characterNote.depth} · {d.characterNote.role}
                        </span>
                      </SectionTitle>
                      <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">
                        {d.characterNote.prompt}
                      </p>
                    </section>
                  ) : null}

                  <section>
                    <SectionTitle>World / lorebooks</SectionTitle>
                    {d.lorebooks.length === 0 && !d.world ? (
                      <p className="mt-1.5 text-sm text-muted-foreground">
                        No lorebooks active for this character.
                      </p>
                    ) : (
                      <div className="mt-1.5 flex flex-col gap-2">
                        {d.lorebooks.map((b) => (
                          <Link
                            key={b.id}
                            href={`/lorebooks/${encodeURIComponent(b.id)}`}
                            className="rounded-lg border bg-accent/20 p-3 transition-colors hover:bg-accent/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-medium">
                                {b.name}
                              </span>
                              <span className="shrink-0 text-[11px] text-muted-foreground">
                                {b.enabledEntryCount}/{b.entryCount}{" "}
                                {b.entryCount === 1 ? "entry" : "entries"}
                                {b.globallyEnabled ? " · global" : ""}
                                {b.viaPersona ? " · persona" : ""}
                              </span>
                            </div>
                            {b.description ? (
                              <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                                {b.description}
                              </p>
                            ) : null}
                          </Link>
                        ))}
                        {/* Card names a world we don't have a local book for. */}
                        {d.world &&
                        !d.lorebooks.some(
                          (b) => b.name.toLowerCase() === d.world.toLowerCase()
                        ) ? (
                          <p className="text-xs text-muted-foreground">
                            The card links a world named “{d.world}”, but no
                            matching lorebook exists here.{" "}
                            <Link
                              href="/lorebooks"
                              className="underline hover:text-foreground"
                            >
                              Manage lorebooks
                            </Link>
                          </p>
                        ) : null}
                      </div>
                    )}
                  </section>

                  <AuthorsNoteEditor
                    chatId={d.chatId}
                    initial={d.chatAuthorsNote}
                    defaultNote={d.authorsNote}
                  />
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

/**
 * Per-chat author's note editor (ST parity: the note travels with the chat).
 * An empty note falls back to the user's default from /settings — shown here
 * so it's obvious what will actually be injected.
 */
function AuthorsNoteEditor({
  chatId,
  initial,
  defaultNote,
}: {
  chatId: string;
  initial: string;
  defaultNote: string;
}) {
  const [note, setNote] = React.useState(initial);
  const [savedNote, setSavedNote] = React.useState(initial);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const dirty = note.trim() !== savedNote.trim();

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/chat-sessions/${encodeURIComponent(chatId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authorsNote: note }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Save failed (${res.status})`);
      }
      setSavedNote(note.trim());
      setNote(note.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <SectionTitle>Author&apos;s note · this chat</SectionTitle>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={3}
        placeholder={
          defaultNote
            ? "Empty — using your default note from Settings (shown below)"
            : "Extra steering for this chat, e.g. “Keep the scene in the tavern.”"
        }
        className="mt-1.5 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      />
      {!note.trim() && defaultNote ? (
        <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">
          Default: {defaultNote}
        </p>
      ) : null}
      {error ? <p className="mt-1 text-xs text-destructive">{error}</p> : null}
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          This chat only · default in{" "}
          <Link href="/settings" className="underline hover:text-foreground">
            settings
          </Link>
        </p>
        {dirty ? (
          <Button type="button" size="sm" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save note"}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
      {children}
    </h3>
  );
}

/** Titled block of pre-wrapped prose; renders nothing when the body is empty. */
function Section({ title, body }: { title: string; body: string }) {
  if (!body.trim()) return null;
  return (
    <section>
      <SectionTitle>{title}</SectionTitle>
      <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">{body}</p>
    </section>
  );
}
