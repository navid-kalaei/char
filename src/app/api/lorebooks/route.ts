import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { createLorebook, listLorebooks, LorebookError } from "@/lib/lorebooks/lorebooks";
import { LorebookInputSchema } from "@/lib/lorebooks/lorebook-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (_req, _ctx, userId) => {
  const lorebooks = await listLorebooks(userId);
  return NextResponse.json({ lorebooks });
});

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, LorebookInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const lorebook = await createLorebook(userId, parsed.data);
    return NextResponse.json({ lorebook }, { status: 201 });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
