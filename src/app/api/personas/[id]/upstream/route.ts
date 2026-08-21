import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { applyUpstream } from "@/lib/community/persona-copies";
import { UPSTREAM_MODES } from "@/lib/community/types";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Answer the "the creator published a newer version" offer on one of the
 * caller's persona copies (§10.4 offer-never-push, wireframe §04).
 *
 * The load-bearing gate is `update` vs `overwrite`: the one-tap `update` is
 * refused with **409 `edited`** when the copy has diverged from the version it
 * was reconciled with, so the quiet path can never destroy someone's edits. The
 * client's answer to that 409 is the three-way choice sheet, whose "apply as a
 * new version" sends `overwrite` — an explicit, informed decision.
 *
 * The copy is the caller's own private row — which is why this lives under
 * `/api/personas` and not `/api/community` (§10 A1: the path names the thing
 * being changed). `withUser` + a userId scope in the data layer, so a foreign
 * persona ref is the same 404 as an absent one. No emailVerified gate: nothing
 * here becomes public or feeds ranking.
 */
const BodySchema = z.object({ mode: z.enum(UPSTREAM_MODES) });

export const POST = withUser(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const { id } = await params;
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  let result;
  try {
    result = await applyUpstream(userId, id, parsed.data.mode);
  } catch (err) {
    reportError("community.persona.upstream", err, { userId });
    return NextResponse.json({ error: "Couldn't apply the update. Try again." }, { status: 500 });
  }

  if (!result.ok) {
    switch (result.code) {
      case "not_found":
        return NextResponse.json({ error: "Persona not found.", code: result.code }, { status: 404 });
      case "no_update":
        return NextResponse.json(
          { error: "This persona is already up to date.", code: result.code },
          { status: 409 },
        );
      case "edited":
        return NextResponse.json(
          {
            error: "You've changed your copy — choose how to bring in the creator's version.",
            code: result.code,
          },
          { status: 409 },
        );
      default:
        return assertNever(result.code);
    }
  }

  return NextResponse.json({ personaRef: result.personaRef, seq: result.seq, mode: result.mode });
});
