"use client";

// The studio composer — input + send, nothing else (the ⚙ pill owns every
// setting). Markup follows the chat composer (chat-panel.tsx) so Send is the
// same round blue button. Zero balance morphs Send into ✦ TOP UP but NEVER
// disables the field: typing stays free, and sending still submits (the server
// queues the turn) before opening the top-up sheet.

import { useEffect, useRef, useState } from "react";
import { Loader2, SendHorizontal, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { sampleSuggestionChips } from "@/lib/studio/suggestion-chips";
import { cn } from "@/lib/utils";
import type { StudioReference } from "@/components/studio/use-studio-thread";

/** At most this many suggestion chips render, whatever the source offers. */
const MAX_CHIPS = 2;

/** What an empty send means while a reference is armed: a pure variation.
 *  Sent as the turn's real user text (no wire/schema special-casing) — it
 *  reads honestly in the thread and tells the assistant exactly that. */
const ANOTHER_TAKE_TEXT = "Another take";

export function StudioComposer({
  onSend,
  sending,
  chips,
  defaultChips,
  aiChips,
  zeroBalance,
  onTopUp,
  seed,
  onSeedConsumed,
  reference,
  onClearReference,
}: {
  onSend: (text: string) => Promise<{ ok: boolean; message?: string }>;
  sending: boolean;
  /** Assistant-offered chips (✨-marked, violet) — decline-only: the two safe
   *  directions. Empty otherwise; the weighted list owns the row. */
  chips: string[];
  /** Server-sampled prompts (suggestion-chips.ts) — the INITIAL pair only, so
   *  SSR and hydration agree; every successful send resamples client-side.
   *  Pass [] on first run, where the thread's suggestion stack owns the chips
   *  and the composer is input + send only (hi-fi v3 §04). */
  defaultChips: string[];
  aiChips: boolean;
  zeroBalance: boolean;
  onTopUp: () => void;
  /** Text pushed into the field from outside (a tapped chip elsewhere). */
  seed?: string;
  onSeedConsumed?: () => void;
  /** ↪ Reference: ONE pending chip (a single nullable slot — a new pick
   *  replaces it upstream, never stacks). */
  reference?: StudioReference | null;
  onClearReference?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Initial pair comes from the SERVER sample (hydration-safe); every
  // successful send draws a fresh pair client-side so the row keeps moving.
  const [fallbackChips, setFallbackChips] = useState(defaultChips);
  const coarse = useCoarsePointer();

  // Render-time seed adoption for the composer's OWN state (a chip tap
  // elsewhere lands here) — the sanctioned React pattern, no extra render/
  // flash. Notifying the PARENT that the seed was consumed is deferred to an
  // effect: calling a parent setter (onSeedConsumed → setComposerSeed)
  // synchronously during THIS render is what React's "Cannot update a
  // component while rendering a different component" warning flags. The ref
  // (not state) makes the notification fire exactly once per distinct seed,
  // independent of how often onSeedConsumed's identity churns.
  const [prevSeed, setPrevSeed] = useState<string | undefined>(undefined);
  if (seed !== prevSeed) {
    setPrevSeed(seed);
    if (seed) setDraft(seed);
  }
  const consumedSeedRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (seed && consumedSeedRef.current !== seed) {
      consumedSeedRef.current = seed;
      onSeedConsumed?.();
    }
  }, [seed, onSeedConsumed]);

  // An active reference IS the suggestion ("more like this image") — the
  // seed-text chips would only compete with it for space and attention.
  const shownChips = (reference ? [] : chips.length > 0 ? chips : fallbackChips).slice(
    0,
    MAX_CHIPS,
  );
  const showAiMark = chips.length > 0 && aiChips;

  // Reference armed + nothing typed = the one-tap "just roll again" state.
  // Deliberately BUTTON-only (Enter on an empty field stays a no-op): a paid
  // generation should never fire off a habitual keystroke.
  const emptyTake = reference != null && draft.trim() === "";

  async function send(text: string) {
    const value = text.trim();
    if (!value || sending) return;
    setError(null);
    setDraft("");
    const res = await onSend(value);
    if (!res.ok) {
      setDraft(value); // keep the message — nothing was persisted
      setError(res.message ?? "Couldn't send that.");
      return;
    }
    setFallbackChips(sampleSuggestionChips());
    if (zeroBalance) onTopUp();
  }

  return (
    <div
      className="flex-none border-t p-3"
      style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto flex w-full flex-col gap-2">
        {shownChips.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
          {shownChips.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => setDraft(chip)}
              className={cn(
                "min-h-8 rounded-full border px-3 py-1.5 text-left text-xs leading-snug transition-colors pointer-coarse:min-h-9",
                showAiMark
                  ? "border-remix/40 text-remix hover:bg-remix/10"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {showAiMark ? (
                <Sparkles className="mr-1 inline h-3 w-3" aria-hidden />
              ) : null}
              {chip}
            </button>
          ))}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        {reference ? (
          <div className="flex">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-remix/40 bg-remix/10 py-0.5 pl-0.5 pr-1 text-xs font-medium text-remix">
              {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route */}
              <img
                src={reference.tileUrl}
                alt=""
                className="h-6 w-6 rounded-full object-cover"
              />
              <Sparkles className="h-3 w-3" aria-hidden />
              More like this
              <button
                type="button"
                aria-label="Remove reference image"
                onClick={() => onClearReference?.()}
                className="ml-0.5 rounded-full p-0.5 transition-colors hover:bg-remix/20 pointer-coarse:p-1.5"
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </span>
          </div>
        ) : null}
        <div className="flex items-end gap-2">
          <Textarea
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !coarse) {
                e.preventDefault();
                void send(draft);
              }
            }}
            placeholder={reference ? "What should change? Or just send" : "Describe the image…"}
            aria-label="Describe the image"
            className="max-h-[160px] min-h-[44px] resize-none overflow-y-auto"
          />
          {zeroBalance ? (
            <Button
              onClick={() =>
                draft.trim() || emptyTake
                  ? void send(draft.trim() ? draft : ANOTHER_TAKE_TEXT)
                  : onTopUp()
              }
              aria-label="Top up"
              title="Top up"
              className="h-11 shrink-0 rounded-full px-4"
            >
              ✦ Top up
            </Button>
          ) : (
            // ONE constant send button — the standard paper-plane glyph on
            // every breakpoint, matching the chat composer (owner call
            // 2026-08-13: icon, never wording). An armed reference with an
            // empty field just ENABLES it (an empty send = another take).
            <Button
              onClick={() => void send(emptyTake ? ANOTHER_TAKE_TEXT : draft)}
              disabled={(!draft.trim() && !emptyTake) || sending}
              aria-label={emptyTake ? "Send — another take of the reference image" : "Send message"}
              title={emptyTake ? "Another take" : "Send"}
              className="h-11 w-11 shrink-0 rounded-full p-0"
            >
              {sending ? (
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
              ) : (
                <SendHorizontal className="h-5 w-5" aria-hidden />
              )}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
