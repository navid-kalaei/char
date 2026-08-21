import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { addEntry, LorebookError } from "@/lib/lorebooks/lorebooks";
import { LorebookEntryInputSchema } from "@/lib/lorebooks/lorebook-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withUser(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const { id: bookRef } = await params;
  const parsed = await readJsonBody(req, LorebookEntryInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const entry = await addEntry(userId, bookRef, parsed.data);
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
