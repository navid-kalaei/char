import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { createLorebook, listLorebooks, LorebookError, type LorebookInput } from "@/lib/lorebooks";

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
  let body: LorebookInput;
  try {
    body = (await req.json()) as LorebookInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    const lorebook = await createLorebook(userId, body);
    return NextResponse.json({ lorebook }, { status: 201 });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
