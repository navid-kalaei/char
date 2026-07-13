"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiBlob, apiSend, ApiError } from "@/lib/api-client";

export interface SiblingChatRef {
  id: string;
  title: string;
  messageCount: number;
  updatedAt: number;
  isActive: boolean;
}

/** PATCH/DELETE /api/chat-sessions/{chatId} — the chat session mutation API. */
function patchSession(chatId: string, body: unknown): Promise<unknown> {
  return apiSend("PATCH", `/api/chat-sessions/${encodeURIComponent(chatId)}`, body);
}

/** The chat ⋯ menu: rename, clear messages, or delete the whole session. */
export function ChatMenu({
  characterId,
  chatId,
  siblings,
  onChanged,
}: {
  characterId: string;
  chatId: string;
  siblings: SiblingChatRef[];
  onChanged: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const currentTitle = siblings.find((s) => s.id === chatId)?.title ?? "";
  const [titleDraft, setTitleDraft] = useState(currentTitle);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  function startRename() {
    setTitleDraft(currentTitle);
    setRenaming(true);
    // Focus + select on the next tick, once the input is mounted, so the
    // user can immediately overwrite or edit the existing title.
    requestAnimationFrame(() => renameInputRef.current?.select());
  }

  async function commitRename() {
    const title = titleDraft.trim();
    if (!title || title === currentTitle) {
      setRenaming(false);
      return;
    }
    setBusy(true);
    try {
      await patchSession(chatId, { title });
      setRenaming(false);
      setOpen(false);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  function closeMenu() {
    setOpen(false);
    setRenaming(false);
  }

  async function clearCurrent() {
    if (!confirm("Clear messages in this chat? The chat session itself stays.")) return;
    setBusy(true);
    try {
      await patchSession(chatId, { clear: true });
      setOpen(false);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function deleteCurrent() {
    if (!confirm("Delete this chat entirely?")) return;
    setBusy(true);
    try {
      await apiSend("DELETE", `/api/chat-sessions/${encodeURIComponent(chatId)}`);
      setOpen(false);
      // Route back to character; getOrCreateActiveChat picks the next session
      // or seeds a fresh one with the opener.
      router.push(`/chat/${encodeURIComponent(characterId)}`);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  /** Download this chat as SillyTavern-compatible JSONL — the no-lock-in escape hatch. */
  async function downloadChat() {
    setBusy(true);
    setError(null);
    try {
      const { blob, filename } = await apiBlob(
        `/api/chat-sessions/${encodeURIComponent(chatId)}/export`
      );
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      // The server already sanitized the filename; this is only the fallback.
      a.download = filename ?? "char-chat.jsonl";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
      setOpen(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Download failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => (open ? closeMenu() : setOpen(true))}
        disabled={busy}
      >
        ⋯
      </Button>
      {open ? (
        <>
          <div
            className="fixed inset-0 z-10"
            onClick={closeMenu}
            aria-hidden
          />
          <div className="absolute right-0 z-20 mt-1 w-64 max-w-[calc(100vw-1rem)] overflow-hidden rounded-md border bg-card text-card-foreground shadow-lg">
            {renaming ? (
              <form
                className="flex flex-col gap-2 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  commitRename();
                }}
              >
                <label className="text-xs font-medium text-muted-foreground">
                  Rename chat
                </label>
                <Input
                  ref={renameInputRef}
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setRenaming(false);
                    }
                  }}
                  placeholder="Chat title"
                  className="h-9"
                  disabled={busy}
                />
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setRenaming(false)}
                    disabled={busy}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy || !titleDraft.trim()}
                  >
                    {busy ? "…" : "Save"}
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <button
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={() => router.push(`/characters/${encodeURIComponent(characterId)}/edit`)}
                  disabled={busy}
                >
                  Edit character
                </button>
                <div className="border-t" />
                <button
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={startRename}
                  disabled={busy}
                >
                  Rename
                </button>
                <button
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={clearCurrent}
                  disabled={busy}
                >
                  Clear messages
                </button>
                <button
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={downloadChat}
                  disabled={busy}
                >
                  Download chat
                  <span className="block text-xs text-muted-foreground">
                    SillyTavern-compatible .jsonl
                  </span>
                </button>
                {error ? (
                  <p className="px-3 pb-2 text-xs text-destructive" role="alert">
                    {error}
                  </p>
                ) : null}
                <div className="border-t" />
                <button
                  className="block w-full px-3 py-2 text-left text-sm text-destructive hover:bg-destructive/10"
                  onClick={deleteCurrent}
                  disabled={busy}
                >
                  Delete chat
                </button>
              </>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
