"use client";

import { useState } from "react";
import { CHATS_PATH, chatUrl } from "@/lib/app-urls";
import { startChat, startChatErrorMessage } from "./start-chat";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, Lock, Plus } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { WhyLink } from "./private-chat-ui";
import { usePrivateStart } from "./private-start";

export interface SiblingChatRef {
  id: string;
  /** Humane URL ref (short id) — what the links emit. */
  shortId: string;
  title: string;
  /** Last activity timestamp (last message's `at`, falling back to updatedAt). */
  updatedAt: number;
  isActive: boolean;
  /** No user message yet — hidden from the list unless it's the open chat. */
  isEmpty: boolean;
  /** The last message, macros applied and clipped on the server (audit B4) —
   *  what tells same-titled sessions apart. Empty when there is none. */
  preview: string;
  /** A private chat (isPrivateChat): the server sends it titled "Private chat"
   *  with an empty preview; the row wears a lock. */
  private: boolean;
}

/**
 * The chat-title chip + its history dropdown: sibling chats for this character,
 * "+ New chat", and "Manage all chats". Replaces the retired history rail.
 * A shared `DropdownMenu` anchored to the title on every breakpoint (audit A2).
 *
 * A split control (audit H2): the title opens history, and a `+` glued to its
 * right starts a new chat through the SAME `newChat` the dropdown row uses —
 * starting over is a first-class action, not a row under a list.
 */
