// The pure lorebook keyword-matching engine — no DB, no I/O.
//
// Split out of ./lorebooks (which owns the user-scoped CRUD/store) so the hot
// inference path (prompt-composer → selectEntries) depends only on these pure
// functions and not on the store's drizzle/db imports. Store-side callers that
// need `clampProbability` import it back from here, so the clamp has exactly one
// definition. Behaviour is unchanged from when this lived in ./lorebooks.
//
// Covered by scripts/lorebook-matching-tests.ts (npm run test:lorebook-matching).

import {
  SELECTIVE_LOGIC,
  type Lorebook,
  type LorebookEntry,
} from "@/lib/lorebooks/lorebook-types";
import { estimateTokens } from "@/lib/prompts/tokens";
import type { TokenizerId } from "@/lib/prompts/tokenizer";

export function clampProbability(p: number | undefined): number {
  const n = Number(p);
  if (!Number.isFinite(n)) return 100;
  return Math.min(100, Math.max(0, Math.floor(n)));
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Detects ST-style `/pattern/flags` regex keys (e.g. `/lord \w+/i`). */
function parseRegexKey(key: string): { source: string; flags: string } | null {
  const m = /^\/(.+)\/([a-z]*)$/i.exec(key.trim());
  if (!m) return null;
  return { source: m[1] ?? "", flags: m[2] ?? "" };
}

function matchesKey(haystack: string, key: string, caseInsensitive: boolean, wholeWord: boolean): boolean {
  if (!key) return false;
  // Native regex key — used verbatim (its own flags win; add unicode + i hint).
  const rx = parseRegexKey(key);
  if (rx) {
    try {
      const flags = rx.flags.includes("u") ? rx.flags : rx.flags + "u";
      return new RegExp(rx.source, flags).test(haystack);
    } catch {
      // Malformed regex → fall through to literal handling below.
    }
  }
  const pattern = wholeWord
    ? `(^|[^\\p{L}\\p{N}_])${escapeRegex(key)}(?=$|[^\\p{L}\\p{N}_])`
    : escapeRegex(key);
  const flags = caseInsensitive ? "iu" : "u";
  try {
    return new RegExp(pattern, flags).test(haystack);
  } catch {
    return haystack.toLowerCase().includes(key.toLowerCase());
  }
}

/** Evaluate secondary-key gating per the entry's boolean logic. */
function secondaryPass(window: string, entry: LorebookEntry): boolean {
  const keys = entry.secondaryKeys ?? [];
  if (keys.length === 0) return true;
  const logic = entry.selectiveLogic ?? SELECTIVE_LOGIC.AND_ANY;
  let anyMatch = false;
  let allMatch = true;
  for (const k of keys) {
    if (matchesKey(window, k, entry.caseInsensitive, entry.matchWholeWord)) {
      anyMatch = true;
    } else {
      allMatch = false;
    }
  }
  switch (logic) {
    case SELECTIVE_LOGIC.AND_ALL:
      return allMatch;
    case SELECTIVE_LOGIC.NOT_ALL:
      return !allMatch;
    case SELECTIVE_LOGIC.NOT_ANY:
      return !anyMatch;
    case SELECTIVE_LOGIC.AND_ANY:
    default:
      return anyMatch;
  }
}

/** Probability gate. Pure when useProbability is off (always passes). */
function probabilityPass(entry: LorebookEntry, roll: () => number): boolean {
  if (!entry.useProbability) return true;
  const p = clampProbability(entry.probability);
  if (p >= 100) return true;
  if (p <= 0) return false;
  return roll() * 100 < p;
}

export interface SelectOptions {
  /** Hard cap (tokens) on total injected world-info content. 0 = unlimited. */
  budgetTokens?: number;
  /** Injectable RNG for deterministic tests. Defaults to Math.random. */
  roll?: () => number;
  /** Active model id — entry costs count with its real tokenizer (see lib/tokenizer). */
  model?: string;
  /** Explicit tokenizer id (Item 13) — a managed turn's catalog tokenizer, wins
   * over sniffing `model` (a branded id no sniffer recognises). */
  tokenizer?: TokenizerId;
}

/**
 * Run keyword matching against the given conversation messages and return the
 * subset of entries that should be injected, ST-style:
 *  - constant entries always pass (subject to probability),
 *  - primary key must match within scanDepth recent messages,
 *  - secondary keys gate per the entry's boolean logic,
 *  - probability gate applies last,
 *  - a token budget caps total injected content (lowest priority dropped first).
 */
export function selectEntries(
  books: Lorebook[],
  recentTexts: string[],
  opts: SelectOptions = {}
): LorebookEntry[] {
  const roll = opts.roll ?? Math.random;
  const matched: LorebookEntry[] = [];
  for (const book of books) {
    for (const entry of book.entries) {
      if (!entry.enabled) continue;
      if (!entry.constant) {
        const window = recentTexts.slice(-entry.scanDepth).join("\n");
        if (!window) continue;
        const primaryHit = entry.keys.some((k) =>
          matchesKey(window, k, entry.caseInsensitive, entry.matchWholeWord)
        );
        if (!primaryHit) continue;
        if (!secondaryPass(window, entry)) continue;
      }
      if (!probabilityPass(entry, roll)) continue;
      matched.push(entry);
    }
  }
  // Sort high-priority first within each position bucket.
  matched.sort((a, b) => b.priority - a.priority);

  // Token budget: keep highest-priority entries until the cap is reached.
  const cap = opts.budgetTokens ?? 0;
  if (cap > 0) {
    const kept: LorebookEntry[] = [];
    let spent = 0;
    for (const e of matched) {
      const cost = estimateTokens(e.content, opts.model, opts.tokenizer);
      if (kept.length > 0 && spent + cost > cap) continue;
      kept.push(e);
      spent += cost;
    }
    return kept;
  }
  return matched;
}
