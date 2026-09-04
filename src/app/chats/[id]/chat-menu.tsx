"use client";

import { useRef, useState } from "react";
import { characterEditorUrl, chatUrl } from "@/lib/app-urls";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiBlob, apiSend, ApiError } from "@/lib/api-client";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { chatExportApi, chatSessionApi } from "@/lib/api-urls";
import { REPLY_TOKENS_CEILING, REPLY_TOKENS_MODEL_MAX } from "@/lib/prompts/context-budget";

/** Reply length as the menu sees it: this chat's override (null = inherit) and
 *  the user's default (settings.connection.maxTokens). Both in VISIBLE tokens;
 *  0 = "model max". Resolved for the turn by resolveReplyCap (server). */
export interface ReplyTokensInfo {
  override: number | null;
  default: number;
}

function replyLengthLabel(value: number): string {
  return value === REPLY_TOKENS_MODEL_MAX ? "Model max" : value.toLocaleString("en-US");
}

/** PATCH/DELETE /api/chats/{chatRef} — the chat session mutation API. */
function patchSession(chatRef: string, body: unknown): Promise<unknown> {
  return apiSend("PATCH", chatSessionApi(chatRef), body);
}

/** The chat ⋯ menu — exactly: Connection & model…, Edit character, Rename chat,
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
  const [lengthDraft, setLengthDraft] = useState("");
  const lengthInputRef = useRef<HTMLInputElement | null>(null);
  const inlineForm = renaming || editingLength;
  // Escape closes the menu — disabled while an inline form is open so Escape
  // there only exits that form (the input's own handler), not the whole menu.
  useEscapeToClose(open && !inlineForm, () => setOpen(false));

  function startLength() {
    setLengthDraft(override === null ? "" : String(override));
    setError(null);
    setEditingLength(true);
    requestAnimationFrame(() => lengthInputRef.current?.select());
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

  function submitLength() {
    const raw = lengthDraft.trim();
    if (raw === "") {
      void commitLength(null);
      return;
    }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > REPLY_TOKENS_CEILING) {
      setError(
        `Enter a whole number from 0 to ${REPLY_TOKENS_CEILING.toLocaleString("en-US")} (0 = model max), or leave it blank for the default.`
      );
      lengthInputRef.current?.focus();
      return;
    }
    void commitLength(n);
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
      <button
        type="button"
        onClick={() => (open ? closeMenu() : setOpen(true))}
        disabled={busy}
        aria-label="Chat menu"
        aria-expanded={open}
        className={
          scrim
            ? "flex h-9 w-9 items-center justify-center rounded-full text-foreground pointer-coarse:h-11 pointer-coarse:w-11"
            : "flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11"
        }
      >
        ⋯
      </button>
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
              <form
                className="flex flex-col gap-2 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitLength();
                }}
              >
                <label htmlFor="chat-reply-length" className="text-xs font-medium text-muted-foreground">
                  Reply length for this chat
                </label>
                <Input
                  id="chat-reply-length"
                  name="replyTokens"
                  ref={lengthInputRef}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={REPLY_TOKENS_CEILING}
                  step={1}
                  value={lengthDraft}
                  onChange={(e) => setLengthDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setEditingLength(false);
                    }
                  }}
                  placeholder={`Default · ${replyLengthLabel(replyTokens.default)}`}
                  aria-describedby="chat-reply-length-hint"
                  aria-invalid={error ? true : undefined}
                  className="h-9"
                  disabled={busy}
                />
                <p id="chat-reply-length-hint" className="text-xs text-muted-foreground">
                  Visible tokens per reply. 0 = model max (up to {REPLY_TOKENS_CEILING.toLocaleString("en-US")}). Blank = the default from Settings.
                </p>
                {error ? (
                  <p className="text-xs text-destructive" role="alert">
                    {error}
                  </p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2">
                  {override !== null ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void commitLength(null)}
                      disabled={busy}
                      className="mr-auto"
                    >
                      Use default
                    </Button>
                  ) : null}
                  <Button type="button" variant="ghost" size="sm" onClick={() => setEditingLength(false)} disabled={busy}>
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={busy}>
                    {busy ? "…" : "Save"}
                  </Button>
                </div>
              </form>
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
                <div className="border-t" />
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
