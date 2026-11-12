"use client";

// The private-chat vocabulary the room shares: the lock mark, the "why" link,
// the one-time line, and the disabled-with-a-reason control. Copy is declared
// here once so the header, menu, gallery and picker cannot word it differently.
// None of this renders chat text — it is static copy — so nothing here needs
// ph-no-capture of its own.

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { Lock } from "lucide-react";
import { z } from "zod";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PRIVACY_MEMORY_PATH } from "@/lib/app-urls";
import { cn } from "@/lib/utils";

export const PRIVATE_IMAGES_REASON = "Images aren’t available in private chats.";
export const PRIVATE_MEMORY_REASON = "Off in private chats";
/** Download and publish are held back in slice 1 (ciphertext export ships later). */
export const PRIVATE_SOON_REASON = "Available soon for private chats";
export const PRIVATE_NOTE_TEXT = "Private chats don’t use long-term memory.";

export function WhyLink({ className }: { className?: string }) {
  return (
    <Link
      href={PRIVACY_MEMORY_PATH}
      className={cn("font-medium text-primary underline-offset-2 hover:underline", className)}
    >
      Why?
    </Link>
  );
}

/** Lock + "Private", beside a chat title. `scrim` is the mobile art header. */
export function PrivateMark({ scrim = false }: { scrim?: boolean }) {
  return (
    <span
      data-testid="private-mark"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 font-medium",
        scrim ? "text-[11.5px] text-foreground" : "text-[11px] text-muted-foreground",
      )}
    >
      <Lock className="size-3" aria-hidden />
      Private
    </span>
  );
}

/**
 * A control that is unavailable but stays visible: dimmed, `aria-disabled`, the
 * reason on hover (`title`) AND on tap/click/Enter (a popover — a native
 * `disabled` button swallows the tap, and `title` never shows on touch).
 * `children` is the control element itself (an IconButton, a styled button).
 */
export function ReasonPopover({
  reason,
  children,
  why = false,
}: {
  reason: string;
  children: React.ReactElement;
  /** Append the "Why?" link to the privacy page's memory section. */
  why?: boolean;
}) {
  return (
    <Popover>
      <PopoverTrigger
        render={children}
        title={reason}
        aria-disabled
        data-unavailable="true"
        className="opacity-50"
      />
      <PopoverContent className="w-60 p-3 text-xs" align="end">
        <p role="status">
          {reason}
          {why ? (
            <>
              {" "}
              <WhyLink />
            </>
          ) : null}
        </p>
      </PopoverContent>
    </Popover>
  );
}

// ── the one-time line ────────────────────────────────────────────────────────
// Per-viewer convenience: browser storage, zod-parsed, every access guarded,
// and the room renders the same without it (the line just shows each visit).

const NOTE_KEY = "char.private.noteSeen";
const NoteSeenSchema = z.literal("1");
const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}
function readSeen(): boolean {
  try {
    return NoteSeenSchema.safeParse(window.localStorage.getItem(NOTE_KEY)).success;
  } catch {
    return false;
  }
}

/** `[show, dismiss]` — shown until dismissed once in this browser. The server
 *  snapshot is "seen", so the line appears after hydration, never as a flash
 *  for someone who already dismissed it. */
export function usePrivateNote(): [boolean, () => void] {
  const stored = useSyncExternalStore(subscribe, readSeen, () => true);
  // Storage can be unavailable (private window, blocked site data): remember
  // the dismissal for this visit anyway.
  const [local, setLocal] = useState(false);
  return [
    !stored && !local,
    () => {
      setLocal(true);
      try {
        window.localStorage.setItem(NOTE_KEY, "1");
        listeners.forEach((l) => l());
      } catch {
        /* the local flag covers this visit */
      }
    },
  ];
}
