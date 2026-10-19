"use client";

// The studio thread — the conversation IS the history of what was made. Every
// error/moderation state renders as an in-thread assistant message with chips
// (no toasts, no modals): platform failure → "nothing was charged" + Retry;
// content decline → conversational + ✨ Rephrase (two-strike: the assistant's
// own 2 safe-direction chips take over); post-gen refusal → presented as a
// platform failure, never a user violation.

import { useEffect, useRef, useState } from "react";
import { CornerUpLeft, RotateCcw, Sparkles } from "lucide-react";
import { PendingImageTile } from "@/components/images/image-states";
import { cn } from "@/lib/utils";
import type { StudioTurnWire } from "@/lib/studio/studio-schema";
import type { StudioReference } from "@/components/studio/use-studio-thread";

/** "taking longer than usual…" appears under spinner tiles after this long. */
const SLOW_HINT_MS = 10_000;

const ASSISTANT_BUBBLE =
  "max-w-[92%] self-start rounded-xl rounded-bl-sm bg-card px-3 py-2 text-[13px] leading-relaxed";
const CHIP =
  "inline-flex min-h-8 items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-9";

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
/** "taking longer than usual…" — shown under the tile row once a pending
 *  generation has been in flight for SLOW_HINT_MS. Keyed by pending count at
 *  the call site so the timer restarts when a new batch starts. */
function SlowHint() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), SLOW_HINT_MS);
    return () => clearTimeout(t);
  }, []);
  if (!slow) return null;
  return <span className="text-[11px] text-muted-foreground">taking longer than usual…</span>;
}

/** The inline ↪ badge inside a sent user bubble: the reference this turn
 *  modifies. A thumbnail, not a chip — the ✕ lives only in the composer. */
