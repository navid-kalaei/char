// POST …/cast/[memberRef]/sections/[key]/reroll — regenerate ONE landed build
// section (Creator v2 §03: violet ↻, "rerolls this section only").
//
// The wand machinery in a section costume: the same `creator_build_*` task the
// pipeline ran, executed through `runTask` — per-token metering, entitlement,
// the wand rate bucket, an llm_task_run row — parented from idea + identity,
// never touching siblings. The old version stays restorable (prose via the
// card history this write appends to; lore via the member row's prev_lore).
// Returns the fresh member detail so the sheet can swap the section in place.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { resolveCastMember } from "@/lib/characters/creator-store";
import { getMemberDetail, rerollSection } from "@/lib/characters/creator-build";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ideaRef: string; memberRef: string; key: string }>;
}

/** Local + passed-through runTask codes, one map (Shape A everywhere). */
const STATUS: Record<string, number> = {
  not_found: 404,
  invalid_section: 400,
  section_not_ready: 409,
  build_busy: 409,
  feature_disabled: 403,
  invalid_variables: 400,
  tier_restricted: 403,
  insufficient_balance: 402,
  rate_limited: 429,
  duplicate: 409,
  prompt_unavailable: 503,
  generation_failed: 502,
  generation_timeout: 504,
};

export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const { ideaRef, memberRef, key } = await params;
  const member = await resolveCastMember(
    userId,
    decodeURIComponent(ideaRef),
    decodeURIComponent(memberRef),
  );
  if (!member) return NextResponse.json({ error: "Cast member not found." }, { status: 404 });

  const result = await rerollSection(userId, member.id, decodeURIComponent(key));
  if (!result.ok) {
    const headers = result.retryAfterSec
      ? { "Retry-After": String(result.retryAfterSec) }
      : undefined;
    return NextResponse.json(
      {
        error: result.message,
        code: result.code,
        ...(result.retryAfterSec != null ? { retryAfterSec: result.retryAfterSec } : {}),
        ...(result.availableMicro != null ? { availableMicro: result.availableMicro } : {}),
        ...(result.requiredMicro != null ? { requiredMicro: result.requiredMicro } : {}),
      },
      { status: STATUS[result.code] ?? 502, headers },
    );
  }

  const detail = await getMemberDetail(userId, member.id);
  return NextResponse.json({ ok: true, detail });
});
