import { NextResponse } from "next/server";
import { createPersona, listPersonas, PersonaError, type PersonaInput } from "@/lib/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const store = await listPersonas();
  return NextResponse.json(store);
}

export async function POST(req: Request) {
  let body: PersonaInput;
  try {
    body = (await req.json()) as PersonaInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    const persona = await createPersona(body);
    return NextResponse.json({ persona }, { status: 201 });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
