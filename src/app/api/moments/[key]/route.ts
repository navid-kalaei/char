// Stamps the signed-in user's OWN moment row: the card showed, was declined,
// or was taken (docs/features/celebrations.md §Server-owned moments). Identity
// only from withUser; zod gates the key (unknown → 400) and the body; the
// upsert is keyed (userId, key) so nobody can stamp another user's row.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { MomentActionBodySchema, MomentKeySchema } from "@/lib/moments/keys";
import { recordMoment } from "@/lib/moments/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ key: string }> };

export const POST = withUser(async (req, ctx: Ctx, userId) => {
  const key = MomentKeySchema.safeParse((await ctx.params).key);
  if (!key.success) return NextResponse.json({ error: "Unknown moment" }, { status: 400 });
  const parsed = await readJsonBody(req, MomentActionBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  await recordMoment(userId, key.data, parsed.data.action);
  return NextResponse.json({ ok: true });
});
