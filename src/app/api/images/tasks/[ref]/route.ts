// GET /api/images/tasks/[ref] — the poll behind a 202 from POST /api/images
// (or the studio's image POST): a provider job that outlived its request
// (novita-outage-2026-08-28.md §6.2). userId-scoped — a foreign ref is the
// same 404 as an unknown one (isolation rule 6). Read-only; the sweeper on the
// reconcile tick is the only writer.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { findUserRenderTask } from "@/lib/images/render-tasks";
import type { ImageTaskResponse } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ ref: string }> };

export const GET = withUser(async (_req, ctx: Ctx, userId) => {
  const { ref } = await ctx.params;
  const task = await findUserRenderTask(userId, ref);
  if (!task) return NextResponse.json({ error: "Task not found." }, { status: 404 });
  const body: ImageTaskResponse = task;
  return NextResponse.json(body);
});
