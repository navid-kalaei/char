"use client";

import { useRef, useState } from "react";
import { characterEditorUrl, chatUrl } from "@/lib/app-urls";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IconButton } from "@/components/ui/icon-button";
import { MoreHorizontal } from "lucide-react";
import { ZEN_SHORTCUT_LABEL } from "@/lib/hooks/use-zen-mode";
import { apiBlob, apiSend, ApiError } from "@/lib/api-client";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { chatExportApi, chatSessionApi } from "@/lib/api-urls";
import { replyLengthLabel } from "@/lib/prompts/composer";
import { ReplyLengthPicker } from "@/components/reply-length-picker";

/** Reply length as the menu sees it: this chat's override (null = inherit) and
 *  the user's default (settings.connection.maxTokens). Both in VISIBLE tokens;
 *  0 = "model max". Resolved for the turn by resolveReplyCap (server). */
export interface ReplyTokensInfo {
  override: number | null;
  default: number;
}

/** PATCH/DELETE /api/chats/{chatRef} — the chat session mutation API. */
function patchSession(chatRef: string, body: unknown): Promise<unknown> {
  return apiSend("PATCH", chatSessionApi(chatRef), body);
}

/** The chat ⋯ menu — exactly: Connection & model…, About {name}, Edit character, Rename chat,
 * Download chat (.jsonl), Publish chat…/Manage story…, Delete chat.
 *
 * DESIGN-DEVIATION (Nav Hi-Fi, IMPLEMENTATION SPEC §9): the spec lists five
 * items and no publish entry, because chat publishing (community slice 4a)
 * shipped after the design pack was drawn. The ⋯ menu is the ONLY door to it,
 * so removing it would delete a live feature rather than restyle one. §9's
 * actual removal — "Clear messages" and `clearCurrent()` — is done: neither the
 * item nor the handler nor its confirm exists anywhere in the tree. */
