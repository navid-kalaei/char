import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { DISCOVER_TAG_MAX_LEN } from "@/lib/discover/discover-search";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { checkRateLimit } from "@/lib/rate-limit";
import { normalizeQuery, searchTerms } from "@/lib/search-terms";
import { parseStudioCommunityChip, studioCommunityPage } from "@/lib/studio/studio-community";
import { STUDIO_COMMUNITY_SORTS } from "@/lib/studio/studio-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The same brake as Discover's search (a trigram scan over the platform-wide
// catalog): a search per settled keystroke plus "Show more" pages sits far
// under it; a script does not. Fails open, like every limiter here.
const SEARCH_PER_MIN = 90;
const SEARCH_PER_DAY = 3000;

const QuerySchema = z.object({
  q: z.string().optional(),
  // `tag:` + a chip label — a tag is a chip, never a paragraph.
  chip: z.string().max("tag:".length + DISCOVER_TAG_MAX_LEN).default("all"),
  sort: z.enum(STUDIO_COMMUNITY_SORTS).default("popular"),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * One page of the opted-in community characters (studio slice 4), searched,
 * chip-filtered and ranked in SQL over every live opted-in character
 * (`studio-community.ts`). Signed-in only — the studio is. Page 0 also carries
 * the browse modal's chip facets ("Mine · n", the popular tags).
 */
export const GET = withUser(async (req, _ctx, userId) => {
  const params = new URL(req.url).searchParams;
  const parsed = QuerySchema.safeParse({
    q: params.get("q") ?? undefined,
    chip: params.get("chip") ?? undefined,
    sort: params.get("sort") ?? undefined,
    offset: params.get("offset") ?? undefined,
  });
  const chip = parsed.success ? parseStudioCommunityChip(parsed.data.chip) : null;
  if (!parsed.success || chip === null) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const limited = await checkRateLimit({
    bucket: "studio_community_search",
    subject: userId,
    perMin: SEARCH_PER_MIN,
    perDay: SEARCH_PER_DAY,
  });
  if (!limited.ok) {
    return NextResponse.json(
      { error: "Too many searches — wait a moment and try again.", code: "rate_limited", retryAfterSec: limited.retryAfterSec },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } },
    );
  }

  const { q, sort, offset } = parsed.data;
  const page = await studioCommunityPage(
    userId,
    // Clipped at the boundary (`normalizeQuery`); "" = no search.
    { terms: searchTerms(normalizeQuery(q)), chip, sort, offset, limit: LIST_PAGE_SIZE },
    { facets: offset === 0 },
  );
  return NextResponse.json(page);
});
