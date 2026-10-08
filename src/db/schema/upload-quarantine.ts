import { pgTable, text, bigint, index } from "drizzle-orm/pg-core";
import { bytea } from "./avatar";

// Sealed quarantine for an upload the CSAM hash screen matched
// (src/lib/images/csam-quarantine.ts — the ONLY writer; there is NO reader
// route: not /img, not /api/public-avatars, nothing admin-facing yet).
//
// Why a table and not "store nothing": 18 U.S.C. § 2258A (extended by the
// REPORT Act) requires the provider to report apparent CSAM to NCMEC and to
// PRESERVE the material for one year. The serving stores (character_avatar,
// persona.avatar_blob, R2) never see these bytes; this row is the evidence.
//
// `user_id` carries NO foreign key on purpose: the row must outlive the
// account (deletion, ban, erasure sweep) — ERASURE_COVERAGE lists it under
// `survives`. L1 (legal hold) attaches here when it lands.
export const uploadQuarantine = pgTable(
  "upload_quarantine",
  {
    id: text().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    /** sha256 of `bytes` — the id a CyberTipline report references. */
    sha256: text().notNull(),
    bytes: bytea().notNull(),
    /** Which adapter matched (`photodna` | `fake`). */
    provider: text().notNull(),
    /** The provider's own reference for the match (PhotoDNA `TrackingId`). */
    providerRef: text("provider_ref"),
    /** The content_report row filed for this match (reason `csam_hash_match`). */
    reportId: text("report_id"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [index("upload_quarantine_user_idx").on(table.userId)],
);
