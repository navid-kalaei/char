"use client";

// The session pill + its dropdown (history-dropdown pattern: anchored menu on
// desktop, bottom sheet on mobile, useEscapeToClose — menus never focus-trap).
// Inline rename (✎ / double-tap → input, ⏎ save, Esc cancel — no dialog);
// deleting removes the THREAD only, never its images.

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ChevronDown, Pencil, Trash2 } from "lucide-react";
import { studioUrl } from "@/lib/app-urls";
import { apiSend } from "@/lib/api-client";
import { formatRelativeTime } from "@/lib/relative-time";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { imagePath } from "@/lib/images/urls";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { StudioSessionListItem } from "@/lib/studio/studio-schema";
import { STUDIO_SESSIONS_API, studioSessionApi } from "@/lib/api-urls";
import { StudioSessionCreatedSchema } from "@/lib/validators";

export function SessionPill({
  characterRef,
  sessions,
  currentRef,
  currentTitle,
  onChanged,
  bare = false,
}: {
  /** Rail caption (5a): mono title ▾ under the character name, no chrome. */
  bare?: boolean;
  characterRef: string;
  sessions: StudioSessionListItem[];
  /** The open session's short ref — §10 A2's one id. */
  currentRef: string;
  currentTitle: string;
  /** List mutated (rename/delete) — the room revalidates its lists. */
  onChanged: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  // The dialog stacks above the open dropdown (dialog-stack: Escape closes the
  // dialog first), and the dropdown's 🗑 stays mounted to take focus back.
  const [confirmingDelete, setConfirmingDelete] = useState<StudioSessionListItem | null>(null);
  useEscapeToClose(open && editingId === null && confirmingDelete === null, () => setOpen(false));

  const title = currentTitle || "New session";

  // A failed rename or create shows its reason under the list (rule 13); the
  // list revalidates either way so a half-applied rename reads as the truth.
  const rename = useAsyncAction(async (s: StudioSessionListItem, value: string) => {
    try {
      await apiSend("PATCH", studioSessionApi(s.id), { title: value });
    } finally {
      onChanged();
    }
  });
  function saveRename(s: StudioSessionListItem) {
    const value = draft.trim();
    setEditingId(null);
    if (!value || value === s.title) return;
    void rename.run(s, value);
  }

  // A failed delete keeps the dialog open with the reason in it, so the confirm
  // button is the retry (rule 13).
  const deleteSession = useAsyncAction(async (s: StudioSessionListItem) => {
    await apiSend("DELETE", studioSessionApi(s.id));
    setConfirmingDelete(null);
    onChanged();
    if (s.id === currentRef) {
      router.push(studioUrl(characterRef));
      router.refresh();
    }
  });

  const create = useAsyncAction(async () => {
    const data = await apiSend("POST", STUDIO_SESSIONS_API, { characterRef }, StudioSessionCreatedSchema);
    setOpen(false);
    router.push(studioUrl(characterRef, data.session.id));
  });
  const busy = create.busy || rename.busy;
  const actionError = create.error ?? rename.error;

  return (
    <div className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Sessions — current: ${title}`}
        className={cn(
          "flex max-w-full min-w-0 items-center gap-1.5 transition-colors",
          bare
            ? "text-xs text-muted-foreground hover:text-foreground pointer-coarse:min-h-6"
            : "min-h-9 rounded-lg border bg-card px-3 py-1.5 text-[13px] font-medium hover:bg-accent pointer-coarse:min-h-11",
        )}
      >
        {bare ? null : <span aria-hidden>≡</span>}
        <span className="truncate">{title}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open ? (
        <>
          <div className="fixed inset-0 z-40 max-lg:bg-black/60" onClick={() => setOpen(false)} aria-hidden />
          <div
            className={cn(
              "z-50 overflow-hidden bg-card p-1.5 text-sm shadow-lg",
              "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:rounded-t-2xl max-lg:border-t max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
              "lg:absolute lg:left-0 lg:top-full lg:mt-1 lg:w-80 lg:rounded-xl lg:border",
            )}
          >
            <ul className="max-h-[50dvh] overflow-y-auto">
              {sessions.map((s) => (
                <li key={s.id} className="group">
                  {editingId === s.id ? (
                    <div className="flex items-center gap-2 px-2.5 py-2">
                      <Input
                        autoFocus
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveRename(s);
                          if (e.key === "Escape") setEditingId(null);
                        }}
                        onBlur={() => saveRename(s)}
                        aria-label="Session title"
                        enterKeyHint="done"
                        className="h-9 px-2"
                      />
                    </div>
                  ) : (
                    <div
                      className={cn(
                        "flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 py-2",
                        s.id === currentRef
                          ? "bg-accent font-medium"
                          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                      )}
                    >
                      <Link
                        href={studioUrl(characterRef, s.id)}
                        onClick={() => setOpen(false)}
                        onDoubleClick={(e) => {
                          e.preventDefault();
                          setEditingId(s.id);
                          setDraft(s.title);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2.5"
                      >
                        {s.thumbHash ? (
                          // eslint-disable-next-line @next/next/no-img-element -- authorizing route
                          <img
                            src={imagePath(s.thumbHash)}
                            alt=""
                            className="h-9 w-7 flex-none rounded-md border object-cover"
                          />
                        ) : (
                          <span className="h-9 w-7 flex-none rounded-md border border-dashed bg-muted/30" aria-hidden />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{s.title || "New session"}</span>
                          <span suppressHydrationWarning className="block text-[11px] text-muted-foreground">
                            {formatRelativeTime(s.updatedAt, { suffix: false })} · {s.turnCount}{" "}
                            {s.turnCount === 1 ? "turn" : "turns"}
                          </span>
                        </span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(s.id);
                          setDraft(s.title);
                        }}
                        aria-label={`Rename ${s.title || "session"}`}
                        className="rounded p-1.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          deleteSession.reset();
                          setConfirmingDelete(s);
                        }}
                        disabled={busy || deleteSession.busy}
                        aria-label={`Delete ${s.title || "session"}`}
                        className="rounded p-1.5 text-muted-foreground opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {actionError ? (
              <p role="alert" className="px-2.5 py-1.5 text-xs text-destructive">
                {actionError}
              </p>
            ) : null}
            <button
              type="button"
              onClick={() => void create.run()}
              disabled={busy}
              className="flex min-h-11 w-full items-center rounded-lg px-2.5 py-2 text-left text-primary hover:bg-accent/50 disabled:opacity-50 lg:min-h-0"
            >
              {busy ? "…" : "+ New session"}
            </button>
          </div>
        </>
      ) : null}
      <ConfirmDialog
        open={confirmingDelete !== null}
        title="Delete this session?"
        description={
          <>
            Its images stay in the library.
            {deleteSession.error ? (
              <span role="alert" className="mt-2 block text-destructive">
                {deleteSession.error}
              </span>
            ) : null}
          </>
        }
        confirmLabel="Delete session"
        destructive
        busy={deleteSession.busy}
        onConfirm={() => {
          if (confirmingDelete) void deleteSession.run(confirmingDelete);
        }}
        onCancel={() => setConfirmingDelete(null)}
      />
    </div>
  );
}
