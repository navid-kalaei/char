// The sealed quarantine for a hash-matched upload (L19).
//
// "Store nothing" is the wrong fix: 18 U.S.C. § 2258A (extended by the REPORT
// Act) obliges the provider to report apparent CSAM to NCMEC AND to preserve
// the material for one year. So a match is written HERE — a bytea table no
// route reads (not /img, not /api/public-avatars; admin access is a later
// slice) — and never to the serving stores. The content_report row filed
// beside it carries the reserved `csam_hash_match` reason, which rides the
// existing priority-email path so a human learns within the 24 h SLA.
//
// `upload_quarantine.user_id` has no FK and ERASURE_COVERAGE lists the table
// under `survives`: the row must outlive the account.
//
// L1 (legal hold — docs/roadmap/engineering/legal-resilience-plan.md) attaches
// here: on a quarantine write, hold the uploader so the erasure sweep and
// `banUser` cannot destroy the related evidence. Out of scope for this slice.
//
// Runbook for the human half (CyberTipline filing, preservation, the ban):
// docs/operations/moderation-runbook.md §3.

import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, uploadQuarantine } from "@/db/index";
import { fileQuarantineReport } from "@/lib/community/reports";
import { nowMs } from "@/lib/now";

export interface QuarantineInput {
  userId: string;
  bytes: Buffer;
  provider: string;
  providerRef: string | null;
}

/** Seal the bytes and file the report. Returns the quarantine row id. */
export async function quarantineUpload(input: QuarantineInput): Promise<string> {
  const id = randomUUID();
  await db.insert(uploadQuarantine).values({
    id,
    userId: input.userId,
    sha256: createHash("sha256").update(input.bytes).digest("hex"),
    bytes: input.bytes,
    provider: input.provider,
    providerRef: input.providerRef,
    reportId: null,
    createdAt: nowMs(),
  });
  // The report (and its admin email) AFTER the bytes are durable: evidence
  // first, visibility second — a report pointing at nothing is the worse state.
  const reportId = await fileQuarantineReport(input.userId, id);
  await db.update(uploadQuarantine).set({ reportId }).where(eq(uploadQuarantine.id, id));
  return id;
}
