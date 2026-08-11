"use client";

// The studio composer — input + send, nothing else (the ⚙ pill owns every
// setting). Markup follows the chat composer (chat-panel.tsx) so Send is the
// same round blue button. Zero balance morphs Send into ✦ TOP UP but NEVER
// disables the field: typing stays free, and sending still submits (the server
// queues the turn) before opening the top-up sheet.

import { useState } from "react";
import { ArrowUp, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { cn } from "@/lib/utils";

/** Default seeds shown before the assistant offers its own (✨) chips. */
const DEFAULT_CHIPS = ["More like this", "Change the outfit", "New scene"];

export function StudioComposer({
  onSend,
  sending,
  chips,
  aiChips,
  zeroBalance,
  onTopUp,
  seed,
  onSeedConsumed,
}: {
  onSend: (text: string) => Promise<{ ok: boolean; message?: string }>;
  sending: boolean;
  /** Assistant-offered chips from the latest turn (✨-marked, violet). */
  chips: string[];
  aiChips: boolean;
  zeroBalance: boolean;
  onTopUp: () => void;
  /** Text pushed into the field from outside (a tapped chip elsewhere). */
  seed?: string;
  onSeedConsumed?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const coarse = useCoarsePointer();

  // Render-time seed adoption (no effect): a chip tap elsewhere lands here.
  const [prevSeed, setPrevSeed] = useState<string | undefined>(undefined);
  if (seed !== prevSeed) {
    setPrevSeed(seed);
    if (seed) {
      setDraft(seed);
      onSeedConsumed?.();
    }
  }

  const shownChips = chips.length > 0 ? chips : DEFAULT_CHIPS;
  const showAiMark = chips.length > 0 && aiChips;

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
    if (zeroBalance) onTopUp();
  }

  return (
    <div
      className="flex-none border-t p-3"
      style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto flex w-full flex-col gap-2">
        <div className="flex flex-wrap gap-1.5">
          {shownChips.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => setDraft(chip)}
              className={cn(
                "min-h-8 rounded-full border px-3 py-1 text-xs transition-colors pointer-coarse:min-h-11",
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
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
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
            placeholder="Describe the image…"
            aria-label="Describe the image"
            className="max-h-[160px] min-h-[44px] resize-none overflow-y-auto"
          />
          {zeroBalance ? (
            <Button
              onClick={() => (draft.trim() ? void send(draft) : onTopUp())}
              aria-label="Top up"
              title="Top up"
              className="h-11 shrink-0 rounded-full px-4"
            >
              ✦ Top up
            </Button>
          ) : (
            <Button
              onClick={() => void send(draft)}
              disabled={!draft.trim() || sending}
              aria-label="Send message"
              title="Send"
              className="h-11 w-11 shrink-0 rounded-full p-0"
            >
              {sending ? (
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
              ) : (
                <ArrowUp className="h-5 w-5" aria-hidden />
              )}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
