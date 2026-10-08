// The upload-time CSAM screen (L19) — the ONE seam every user-uploaded image
// crosses after the re-encode, from exactly two doors: `readValidatedImage`
// (every multipart avatar route) and the card-import path (`characters/
// import.ts`, whose PNG is re-encoded by the sanitizer rather than the
// validator). `scripts/upload-seam-guard.mjs` fails when a route reads a File
// through anything else.
//
// FAIL-CLOSED, with the infra/misconfig split (CLAUDE.md security §10): a
// provider outage refuses the upload with "try again later"; a rejected
// credential or a request we built wrong ALSO refuses it, and is reported —
// a misconfigured gate must never read as "allowed" (that was audit F1).
//
// A match is QUARANTINED, not dropped (csam-quarantine.ts), and the uploader
// gets a generic rejection that does not say why.
//
// `CHAR_CSAM_SCREEN=off` skips the call entirely; the boot gate has already
// logged the ⚠ + `moderation.screen-disabled` breadcrumb for that posture.

import { csamProvider, CsamProviderError, CSAM_PROVIDER_TIMEOUT_MS } from "@/lib/images/csam-provider";
import { HOLD_DAYS_US, holdUntil, placeHold, SYSTEM_CSAM_SCREEN } from "@/lib/community/legal-hold";
import { notifyAdmins } from "@/lib/community/reports";
import { csamMatchEmail } from "@/lib/email/templates";
import { quarantineUpload, type QuarantineRecord } from "@/lib/images/csam-quarantine";
import type { UploadContext } from "@/lib/images/upload-context";
import { csamScreenEnabled } from "@/lib/moderation-config";
import { reportError } from "@/lib/report-error";

export type UploadScreenRefusal = { ok: false; status: 422 | 503; message: string };
export type UploadScreen = { ok: true } | UploadScreenRefusal;

/** A match. Deliberately indistinguishable from any other "this file won't
 *  do" — the uploader learns nothing about WHY. */
export const CSAM_REJECTION: UploadScreenRefusal = {
  ok: false,
  status: 422,
  message: "This image can't be used. Please choose a different one.",
};

/** The provider is down, or we are misconfigured — either way the upload
 *  does not proceed, and the user is told to retry. */
export const CSAM_UNAVAILABLE: UploadScreenRefusal = {
  ok: false,
  status: 503,
  message: "Image uploads are temporarily unavailable. Please try again later.",
};

export interface UploadScreenInput {
  userId: string;
  /** The bytes that would be stored (our re-encode, or own-generated verbatim). */
  stored: Buffer;
  /** The file exactly as uploaded — kept as evidence on a match. */
  original: Buffer;
  ctx: UploadContext;
}

export async function screenUploadForCsam(input: UploadScreenInput): Promise<UploadScreen> {
  if (!csamScreenEnabled()) return { ok: true };
  const { userId } = input;

  let verdict;
  let providerName: string;
  try {
    const provider = csamProvider();
    providerName = provider.name;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CSAM_PROVIDER_TIMEOUT_MS);
    try {
      verdict = await provider.match(input.stored, ctrl.signal);
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    if (err instanceof CsamProviderError && err.kind === "infra") {
      // Counted, not paged: a run of these means the screen is effectively off.
      reportError("csam-screen.provider-down", err, { userId }, "warning");
      return CSAM_UNAVAILABLE;
    }
    // A rejected credential, an unparseable body, an unknown provider, or a
    // throw from our own code — OUR misconfiguration. Reported as an error,
    // still refused.
    reportError("csam-screen.misconfig", err, { userId });
    return CSAM_UNAVAILABLE;
  }

  if (verdict.verdict === "clear") return { ok: true };

  let record: QuarantineRecord;
  try {
    record = await quarantineUpload({
      userId,
      stored: input.stored,
      original: input.original,
      provider: providerName,
      providerRef: verdict.providerRef,
      ctx: input.ctx,
    });
  } catch (err) {
    // The bytes are still NOT stored anywhere served. Losing the evidence row
    // is the failure to page on; the uploader still sees a refusal.
    reportError("csam-screen.quarantine-failed", err, { userId });
    return CSAM_UNAVAILABLE;
  }

  await afterQuarantine(record, input, verdict.providerRef);
  return CSAM_REJECTION;
}

/** After the evidence is durable: hold the account (L1), then make the match
 *  visible — the error-tracker event (so a mail outage cannot hide it) and the
 *  admin email. Never throws — the upload is refused either way. Ids only in
 *  the error tracker; the uploader's email and IP go to admins by email, never
 *  to Sentry. */
async function afterQuarantine(
  record: QuarantineRecord,
  input: UploadScreenInput,
  providerRef: string | null,
): Promise<void> {
  const ids = { quarantineId: record.quarantineId, reportId: record.reportId, userId: input.userId };
  reportError("csam-screen.match", new Error("CSAM hash match quarantined"), ids);
  // The § 2258A one-year preservation clock formally starts at the
  // CyberTipline filing; holding from the match covers the gap, and an admin
  // extends or releases it from the user's admin page.
  let holdUntilMs: number | null = null;
  try {
    const hold = await placeHold({
      userId: input.userId,
      placedBy: SYSTEM_CSAM_SCREEN,
      reason: "csam_report",
      until: holdUntil(HOLD_DAYS_US, record.matchedAt),
      reference: `quarantine:${record.quarantineId}`,
    });
    holdUntilMs = hold.until;
  } catch (err) {
    // The email below then says "NOT PLACED — place one now".
    reportError("csam-screen.hold-failed", err, ids);
  }
  const { snapshot } = record;
  await notifyAdmins(
    csamMatchEmail({
      quarantineId: record.quarantineId,
      reportId: record.reportId,
      matchedAt: new Date(record.matchedAt).toISOString(),
      uploader: {
        id: input.userId,
        email: snapshot.email,
        name: snapshot.name,
        handle: snapshot.handle,
        signedUpAt: snapshot.signedUpAt,
      },
      ip: input.ctx.ip,
      userAgent: input.ctx.userAgent,
      route: input.ctx.route,
      filename: input.ctx.filename,
      sourceUrl: input.ctx.sourceUrl,
      originalSha256: record.originalSha256,
      originalMd5: record.originalMd5,
      providerRef,
      holdUntil: holdUntilMs === null ? null : new Date(holdUntilMs).toISOString(),
    }),
    "csam-screen.notify",
    ids,
  );
}
