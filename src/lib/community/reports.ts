/**
 * Content reports (community architecture §4, §10.4 — slice 3b).
 *
 * Instant publish + report-driven moderation (decision 10) means the report
 * plumbing has to ship WITH the first public UGC, even though the admin queue
 * UI is slice 7. Until that queue exists, the **priority email** below is the
 * only thing that makes a report visible to a human — which is why it is not
 * optional decoration: architecture §10.4 puts a 24 h human-review SLA on
 * `underage` and `nonconsensual`, and an SLA nobody can see is not an SLA.
 *
 * Deliberately NOT done here:
 *  - no dedupe/unique constraint on (reporter, target). A second report from
 *    the same user is a second row; the queue groups by (target_kind,
 *    target_id) (J2), and the rate limit is what bounds abuse. A unique index
 *    would silently swallow the case where someone re-reports the same item
 *    under the PRIORITY reason after first filing it as spam.
 *  - no reporter-side state (self-hide is v2, brief J1) and no reply thread:
 *    the wireframe's confirmation is a quiet one-way toast by design.
 */

import { randomUUID } from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, comment, contentReport } from "@/db/index";
import { user } from "@/db/schema/auth";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { sendEmailBestEffort, type EmailMessage } from "@/lib/email/send";
import { priorityReportEmail } from "@/lib/email/templates";
import { getPublishedImage } from "@/lib/community/published-images";
import { publicTargetExists } from "@/lib/community/targets";
import {
  publishedImageUrl,
  characterUrl,
  personaUrl,
  profileUrl,
  publishedChatUrl,
} from "@/lib/community/urls";
import {
  isPriorityReason,
  parseChatMessageTargetId,
  UPLOAD_REPORT_TARGET_KIND,
  type CommunityTargetKind,
  type ReportReason,
} from "@/lib/community/types";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";
import { nowMs } from "@/lib/now";

export interface ReportInput {
  targetKind: CommunityTargetKind;
  targetId: string;
  reason: ReportReason;
  /** Only offered behind "Other" in the UI; capped by zod at the route. */
  note?: string;
}

export type CreateReportResult = { ok: true } | { ok: false; code: "not_found" };

/**
 * File one report. The target must be a live public item (`publicTargetExists`)
 * — otherwise a signed-in user could seed the moderation queue with rows
 * pointing at nothing.
 *
 * The priority email is fired-and-forgotten AFTER the row is committed: the
 * report is durable whether or not mail delivery works, and a mail outage must
 * never turn into a 500 that tells the reporter their report failed (it didn't).
 */
export async function createReport(
  reporterUserId: string,
  input: ReportInput,
): Promise<CreateReportResult> {
  if (!(await publicTargetExists(input.targetKind, input.targetId))) {
    return { ok: false, code: "not_found" };
  }

  const note = input.note?.trim() || null;
  await db.insert(contentReport).values({
    id: randomUUID(),
    targetKind: input.targetKind,
    targetId: input.targetId,
    reporterUserId,
    reason: input.reason,
    note,
    createdAt: nowMs(),
  });

  if (isPriorityReason(input.reason)) {
    void notifyPriorityReport(input.targetKind, input.targetId, input.reason, note);
  }
  return { ok: true };
}

/**
 * The report the CSAM upload screen files (`lib/images/csam-quarantine.ts`).
 * Its target is the sealed `upload_quarantine` row — nothing public exists, so
 * `publicTargetExists` is deliberately not consulted — and `reporterUserId` is
 * the UPLOADER: the account the 24 h review acts on. Written inside the
 * quarantine's transaction (`exec`), so a report never points at nothing. The
 * admin email is the quarantine module's job (it carries the evidence fields
 * `priorityReportEmail` has no slot for). Returns the report id.
 */
export async function fileQuarantineReport(
  exec: Pick<typeof db, "insert">,
  uploaderUserId: string,
  quarantineId: string,
): Promise<string> {
  const id = randomUUID();
  await exec.insert(contentReport).values({
    id,
    targetKind: UPLOAD_REPORT_TARGET_KIND,
    targetId: quarantineId,
    reporterUserId: uploaderUserId,
    reason: "csam_hash_match",
    note: null,
    createdAt: nowMs(),
  });
  return id;
}

