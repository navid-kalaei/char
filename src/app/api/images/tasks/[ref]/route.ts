// GET /api/images/tasks/[ref] — the poll behind a 202 from POST /api/images
// (or the studio's image POST): a provider job that outlived its request
// (novita-outage-2026-08-28.md §6.2). userId-scoped — a foreign ref is the
// same 404 as an unknown one (isolation rule 6). Read-only; the sweeper on the
// reconcile tick is the only writer.

import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/index";
import { generatedImage } from "@/db/schema/images";
import { withUser } from "@/lib/auth/current-user";
import { findUserRenderTask } from "@/lib/images/render-tasks";
import { GeneratedImageDeliveredSchema, type ImageTaskResponse } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ ref: string }> };

export const GET = withUser(async (_req, ctx: Ctx, userId) => {
  const { ref } = await ctx.params;
  const task = await findUserRenderTask(userId, ref);
  if (!task) return NextResponse.json({ error: "Task not found." }, { status: 404 });
  if (task.status !== "delivered") {
    const body: ImageTaskResponse = task;
    return NextResponse.json(body);
  }
  // Audit CH-L5: the poll answers with the SAME delivered shape as the POST —
  // hash + the classifier's stamps — so a consumer that blurs on `explicit`
  // never treats a late image as clean. userId-scoped like every image read.
  // ponytail: this read belongs in findUserRenderTask (render-tasks.ts already
  // joins the row); fold it in when that file is next open.
  const rows = await db
    .select({ hash: generatedImage.hash, explicit: generatedImage.explicit, verdict: generatedImage.screenVerdict })
    .from(generatedImage)
    .where(and(eq(generatedImage.userId, userId), eq(generatedImage.shortId, task.image.id)))
    .limit(1);
  const row = rows[0];
  // A refused (or unparseable) verdict is the same 404 as a foreign ref: the
  // delivered union is allow|flag only (rule 4 on the stored column).
  const verdict = GeneratedImageDeliveredSchema.shape.verdict.safeParse(row?.verdict);
  if (!row || !verdict.success) return NextResponse.json({ error: "Task not found." }, { status: 404 });
  const body: ImageTaskResponse = {
    status: "delivered",
    image: { ...task.image, hash: row.hash, explicit: row.explicit, verdict: verdict.data },
  };
  return NextResponse.json(body);
});
