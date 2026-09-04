"use client";

// The ONE reply-length control. Both surfaces mount THIS — the chat ⋯ menu (with
// a leading "Default" pill that clears the per-chat override) and Settings →
// Connection (without one, because that screen IS the default). Two hand-built
// copies are how the setting and its meaning drifted apart in the first place.
//
// It offers exactly the values that exist (REPLY_LENGTH_CHOICES): after the
// 2026-09-04 calibration the reply cap drives the prompt's length clause, and
// six steps is the whole resolution. A number input advertised 16,384 of them and
// meant six — typing 700 instead of 512 changed nothing a user could see.
//
// The labels are the CEILING in words, not a target: picking 300 means "never
// more than about 300 words", so a one-line beat stays a one-line beat.

import { REPLY_LENGTH_CHOICES, replyLengthPhrase, replyLengthStep } from "@/lib/prompts/composer";
import { cn } from "@/lib/utils";

export function ReplyLengthPicker({
  value,
  onPick,
  busy = false,
  showDefault = false,
  defaultValue = 0,
  idPrefix = "reply-length",
}: {
  /** The saved cap in visible tokens; `null` = inherit the account default
   *  (only meaningful with `showDefault`). */
  value: number | null;
  /** Commits immediately — one tap, one save. `null` = clear the override. */
  onPick: (value: number | null) => void;
  busy?: boolean;
  /** Render the leading "Default" pill (the per-chat surface). */
  showDefault?: boolean;
  /** What "Default" resolves to, for the caption. */
  defaultValue?: number;
  idPrefix?: string;
}) {
  const inherits = showDefault && value === null;
  // The pill that is checked is the STEP the saved value resolves into, so a
  // legacy stored 300 shows as "200" rather than as nothing checked — the picker
  // reports behaviour, never a value it cannot express.
  const active = inherits ? null : replyLengthStep(value ?? defaultValue);
  // Sentence-cased and self-contained: the group is already labelled "Reply
  // length", so a "Most words per reply." prefix in front of "at most about 700
  // words" just says it twice.
  const caption = inherits
    ? `Following your default — ${replyLengthPhrase(defaultValue)}.`
    : active && active.words > 0
      ? `At most about ${active.words} words per reply · ${active.tokens.toLocaleString("en-US")}-token cap.`
      : "No word limit — the character stops when the scene does.";

  return (
    <div className="flex flex-col gap-2">
      <span
        role="radiogroup"
        aria-label="Reply length"
        className="inline-flex flex-wrap overflow-hidden rounded-[9px] border"
      >
        {showDefault ? (
          <button
            type="button"
            role="radio"
            aria-checked={inherits}
            disabled={busy}
            onClick={() => onPick(null)}
            className={cn(pill, inherits ? pillOn : pillOff)}
          >
            Default
          </button>
        ) : null}
        {REPLY_LENGTH_CHOICES.map((choice) => {
          const checked = active !== null && active.tokens === choice.tokens;
          return (
            <button
              key={choice.tokens}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={busy}
              onClick={() => onPick(choice.tokens)}
              className={cn(pill, checked ? pillOn : pillOff)}
            >
              {choice.words > 0 ? choice.words : "Max"}
            </button>
          );
        })}
      </span>
      <p id={`${idPrefix}-hint`} className="text-xs text-muted-foreground">
        {caption}
      </p>
    </div>
  );
}

// Same pill shape as the creator's cap picker (ideas/creator-spark.tsx) — the
// app has ONE segmented-control look and this is it.
const pill = "px-3.5 py-1.5 text-xs transition-colors pointer-coarse:min-h-11 disabled:opacity-60";
const pillOn =
  "bg-primary/[0.18] font-semibold text-foreground shadow-[inset_0_0_0_1.5px_hsl(var(--primary))]";
const pillOff = "bg-card text-muted-foreground hover:text-foreground";
