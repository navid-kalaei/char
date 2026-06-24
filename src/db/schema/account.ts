import { pgTable, check, text, jsonb, bigint } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// auth/account-cleanup.ts → docStore. NOT yet present in the dev DB (no account
// has been deleted), so it was absent from introspect — declared here so the
// migration creates it on a fresh DB. Shape matches the docStore factory exactly.

export const deletedAccountAudit = pgTable(
  "deleted_account_audit",
  {
    id: text().primaryKey().notNull(),
    data: jsonb().notNull(),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  () => [check("deleted_account_audit_data_obj", sql`jsonb_typeof(data) = 'object'::text`)],
);
