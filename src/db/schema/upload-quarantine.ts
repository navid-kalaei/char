import { sql } from "drizzle-orm";
import { pgTable, text, bigint, index, jsonb, check } from "drizzle-orm/pg-core";
import { bytea } from "./avatar";
import { sqlList } from "./check-lists";
import { UPLOAD_ROUTES } from "../../lib/images/upload-routes";

// Sealed quarantine for an upload the CSAM hash screen matched
// (src/lib/images/csam-quarantine.ts — the ONLY writer; there is NO reader
// route: not /img, not /api/public-avatars, nothing admin-facing yet).
//
// Why a table and not "store nothing": 18 U.S.C. § 2258A (extended by the
// REPORT Act) requires the provider to report apparent CSAM to NCMEC and to
// PRESERVE the material — plus related, reasonably accessible context — for
// one year, in a secure location with limited access. The serving stores
// (the R2 blob store — generated images and character avatars — and
// persona.avatar_blob) never see these bytes.
//
// Both image columns hold CIPHERTEXT (lib/crypto/evidence-box.ts, dedicated
// key CHAR_QUARANTINE_KEY) so database dumps and backups never carry the
// material in the clear. `key_id` names the key that sealed the row.
//
// `user_id` carries NO foreign key on purpose: the row must outlive the
// account (deletion, ban, erasure sweep) — ERASURE_COVERAGE lists it under
// `survives`, and the match places a legal hold on the uploader.
// Evidence design: docs/roadmap/engineering/csam-evidence-capture-and-preservation.md
export const uploadQuarantine = pgTable(
  "upload_quarantine",
  {
    id: text().primaryKey().notNull(),
    userId: text("user_id").notNull(),
    /** sha256 of the STORED copy (our re-encode — what the screen matched). */
    sha256: text().notNull(),
    /** SEALED: our re-encoded copy (the bytes the provider was sent). */
    bytes: bytea().notNull(),
    /** SEALED: the file exactly as uploaded — metadata intact (§ 2258A(h) context). */
    originalBytes: bytea("original_bytes").notNull(),
    /** Hashes of the ORIGINAL, plaintext — what a CyberTipline report cites. */
    originalSha256: text("original_sha256").notNull(),
    originalMd5: text("original_md5").notNull(),
    originalFilename: text("original_filename"),
    originalMime: text("original_mime"),
    /** Which evidence key sealed the two image columns. */
    keyId: text("key_id").notNull(),
    /** The upload REQUEST — not the login. */
    clientIp: text("client_ip"),
    userAgent: text("user_agent"),
    uploadRoute: text("upload_route").notNull(),
    /** Card import by URL: where the bytes came from. */
    sourceUrl: text("source_url"),
    /** The Better Auth session that made the request, when resolvable. */
    sessionId: text("session_id"),
    /** The uploader as they were at match time (UploaderSnapshotSchema in
     *  csam-quarantine.ts) — survives a later ban or account deletion. */
    uploaderSnapshot: jsonb("uploader_snapshot").notNull(),
    /** Which adapter matched (`photodna` | `fake`). */
    provider: text().notNull(),
    /** The provider's own reference for the match (PhotoDNA `TrackingId`). */
    providerRef: text("provider_ref"),
    /** The content_report row filed for this match (reason `csam_hash_match`). */
    reportId: text("report_id"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("upload_quarantine_user_idx").on(table.userId),
    check("upload_quarantine_upload_route", sql.raw(`upload_route IN (${sqlList(UPLOAD_ROUTES)})`)),
  ],
);
