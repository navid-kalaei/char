import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import {
  deletePersona,
  getPersona,
  PersonaError,
  updatePersona,
  type PersonaInput,
} from "@/lib/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: { id: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const persona = await getPersona(userId, params.id);
  if (!persona) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ persona });
}

export async function PUT(
  req: Request,
  { params }: { params: { id: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: PersonaInput;
  try {
    body = (await req.json()) as PersonaInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    const persona = await updatePersona(userId, params.id, body);
    return NextResponse.json({ persona });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: { id: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await deletePersona(userId, params.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
