// DELETE /api/images/[id] — discard one of the viewer's private generated images
// (community slice 2c; §10.3 "private generated images: freely deletable").
// The row goes, and the R2 object goes with it unless another row still
// references the same hash.
//
// A foreign or absent id is the SAME 404 — deletion must not confirm that some
// other user's image exists.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { deleteUserImage } from "@/lib/images/library";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

export const DELETE = withUser(async (_req, { params }: Ctx, userId) => {
  const id = decodeURIComponent((await params).id);
  const deleted = await deleteUserImage(userId, id);
  if (!deleted) return NextResponse.json({ error: "Image not found." }, { status: 404 });
  return NextResponse.json({ ok: true });
});
