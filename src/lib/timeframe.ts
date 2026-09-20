/**
 * The ONE time-window vocabulary for browse/list pages — `/s` (stories) and
 * `/chats` today. Pure and client-safe, so a server page, a client list and a
 * node test all share one list, one label map and one cutoff function.
 *
 * What the window MEASURES is the page's call, the vocabulary is not: stories
 * filter by when a story was PUBLISHED ("Published: Past week"), chats by when
 * a chat was last ACTIVE ("Active: Past week"). The labels are deliberately
 * identical so a user who learns one control has learned both.
 */

import { MS_PER_DAY } from "@/lib/now";
import { assertNever } from "@/lib/utils";

export const TIMEFRAMES = ["any", "day", "week", "month", "year"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

/** `any` is the default and the bare canonical URL (the param is omitted). */
export const DEFAULT_TIMEFRAME: Timeframe = "any";

/** The URL key, named once — `?time=week`. */
export const TIMEFRAME_PARAM = "time";

export const TIMEFRAME_LABELS: Record<Timeframe, string> = {
  any: "Any time",
  day: "Past 24 hours",
  week: "Past week",
  month: "Past month",
  year: "Past year",
};

/** A query param is user input: unknown → the default, never an error page. */
export function parseTimeframe(raw: string | null | undefined): Timeframe {
  return TIMEFRAMES.find((t) => t === raw) ?? DEFAULT_TIMEFRAME;
}

/**
 * The oldest epoch-ms timestamp a row may carry to stay in the window, or
 * `null` for "any time" (no filter at all — the caller must not bind a cutoff).
 * `now` is a parameter, not `Date.now()`: a server page passes its request time
 * and a client list receives that same value as a prop, so SSR and hydration
 * filter identically.
 */
export function timeframeCutoff(timeframe: Timeframe, now: number): number | null {
  switch (timeframe) {
    case "any":
      return null;
    case "day":
      return now - MS_PER_DAY;
    case "week":
      return now - 7 * MS_PER_DAY;
    case "month":
      return now - 30 * MS_PER_DAY;
    case "year":
      return now - 365 * MS_PER_DAY;
    default:
      return assertNever(timeframe);
  }
}
