import { pgTable, index, uuid, text, jsonb, timestamp } from "drizzle-orm/pg-core";

// inference/host-quarantine.ts — hosts the nightly host-health sweep has taken
// out of routing for one catalog backend (docs/operations/provider-selection.md
// §10; plan 2026-09-06 Phase 3). Deliberately its OWN table, not a field in the
// catalog doc: `npm run catalog:seed -- --force` clobbers the doc from YAML, and
// automation state must survive an operator reprice. The catalog loader merges
// the ACTIVE rows (released_at IS NULL AND expires_at > now()) into the
// backend's effective `routing.ignore` at load time, keyed by (model_id,
// backend_model). A row EXPIRES rather than being deleted so the sweep can see
// "quarantined last week, still bad" and re-quarantine, and so a release is a
// recorded act (released_by_user_id) rather than a vanished row.

export const hostQuarantine = pgTable(
  "host_quarantine",
  {
    id: uuid().primaryKey().notNull(),
    /** Catalog model id (`char-glm`). */
    modelId: text("model_id").notNull(),
    /** The backend's upstream model id (`z-ai/glm-5.2`) — quarantines are per
     *  (catalog model, backend), because the same host may be fine on another model. */
    backendModel: text("backend_model").notNull(),
    /** Bare OpenRouter provider slug (`gmicloud`), what `provider.ignore` takes. */
    hostSlug: text("host_slug").notNull(),
    /** Why: the outlier metrics, the medians they were judged against, the
     *  sample size — everything the Discord line and a later reader need. */
    reason: jsonb().$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true, mode: "string" }),
    /** Who released it early (an admin, via the CLI); null = expired or still active.
     *  Named `_user_id` so the residue scan sees it (scripts/db-residue-tests.mjs). */
    releasedByUserId: text("released_by_user_id"),
  },
  (table) => [
    index("host_quarantine_backend_idx").using("btree", table.modelId.asc().nullsLast(), table.backendModel.asc().nullsLast()),
  ],
);
