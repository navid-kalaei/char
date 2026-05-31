import { NextResponse } from "next/server";
import { deleteEntry, LorebookError, updateEntry, type LorebookEntryInput } from "@/lib/lorebooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(
  req: Request,
  { params }: { params: { id: string; entryId: string } }
) {
  let body: LorebookEntryInput;
  try {
    body = (await req.json()) as LorebookEntryInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    const entry = await updateEntry(params.id, params.entryId, body);
    return NextResponse.json({ entry });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: { id: string; entryId: string } }
) {
  try {
    await deleteEntry(params.id, params.entryId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
