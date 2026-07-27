import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { emailVerifiedGate } from "@/lib/community/guards";
import { ReportSchema } from "@/lib/community/validators";
import { createReport } from "@/lib/community/reports";
import { checkRateLimit } from "@/lib/rate-limit";
import { reportError } from "@/lib/report-error";
import { numEnv } from "@/lib/env-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * File a content report (community §4, §10.4 — slice 3b). The write half of the
 * report-driven moderation model: there is no approval queue, so this endpoint
 * is how anything ever gets looked at, and an `underage`/`nonconsensual` report
 * emails every admin immediately (inside `createReport`).
 *
 * `emailVerified` is required (§9, extended to reports 2026-07-26) — the report
 * queue is as abusable as the ranking currency. The rate limit is tight for the
 * same reason: a report is a claim on a human's 24 hours.
 *
 * The response is deliberately shapeless (`{ ok: true }`): the wireframe's
 * confirmation is a quiet toast, there is no thread, and the reporter learns
 * nothing about what moderation does next.
 */
const PER_MIN = numEnv(process.env.CHAR_REPORT_RATE_PER_MIN, 5);
const PER_DAY = numEnv(process.env.CHAR_REPORT_RATE_PER_DAY, 50);

export const POST = withUser(async (req, _ctx, userId) => {
  const unverified = await emailVerifiedGate();
  if (unverified) return unverified;

  const parsed = await readJsonBody(req, ReportSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const rate = await checkRateLimit({ bucket: "report", subject: userId, perMin: PER_MIN, perDay: PER_DAY });
  if (!rate.ok) {
    return NextResponse.json(
      { error: `Too many reports — try again shortly (${rate.scope} limit).`, code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  try {
    const result = await createReport(userId, parsed.data);
    if (!result.ok) {
      return NextResponse.json(
        { error: "That content isn't available.", code: result.code },
        { status: 404 },
      );
    }
  } catch (err) {
    reportError("community.report.create", err, { userId, targetKind: parsed.data.targetKind });
    return NextResponse.json({ error: "Couldn't file your report. Try again." }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
});
