"use client";

// Client-side token counters. Counting happens SERVER-side (POST /api/tokens
// and /api/tokens/context) under the active connection's model — real
// tokenizers are multi-MB vocab tables that have no business in the browser
// bundle. Everything here debounces and drops stale responses, so typing
// stays smooth and counts never regress to an older keystroke.

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useLocalStorage } from "usehooks-ts";
import { TOKENS_API, TOKENS_CONTEXT_API } from "@/lib/api-urls";

interface TokenCountsState {
  /** Token counts aligned with the input texts; null until the first response. */
  counts: number[] | null;
  /** True when a real tokenizer counted (vs the char/4 heuristic). */
  exact: boolean;
  tokenizer: string | null;
}

const IDLE: TokenCountsState = { counts: null, exact: false, tokenizer: null };

/**
 * Batched, debounced token counts for a list of texts (one request per form,
 * not per field). Pass an empty array to pause counting entirely.
 */
export function useTokenCounts(texts: string[]): TokenCountsState {
  const [state, setState] = useState<TokenCountsState>(IDLE);
  // Serialise so the effect re-runs on content change, not array identity.
  const key = JSON.stringify(texts);
  const seq = useRef(0);

  useEffect(() => {
    const mySeq = ++seq.current;
    const parsed = JSON.parse(key) as string[];
    // Nothing to count — the hook returns IDLE directly (see below), so the
    // effect just bumps the sequence to drop any in-flight response and bails.
    if (parsed.length === 0) return;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(TOKENS_API, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ texts: parsed }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          counts: number[];
          exact: boolean;
          tokenizer: string;
        };
        // A newer keystroke superseded this request — drop it.
        if (seq.current !== mySeq) return;
        setState({ counts: data.counts, exact: data.exact, tokenizer: data.tokenizer });
      } catch {
        // Network hiccup: keep showing the previous count.
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [key]);

  // Paused (no texts) → IDLE without routing through an effect setState.
  return texts.length === 0 ? IDLE : state;
}

/** Small "123 tokens" badge ("≈" prefix when the count is heuristic). */
export function TokenBadge({
  tokens,
  exact,
}: {
  tokens: number | null | undefined;
  exact: boolean;
}) {
  if (tokens == null) return null;
  return (
    <span className="text-xs tabular-nums text-muted-foreground">
      {exact ? "" : "≈"}
      {tokens.toLocaleString()} tokens
    </span>
  );
}

interface ContextTokens {
  total: number;
  remaining: number;
  budgetLimit: number;
  modelContextLimit: number | null;
  reservedReply: number;
  exact: boolean;
  tokenizer: string;
  model: string;
  includedHistory: number;
  condensed: boolean;
}

/** Per-chat "the condensed note was acknowledged" flag. */
function condensedSeenKey(chatRef: string) {
  return `char:condensed-seen:${chatRef}`;
}

/**
 * Quiet replacement for the old always-on token countdown. Renders a small
 * info button (sized to sit beside the chat ⋯ menu); the full breakdown
 * (prompt vs window, reply reserve, tokenizer) lives in a popover for those
 * who want it. The only ambient signal is a one-time notification dot once the
 * chat outgrows the window — the popover explains it as the app working
 * ("older scenes condensed"), not a warning, because the composer already
 * handles overflow (summary + budget trimming) on its own. Opening the popover
 * acknowledges the dot for this chat.
 *
 * Network: ONE request per landed turn (to learn the condensed state) plus one
 * per popover open (fresh numbers including the unsent draft). Never fetches
 * per keystroke.
 */