export function HistoryDropdown({
  characterRef,
  chats,
  variant,
  privateChatsEnabled,
  openerNames,
}: {
  /** The room's `{{char}}`/`{{user}}` names, for a new private chat's opener. */
  openerNames?: { charName: string; userName: string };
  /** Server-read launch switch (`privateChatsEnabled()`). False hides the
   *  "New private chat" row entirely. */
  privateChatsEnabled: boolean;
  /** The character's humane SHORT ref — what links and pushes emit, and since
   *  §10 A2 what the API takes too, so the internal uuid is gone from here. */
  characterRef: string;
  chats: SiblingChatRef[];
  /** "chip" = desktop header title chip; "scrim" = mobile art-header title line. */
  variant: "chip" | "scrim";
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // The inline failure sentence (null = none) — the row that failed stays the retry.
  const [failed, setFailed] = useState<string | null>(null);

  const active = chats.find((c) => c.isActive);
  // Fallback must read as a TITLE, not an action — "New chat" here made the
  // chip look like a create button when the chat hadn't been titled yet.
  const title = active?.title || "Untitled chat";
  // Same rule as the retired rail: real conversations plus the open draft only.
  const visible = chats
    .filter((c) => !c.isEmpty || c.isActive)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const privateStart = usePrivateStart();

  async function newChat() {
    setBusy(true);
    setFailed(null);
    try {
      const url = await startChat(characterRef);
      setOpen(false);
      router.push(url);
    } catch (err) {
      // Audit A5: the failure is a row in the dropdown, never alert(). A failed
      // `+` (dropdown closed) opens it so the row is seen where the retry lives.
      setFailed(startChatErrorMessage(err, false));
      setOpen(true);
    } finally {
      setBusy(false);
    }
  }

  // Setup / unlock / create live in `usePrivateStart`. The menu closes first
  // (the unlock dialog must not open over a live menu — one focus owner); a
  // failure at any step reopens it on its row, where the retry lives.
  async function newPrivateChat() {
    setBusy(true);
    setFailed(null);
    setOpen(false);
    try {
      await privateStart.start({ characterRef, names: openerNames }, (message) => {
        setFailed(message);
        setOpen(true);
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    // max-w-full, not just min-w-0: in the desktop header this sits in a
    // centred flex COLUMN, where an item is sized to its content — and a
    // `truncate` title's content width is the whole title. Without the cap a
    // long title grew past the 28rem column and under the header's controls.
    <div className="min-w-0 max-w-full">
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setFailed(null);
        }}
      >
        <div className="flex max-w-full min-w-0 items-center">
          <DropdownMenuTrigger
            aria-label={`Chat history — current: ${title}`}
            data-testid="history-dropdown-trigger"
            className={cn(
              "flex min-w-0 items-center gap-1.5",
              variant === "chip"
                ? "h-9 rounded-l-lg border bg-card px-3 pointer-coarse:h-11 text-[13px] font-medium transition-colors hover:bg-accent"
                : "text-[11.5px] text-muted-foreground pointer-coarse:min-h-6"
            )}
          >
            <span className="truncate">{title}</span>
            <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
          </DropdownMenuTrigger>
          <IconButton
            variant={variant === "chip" ? "header" : "scrim"}
            onClick={() => void newChat()}
            disabled={busy}
            aria-label="New chat"
            title="New chat"
            data-testid="history-new-chat"
            className={
              variant === "chip"
                // Glued: square left edge, shared border, no gap — one control.
                ? "rounded-l-none rounded-r-lg border border-l-0 bg-card"
                // Beside the scrim's small title line; the negative margin keeps
                // the 44px touch target from making the scrim taller.
                : "-my-3 ml-0.5"
            }
          >
            <Plus className="h-4 w-4" aria-hidden />
          </IconButton>
        </div>
        {/* ph-no-capture: portaled to <body>, so the room's block doesn't reach
            the chat titles listed here. */}
        <DropdownMenuContent align="start" className="ph-no-capture w-72">
          <div className="max-h-[50dvh] overflow-y-auto">
            {visible.map((c) => (
              <DropdownMenuLinkItem
                key={c.id}
                render={<Link href={chatUrl(characterRef, c.shortId)} />}
                className={cn(
                  "flex-col items-stretch gap-0.5",
                  c.isActive ? "bg-accent font-medium" : "text-muted-foreground"
                )}
              >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {c.private ? <Lock className="size-3 shrink-0" aria-label="Private chat" /> : null}
                    <span className="min-w-0 flex-1 truncate">
                      {c.title || (c.isEmpty && !c.isActive ? "Draft" : "Untitled chat")}
                    </span>
                    <span
                      suppressHydrationWarning
                      className="shrink-0 text-[11px] text-muted-foreground"
                    >
                      {formatRelativeTime(c.updatedAt, { suffix: false })}
                    </span>
                  </span>
                  {c.preview ? (
                    <span
                      data-testid="history-row-preview"
                      className="truncate text-[11px] font-normal text-muted-foreground"
                    >
                      {c.preview}
                    </span>
                  ) : null}
              </DropdownMenuLinkItem>
            ))}
          </div>
          <DropdownMenuItem
            className="text-primary"
            disabled={busy}
            // Stay open while the start is in flight, so a failure lands here.
            closeOnClick={false}
            onClick={() => void newChat()}
          >
            {busy ? "…" : (
              <>
                <Plus className="size-4" aria-hidden />
                New chat
              </>
            )}
          </DropdownMenuItem>
          {privateChatsEnabled ? (
            <>
              <DropdownMenuItem
                disabled={busy}
                closeOnClick={false}
                onClick={() => void newPrivateChat()}
                data-testid="history-new-private-chat"
              >
                <Lock className="size-4" aria-hidden />
                New private chat
              </DropdownMenuItem>
              {/* Outside the item: a link inside a menu item would also fire it. */}
              <p className="px-2.5 pb-1.5 pl-[2.375rem] text-[11px] text-muted-foreground">
                No long-term memory. <WhyLink />
              </p>
            </>
          ) : null}
          {failed ? (
            <p role="alert" className="px-2.5 py-1.5 text-xs text-destructive">
              {failed}
            </p>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuLinkItem render={<Link href={CHATS_PATH} />} className="text-xs text-muted-foreground">
            Manage all chats →
          </DropdownMenuLinkItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {privateStart.dialog}
    </div>
  );
}
