import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { getFlowRun } from "@/lib/prompts/flow-playground";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// One flow-playground run — the poll target while a run executes. Admin + 2FA;
// runs are admin work-product (no per-admin scoping: any admin may inspect).

type Ctx = { params: Promise<{ id: string }> };

export const GET = withAdmin(async (_req, ctx: Ctx) => {
  const id = z.string().uuid().safeParse(decodeURIComponent((await ctx.params).id));
  if (!id.success) return NextResponse.json({ error: "Unknown run" }, { status: 400 });
  const run = await getFlowRun(id.data);
  if (!run) return NextResponse.json({ error: "Unknown run" }, { status: 404 });
  return NextResponse.json({ run });
});
