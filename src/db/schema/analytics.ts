import { pgTable, index, check, uuid, text, jsonb, timestamp } from "drizzle-orm/pg-core";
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