/**
 * Email every admin. Recipients are every current `role = 'admin'` account
 * (owner call 2026-07-27 — no separate ops-alias env var: the admin list is
 * already the source of truth for who can action a report, needs no config to
 * be right in dev/staging/prod, and can't rot into a dead alias).
 *
 * A raw `role = 'admin'` read, and deliberately NOT `isActiveAdmin` (auth.md
 * §12·4): that helper decides who may EXERCISE admin power, and it excludes
 * un-enrolled admins. This grants nothing — it picks who gets told — and an
 * admin who hasn't finished 2FA enrollment still needs to know a CSAM report
 * was filed. Narrowing here would create silent gaps in the SLA.
 *
 * Best-effort and self-contained: it never throws, but a failure to REACH any
 * admin is reported to Sentry under `scope` — an unseen priority report is
 * exactly the failure the 24 h SLA is about. `context` is ids only.
 */
export async function notifyAdmins(
  message: Omit<EmailMessage, "to">,
  scope: string,
  context: Record<string, string>,
): Promise<void> {
  try {
    const admins = await db
      .select({ email: user.email })
      .from(user)
      .where(and(eq(user.role, "admin"), sql`${user.banned} IS NOT TRUE`));
    if (admins.length === 0) {
      reportError(
        `${scope}-no-admins`,
        new Error("priority notice raised but no admin accounts exist to notify"),
        context,
      );
      return;
    }
    await Promise.all(admins.map((a) => sendEmailBestEffort({ ...message, to: a.email }, scope)));
  } catch (err) {
    // The row is already committed — this is a visibility failure, not a data
    // one, and it's the one the SLA depends on. Alert, never re-throw.
    reportError(`${scope}-email`, err, context);
  }
}

/** The §10.4 immediate admin email for a user-filed priority report. */
async function notifyPriorityReport(
  targetKind: CommunityTargetKind,
  targetId: string,
  reason: ReportReason,
  note: string | null,
): Promise<void> {
  let url: string | null = null;
  try {
    const path = await publicTargetPath(targetKind, targetId);
    url = path ? `${resolveAppUrl()}${path}` : null;
  } catch (err) {
    // A link is a convenience; the email must still go out without it.
    reportError("community.report.priority-link", err, { targetKind, targetId, reason });
  }
  await notifyAdmins(
    priorityReportEmail({ reason, targetKind, targetId, url, note }),
    "community.report.priority",
    { targetKind, targetId, reason },
  );
}

/**
 * Where a moderator goes to see the reported thing — the priority email's link
 * and (7b) the queue detail's "View live page ↗". Deep-anchored for the kinds
 * that live inside a page (`#msg-`, `#comment-`), which is why the queue uses
 * THIS rather than the batched `resolveTargets` href it renders rows with.
 * Null for a target with no reachable surface.
 */
export async function publicTargetPath(
  kind: CommunityTargetKind,
  id: string,
): Promise<string | null> {
  switch (kind) {
    case "persona":
      return personaUrl(id);
    case "bio": {
      const rows = await db
        .select({ handle: user.handle })
        .from(user)
        .where(eq(user.id, id))
        .limit(1);
      const handle = rows[0]?.handle;
      return handle ? profileUrl(handle) : null;
    }
    case "chat":
      return publishedChatUrl(id);
    case "chat_message": {
      // The moderator lands on the story page at the reported message.
      const parsed = parseChatMessageTargetId(id);
      return parsed ? `${publishedChatUrl(parsed.publishedChatId)}#msg-${parsed.seq}` : null;
    }
    case "comment": {
      // Land the moderator on the page the comment lives on, at the comment.
      // One level only — a comment's target is never another comment
      // (COMMENT_TARGET_KINDS), so this can't recurse further.
      const rows = await db
        .select({ targetKind: comment.targetKind, targetId: comment.targetId })
        .from(comment)
        .where(eq(comment.shortId, id))
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      const parentKind = row.targetKind as CommunityTargetKind;
      if (parentKind === "comment") return null;
      const parentPath = await publicTargetPath(parentKind, row.targetId);
      return parentPath ? `${parentPath}#comment-${id}` : null;
    }
    case "character":
      return characterUrl(id);
    case "image": {
      // Since the URL redesign the image page IS its own route (/i/<id>) — the
      // read is only to confirm the publication still exists before linking.
      const row = await getPublishedImage(id);
      return row ? publishedImageUrl(row.publicId) : null;
    }
    default:
      return assertNever(kind);
  }
}
