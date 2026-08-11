"use client";

// The studio thread — the conversation IS the history of what was made. Every
// error/moderation state renders as an in-thread assistant message with chips
// (no toasts, no modals): platform failure → "nothing was charged" + Retry;
// content decline → conversational + ✨ Rephrase (two-strike: the assistant's
// own 2 safe-direction chips take over); post-gen refusal → presented as a
// platform failure, never a user violation.

import { useEffect, useRef, useState } from "react";
import { RotateCcw, Sparkles } from "lucide-react";
import { PendingImageTile } from "@/components/images/image-library";
import { cn } from "@/lib/utils";
import type { StudioTurnWire } from "@/lib/studio/studio-schema";

/** "taking longer than usual…" appears under spinner tiles after this long. */
const SLOW_HINT_MS = 10_000;

const ASSISTANT_BUBBLE =
  "max-w-[92%] self-start rounded-xl rounded-bl-sm bg-card px-3 py-2 text-[13px] leading-relaxed";
const CHIP =
  "inline-flex min-h-8 items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-11";

function trailingContentDeclines(turns: StudioTurnWire[], upToIndex: number): number {
  let n = 0;
  for (let i = upToIndex; i >= 0; i--) {
    const t = turns[i];
    if (t && t.status === "declined" && t.assistant?.decline === "content") n += 1;
    else break;
  }
  return n;
}

/** One spinner row that grows a "taking longer…" caption after 10s. The
 *  caller remounts it per count change (key={count}), so the timer state
 *  resets without a sync setState in the effect. */
function PendingTiles({ count }: { count: number }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), SLOW_HINT_MS);
    return () => clearTimeout(t);
  }, []);
  if (count <= 0) return null;
  return (
    <div className="flex flex-col gap-1 self-start">
      <div className="flex gap-1.5">
        {Array.from({ length: count }, (_, i) => (
          <span key={i} className="w-14">
            <PendingImageTile />
          </span>
        ))}
      </div>
      {slow ? (
        <span className="text-[11px] text-muted-foreground">taking longer than usual…</span>
      ) : null}
    </div>
  );
}

/** Ghost tiles for a queued (unpaid) turn — dashes, no spinner: nothing runs. */
function GhostTiles({ count }: { count: number }) {
  return (
    <div className="flex gap-1.5 self-start" aria-hidden>
      {Array.from({ length: Math.max(1, count) }, (_, i) => (
        <span
          key={i}
          className="aspect-[3/4] w-14 rounded-9 border-2 border-dashed border-border/60 bg-muted/20 opacity-60"
        />
      ))}
    </div>
  );
}