export function ContextInfoButton({
  characterRef,
  chatRef,
  draft,
  messageCount,
  paused,
  className,
}: {
  /** Humane refs (§10 A2) — the only ids `/api/tokens/context` accepts. */
  characterRef: string;
  chatRef: string;
  draft: string;
  /** Bump on new turns so the condensed state refreshes after a reply lands. */
  messageCount: number;
  paused: boolean;
  /** Trigger styling — the mobile art header passes the scrim treatment its
   *  sibling controls use. */
  className?: string;
}) {
  const [data, setData] = useState<ContextTokens | null>(null);
  // "The last fetch failed" — distinct from "no reading yet" (rule 13). Without
  // it a first-load failure leaves `data` null forever and the popover pulses
  // "Counting…" with nothing ever arriving. Only surfaced when there is no
  // reading at all; once a count has landed a later hiccup keeps showing it.
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  // Per-chat "the condensed note was acknowledged" flag, backed by localStorage.
  // Server + first client render see "1" (dismissed → no dot), then the real
  // stored value is read after hydration. Re-keys automatically on chat switch.
  const [condensedSeen, setCondensedSeen] = useLocalStorage(condensedSeenKey(chatRef), "1", {
    serializer: (v) => v,
    deserializer: (v) => v,
    initializeWithValue: false,
  });
  const pillDismissed = condensedSeen === "1";
  const seq = useRef(0);
  // Read at fetch time, so draft edits never re-trigger the turn effect. Synced
  // in an effect (not during render) so render stays free of ref writes.
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  });

  // The fetch, reading the latest character/chat and (optionally) the draft via
  // its ref. Kept off the effects' reactive surface (useEffectEvent) so the two
  // effects below trigger on their own signals, not on this function's identity.
  const loadContext = useEffectEvent((withDraft: boolean) => {
    const mySeq = ++seq.current;
    void (async () => {
      try {
        const res = await fetch(TOKENS_CONTEXT_API, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            characterRef,
            chatRef,
            draft: withDraft ? draftRef.current : "",
          }),
        });
        if (!res.ok) {
          if (seq.current === mySeq) setFailed(true);
          return;
        }
        const d = (await res.json()) as ContextTokens;
        if (seq.current !== mySeq) return;
        setData(d);
        setFailed(false);
      } catch {
        // Keep the last good reading, but remember the miss so a first-load
        // failure renders as a failure instead of an endless "Counting…".
        if (seq.current === mySeq) setFailed(true);
      }
    })();
  });

  // Refresh once per landed turn — the cheap signal that drives the pill.
  useEffect(() => {
    if (!paused) loadContext(false);
  }, [characterRef, chatRef, messageCount, paused]);

  // Fresh numbers (including the unsent draft) when the popover opens.
  useEffect(() => {
    if (open) loadContext(true);
  }, [open]);

  function dismissPill() {
    setCondensedSeen("1");
  }

  const windowTokens = data ? (data.modelContextLimit ?? data.budgetLimit) : 0;
  const showDot = Boolean(data?.condensed) && !pillDismissed;

  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="sm"
        data-testid="context-info-button"
        aria-label="Context details"
        title="Context details"
        onClick={() => {
          if (!open && showDot) dismissPill();
          setOpen((o) => !o);
        }}
        className={cn("relative text-muted-foreground hover:text-foreground", className)}
      >
        <Info className="size-4" aria-hidden />
        {showDot ? (
          <span
            data-testid="context-condensed-dot"
            className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary"
            aria-hidden
          />
        ) : null}
      </Button>
      {open ? (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} aria-hidden />
          <div
            data-testid="context-token-meter"
            className="absolute right-0 z-20 mt-1 w-60 rounded-md border bg-card p-3 text-left text-xs text-card-foreground shadow-lg"
          >
            <p className="mb-2 font-medium">Context</p>
            {data ? (
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 tabular-nums text-muted-foreground">
                <dt>Prompt</dt>
                <dd className="text-right">
                  {data.exact ? "" : "≈"}
                  {data.total.toLocaleString()} tokens
                </dd>
                <dt>Window</dt>
                <dd className="text-right">{windowTokens.toLocaleString()}</dd>
                <dt>Reply reserve</dt>
                <dd className="text-right">{data.reservedReply.toLocaleString()}</dd>
              </dl>
            ) : failed ? (
              <p role="alert" className="text-muted-foreground">
                Couldn&apos;t load the context breakdown.
              </p>
            ) : (
              <p className="text-muted-foreground">Counting…</p>
            )}
            {data && !data.exact ? (
              <p className="mt-2 text-muted-foreground/70">
                Counts are approximate for this model.
              </p>
            ) : null}
            {data?.condensed ? (
              <p className="mt-2 border-t pt-2 text-muted-foreground">
                ✦ Older scenes are condensed into memory automatically, so the
                story can keep going.
              </p>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
