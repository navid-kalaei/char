"use client";

// Client-side token counters. Counting happens SERVER-side (POST /api/tokens
// and /api/tokens/context) under the active connection's model — real
// tokenizers are multi-MB vocab tables that have no business in the browser
// bundle. Everything here debounces and drops stale responses, so typing
// stays smooth and counts never regress to an older keystroke.

import { useEffect, useRef, useState } from "react";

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
    if (parsed.length === 0) {
      setState(IDLE);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/tokens", {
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

  return state;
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
}

/**
 * Live counter for the prompt the next turn would send: total composed tokens
 * vs the model's context window (or the configured budget when the window is
 * unknown). Refreshes on draft edits (debounced) and whenever a turn lands;
 * paused while a reply is streaming.
 */
export function ContextTokenMeter({
  characterId,
  chatId,
  draft,
  messageCount,
  paused,
}: {
  characterId: string;
  chatId: string;
  draft: string;
  /** Bump on new turns so the meter refreshes after a reply lands. */
  messageCount: number;
  paused: boolean;
}) {
  const [data, setData] = useState<ContextTokens | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (paused) return;
    const mySeq = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/tokens/context", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ characterId, chatId, draft }),
        });
        if (!res.ok) return;
        const d = (await res.json()) as ContextTokens;
        if (seq.current !== mySeq) return;
        setData(d);
      } catch {
        // Keep the last good reading.
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [characterId, chatId, draft, messageCount, paused]);

  if (!data) return null;
  const window = data.modelContextLimit ?? data.budgetLimit;
  const nearLimit = window > 0 && data.total / window > 0.9;
  return (
    <span
      data-testid="context-token-meter"
      title={
        `Prompt: ${data.total.toLocaleString()} tokens` +
        ` · window: ${window.toLocaleString()}` +
        ` · reply reserve: ${data.reservedReply.toLocaleString()}` +
        ` · tokenizer: ${data.tokenizer}` +
        (data.exact ? "" : " (estimate)")
      }
      className={
        "tabular-nums " + (nearLimit ? "text-amber-500" : "text-muted-foreground")
      }
    >
      {data.exact ? "" : "≈"}
      {data.total.toLocaleString()} / {window.toLocaleString()} tokens ·{" "}
      {data.remaining.toLocaleString()} left
    </span>
  );
}
