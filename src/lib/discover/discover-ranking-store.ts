// The materialised Discover rankings (`discover_ranking`, schema/discover.ts).
//
// The page's rankings are computed in Node behind `unstable_cache` — a map of
// popularity counts and three ≤ DISCOVER_SHELF_SIZE ranked lists. The search
// query (`discover-search.ts`) has to ORDER BY the same signals in SQL, over
// the whole live catalog, so each cached getter writes what it computed here
// as a side effect (`persistRanking`). That keeps ONE definition of every
// ranking (the `query*` functions) and lets a search page be sorted by
// Postgres instead of being sorted in Node after the fact.
//
// A refresh replaces a kind wholesale under a per-kind advisory lock, so two
// replicas revalidating at once serialise instead of interleaving their
// delete/upsert. It never throws to its caller: the ranking the page renders
// is the in-memory one, and a failed write only lets a search sort fall back
// to its tie-break — reported, never fatal (the `shelfFallback` posture).

import { and, eq, sql } from "drizzle-orm";
import { db, discoverRanking } from "@/db/index";
import { DISCOVER_SHELF_SIZE } from "@/lib/discover/discover-constants";
import { reportError } from "@/lib/report-error";

export const RANKING_POPULARITY = "popularity";
export const RANKING_TRENDING = "trending";
export const RANKING_ENGAGING = "engaging";
/** One kind per gender segment (`DISCOVER_SEGMENTS`). */
export const segmentRankingKind = (gender: string): string => `segment:${gender}`;

export interface RankingRow {
  publicId: string;
  /** Higher is better for every kind (see schema/discover.ts). */
  score: number;
}

/** A ranked id list → rows whose score is the list's own order, descending:
 *  position 0 scores DISCOVER_SHELF_SIZE, the last one 1 (the lists are capped
 *  at DISCOVER_SHELF_SIZE, so no score reaches 0). */
export function rankedScores(ids: readonly string[]): RankingRow[] {
  return ids.map((publicId, i) => ({ publicId, score: DISCOVER_SHELF_SIZE - i }));
}

/** A count map → rows scored by the count. */
export function countScores(counts: Record<string, number>): RankingRow[] {
  return Object.entries(counts).map(([publicId, score]) => ({ publicId, score }));
}

// Rows per INSERT: three parameters each, well under Postgres's 65535 cap.
const INSERT_CHUNK = 5000;

/** Replace `kind`'s rows with `rows`. Serialised per kind across replicas. */
export async function storeRanking(kind: string, rows: readonly RankingRow[]): Promise<void> {
  const ids = rows.map((r) => r.publicId);
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`discover_ranking ${kind}`}, 0))`,
    );
    // ONE array parameter (sql.param) — a bare `${ids}` renders n placeholders
    // and compiles to invalid SQL inside ALL() (fragility rule 15).
    await tx
      .delete(discoverRanking)
      .where(
        and(
          eq(discoverRanking.kind, kind),
          sql`${discoverRanking.publicId} <> ALL(${sql.param(ids)}::text[])`,
        ),
      );
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      await tx
        .insert(discoverRanking)
        .values(rows.slice(i, i + INSERT_CHUNK).map((r) => ({ kind, publicId: r.publicId, score: r.score })))
        .onConflictDoUpdate({
          target: [discoverRanking.kind, discoverRanking.publicId],
          set: { score: sql`excluded.score` },
        });
    }
  });
}

/** `storeRanking` for a cached getter: a write failure is reported and
 *  swallowed, so the page keeps its in-memory ranking. */
export async function persistRanking(kind: string, rows: readonly RankingRow[]): Promise<void> {
  try {
    await storeRanking(kind, rows);
  } catch (err) {
    reportError("discover.ranking-store", err, { kind });
  }
}
