// POST /api/admin/community/characters — the admin publish door.
//
// It was `POST /api/admin/publish/[id]`: one segment carrying TWO different id
// types by method (S2 — a lineage id on POST/DELETE, a catalog public id on
// PATCH). §10 A5 splits them: publishing is a POST to the COLLECTION with the
// character named in the body, exactly like the user-facing door, and the two
// catalog-addressed verbs move to `[id]` beside it.
//
// The SOURCE account is always the calling admin's own (session-derived) — a
// userId is never accepted from request input, preserving the isolation
// invariant (see current-user.ts). The target is the env-pinned library account
// (see public-library.ts).

import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { publishCharacter } from "@/lib/characters/public-library";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { PricePointSchema } from "@/lib/community/character-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The admin's OWN character by its humane short ref (§10 A2) — the same body
 *  field the user-facing publish door takes. */
const BodySchema = z.object({
  characterRef: z.string().min(1).max(200),
  /** The list price (a ladder rung) or null for free; absent keeps it. */
  priceMicro: PricePointSchema.nullable().optional(),
});

export const POST = withAdmin(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  // userId-scoped, so a ref that isn't the admin's own is the same 404 as an
  // unknown one — this door publishes FROM the admin's library, nowhere else.
  const resolved = await resolveLineageRef(userId, parsed.data.characterRef);
  if (!resolved) return NextResponse.json({ error: "Character not found." }, { status: 404 });

  try {
    const result = await publishCharacter(userId, resolved.id, parsed.data.priceMicro);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    // Same body as the user-facing door (`CharacterPublishedSchema`) so the one
    // publish flow can parse either answer — the admin bypass is a different
    // GATE, not a different result.
    return NextResponse.json({ publicId: result.publicId, seq: result.seq, url: result.url });
  } catch (err) {
    const message = publicErrorMessage(err, "Publish failed. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
});
