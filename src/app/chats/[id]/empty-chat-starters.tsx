"use client";

// Audit T5: before the user's first turn the room offers the opening picker
// (when the card has alternate greetings). Nothing here sends. The three fixed
// starter chips were removed 2026-09-26: generic strings never fit the scene.

import { useState } from "react";
import { Lock } from "lucide-react";
import { usePrivateStart } from "./private-start";
import { WhyLink } from "./private-chat-ui";

/**
 * The quiet "Private" door on an empty chat: off by default, starts a NEW
 * private chat and goes there (the chat on screen is never converted — privacy
 * is set at creation). Asks for setup / the passphrase first when needed
 * (`usePrivateStart`). A refusal (feature off, chat limit) is a line under the
 * control, which stays the retry.
 */
function PrivateStart({
  characterRef,
  names,
  disabled,
}: {
  characterRef: string;
  names?: { charName: string; userName: string };
  disabled: boolean;
}) {
  const privateStart = usePrivateStart();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function start() {
    setBusy(true);
    setError(null);
    try {
      await privateStart.start({ characterRef, names }, setError);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div data-testid="private-start" className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={() => void start()}
        disabled={disabled || busy}
        className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 pointer-coarse:h-11"
      >
        <Lock className="size-3" aria-hidden />
        {busy ? "Starting…" : "Private"}
      </button>
      <p className="text-[11px] text-muted-foreground">
        No long-term memory. <WhyLink />
      </p>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {privateStart.dialog}
    </div>
  );
}

export function EmptyChatStarters({
  greetingCount,
  greetingIdx,
  onPickGreeting,
  disabled,
  privateStart,
}: {
  /** Present only when private chats are switched on AND this chat is not
   *  already private; absent hides the option entirely. */
  privateStart?: { characterRef: string; names?: { charName: string; userName: string } };
  /** Openings to choose between; under 2 renders nothing. */
  greetingCount: number;
  greetingIdx: number;
  onPickGreeting: (i: number) => void;
  disabled: boolean;
}) {
  const picker = greetingCount >= 2;
  if (!picker && !privateStart) return null;
  return (
    <div data-testid="empty-chat-starters" className="flex flex-col items-start gap-2">
      {picker ? <OpeningPicker {...{ greetingCount, greetingIdx, onPickGreeting, disabled }} /> : null}
      {privateStart ? <PrivateStart characterRef={privateStart.characterRef} names={privateStart.names} disabled={disabled} /> : null}
    </div>
  );
}

function OpeningPicker({
  greetingCount,
  greetingIdx,
  onPickGreeting,
  disabled,
}: {
  greetingCount: number;
  greetingIdx: number;
  onPickGreeting: (i: number) => void;
  disabled: boolean;
}) {
  return (
    <div
      role="group"
      aria-label="Choose an opening"
      className="flex flex-wrap items-center gap-1.5"
      data-testid="opening-picker"
    >
      <span className="mr-1 text-xs text-muted-foreground">Opening</span>
      {Array.from({ length: greetingCount }, (_, i) => (
        <button
          key={i}
          type="button"
          aria-pressed={i === greetingIdx}
          aria-label={`Opening ${i + 1} of ${greetingCount}`}
          onClick={() => onPickGreeting(i)}
          disabled={disabled}
          className="h-7 min-w-7 rounded-full border px-2 text-xs tabular-nums text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 aria-pressed:border-primary/60 aria-pressed:bg-primary/10 aria-pressed:text-foreground pointer-coarse:h-11 pointer-coarse:min-w-11"
        >
          {i + 1}
        </button>
      ))}
    </div>
  );
}
