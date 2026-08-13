// POST /api/characters/[id]/sections/[key]/retry — one-tap retry of a FAILED
// build section ("couldn't write this — ↻ retry", wireframe §03).
//
// FREE, unlike a reroll: the failure was ours and the flat build price already
// covers this work. Flips just that section back to pending and wakes the
// pipeline, which resumes from there through its dependents. On a build whose
// flat price was REFUNDED (total failure), the wallet is soft-checked here and
// the runner re-reserves — retrying a refunded build is economically a fresh
// build, which is exactly what keeps refund-then-retry from minting free
// characters.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { CREATOR_BUILD_SECTIONS } from "@/lib/characters/creator-schema";
import {
  retryBuildSection,
  runDueCreatorBuilds,
  type RetryResult,
} from "@/lib/characters/creator-build";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string; key: string }>;
}

const STATUS: Record<Extract<RetryResult, { ok: false }>["code"], number> = {
  not_found: 404,
  invalid_section: 400,
  build_busy: 409,
  insufficient_balance: 402,
  rate_limited: 429,
};

export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const { id, key } = await params;
  const section = CREATOR_BUILD_SECTIONS.find((s) => s === decodeURIComponent(key));
  if (!section) return NextResponse.json({ error: "Unknown section." }, { status: 400 });
  const resolved = await resolveLineageRef(userId, decodeURIComponent(id));
  if (!resolved) return NextResponse.json({ error: "Character not found." }, { status: 404 });

  const result = await retryBuildSection(userId, resolved.id, section);
  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.message,
        code: result.code,
        ...(result.availableMicro != null ? { availableMicro: result.availableMicro } : {}),
        ...(result.requiredMicro != null ? { requiredMicro: result.requiredMicro } : {}),
        ...(result.retryAfterSec != null ? { retryAfterSec: result.retryAfterSec } : {}),
      },
      {
        status: STATUS[result.code],
        ...(result.retryAfterSec != null
          ? { headers: { "Retry-After": String(result.retryAfterSec) } }
          : {}),
      },
    );
  }

  void runDueCreatorBuilds().catch((err) => reportError("creator.retry/kick", err, { userId }));
  return NextResponse.json({ ok: true }, { status: 202 });
});
