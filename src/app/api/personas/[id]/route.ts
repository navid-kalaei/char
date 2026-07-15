import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { deletePersona, getPersona, PersonaError, updatePersona } from "@/lib/personas/personas";
import { PersonaInputSchema } from "@/lib/personas/persona-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (
  _req,
  { params }: { params: Promise<{ id: string }> },
  userId
) => {
  const { id } = await params;
  const persona = await getPersona(userId, id);
  if (!persona) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ persona });
});

export const PUT = withUser(async (
  req,
  { params }: { params: Promise<{ id: string }> },
  userId
) => {
  const { id } = await params;
  const parsed = await readJsonBody(req, PersonaInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const persona = await updatePersona(userId, id, parsed.data);
    return NextResponse.json({ persona });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});

export const DELETE = withUser(async (
  _req,
  { params }: { params: Promise<{ id: string }> },
  userId
) => {
  const { id } = await params;
  try {
    await deletePersona(userId, id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
