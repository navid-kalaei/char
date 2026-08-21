// POST /api/ideas/[ideaRef]/cast — commit the picked suggestions
// (or the raw idea, `asWritten`) as CAST MEMBERS and start their builds.
//
// A thin mapper over `enqueueBuilds`: the all-or-nothing balance gate, the
// atomic pick-claim and the member mint all live there, so a direct API call
// is enforced identically to the UI. A foreign ref is the SAME 404 as an
// absent one (the resolver is userId-scoped).
//
// 202, not 200: the builds are accepted, not finished. Each member's sheet
// polls GET …/cast/[memberRef]; the cast page polls the idea detail — the
// app's one live-update pattern (use-studio-thread.ts). The characters being
// written stay UNBORN (invisible product-wide) until each build lands, so no
// character ref crosses this wire.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { resolveIdeaRef, readDealEstimate } from "@/lib/characters/creator-store";
import {
  enqueueBuilds,
  runDueCreatorBuilds,
  type EnqueueBuildsResult,
} from "@/lib/characters/creator-build";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ ideaRef: string }>;
}

/** Picked suggestion REFS (their humane short ids — §10 A2; the internal uuid is
 *  never sent), or the escape hatch ("build my idea as written"). The array bound
 *  is a sanity ceiling, not a product rule — the wallet gate is the real limit. */
const bodySchema = z.union([
  z.object({ suggestionRefs: z.array(z.string().min(1)).min(1).max(16) }),
  z.object({ asWritten: z.literal(true) }),
]);

const STATUS: Record<Extract<EnqueueBuildsResult, { ok: false }>["code"], number> = {
  not_found: 404,
  invalid_selection: 400,
  insufficient_balance: 402,
  rate_limited: 429,
};

export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const ref = decodeURIComponent((await params).ideaRef);
  const parsed = await readJsonBody(req, bodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const resolved = await resolveIdeaRef(userId, ref);
  if (!resolved) return NextResponse.json({ error: "Idea not found." }, { status: 404 });

  const result = await enqueueBuilds(userId, resolved.id, parsed.data);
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
        // The house shape: Retry-After in the header AND the body (deal route).
        ...(result.retryAfterSec != null
          ? { headers: { "Retry-After": String(result.retryAfterSec) } }
          : {}),
      },
    );
  }

  // Start building NOW rather than on the next worker tick — one detached kick
  // per member, so N parallel builds actually start in parallel. The loop is
  // the restart-durability backstop; double-firing is safe (SKIP LOCKED).
  for (let i = 0; i < result.members.length; i++) {
    void runDueCreatorBuilds().catch((err) => reportError("creator.build/kick", err, { userId }));
  }

  return NextResponse.json(
    { members: result.members, estimate: await readDealEstimate(userId) },
    { status: 202 },
  );
});
