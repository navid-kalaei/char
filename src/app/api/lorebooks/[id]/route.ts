import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { deleteLorebook, getLorebook, LorebookError, updateLorebook } from "@/lib/lorebooks";
import { LorebookInputSchema } from "@/lib/lorebook-types";
import { readJsonBody } from "@/lib/validation";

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
  const parsed = await readJsonBody(req, LorebookInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const lorebook = await updateLorebook(userId, params.id, parsed.data);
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
