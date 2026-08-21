"use client";

import { useState } from "react";
import { CHATS_PATH, chatUrl } from "@/lib/app-urls";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { apiSend } from "@/lib/api-client";
import { formatRelativeTime } from "@/lib/relative-time";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { cn } from "@/lib/utils";
import { characterChatsApi } from "@/lib/api-urls";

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
}

/**
 * The chat-title chip + its history dropdown: sibling chats for this character,
 * "+ New chat", and "Manage all chats". Replaces the retired history rail.
 * Desktop: an anchored dropdown under the title chip. Mobile: a bottom sheet.
 */
export function HistoryDropdown({
  characterRef,
  chats,
  variant,
}: {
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
  useEscapeToClose(open, () => setOpen(false));

  const active = chats.find((c) => c.isActive);
  // Fallback must read as a TITLE, not an action — "New chat" here made the
  // chip look like a create button when the chat hadn't been titled yet.
  const title = active?.title || "Untitled chat";
  // Same rule as the retired rail: real conversations plus the open draft only.
  const visible = chats
    .filter((c) => !c.isEmpty || c.isActive)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  async function newChat() {
    setBusy(true);
    try {
      // §10 A2: the route projects through `chatToWire`, so `id` IS the ref.
      const data = await apiSend<{ chat?: { id?: string } }>(
        "POST",
        characterChatsApi(characterRef),
        { action: "new" }
      );
      const newRef = data.chat?.id;
      setOpen(false);
      if (newRef) {
        router.push(chatUrl(characterRef, newRef));
      } else {
        router.refresh();
      }
    } catch {
      alert("Failed to start a new chat");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={cn("min-w-0", variant === "chip" && "relative")}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Chat history — current: ${title}`}
        data-testid="history-dropdown-trigger"
        className={cn(
          "flex max-w-full min-w-0 items-center gap-1.5",
          variant === "chip"
            ? "rounded-lg border bg-card px-3 py-1.5 text-[13px] font-medium transition-colors hover:bg-accent"
            : "text-[11.5px] text-muted-foreground"
        )}
      >
        <span className="truncate">{title}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
      </button>
      {open ? (
        <>
          <div
            className="fixed inset-0 z-40 max-lg:bg-black/60"
            onClick={() => setOpen(false)}
            aria-hidden
          />
          <div
            className={cn(
              "z-50 overflow-hidden bg-card p-1.5 text-sm shadow-lg",
              // Mobile: bottom sheet; desktop: dropdown anchored to the chip.
              "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:rounded-t-2xl max-lg:border-t max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
              variant === "chip"
                ? "lg:absolute lg:left-0 lg:top-full lg:mt-1 lg:w-72 lg:rounded-xl lg:border"
                : "lg:fixed lg:left-4 lg:top-14 lg:w-72 lg:rounded-xl lg:border"
            )}
          >
            <ul className="max-h-[50dvh] overflow-y-auto">
              {visible.map((c) => (
                <li key={c.id}>
                  <Link
                    href={chatUrl(characterRef, c.shortId)}
                    onClick={() => setOpen(false)}
                    className={cn(
                      "flex min-h-11 items-center gap-3 rounded-lg px-2.5 py-2 lg:min-h-0",
                      c.isActive
                        ? "bg-accent font-medium"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {c.title || (c.isEmpty && !c.isActive ? "Draft" : "Untitled chat")}
                    </span>
                    <span
                      suppressHydrationWarning
                      className="shrink-0 text-[11px] text-muted-foreground"
                    >
                      {formatRelativeTime(c.updatedAt, { suffix: false })}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={newChat}
              disabled={busy}
              className="flex min-h-11 w-full items-center rounded-lg px-2.5 py-2 text-left text-primary hover:bg-accent/50 disabled:opacity-50 lg:min-h-0"
            >
              {busy ? "…" : "+ New chat"}
            </button>
            <div className="mx-1 my-1 border-t" />
            <Link
              href={CHATS_PATH}
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center rounded-lg px-2.5 py-2 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground lg:min-h-0"
            >
              Manage all chats →
            </Link>
          </div>
        </>
      ) : null}
    </div>
  );
}
