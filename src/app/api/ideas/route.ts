// Creator ideas collection — create-or-reopen (POST) + the "Your ideas" shelf
// (GET). Thin HTTP mappers over lib/characters/creator-store.ts; identity comes
// only from withUser, so an idea can never be written onto another account.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { createIdeaBodySchema } from "@/lib/characters/creator-schema";
import {
  createOrReopenIdea,
  listExampleIdeas,
  listIdeas,
  getIdeaDetail,
  readDealEstimate,
} from "@/lib/characters/creator-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Submit a sentence. An exact match (per user, whitespace-trimmed) REOPENS the
 * existing idea instead of forking a twin — so the response also carries what
 * that idea already has, which is what lets Spark send a returning user straight
 * to a populated idea page. An empty sentence is valid.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, createIdeaBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const { idea, reopened } = await createOrReopenIdea(userId, parsed.data.text);
  const detail = await getIdeaDetail(userId, idea.id);
  if (!detail) return NextResponse.json({ error: "Idea not found." }, { status: 404 });
  return NextResponse.json({ ...detail, reopened });
});

/** The shelf, plus what Spark's button must say before the tap: the user's cap
 *  and the price per dealt card. Shipped with the data rather than from a
 *  separate estimate endpoint (the studio's `models` precedent) so the number on
 *  the button and the ceiling the dealer enforces are read the same way. */
export const GET = withUser(async (_req, _ctx, userId) => {
  const [ideas, estimate, examples] = await Promise.all([
    listIdeas(userId),
    readDealEstimate(userId),
    listExampleIdeas(userId),
  ]);
  return NextResponse.json({ ideas, estimate, examples });
});
