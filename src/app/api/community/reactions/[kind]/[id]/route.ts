import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { ReactionTargetSchema } from "@/lib/community/validators";
import { readReactions } from "@/lib/community/reactions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Re-read one target's reaction state.
 *
 * A READ addresses its target in the PATH (§10 A1) — this used to be
 * `GET /api/community/reactions?targetKind=&targetId=`, the last place required
 * identity rode a query string on this surface. The POST beside it deliberately
 * keeps its target in the BODY (§14.4): writes go through the `targets.ts`
 * polymorphic resolver, and a per-kind route family would be seven kinds times
 * n verbs for nothing.
 *
 * The page server-renders the initial counts, so this exists for the client's
 * post-sign-in refresh — and it stays `withUser` (every API route is wrapped)
 * because the only caller is a signed-in viewer; logged-out visitors read counts
 * from the server-rendered page.
 *
 * `[kind]` is validated by `ReactionTargetSchema` — the same `REACTION_TARGET_KINDS`
 * union the POST body schema extends, one list reused, not a second parallel one.
 */
export const GET = withUser(
  async (_req, { params }: { params: Promise<{ kind: string; id: string }> }, userId) => {
    const { kind, id } = await params;
    const parsed = ReactionTargetSchema.safeParse({
      targetKind: decodeURIComponent(kind),
      targetId: decodeURIComponent(id),
    });
    if (!parsed.success) return NextResponse.json({ error: "Bad target." }, { status: 400 });
    const state = await readReactions(
      { kind: parsed.data.targetKind, id: parsed.data.targetId },
      userId,
    );
    return NextResponse.json(state);
  },
);
