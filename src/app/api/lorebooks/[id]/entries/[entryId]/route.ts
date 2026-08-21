import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { deleteEntry, LorebookError, updateEntry } from "@/lib/lorebooks/lorebooks";
import { LorebookEntryInputSchema } from "@/lib/lorebooks/lorebook-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withUser(async (
  req,
  { params }: { params: Promise<{ id: string; entryId: string }> },
  userId
) => {
  const { id: bookRef, entryId: entryRef } = await params;
  const parsed = await readJsonBody(req, LorebookEntryInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const entry = await updateEntry(userId, bookRef, entryRef, parsed.data);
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
  { params }: { params: Promise<{ id: string; entryId: string }> },
  userId
) => {
  const { id: bookRef, entryId: entryRef } = await params;
  try {
    await deleteEntry(userId, bookRef, entryRef);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
