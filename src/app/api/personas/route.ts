import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { createPersona, listPersonas, PersonaError } from "@/lib/personas/personas";
import { PersonaInputSchema } from "@/lib/personas/persona-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (_req, _ctx, userId) => {
  const store = await listPersonas(userId);
  return NextResponse.json(store);
});

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, PersonaInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const persona = await createPersona(userId, parsed.data);
    return NextResponse.json({ persona }, { status: 201 });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
