// POST /api/characters/[id]/sections/[key]/restore — "restore previous" on a
// build section's ⋯ menu (wireframe §03: "Old version kept under the section's
// ⋯").
//
// LORE ONLY, and that is the whole point: the prose sections live in the card,
// so every landing and every reroll is a lineage snapshot and restoring one is
// the existing history revert (`GET/POST /api/characters/[id]/history`). Lore
// lives in real lorebook rows OUTSIDE that chain, so the reroll stashes what it
// deleted on the build row and this is the door back. Free — it restores bytes
// we already have, it generates nothing.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { restoreLore, type RestoreLoreResult } from "@/lib/characters/creator-build";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string; key: string }>;
}

const STATUS: Record<Extract<RestoreLoreResult, { ok: false }>["code"], number> = {
  not_found: 404,
  nothing_to_restore: 409,
  build_busy: 409,
};

export const POST = withUser(async (_req, { params }: Ctx, userId) => {
  const { id, key } = await params;
  if (decodeURIComponent(key) !== "lore") {
    return NextResponse.json(
      {
        error: "Only lore restores here — prose sections restore from the character's history.",
        code: "invalid_section",
      },
      { status: 400 },
    );
  }
  const resolved = await resolveLineageRef(userId, decodeURIComponent(id));
  if (!resolved) return NextResponse.json({ error: "Character not found." }, { status: 404 });

  const result = await restoreLore(userId, resolved.id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.message, code: result.code },
      { status: STATUS[result.code] },
    );
  }
  return NextResponse.json({ ok: true });
});
