import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { deleteLorebook, getLorebook, LorebookError, updateLorebook } from "@/lib/lorebooks/lorebooks";
import { LorebookInputSchema } from "@/lib/lorebooks/lorebook-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const { id: ref } = await params;
  const lorebook = await getLorebook(userId, ref);
  if (!lorebook) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ lorebook });
});

export const PUT = withUser(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const { id: ref } = await params;
  const parsed = await readJsonBody(req, LorebookInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const lorebook = await updateLorebook(userId, ref, parsed.data);
    return NextResponse.json({ lorebook });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});

export const DELETE = withUser(async (_req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const { id: ref } = await params;
  try {
    await deleteLorebook(userId, ref);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
