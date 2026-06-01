import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { PersonaError, setActivePersona, setDefaultPersona } from "@/lib/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  activeId?: string | null;
  defaultId?: string | null;
}

export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    if ("activeId" in body) await setActivePersona(userId, body.activeId ?? null);
    if ("defaultId" in body) await setDefaultPersona(userId, body.defaultId ?? null);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
