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
import { quarantineUpload } from "@/lib/images/csam-quarantine";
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

export async function screenUploadForCsam(bytes: Buffer, userId: string): Promise<UploadScreen> {
  if (!csamScreenEnabled()) return { ok: true };

  let verdict;
  let providerName: string;
  try {
    const provider = csamProvider();
    providerName = provider.name;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CSAM_PROVIDER_TIMEOUT_MS);
    try {
      verdict = await provider.match(bytes, ctrl.signal);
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

  try {
    await quarantineUpload({ userId, bytes, provider: providerName, providerRef: verdict.providerRef });
  } catch (err) {
    // The bytes are still NOT stored anywhere served. Losing the evidence row
    // is the failure to page on; the uploader still sees a refusal.
    reportError("csam-screen.quarantine-failed", err, { userId });
    return CSAM_UNAVAILABLE;
  }
  return CSAM_REJECTION;
}