function ReferenceBadge({ reference }: { reference: StudioReference }) {
  return (
    <span className="mb-1 flex items-center justify-end gap-1.5 text-[11px] font-medium text-remix">
      <CornerUpLeft className="h-3 w-3" aria-hidden />
      Reference
      {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route */}
      <img src={reference.tileUrl} alt="Reference image" className="h-8 w-8 rounded-5 object-cover" />
    </span>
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
  openerText,
  freeFirstImage,
  turns,
  sendingText,
  sendingRef,
  streamingReply,
  pendingByTurn,
  onSelectImage,
  onRetryImages,
  onResend,
  onChip,
  onTopUp,
  onReference,
}: {
  characterName: string;
  descriptionSnippet: string;
  /** LLM lore-hook opener text, once generated (slice 5) — null renders the
   *  deterministic fallback below unchanged. */
  openerText: string | null;
  /** True ONLY while an unspent free-first-image grant exists (server-derived,
   *  studio-free-grant.ts) — drives the first-run CTA's "free" copy/gradient. */
  freeFirstImage: boolean;
  turns: StudioTurnWire[];
  sendingText: string | null;
  /** The in-flight message's reference (optimistic bubble thumb). */
  sendingRef?: StudioReference | null;
  /** The in-flight turn's reply streaming in live (replaces the "…" bubble). */
  streamingReply?: string | null;
  pendingByTurn: Readonly<Record<string, number>>;
  onSelectImage: (id: string) => void;
  /** Retry a ready turn's missing images (platform-failure Retry chip). */
  onRetryImages: (turnId: string) => void;
  /** Re-send a failed turn's text as a fresh turn (assistant-failure Retry) —
   *  the turn's reference rides along or the retry silently drops it. */
  onResend: (text: string, reference?: StudioReference | null) => void;
  /** Seed the composer with a chip's text. */
  onChip: (text: string) => void;
  onTopUp: () => void;
  /** ↪ Ref on a thread thumb (hover-revealed; mobile uses the lightbox slot). */
  onReference?: (image: StudioReference) => void;
}) {
  // Pin to the latest turn: scroll on thread growth (and as the live reply
  // streams in), not on every image tick.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const growthKey = turns.length + (sendingText ? 1 : 0) + (streamingReply?.length ?? 0);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [growthKey]);

  return (
    <div ref={scrollRef} className="ph-no-capture flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {turns.length === 0 && !sendingText ? (
        <>
          <div className={ASSISTANT_BUBBLE}>
            <p>
              {openerText ?? (
                <>
                  I can put {characterName} anywhere
                  {descriptionSnippet ? " — their world gives me plenty to work with" : ""}. Describe
                  the first image, or start with a portrait.
                </>
              )}
            </p>
          </div>
          {/* The first-run suggestion stack (hi-fi v3 §04): the portrait CTA
              plus two plain scene chips, left-aligned UNDER the opener. Copy
              uses the character's name / "their" rather than a pronoun (no
              gender/pronoun field exists on a character card). */}
          <div className="flex flex-col items-start gap-2 self-start">
            {freeFirstImage ? (
              // The one gradient CTA in the app — reserved for this single "AI
              // action that is also genuinely free money" moment (design
              // gradient: violet → the action blue, soft violet glow).
              <button
                type="button"
                onClick={() => onChip(`A striking portrait of ${characterName}`)}
                className={cn(
                  CHIP,
                  "border-transparent bg-linear-135 from-[hsl(258_65%_56%)] to-[hsl(217_91%_56%)] font-bold text-white shadow-[0_8px_22px_hsl(258_65%_56%/0.3)] hover:opacity-90",
                )}
              >
                ✦ Make {characterName}’s portrait — free
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onChip(`A striking portrait of ${characterName}`)}
                className={cn(CHIP, "border-remix/40 bg-remix/10 text-remix hover:bg-remix/20")}
              >
                ✦ Make a portrait
              </button>
            )}
            <button
              type="button"
              onClick={() => onChip(`${characterName} in their world`)}
              className={cn(CHIP, "text-muted-foreground hover:bg-accent hover:text-foreground")}
            >
              {characterName} in their world
            </button>
            <button
              type="button"
              onClick={() => onChip(`A scene from ${characterName}'s story`)}
              className={cn(CHIP, "text-muted-foreground hover:bg-accent hover:text-foreground")}
            >
              A scene from {characterName}’s story
            </button>
          </div>
        </>
      ) : null}

      {turns.map((turn, i) => {
        const missing = turn.imagesRequested - turn.images.length;
        // Server-side work (queue runner / durable task) shows as spinner
        // tiles too — the wire's `filling` stands in for a local in-flight count.
        const pending = pendingByTurn[turn.id] ?? (turn.filling ? missing : 0);
        const balanceRanOut = turn.failures.some((f) => f.code === "insufficient_balance");
        const strikes = trailingContentDeclines(turns, i);
        return (
          <div key={turn.id} className="flex flex-col gap-2">
            <div className="max-w-[92%] self-end rounded-xl rounded-br-sm bg-primary/15 px-3 py-2 text-[13px] leading-relaxed">
              {turn.reference ? <ReferenceBadge reference={turn.reference} /> : null}
              {turn.userText}
            </div>

            {turn.status === "queued" ? (
              <>
                <div className={ASSISTANT_BUBBLE}>
                  Got it — I’m ready to make this one, but your balance ran out. Top up
                  and I’ll generate it right away.
                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={onTopUp}
                      className={cn(CHIP, "border-primary/50 bg-primary/10 text-primary hover:bg-primary/20")}
                    >
                      ✦ Top up & generate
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
                    onClick={() => onResend(turn.userText, turn.reference)}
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
                        <Sparkles className="h-3 w-3" aria-hidden /> Rephrase & retry
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}

            {turn.images.length > 0 || pending > 0 ? (
              <div className="flex flex-col gap-1 self-start">
                <div className="flex flex-wrap gap-1.5">
                {turn.images.map((img) => (
                  // The ↪ overlay is a SIBLING of the tile button (nested
                  // interactive elements are invalid) — hover reveals it;
                  // touch users get the same action in the lightbox slot.
                  <span key={img.id} className="group relative block w-14">
                    <button
                      type="button"
                      onClick={() => onSelectImage(img.id)}
                      aria-label="Open image"
                      className="w-full overflow-hidden rounded-9 border transition-shadow hover:shadow-md"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route */}
                      <img src={img.tileUrl} alt="" className="aspect-[3/4] w-full object-cover" />
                    </button>
                    {onReference ? (
                      <button
                        type="button"
                        aria-label="Generate more like this image"
                        title="More like this"
                        onClick={() => onReference(img)}
                        className="absolute right-1 top-1 z-10 rounded-full bg-remix-deep/90 p-1 text-white opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <CornerUpLeft className="h-3 w-3" aria-hidden />
                      </button>
                    ) : null}
                  </span>
                ))}
                {/* Pending tiles live in the SAME wrap row as delivered ones,
                    so a finished image never bumps the rest to a new line. */}
                {Array.from({ length: pending }, (_, i) => (
                  <span key={`pending-${i}`} className="w-14">
                    <PendingImageTile />
                  </span>
                ))}
                </div>
                {pending > 0 ? <SlowHint key={pending} /> : null}
              </div>
            ) : null}

            {/* A delivered-short turn with nothing in flight ALWAYS gets a way
                forward (audit ST-F2) — whatever cut it short: a platform failure
                (screen refusals included — never a violation), the wallet running
                dry mid-loop (ST-F3), or the tab leaving before the loop ran. */}
            {turn.status === "ready" && missing > 0 && pending === 0 ? (
              <div className={ASSISTANT_BUBBLE}>
                <p>
                  {balanceRanOut
                    ? "Your balance ran out before I could finish these — top up and I'll make the rest."
                    : turn.failures.some((f) => f.code === "screen_refused")
                      ? "That one didn't come out usable — nothing was charged."
                      : turn.failures.length > 0
                        ? "That one failed on my end — nothing was charged. Want me to try again?"
                        : "This one didn't finish — want me to pick it back up?"}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {balanceRanOut ? (
                    <button
                      type="button"
                      onClick={onTopUp}
                      className={cn(CHIP, "border-primary/50 bg-primary/10 text-primary hover:bg-primary/20")}
                    >
                      ✦ Top up
                    </button>
                  ) : null}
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
            {sendingRef ? <ReferenceBadge reference={sendingRef} /> : null}
            {sendingText}
          </div>
          {streamingReply ? (
            // The reply streaming in live — the FINAL turn replaces this bubble.
            <div className={ASSISTANT_BUBBLE} role="status">
              <p>{streamingReply}</p>
            </div>
          ) : (
            <div className={cn(ASSISTANT_BUBBLE, "text-muted-foreground")} role="status">
              …
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
