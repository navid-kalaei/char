// The SINGLE, canonical finish-reason vocabulary (Tier-1 fragility item #3).
//
// A completion's stop reason is safety- AND billing-critical: `content_filter` is
// the ENTIRE NSFW-refusal signal and `length` the ENTIRE truncation signal that
// `classifyExtraction` (entity-extraction.ts) keys off to HOLD the pointer and
// REFUND the wallet debit. Providers spell these inconsistently — OpenAI-style
// snake_case (`content_filter`, `tool_calls`, `max_tokens`), the Vercel AI SDK's
// own dash-style union (`content-filter`, `tool-calls`), and Anthropic-native
// stop reasons (`end_turn`, `max_tokens`, `refusal`). Before this module the
// mapping was hand-rolled in three places; an unrecognized spelling fell through
// to the "parsed cleanly" path → a HELD memory silently dropped AND a refund
// silently missed. That was a correctness bug, so the vocabulary is now a closed
// union with ONE normalizer and a loud log for anything it doesn't recognize.
//
// This module is server-only (it logs via report-error). It is intentionally NOT
// in protocol.ts, which must stay client-safe (zero server imports).

import { reportError } from "@/lib/report-error";

/**
 * The canonical, provider-agnostic stop reason. A closed 5-member union so every
 * branch consuming it is a compile error away from handling a new member.
 *
 *   stop           — finished normally.
 *   length         — truncated at the output cap → HOLD + recover partial objects.
 *   content_filter — provider refused / safety-blocked → HOLD + REFUND the debit.
 *   tool_calls     — stopped to emit tool calls (extraction doesn't use tools today).
 *   other          — anything else, INCLUDING absent/unknown. The SAFE default: it
 *                    must behave like `stop` (fall through to the parse), never
 *                    suppressing a refund or dropping a held memory.
 */
export type FinishReason = "stop" | "length" | "content_filter" | "tool_calls" | "other";

// Every known provider/SDK spelling → canonical. Keys are lowercased; the
// normalizer lowercases + trims before lookup. Grouped by the canonical target so
// adding a new provider's spelling is a one-line, obviously-correct edit.
const FINISH_REASON_MAP: Readonly<Record<string, FinishReason>> = {
  // → stop
  stop: "stop",
  end_turn: "stop", // Anthropic native
  stop_sequence: "stop", // Anthropic native (hit a stop string)
  eos: "stop",
  complete: "stop",
  // → length (truncated at the token cap)
  length: "length",
  max_tokens: "length", // Anthropic native
  model_length: "length",
  // → content_filter (refusal / safety block)
  content_filter: "content_filter", // OpenAI
  "content-filter": "content_filter", // Vercel AI SDK
  content_filtered: "content_filter", // seen from some OpenAI-compat proxies
  "content-filtered": "content_filter",
  refusal: "content_filter", // Anthropic native
  // → tool_calls
  tool_calls: "tool_calls", // OpenAI
  "tool-calls": "tool_calls", // Vercel AI SDK
  tool_use: "tool_calls", // Anthropic native
  function_call: "tool_calls", // legacy OpenAI
  // → other (explicit non-completion signals; NOT logged as unknown)
  error: "other", // Vercel AI SDK
  other: "other", // Vercel AI SDK
  unknown: "other", // Vercel AI SDK (SDK couldn't map the provider reason)
};

// Test-only seam for the "unknown → logged" assertion (see test:inference /
// test:memory). Mirrors the `__setTestStructuredModel` convention: a no-op in
// production, so the only logger there is `reportError`. Reset to `null` after use.
type UnknownLogger = (raw: string) => void;
const defaultLog: UnknownLogger = (raw) => {
  // Best-effort: a telemetry failure must NEVER propagate into the extraction
  // safety/billing path (this runs on the wallet-refund-deciding branch). Swallow.
  try {
    reportError("finish-reason", new Error(`Unknown provider finish reason: ${JSON.stringify(raw)}`), { raw });
  } catch {
    /* logging is best-effort — never let it break inference */
  }
};
let unknownLogger: UnknownLogger = defaultLog;
export function __setFinishReasonUnknownLogger(fn: UnknownLogger | null): void {
  if (process.env.NODE_ENV === "production") return;
  unknownLogger = fn ?? defaultLog;
}

/**
 * Map ANY provider or AI-SDK stop-reason spelling to the canonical {@link
 * FinishReason}. Accepts the SDK's dash-style values, raw provider snake_case, and
 * Anthropic-native reasons alike. Absent/empty input is a normal, silent `"other"`
 * (many responses simply omit it). A genuinely UNRECOGNIZED, non-empty spelling is
 * logged via report-error (so a new provider vocabulary surfaces instead of hiding)
 * and also returns the safe `"other"`. Pure aside from the best-effort log.
 */
export function normalizeFinishReason(raw: string | null | undefined): FinishReason {
  if (raw == null) return "other"; // absent is normal — do not log
  const key = raw.trim().toLowerCase();
  if (key === "") return "other";
  const mapped = FINISH_REASON_MAP[key];
  if (mapped) return mapped;
  // Unrecognized and non-empty: surface it, then fall back to the safe default.
  // The log is the whole point — it turns a NEW silent failure (dropped memory +
  // missed refund) into an observable event the next time a provider changes.
  unknownLogger(raw);
  return "other";
}
