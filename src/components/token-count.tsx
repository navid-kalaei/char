"use client";

// Client-side token counters. Counting happens SERVER-side (POST /api/tokens
// and /api/tokens/context) under the active connection's model — real
// tokenizers are multi-MB vocab tables that have no business in the browser
// bundle. Everything here debounces and drops stale responses, so typing
// stays smooth and counts never regress to an older keystroke.

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useLocalStorage } from "usehooks-ts";
import { TOKENS_API, TOKENS_CONTEXT_API } from "@/lib/api-urls";
import { z } from "zod";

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

/** `/api/tokens/context`'s reading — parsed at the boundary, never cast (rule 4). */
const ContextTokensSchema = z.object({
  total: z.number(),
  remaining: z.number(),
  budgetLimit: z.number(),
  modelContextLimit: z.number().nullable(),
  reservedReply: z.number(),
  exact: z.boolean(),
  tokenizer: z.string(),
  model: z.string(),
  includedHistory: z.number(),
  condensed: z.boolean(),
});
type ContextTokens = z.infer<typeof ContextTokensSchema>;

/** Per-chat "the condensed note was acknowledged" flag. */
function condensedSeenKey(chatRef: string) {
  return `char:condensed-seen:${chatRef}`;
}

/** What the context surfaces read: the last good reading, whether the last
 *  fetch failed, and the condensed-note acknowledgement. */
export interface ContextTokensState {
  data: ContextTokens | null;
  /** "The last fetch failed" — distinct from "no reading yet" (rule 13). */
  failed: boolean;
  /** The chat outgrew the window and the note hasn't been acknowledged. */
  condensedUnseen: boolean;
  acknowledgeCondensed: () => void;
  /** Fetch again (the popover's failed state, audit A1). */
  retry: () => void;
}

/**
 * The chat's context reading (prompt vs window) for the composer readout, the
 * breakdown popover and the condensed notice — ONE fetch owner for all three.
 * The chat header used to carry this as an ⓘ button; it moved to the composer
 * (audit H3), because its real job is a rare note, not a header peer.
 *
 * Network: ONE request per landed turn (to learn the condensed state) plus one
 * per popover open (fresh numbers including the unsent draft). Never fetches
 * per keystroke.
 */
export function useContextTokens({
  characterRef,
  chatRef,
  draft,
  messageCount,
  paused,
  open,
}: {
  /** Humane refs (§10 A2) — the only ids `/api/tokens/context` accepts. */
  characterRef: string;
  chatRef: string;
  draft: string;
  /** Bump on new turns so the condensed state refreshes after a reply lands. */
  messageCount: number;
  paused: boolean;
  /** The breakdown popover is open — refetch with the draft. */
  open: boolean;
}): ContextTokensState {
  const [data, setData] = useState<ContextTokens | null>(null);
  // Without `failed` a first-load failure leaves `data` null forever and the
  // readout pulses "Counting…" with nothing ever arriving. Only surfaced when
  // there is no reading at all; once a count has landed a later hiccup keeps
  // showing it.
  const [failed, setFailed] = useState(false);
  // A chat switch must not keep showing the previous chat's count.
  const [prevChatRef, setPrevChatRef] = useState(chatRef);
  if (prevChatRef !== chatRef) {
    setPrevChatRef(chatRef);
    setData(null);
    setFailed(false);
  }
  // Per-chat acknowledgement, backed by localStorage. Absent = not yet seen.
  // (The old default was "1", which made the note unreachable.) No SSR flash:
  // the note also needs `data`, which only lands after hydration.
  const [condensedSeen, setCondensedSeen] = useLocalStorage(condensedSeenKey(chatRef), "", {
    serializer: (v) => v,
    deserializer: (v) => v,
    initializeWithValue: false,
  });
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
        const parsed = ContextTokensSchema.safeParse(await res.json());
        if (seq.current !== mySeq) return;
        if (!parsed.success) {
          setFailed(true);
          return;
        }
        setData(parsed.data);
        setFailed(false);
      } catch {
        // Keep the last good reading, but remember the miss so a first-load
        // failure renders as a failure instead of an endless "Counting…".
        if (seq.current === mySeq) setFailed(true);
      }
    })();
  });

  // Refresh once per landed turn — the cheap signal that drives the notice.
  useEffect(() => {
    if (!paused) loadContext(false);
  }, [characterRef, chatRef, messageCount, paused]);

  // Fresh numbers (including the unsent draft) when the popover opens, and
  // again on each Retry (`attempt`).
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (open) loadContext(true);
  }, [open, attempt]);

  return {
    data,
    failed,
    condensedUnseen: Boolean(data?.condensed) && condensedSeen !== "1",
    acknowledgeCondensed: () => setCondensedSeen("1"),
    retry: () => {
      // Back to "Counting…" while it runs, so the tap visibly did something.
      setFailed(false);
      setAttempt((n) => n + 1);
    },
  };
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** "≈1.4k / 8k" — prompt vs window ("≈" when the count is heuristic). */
export function formatContextReadout(data: ContextTokens): string {
  const windowTokens = data.modelContextLimit ?? data.budgetLimit;
  const fmt = (n: number) => compact.format(n).toLowerCase();
  return `${data.exact ? "" : "≈"}${fmt(data.total)} / ${fmt(windowTokens)}`;
}

