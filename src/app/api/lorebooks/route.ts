import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { createLorebook, listLorebooks, LorebookError } from "@/lib/lorebooks";
import { LorebookInputSchema } from "@/lib/lorebook-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const lorebooks = await listLorebooks(userId);
  return NextResponse.json({ lorebooks });
}

export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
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
}
