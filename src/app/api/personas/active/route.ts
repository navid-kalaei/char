import { NextResponse } from "next/server";
import { PersonaError, setActivePersona, setDefaultPersona } from "@/lib/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  activeId?: string | null;
  defaultId?: string | null;
}

export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    if ("activeId" in body) await setActivePersona(body.activeId ?? null);
    if ("defaultId" in body) await setDefaultPersona(body.defaultId ?? null);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
