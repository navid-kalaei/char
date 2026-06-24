import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { createPersona, listPersonas, PersonaError } from "@/lib/personas";
import { PersonaInputSchema } from "@/lib/persona-types";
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
  const store = await listPersonas(userId);
  return NextResponse.json(store);
}

export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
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
}
