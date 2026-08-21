import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { PersonaError, setActivePersona, setDefaultPersona } from "@/lib/personas/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Both are persona SHORT refs (§10 A2), or null to clear the slot. */
const BodySchema = z.object({
  activeId: z.string().nullable().optional(),
  defaultId: z.string().nullable().optional(),
});

// PUT, not POST: this REPLACES a named singleton (§14.11) — there is nothing to
// create, and sending it twice is the same as sending it once.
export const PUT = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;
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
});