export function ChatMenu({
  characterRef,
  chatRef,
  currentTitle,
  currentModel,
  replyTokens,
  onOpenConnection,
  onChanged,
  published,
  onOpenPublish,
  onOpenManage,
  onZen,
  onOpenContext,
  characterName,
  onOpenSheet,
  scrim = false,
}: {
  /** Humane URL ref (short id) — the ONLY id this menu holds; every push and
   *  API call addresses the character by it (§10 A2). */
  characterRef: string;
  chatRef: string;
  currentTitle: string;
  /** The live model, shown as the right-hint on "Connection & model…". */
  currentModel: string;
  /** Reply length (override + default) — the "Reply length…" item and its inline form. */
  replyTokens: ReplyTokensInfo;
  /** Opens the existing connection/model switcher dialog. */
  onOpenConnection: () => void;
  onChanged: () => void;
  /** This chat's publication (slice 4a). Null = never published. */
  published: { url: string; removed: boolean } | null;
  /** Opens the publish flow (parent-rendered, like the connection dialog). */
  onOpenPublish: () => void;
  /** Opens the manage-story modal for a live publication. */
  onOpenManage: () => void;
  /** Enters zen mode (transcript + composer only). The way OUT is the floating
   *  exit button in the room — this menu is hidden with the rest of the chrome. */
  onZen: () => void;
  /** Opens the context breakdown popover (above the composer). The composer
   *  hint line is the desktop door; this row is the one on every breakpoint. */
  onOpenContext: () => void;
  /** Names the "About {name}" row. */
  characterName: string;
  /** Opens the character sheet in the room's right-hand slot (audit S1). */
  onOpenSheet: () => void;
  /** Restyle the trigger for the mobile art-header scrim. */
  scrim?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState(currentTitle);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  // Reply length — same inline-form pattern as Rename. `override` mirrors the
  // saved value so the right-hint updates the instant a save lands.
  const [editingLength, setEditingLength] = useState(false);
  const [override, setOverride] = useState<number | null>(replyTokens.override);
  // Only Rename holds a text input now — the reply-length pane is pills, so
  // Escape there should close the whole menu like any other menu pane.
  const inlineForm = renaming;
  // Escape closes the menu — disabled while an inline form is open so Escape
  // there only exits that form (the input's own handler), not the whole menu.
  useEscapeToClose(open && !inlineForm, () => setOpen(false));

  function startLength() {
    setError(null);
    setEditingLength(true);
  }

  /** Save the per-chat override; `null` means "use the default". */
  async function commitLength(value: number | null) {
    setBusy(true);
    setError(null);
    try {
      await patchSession(chatRef, { replyTokens: value });
      setOverride(value);
      setEditingLength(false);
      setOpen(false);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn’t save the reply length.");
    } finally {
      setBusy(false);
    }
  }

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
      await patchSession(chatRef, { title });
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
    setEditingLength(false);
  }

  async function deleteCurrent() {
    // A live publication is tombstoned with the chat (published-chats.ts hook)
    // — the confirm must say so before the click, not after.
    const prompt =
      published && !published.removed
        ? "Delete this chat entirely? Its published story is removed too — a permanent tombstone stays at the public link."
        : "Delete this chat entirely?";
    if (!confirm(prompt)) return;
    setBusy(true);
    try {
      await apiSend("DELETE", chatSessionApi(chatRef));
      setOpen(false);
      // Route back to character; getOrCreateActiveChat picks the next session
      // or seeds a fresh one with the opener.
      router.push(chatUrl(characterRef));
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
        chatExportApi(chatRef)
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

  const item = "block w-full px-3 py-2 text-left text-sm hover:bg-accent";

  return (
    <div className="relative">
      <IconButton
        variant={scrim ? "scrim" : "header"}
        onClick={() => (open ? closeMenu() : setOpen(true))}
        disabled={busy}
        aria-label="Chat menu"
        title="Chat menu"
        aria-expanded={open}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </IconButton>
      {open ? (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={closeMenu}
            aria-hidden
          />
          <div className="absolute right-0 z-50 mt-1 w-64 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border bg-card text-card-foreground shadow-lg">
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
            ) : editingLength ? (
              <div className="flex flex-col gap-2 p-3">
                <span className="text-xs font-medium text-muted-foreground">
                  Reply length for this chat
                </span>
                <ReplyLengthPicker
                  value={override}
                  defaultValue={replyTokens.default}
                  showDefault
                  busy={busy}
                  onPick={(v) => void commitLength(v)}
                  idPrefix="chat-reply-length"
                />
                {error ? (
                  <p className="text-xs text-destructive" role="alert">
                    {error}
                  </p>
                ) : null}
              </div>
            ) : (
              <>
                <button
                  className={`${item} flex items-center gap-3`}
                  onClick={() => {
                    setOpen(false);
                    onOpenConnection();
                  }}
                  disabled={busy}
                >
                  <span className="min-w-0 flex-1">Connection & model…</span>
                  <span className="max-w-[45%] truncate text-xs text-muted-foreground">
                    {currentModel}
                  </span>
                </button>
                <button className={`${item} flex items-center gap-3`} onClick={startLength} disabled={busy}>
                  <span className="min-w-0 flex-1">Reply length…</span>
                  <span className="max-w-[45%] truncate text-xs text-muted-foreground">
                    {override === null
                      ? `Default · ${replyLengthLabel(replyTokens.default)}`
                      : `This chat · ${replyLengthLabel(override)}`}
                  </span>
                </button>
                <button
                  className={item}
                  data-attr="chat:context"
                  onClick={() => {
                    setOpen(false);
                    onOpenContext();
                  }}
                  disabled={busy}
                >
                  Context…
                </button>
                <button
                  className={item}
                  data-attr="chat:zen"
                  onClick={() => {
                    setOpen(false);
                    onZen();
                  }}
                  disabled={busy}
                >
                  Zen mode
                  <span className="block text-xs text-muted-foreground">
                    {`Just the conversation — ${ZEN_SHORTCUT_LABEL} or Esc to leave`}
                  </span>
                </button>
                <div className="border-t" />
                <button
                  className={item}
                  data-attr="chat:about"
                  onClick={() => {
                    setOpen(false);
                    onOpenSheet();
                  }}
                  disabled={busy}
                >
                  {`About ${characterName}`}
                </button>
                <button
                  className={item}
                  onClick={() => router.push(characterEditorUrl(characterRef))}
                  disabled={busy}
                >
                  Edit character
                </button>
                <button className={item} onClick={startRename} disabled={busy}>
                  Rename chat
                </button>
                <button className={item} onClick={downloadChat} disabled={busy}>
                  Download chat (.jsonl)
                  <span className="block text-xs text-muted-foreground">
                    SillyTavern-compatible
                  </span>
                </button>
                <div className="border-t" />
                {published === null ? (
                  <button
                    className={item}
                    onClick={() => {
                      setOpen(false);
                      onOpenPublish();
                    }}
                    disabled={busy}
                  >
                    ↗ Publish chat…
                    <span className="block text-xs text-muted-foreground">
                      Share it as a public, read-only story
                    </span>
                  </button>
                ) : !published.removed ? (
                  <>
                    <button
                      className={item}
                      onClick={() => {
                        setOpen(false);
                        router.push(published.url);
                      }}
                      disabled={busy}
                    >
                      View public page ↗
                    </button>
                    <button
                      className={item}
                      onClick={() => {
                        setOpen(false);
                        onOpenManage();
                      }}
                      disabled={busy}
                    >
                      Manage story…
                      <span className="block text-xs text-muted-foreground">
                        Edit title/description · delete
                      </span>
                    </button>
                  </>
                ) : (
                  <p className="px-3 py-2 text-xs text-muted-foreground">
                    This chat’s published story was removed; it can’t be republished.
                  </p>
                )}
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
