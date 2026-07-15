import { pgTable, check, text, jsonb, bigint } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
// Type-only: zod stays the runtime source of truth (doc-store validates on
// read/write); $type<> is the compile-time lineage. See plan §7.
import type { AppSettings } from "../../lib/settings/settings-schema";

// settings.ts → docStore. Explicit declarations (dynamic ${t} can't be a Drizzle
// table). The named CHECKs are emitted into migrations/0000_baseline.sql.

export const userSettings = pgTable(
  "user_settings",
  {
    id: text().primaryKey().notNull(),
    data: jsonb().$type<AppSettings>().notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  () => [check("user_settings_data_obj", sql`jsonb_typeof(data) = 'object'::text`)],
);

export const appSettings = pgTable(
  "app_settings",
  {
    id: text().primaryKey().notNull(),
    // admin settings are a subset of AppSettings (AppSettingsSchema.pick).
    data: jsonb().$type<Partial<AppSettings>>().notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  () => [check("app_settings_data_obj", sql`jsonb_typeof(data) = 'object'::text`)],
);
