"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Lock, Pencil } from "lucide-react";
import { apiGet, apiSend } from "@/lib/api-client";
import { startChat } from "@/app/chats/[id]/start-chat";
import { usePrivateStart } from "@/app/chats/[id]/private-start";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CharacterHistoryEntry } from "@/lib/characters/characters";
import { characterHistoryApi } from "@/lib/api-urls";
import { cn, TOUCH_ZONE } from "@/lib/utils";

// `/api/characters/[id]/history` returns the server type verbatim — alias it so
// the wire shape can't drift from the producer (type-only: erased at build).
type HistoryEntry = CharacterHistoryEntry;

/**
 * History & versions: a low-prominence, collapsed-by-default list of this
 * character's distinct versions (the append-only log collapsed by snapshot, so a
 * revert just moves the "Current" badge — no duplicate rows). Each version can be
 * renamed inline, made current ("Use"), or opened in a fresh chat ("Chat →")
 * pinned to that version. Loaded lazily on first open (the Google-Docs model).
 */
export function CharacterHistory({
  lineageRef,
  reloadSignal = 0,
  openSignal = 0,
  privateChatsEnabled = false,
}: {
  /** Server-read launch switch (`privateChatsEnabled()`): when false there is no
   *  private option at all. Never read from env in this client component. */
  privateChatsEnabled?: boolean;
  /** The character's humane SHORT ref — the ONE id this component needs. It used
   *  to take the internal lineage uuid alongside it "because the APIs keep
   *  lineageId"; since §10 A2 the API takes the same ref the URL does, so the
   *  uuid has no reason to reach the client at all. */
  lineageRef: string;
  /** Bumped by the edit form on each successful save: reload the list (kept closed)
   *  so the just-created version shows up with its "Current" badge on next open. */
  reloadSignal?: number;
  /** Bumped by the 409 conflict strip: open + reload so the user can review the
   *  newest version without their in-form edits being touched. */
  openSignal?: number;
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
  // The row whose action (rename / Use / Chat →) ran last: its failure shows in
  // THAT row, next to the control that stays the retry (rule 13).
  const [actionRow, setActionRow] = useState<string | null>(null);

  const load = useAsyncAction(async () => {
    const data = await apiGet<{ entries: HistoryEntry[] }>(
      characterHistoryApi(lineageRef)
    );
    setEntries(data.entries);
  });

  // "Use" = make this version current. Still append-only underneath; the list
  // re-renders with the badge moved (no new row, thanks to the distinct-version view).
  const makeCurrent = useAsyncAction(async (cardId: string) => {
    setBusyId(cardId);
    try {
      await apiSend("POST", characterHistoryApi(lineageRef), { cardId });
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
      router.push(await startChat(lineageRef, { cardId }));
    } finally {
      setBusyId(null);
    }
  });
  // "Private" = the same, as a private chat: setup / unlock / a chat key first
  // (`usePrivateStart`). Its failure — possibly after the unlock dialog — lands
  // in this row via `rowError`.
  const privateStart = usePrivateStart();
  const [privateError, setPrivateError] = useState<string | null>(null);
  const privateFrom = useAsyncAction(async (cardId: string) => {
    setBusyId(cardId);
    try {
      await privateStart.start({ characterRef: lineageRef, cardId }, setPrivateError);
    } finally {
      setBusyId(null);
    }
  });

  const rename = useAsyncAction(async (cardId: string, label: string) => {
    await apiSend("PATCH", characterHistoryApi(lineageRef), { cardId, label });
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

  // The 409 conflict strip asks to surface the newest version: open + reload.
  useEffect(() => {
    if (openSignal === 0) return; // not requested on this mount
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpen(true);
    void load.run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSignal]);

  const rowError = makeCurrent.error ?? chatFrom.error ?? privateFrom.error ?? privateError ?? rename.error;

  /** Start a row action: earlier failures (any row, any action) are cleared so
   *  the error shown is always this run's. */
  function runRow(cardId: string, action: () => Promise<void>) {
    setActionRow(cardId);
    makeCurrent.reset();
    chatFrom.reset();
    privateFrom.reset();
    setPrivateError(null);
    rename.reset();
    void action();
  }
  const rowBusy = makeCurrent.busy || chatFrom.busy || privateFrom.busy;

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && entries === null) void load.run();
  }

  function startEdit(e: HistoryEntry) {
    setEditingId(e.cardId);
    setDraft(e.label ?? "");
    rename.reset();
  }

  function cancelEdit() {
    setEditingId(null);
    rename.reset();
  }

  return (
    <section className="rounded-xl border bg-background/40">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left"
      >
        <span
          className={`text-muted-foreground transition ${open ? "rotate-90" : ""}`}
          aria-hidden="true"
        >
          ▸
        </span>
        <span className="text-sm font-semibold">History & versions</span>
        <span className="text-xs text-muted-foreground">
          name, restore, or chat with any version
        </span>
      </button>

      {open ? (
        <div className="space-y-3 border-t px-4 py-4">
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
                        // Below sm the editor takes the row's width (Use / Chat →
                        // step aside while it is open) instead of wrapping into them.
                        <span className="flex w-full items-center gap-1 sm:w-auto">
                          <Input
                            value={draft}
                            enterKeyHint="done"
                            onChange={(ev) => setDraft(ev.target.value)}
                            onKeyDown={(ev) => {
                              if (ev.key === "Enter") {
                                ev.preventDefault();
                                runRow(e.cardId, () => rename.run(e.cardId, draft));
                              } else if (ev.key === "Escape") {
                                cancelEdit();
                              }
                            }}
                            maxLength={80}
                            autoFocus
                            placeholder="Name this version"
                            className="h-7 min-w-0 flex-1 sm:w-48 sm:flex-none"
                            aria-label={`Name for version ${e.version}`}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={rename.busy}
                            onClick={() => runRow(e.cardId, () => rename.run(e.cardId, draft))}
                          >
                            Save
                          </Button>
                          <Button type="button" size="sm" variant="ghost" onClick={cancelEdit}>
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => startEdit(e)}
                          className={cn("group flex items-center gap-1 text-left", TOUCH_ZONE)}
                          title="Rename this version"
                        >
                          <span className={e.label ? "text-foreground" : "italic text-muted-foreground"}>
                            {e.label ?? "Unnamed"}
                          </span>
                          {/* Hover-only on a mouse; a phone has no hover, so the
                              pencil stays up to say the name is tappable. */}
                          <Pencil className="h-3 w-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:opacity-100" />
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
                    {actionRow === e.cardId && rowError ? (
                      <p role="alert" className="mt-1 text-xs text-destructive">
                        {rowError}
                      </p>
                    ) : null}
                  </div>
                  {e.isCurrent ? null : (
                    <div
                      className={cn(
                        "flex shrink-0 items-center gap-2",
                        editingId === e.cardId && "max-sm:hidden",
                      )}
                    >
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={rowBusy}
                        onClick={() => runRow(e.cardId, () => makeCurrent.run(e.cardId))}
                        title="Make this the current version"
                      >
                        {makeCurrent.busy && busyId === e.cardId ? "…" : "Use"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={rowBusy}
                        onClick={() => runRow(e.cardId, () => chatFrom.run(e.cardId))}
                        title="Start a new chat with this version"
                      >
                        {chatFrom.busy && busyId === e.cardId ? "…" : "Chat →"}
                      </Button>
                      {privateChatsEnabled ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={rowBusy}
                          onClick={() => runRow(e.cardId, () => privateFrom.run(e.cardId))}
                          title="Start a new private chat with this version"
                          aria-label={`Start a private chat with version ${e.version}`}
                        >
                          <Lock className="size-3.5" aria-hidden />
                          Private
                        </Button>
                      ) : null}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No versions yet.</p>
          )}
          {load.error ? <p className="text-sm text-destructive">{load.error}</p> : null}
        </div>
      ) : null}
      {privateStart.dialog}
    </section>
  );
}
