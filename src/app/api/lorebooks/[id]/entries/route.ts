import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { addEntry, LorebookError } from "@/lib/lorebooks";
import { LorebookEntryInputSchema } from "@/lib/lorebook-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = await readJsonBody(req, LorebookEntryInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const entry = await addEntry(userId, params.id, parsed.data);
    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
