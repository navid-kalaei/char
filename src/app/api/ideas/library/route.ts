import { NextResponse } from "next/server";
import { z } from "zod";
import { accountDisplayName, withUser } from "@/lib/auth/current-user";
import { listIdeaPage, readDealEstimate } from "@/lib/characters/creator-store";
import { parseIdeaSort } from "@/lib/characters/idea-list-arrange";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { normalizeQuery } from "@/lib/search-terms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QuerySchema = z.object({ offset: z.coerce.number().int().min(0).default(0) });

/**
 * /ideas, one page at a time (mobile M-24): `?sort=` (unknown → the default,
 * like the page), `?q=` (search) and `?offset=`. Every page also carries the
 * unfiltered count (`all`) and the deal estimate the row buttons price with.
 */
export const GET = withUser(async (req, _ctx, userId) => {
  const params = new URL(req.url).searchParams;
  const parsed = QuerySchema.safeParse({ offset: params.get("offset") ?? undefined });
  if (!parsed.success) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const [personas, accountName, estimate] = await Promise.all([
    listPersonas(userId),
    accountDisplayName(userId),
    readDealEstimate(userId),
  ]);
  // The search matches the sentence as the row shows it — {{user}} resolved
  // exactly as the page resolves it.
  const userName = resolveUserName(
    personas.personas.find((p) => p.id === personas.activeId)?.name,
    accountName,
  );
  const page = await listIdeaPage(
    userId,
    { sort: parseIdeaSort(params.get("sort")), q: normalizeQuery(params.get("q")) },
    { offset: parsed.data.offset, limit: LIST_PAGE_SIZE, userName },
  );
  return NextResponse.json({ ...page, estimate });
});
