"use client";

import { useState } from "react";
import { useAfterMenuClose } from "@/lib/hooks/use-after-menu-close";
import { characterEditorUrl, chatUrl } from "@/lib/app-urls";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IconButton } from "@/components/ui/icon-button";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MoreHorizontal } from "lucide-react";
import { ZEN_SHORTCUT_LABEL } from "@/lib/hooks/use-zen-mode";
import { apiBlob, apiSend, ApiError } from "@/lib/api-client";
import { chatExportApi, chatSessionApi } from "@/lib/api-urls";
import { replyLengthLabel } from "@/lib/prompts/composer";
import { ReplyLengthPicker } from "@/components/reply-length-picker";
import { MakePrivateDialog } from "./make-private-dialog";
import { CopyToNormalDialog } from "./copy-to-normal-dialog";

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

const hint = "block text-xs text-muted-foreground";

/** The chat ⋯ menu (audit N1): Zen mode, then three labelled groups —
 * This chat (Rename…, Reply length…, Context…, Download, Delete chat…) ·
 * Character (About {name}, Edit character, Connection & model…) ·
 * Share (Publish chat… / View public page + Manage story… / the removed note).
 *
 * Rename and Reply length open small `Modal`s rather than inline panes inside
 * the menu: a `role="menu"` may only own menu items, and the menu's typeahead
 * would swallow keystrokes typed into a text field living in it. Delete goes
 * through `ConfirmDialog` (audit A3).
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
  currentModelName,
  replyTokens,
  onOpenConnection,
  onChanged,
  published,
  publishBlocked,
  onOpenPublish,
  onOpenManage,
  onZen,
  onOpenContext,
  characterName,
  onOpenSheet,
  scrim = false,
  privateChat = false,
  onRename,
  onDownload,
  privateChatsEnabled = false,
  privateReady = true,
  onRenewPass,
}: {
  /** Server-read launch switch: false hides "Make private…". */
  privateChatsEnabled?: boolean;
  /** A private chat's keys are open and its messages decrypted — Publish (which
   *  builds its transcript from them) is unavailable until then. */
  privateReady?: boolean;
  /** Opens the room's purchase/renew dialog (Make private, pass lapsed). */
  onRenewPass?: () => void;
  /** A private chat (isPrivateChat): no Context… (there is no token probe),
   *  and Publish is a COPY built from the decrypted room. Rename and Download run in the browser instead — see below. */
  privateChat?: boolean;
  /** Private chats: seal and store the title in the browser (the server would
   *  refuse plaintext). Absent = the plain PATCH. */
  onRename?: (title: string) => Promise<void>;
  /** Private chats: build the .jsonl in the browser from the decrypted room.
   *  Absent on a private chat that isn't open yet (the row is disabled). */
  onDownload?: () => void;
  /** Humane URL ref (short id) — the ONLY id this menu holds; every push and
   *  API call addresses the character by it (§10 A2). */
  characterRef: string;
  chatRef: string;
  currentTitle: string;
  /** The live model's catalog display name — the right-hint on "Connection &
   *  model…". Resolved by the server / the picker, never re-derived here (N2). */
  currentModelName: string;
  /** Reply length (override + default) — the "Reply length…" item and its dialog. */
  replyTokens: ReplyTokensInfo;
  /** Opens the existing connection/model switcher dialog. */
  onOpenConnection: () => void;
  onChanged: () => void;
  /** This chat's publication (slice 4a). Null = never published. */
  published: { url: string; removed: boolean } | null;
  /** Why publishing can't succeed right now (an older snapshot, a deleted
   *  character) — said HERE, on a disabled row, instead of opening a modal
   *  that would refuse. Null = the publish door is open. */
  publishBlocked: string | null;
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
  const [dialog, setDialog] = useState<"rename" | "length" | "delete" | "makePrivate" | "copyOut" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState(currentTitle);
  // `override` mirrors the saved value so the right-hint updates the instant a
  // save lands.
  const [override, setOverride] = useState<number | null>(replyTokens.override);

  // What a row opens runs only once the menu has closed and handed focus back
  // to ⋯ — so the dialog/sheet it opens restores focus to ⋯ (finding M-4).
  const afterClose = useAfterMenuClose();
  const queue = afterClose.queue;

  function openDialog(which: "rename" | "length" | "delete" | "makePrivate" | "copyOut") {
    setError(null);
    if (which === "rename") setTitleDraft(currentTitle);
    setDialog(which);
  }
  function closeDialog() {
    if (busy) return;
    setDialog(null);
    setError(null);
  }

  /** Save the per-chat override; `null` means "use the default". */
  async function commitLength(value: number | null) {
    setBusy(true);
    setError(null);
    try {
      await patchSession(chatRef, { replyTokens: value });
      setOverride(value);
      setDialog(null);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn’t save the reply length.");
    } finally {
      setBusy(false);
    }
  }

  async function commitRename() {
    const title = titleDraft.trim();
    if (!title || title === currentTitle) {
      setDialog(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (onRename) await onRename(title);
      else await patchSession(chatRef, { title });
      setDialog(null);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn’t rename the chat.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteCurrent() {
    setBusy(true);
    setError(null);
    try {
      await apiSend("DELETE", chatSessionApi(chatRef));
      setDialog(null);
      // Route back to character; getOrCreateActiveChat picks the next session
      // or seeds a fresh one with the opener.
      router.push(chatUrl(characterRef));
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn’t delete the chat.");
    } finally {
      setBusy(false);
    }
  }

  /** Download this chat as SillyTavern-compatible JSONL — the no-lock-in escape hatch. */
  async function downloadChat() {
    if (onDownload) {
      // Decrypted and serialized here — nothing is requested from the server.
      onDownload();
      setOpen(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { blob, filename } = await apiBlob(chatExportApi(chatRef));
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
    <>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setError(null);
        }}
        // The queued action runs once the menu has fully closed and handed
        // focus back to ⋯ — so a dialog it opens records ⋯ as its restore target.
        onOpenChangeComplete={afterClose.onOpenChangeComplete}
      >
        <DropdownMenuTrigger
          render={
            <IconButton
              variant={scrim ? "scrim" : "header"}
              disabled={busy}
              aria-label="Chat menu"
              title="Chat menu"
            />
          }
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          // ph-no-capture: the menu portals to <body>, escaping the room's block.
          className="ph-no-capture w-72"
        >
          <DropdownMenuItem data-attr="chat:zen" className="block" onClick={() => queue(onZen)}>
            Zen mode
            <span className={hint}>
              {`Just the conversation — ${ZEN_SHORTCUT_LABEL} or Esc to leave`}
            </span>
          </DropdownMenuItem>

          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>This chat</DropdownMenuLabel>
            {/* A private chat's title is sealed in the browser (`onRename`). */}
            <DropdownMenuItem
              disabled={privateChat && !onRename}
              onClick={() => queue(() => openDialog("rename"))}
            >
              Rename…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => queue(() => openDialog("length"))}>
              <span className="min-w-0 flex-1">Reply length…</span>
              <span className="max-w-[45%] truncate text-xs text-muted-foreground">
                {override === null
                  ? `Default · ${replyLengthLabel(replyTokens.default)}`
                  : `This chat · ${replyLengthLabel(override)}`}
              </span>
            </DropdownMenuItem>
            {privateChat ? null : (
              <DropdownMenuItem data-attr="chat:context" onClick={() => queue(onOpenContext)}>
                Context…
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              className="block"
              disabled={busy || (privateChat && !onDownload)}
              // Stay open while the export downloads, so a failure shows here.
              closeOnClick={false}
              onClick={() => void downloadChat()}
            >
              {busy ? "Downloading…" : "Download chat (.jsonl)"}
              <span className={hint}>
                {privateChat ? "SillyTavern-compatible · decrypted on this device" : "SillyTavern-compatible"}
              </span>
            </DropdownMenuItem>
            {privateChat ? (
              <DropdownMenuItem onClick={() => queue(() => openDialog("copyOut"))}>
                Copy to a normal chat…
              </DropdownMenuItem>
            ) : privateChatsEnabled ? (
              <DropdownMenuItem onClick={() => queue(() => openDialog("makePrivate"))}>
                Make private…
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem variant="destructive" onClick={() => queue(() => openDialog("delete"))}>
              Delete chat…
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Character</DropdownMenuLabel>
            <DropdownMenuItem data-attr="chat:about" onClick={() => queue(onOpenSheet)}>
              {`About ${characterName}`}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => router.push(characterEditorUrl(characterRef))}>
              Edit character
            </DropdownMenuItem>
            {/* The model name on its own hint line, like the other two-line
                rows: beside the label it truncated at 18rem ("DeepSeek: Dee…"). */}
            <DropdownMenuItem className="block" onClick={() => queue(onOpenConnection)}>
              Connection & model…
              <span title={currentModelName} className={`${hint} truncate`}>
                {currentModelName}
              </span>
            </DropdownMenuItem>
          </DropdownMenuGroup>

          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Share</DropdownMenuLabel>
            {published === null ? (
              <DropdownMenuItem
                className="block"
                disabled={publishBlocked !== null || (privateChat && !privateReady)}
                onClick={() => queue(onOpenPublish)}
              >
                ↗ Publish chat…
                <span className={hint}>
                  {publishBlocked ??
                    (privateChat
                      ? privateReady
                        ? "Share a public copy · your chat stays private"
                        : "Unlock to publish a copy"
                      : "Share it as a public, read-only story")}
                </span>
              </DropdownMenuItem>
            ) : !published.removed ? (
              <>
                <DropdownMenuItem onClick={() => router.push(published.url)}>
                  View public page ↗
                </DropdownMenuItem>
                <DropdownMenuItem className="block" onClick={() => queue(onOpenManage)}>
                  Manage story…
                  <span className={hint}>Edit title/description · delete</span>
                </DropdownMenuItem>
              </>
            ) : (
              <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
                This chat’s published story was removed; it can’t be republished.
              </p>
            )}
          </DropdownMenuGroup>
          {error && dialog === null ? (
            <p className="px-2.5 py-1.5 text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Modal
        open={dialog === "rename"}
        title="Rename chat"
        onClose={closeDialog}
        // Portaled, so it needs its own replay block: the input holds the title.
        className="ph-no-capture sm:max-w-sm"
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={closeDialog} disabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="chat-rename-form"
              size="sm"
              disabled={busy || !titleDraft.trim()}
            >
              {busy ? "…" : "Save"}
            </Button>
          </>
        }
      >
        <form
          id="chat-rename-form"
          onSubmit={(e) => {
            e.preventDefault();
            void commitRename();
          }}
        >
          <Input
            data-autofocus
            aria-label="Chat title"
            enterKeyHint="done"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            // Select the old title so the user can overwrite or edit it at once.
            onFocus={(e) => e.currentTarget.select()}
            placeholder="Chat title"
            className="h-9"
            disabled={busy}
          />
          {error ? (
            <p className="mt-2 text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      </Modal>

      <Modal
        open={dialog === "length"}
        title="Reply length for this chat"
        onClose={closeDialog}
        className="sm:max-w-md"
      >
        <ReplyLengthPicker
          value={override}
          defaultValue={replyTokens.default}
          showDefault
          busy={busy}
          onPick={(v) => void commitLength(v)}
          idPrefix="chat-reply-length"
        />
        {error ? (
          <p className="mt-2 text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </Modal>

      <MakePrivateDialog
        open={dialog === "makePrivate"}
        chatRef={chatRef}
        characterRef={characterRef}
        onClose={() => setDialog(null)}
        onRenew={onRenewPass}
      />
      <CopyToNormalDialog
        open={dialog === "copyOut"}
        chatRef={chatRef}
        characterRef={characterRef}
        onClose={() => setDialog(null)}
      />

      <ConfirmDialog
        open={dialog === "delete"}
        title="Delete this chat entirely?"
        // A live publication is tombstoned with the chat (published-chats.ts
        // hook) — the confirm must say so before the click, not after.
        description={
          published && !published.removed
            ? "Its published story is removed too — a permanent tombstone stays at the public link."
            : undefined
        }
        confirmLabel="Delete chat"
        destructive
        busy={busy}
        onConfirm={() => void deleteCurrent()}
        onCancel={closeDialog}
      >
        {error ? (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
