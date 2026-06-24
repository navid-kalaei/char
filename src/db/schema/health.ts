import { pgTable, check, text, jsonb, bigint } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { HealthReport } from "../../lib/billing/char-health";

// billing/char-health.ts → docStore.

export const charHealth = pgTable(
  "char_health",
  {
    id: text().primaryKey().notNull(),
    data: jsonb().$type<HealthReport>().notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  () => [check("char_health_data_obj", sql`jsonb_typeof(data) = 'object'::text`)],
);
