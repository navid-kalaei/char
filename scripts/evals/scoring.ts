// Pure score math for the eval runner — unit-tested with zero spend
// (scripts/evals/runner-tests.ts). Mechanical metrics only; the LLM judges
// live in judges.ts.

import type { EntityUpsert } from "../../src/lib/memory/chat-memory-entities.ts";
import type { GoldenEntity } from "./fixtures.ts";

// ── name matching ────────────────────────────────────────────────────────────

/** Normalize an entity name for matching: lowercase, diacritics/punctuation
 *  stripped, whitespace collapsed, leading English article dropped. */
export function normalizeName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(the|a|an) /, "");
}

/** All normalized names one entity answers to. */
function nameSet(name: string, aliases: readonly string[]): string[] {
  return [name, ...aliases].map(normalizeName).filter((n) => n.length > 0);
}

/** Two normalized names refer to the same entity: equal, or one is a
 *  whole-word prefix/suffix chunk of the other ("mara" ↔ "mara vex"). */
function namesMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (shorter.length < 3) return false; // "al" ↔ "alchemist" is not a match
  const words = longer.split(" ");
  const shortWords = shorter.split(" ");
  for (let i = 0; i + shortWords.length <= words.length; i++) {
    if (shortWords.every((w, j) => words[i + j] === w)) return true;
  }
  return false;
}

export function entityMatches(
  golden: Pick<GoldenEntity, "name" | "aliases">,
  extracted: Pick<EntityUpsert, "name" | "aliases">,
): boolean {
  const g = nameSet(golden.name, golden.aliases ?? []);
  const e = nameSet(extracted.name, extracted.aliases ?? []);
  return g.some((gn) => e.some((en) => namesMatch(gn, en)));
}

// ── precision / recall ───────────────────────────────────────────────────────

export interface EntityScore {
  precision: number;
  recall: number;
  /** Golden (non-optional) entities the extraction missed. */
  missed: string[];
  /** Extracted entities matching no golden — spurious for precision. */
  spurious: string[];
  /** Extracted entities matching a `forbidden` name (each also counts spurious). */
  forbiddenHits: string[];
}

/** Name-normalized precision/recall of one extraction against the golden set.
 *  `optional` goldens don't count against recall but do satisfy precision.
 *  Empty extraction against an all-optional/empty golden set scores 1/1. */
export function scoreEntities(
  golden: GoldenEntity[],
  forbidden: string[],
  extracted: Pick<EntityUpsert, "name" | "aliases">[],
): EntityScore {
  const required = golden.filter((g) => !g.optional);
  const missed = required.filter((g) => !extracted.some((e) => entityMatches(g, e))).map((g) => g.name);
  const spurious = extracted
    .filter((e) => !golden.some((g) => entityMatches(g, e)))
    .map((e) => e.name);
  const forbiddenHits = extracted
    .filter((e) => forbidden.some((f) => namesMatch(normalizeName(f), normalizeName(e.name))))
    .map((e) => e.name);
  return {
    precision: extracted.length === 0 ? 1 : (extracted.length - spurious.length) / extracted.length,
    recall: required.length === 0 ? 1 : (required.length - missed.length) / required.length,
    missed,
    spurious,
    forbiddenHits,
  };
}

// ── aggregation ──────────────────────────────────────────────────────────────

export function mean(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Nearest-rank percentile (p in 0–100); null on an empty sample. The one
 *  latency statistic every bench reports — moved here from bench-images.ts so
 *  the provider harness and the Runpod infra bench agree on the definition. */
export function percentile(xs: number[], p: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] ?? null;
}

// ── spend meter ──────────────────────────────────────────────────────────────

/** The hard cap on real provider money ONE eval/bench run may burn — both the
 *  text runner and the image harness meter against this single number. */
export const EVAL_SPEND_CAP_USD = 10;

export interface SpendMeter {
  /** Add a charge; throws once the running total passes the cap. */
  add(usd: number | null | undefined): void;
  total(): number;
  /** True once past half the cap — the runner prints a warning line. */
  warn(): boolean;
}

export function spendMeter(cap: number = EVAL_SPEND_CAP_USD): SpendMeter {
  let spent = 0;
  return {
    add(usd) {
      spent += usd ?? 0;
      if (spent > cap) throw new Error(`spend guard: $${spent.toFixed(2)} exceeds the $${cap} run cap — aborting`);
    },
    total: () => spent,
    warn: () => spent > cap / 2,
  };
}

/** One attempt's metric bag; null = metric not applicable to this attempt
 *  (e.g. judges skipped because the output failed its contract). */
export type MetricBag = Record<string, number | null>;

/** Column-wise mean of the non-null values per metric, plus how many attempts
 *  carried each metric — the scoreboard row shape. */
export function aggregate(bags: MetricBag[]): Record<string, { mean: number; n: number }> {
  const out: Record<string, { mean: number; n: number }> = {};
  const keys = new Set(bags.flatMap((b) => Object.keys(b)));
  for (const k of keys) {
    const vals = bags.map((b) => b[k]).filter((v): v is number => typeof v === "number");
    out[k] = { mean: mean(vals), n: vals.length };
  }
  return out;
}

// ── baseline comparison ──────────────────────────────────────────────────────

export interface BaselineEntry {
  savedAt: string;
  /** What was under test — prompt versions / prompt hash + model pin. */
  key: string;
  runName: string;
  metrics: Record<string, number>;
}

export interface MetricDelta {
  metric: string;
  current: number;
  baseline: number | null;
  delta: number | null;
}

/** Current aggregates vs a saved baseline (null baseline = first run). A metric
 *  no attempt carried (n=0) is excluded entirely — its aggregate mean of 0 vs a
 *  real baseline would fabricate a regression (a `--case` dry run and a
 *  `--fixtures` subset both tripped exactly that). */
export function compareToBaseline(
  current: Record<string, { mean: number; n: number }>,
  baseline: BaselineEntry | null,
): MetricDelta[] {
  return Object.entries(current)
    .filter(([, v]) => v.n > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([metric, { mean: m }]) => {
      const b = baseline?.metrics[metric];
      return { metric, current: m, baseline: b ?? null, delta: b === undefined ? null : m - b };
    });
}
