import {
  pgTable,
  index,
  check,
  uuid,
  text,
  jsonb,
  timestamp,
  date,
  integer,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// analytics-events.ts — behavioral events with a lenient JSONB props bag.

export const analyticsEvent = pgTable(
  "analytics_event",
  {
    id: uuid().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    ts: timestamp({ withTimezone: true, mode: "string" }).defaultNow().notNull(),
    name: text().notNull(),
    path: text(),
    props: jsonb().$type<Record<string, unknown>>(),
  },
  (table) => [
    index("analytics_event_name_ts_idx").using(
      "btree",
      table.name.asc().nullsLast(),
      table.ts.desc().nullsFirst(),
    ),
    index("analytics_event_user_ts_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
      table.ts.desc().nullsFirst(),
    ),
    check(
      "analytics_event_props_obj",
      sql`(props IS NULL) OR (jsonb_typeof(props) = 'object'::text)`,
    ),
  ],
);

// Discover-search daily rollup (2026-08-25) — deliberately an AGGREGATE, not a
// raw event log: one row per (day, normalized term), atomically incremented by
// recordEvent's discover_searched branch. Bounds storage at O(distinct
// terms/day) regardless of search volume; the raw stream lives in PostHog.
// No user_id by design — this table answers "what is the platform searched
// for", never "what did user X search" (that stays un-stored in PG).
export const searchTermDaily = pgTable(
  "search_term_daily",
  {
    day: date().notNull(),
    term: text().notNull(),
    searches: integer().notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.day, table.term] })],
);