/**
 * The composer hint-line readout: a quiet button that opens the breakdown.
 * A failed first fetch reads as unavailable — never as a number (rule 13).
 */
export function ContextReadout({
  ctx,
  open,
  onClick,
  className,
}: {
  ctx: ContextTokensState;
  open: boolean;
  onClick: () => void;
  className?: string;
}) {
  const text = ctx.data
    ? formatContextReadout(ctx.data)
    : ctx.failed
      ? "Context unavailable"
      : "Counting…";
  return (
    <button
      type="button"
      data-testid="context-readout"
      onClick={onClick}
      aria-expanded={open}
      aria-label={`Context details — ${text}`}
      title="Context details"
      className={cn(
        "shrink-0 rounded tabular-nums text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      {text}
    </button>
  );
}

/**
 * The context breakdown (prompt vs window, reply reserve, tokenizer). Opens
 * UPWARD from the composer — its parent must be `relative` (the anchor fills it).
 * On the shared popover (audit A2/L5): Escape, outside click and focus
 * behave like every other in-room popover. The primitive gives the content
 * role="dialog", which the room's Escape-exits-zen guard yields to.
 */
export function ContextPopover({
  ctx,
  open,
  onClose,
}: {
  ctx: ContextTokensState;
  open: boolean;
  onClose: () => void;
}) {
  const { data, failed } = ctx;
  const anchor = useRef<HTMLSpanElement>(null);
  const windowTokens = data ? (data.modelContextLimit ?? data.budgetLimit) : 0;
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        // The readout toggles itself; without this its press would close the
        // popover and its click reopen it.
        const target = details.event.target;
        if (
          details.reason === "outside-press" &&
          target instanceof Element &&
          target.closest('[data-testid="context-readout"]')
        ) {
          details.cancel();
          return;
        }
        onClose();
      }}
    >
      {/* Two doors open it (the hint-line readout, the ⋯ row), so neither is
          the Trigger: it anchors to the composer box instead. */}
      <span ref={anchor} aria-hidden className="pointer-events-none absolute inset-0" />
      <PopoverContent
        anchor={anchor}
        data-testid="context-token-meter"
        aria-label="Context"
        side="top"
        align="end"
        sideOffset={8}
        // ph-no-capture: the content portals to <body>, out of the room's block.
        className="ph-no-capture w-60 bg-card p-3 text-left text-xs text-card-foreground shadow-lg"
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
          <div role="alert" className="flex items-center gap-2 text-muted-foreground">
            <span className="min-w-0 flex-1">Couldn’t load the context breakdown.</span>
            <button
              type="button"
              onClick={ctx.retry}
              data-testid="context-retry"
              className="shrink-0 font-medium text-primary underline-offset-2 hover:underline"
            >
              Retry
            </button>
          </div>
        ) : (
          <p className="text-muted-foreground">Counting…</p>
        )}
        {data && !data.exact ? (
          <p className="mt-2 text-muted-foreground/70">Counts are approximate for this model.</p>
        ) : null}
        {data?.condensed ? (
          <p className="mt-2 border-t pt-2 text-muted-foreground">
            ✦ Older scenes are condensed into memory automatically, so the story can keep going.
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * One line above the composer once the chat outgrows the window. Framed as the
 * app working ("condensed"), not a warning — the composer already handles
 * overflow (summary + budget trimming) on its own.
 */
export function ContextCondensedNotice({
  onDetails,
  onDismiss,
}: {
  onDetails: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      role="status"
      data-testid="context-condensed-notice"
      className="flex items-center gap-2 px-4 py-1.5 text-xs text-muted-foreground"
    >
      <span aria-hidden>✦</span>
      <span className="min-w-0 flex-1 truncate">
        Older scenes are condensed into memory so the story can keep going.
      </span>
      <button
        type="button"
        onClick={onDetails}
        className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline"
      >
        Details
      </button>
      <IconButton aria-label="Dismiss" title="Dismiss" onClick={onDismiss} className="h-6 w-6">
        <X className="h-3.5 w-3.5" aria-hidden />
      </IconButton>
    </div>
  );
}
