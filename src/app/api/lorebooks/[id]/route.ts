import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { deleteLorebook, getLorebook, LorebookError, updateLorebook, type LorebookInput } from "@/lib/lorebooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const lorebook = await getLorebook(userId, params.id);
  if (!lorebook) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ lorebook });
}

export async function PUT(req: Request, { params }: { params: { id: string } }) {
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
    const lorebook = await updateLorebook(userId, params.id, body);
    return NextResponse.json({ lorebook });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await deleteLorebook(userId, params.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