export function StudioThread({
  characterName,
  descriptionSnippet,
  turns,
  sendingText,
  pendingByTurn,
  onSelectImage,
  onRetryImages,
  onResend,
  onChip,
  onTopUp,
}: {
  characterName: string;
  descriptionSnippet: string;
  turns: StudioTurnWire[];
  sendingText: string | null;
  pendingByTurn: Readonly<Record<string, number>>;
  onSelectImage: (id: string) => void;
  /** Retry a ready turn's missing images (platform-failure Retry chip). */
  onRetryImages: (turnId: string) => void;
  /** Re-send a failed turn's text as a fresh turn (assistant-failure Retry). */
  onResend: (text: string) => void;
  /** Seed the composer with a chip's text. */
  onChip: (text: string) => void;
  onTopUp: () => void;
}) {
  // Pin to the latest turn: scroll on thread growth, not on every image tick.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const growthKey = turns.length + (sendingText ? 1 : 0);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [growthKey]);

  return (
    <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {turns.length === 0 && !sendingText ? (
        <div className={ASSISTANT_BUBBLE}>
          <p>
            I can put {characterName} anywhere
            {descriptionSnippet ? " — their world gives me plenty to work with" : ""}. Describe
            the first image, or start with a portrait.
          </p>
          <div className="mt-2">
            <button
              type="button"
              onClick={() => onChip(`A striking portrait of ${characterName}`)}
              className={cn(CHIP, "border-remix/40 bg-remix/10 text-remix hover:bg-remix/20")}
            >
              ✦ Make a portrait
            </button>
          </div>
        </div>
      ) : null}

      {turns.map((turn, i) => {
        const pending = pendingByTurn[turn.id] ?? 0;
        const missing = turn.imagesRequested - turn.images.length;
        const failed = turn.failures.length > 0;
        const strikes = trailingContentDeclines(turns, i);
        return (
          <div key={turn.id} className="flex flex-col gap-2">
            <div className="max-w-[92%] self-end rounded-xl rounded-br-sm bg-primary/15 px-3 py-2 text-[13px] leading-relaxed">
              {turn.userText}
            </div>

            {turn.status === "queued" ? (
              <>
                <div className={ASSISTANT_BUBBLE}>
                  Got it — I&rsquo;m ready to make this one, but your balance ran out. Top up
                  and I&rsquo;ll generate it right away.
                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={onTopUp}
                      className={cn(CHIP, "border-primary/50 bg-primary/10 text-primary hover:bg-primary/20")}
                    >
                      ✦ Top up &amp; generate
                    </button>
                  </div>
                </div>
                <GhostTiles count={turn.imagesRequested} />
              </>
            ) : null}

            {turn.status === "failed" ? (
              <div className={ASSISTANT_BUBBLE}>
                {turn.failures.some((f) => f.code === "payment_timeout") ? (
                  <p>That top-up never arrived, so I let this one go — nothing was charged.</p>
                ) : (
                  <p>That one failed on my end — nothing was charged. Want me to try again?</p>
                )}
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => onResend(turn.userText)}
                    className={cn(CHIP, "text-foreground hover:bg-accent")}
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden /> Retry
                  </button>
                </div>
              </div>
            ) : null}

            {turn.assistant?.reply && turn.status !== "failed" ? (
              <div className={ASSISTANT_BUBBLE}>
                <p>{turn.assistant.reply}</p>
                {turn.status === "declined" ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {strikes >= 2 ? (
                      // Two-strike rule: no retry loop — the assistant's two
                      // concrete safe directions take the chip row over.
                      turn.assistant.chips.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          onClick={() => onChip(chip)}
                          className={cn(CHIP, "border-remix/40 text-remix hover:bg-remix/10")}
                        >
                          <Sparkles className="h-3 w-3" aria-hidden /> {chip}
                        </button>
                      ))
                    ) : (
                      <button
                        type="button"
                        onClick={() => onChip(turn.userText)}
                        className={cn(CHIP, "border-remix/40 text-remix hover:bg-remix/10")}
                      >
                        <Sparkles className="h-3 w-3" aria-hidden /> Rephrase &amp; retry
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}

            {turn.images.length > 0 || pending > 0 ? (
              <div className="flex flex-wrap gap-1.5 self-start">
                {turn.images.map((img) => (
                  <button
                    key={img.id}
                    type="button"
                    onClick={() => onSelectImage(img.id)}
                    aria-label="Open image"
                    className="w-14 overflow-hidden rounded-9 border transition-shadow hover:shadow-md"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route */}
                    <img src={img.url} alt="" className="aspect-[3/4] w-full object-cover" />
                  </button>
                ))}
              </div>
            ) : null}
            <PendingTiles key={pending} count={pending} />

            {/* Generation-level failure on a delivered-short turn: platform-
                failure framing (screen refusals included — never a violation). */}
            {turn.status === "ready" && failed && missing > 0 && pending === 0 ? (
              <div className={ASSISTANT_BUBBLE}>
                <p>
                  {turn.failures.some((f) => f.code === "screen_refused")
                    ? "That one didn't come out usable — nothing was charged."
                    : "That one failed on my end — nothing was charged. Want me to try again?"}
                </p>
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => onRetryImages(turn.id)}
                    className={cn(CHIP, "text-foreground hover:bg-accent")}
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden /> Retry
                  </button>
                </div>
              </div>
            ) : null}

            {turn.assistant?.lowBalanceAside ? (
              <div className="self-start rounded-xl border border-dashed border-warning/50 px-3 py-2 text-xs text-warning">
                Heads up — about 2 more images on this balance.
              </div>
            ) : null}
          </div>
        );
      })}

      {sendingText ? (
        <div className="flex flex-col gap-2">
          <div className="max-w-[92%] self-end rounded-xl rounded-br-sm bg-primary/15 px-3 py-2 text-[13px] leading-relaxed opacity-80">
            {sendingText}
          </div>
          <div className={cn(ASSISTANT_BUBBLE, "text-muted-foreground")} role="status">
            …
          </div>
        </div>
      ) : null}
    </div>
  );
}
