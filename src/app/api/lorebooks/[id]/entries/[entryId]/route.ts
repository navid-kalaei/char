import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { deleteEntry, LorebookError, updateEntry } from "@/lib/lorebooks";
import { LorebookEntryInputSchema } from "@/lib/lorebook-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withUser(async (
  req,
  { params }: { params: { id: string; entryId: string } },
  userId
) => {
  const parsed = await readJsonBody(req, LorebookEntryInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const entry = await updateEntry(userId, params.id, params.entryId, parsed.data);
    return NextResponse.json({ entry });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});

export const DELETE = withUser(async (
  _req,
  { params }: { params: { id: string; entryId: string } },
  userId
) => {
  try {
    await deleteEntry(userId, params.id, params.entryId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
