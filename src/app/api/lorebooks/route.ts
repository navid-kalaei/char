import { NextResponse } from "next/server";
import { createLorebook, listLorebooks, LorebookError, type LorebookInput } from "@/lib/lorebooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const lorebooks = await listLorebooks();
  return NextResponse.json({ lorebooks });
}

export async function POST(req: Request) {
  let body: LorebookInput;
  try {
    body = (await req.json()) as LorebookInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    const lorebook = await createLorebook(body);
    return NextResponse.json({ lorebook }, { status: 201 });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
