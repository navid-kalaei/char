import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { addEntry, LorebookError, type LorebookEntryInput } from "@/lib/lorebooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: LorebookEntryInput;
  try {
    body = (await req.json()) as LorebookEntryInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    const entry = await addEntry(userId, params.id, body);
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
