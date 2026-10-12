import { NextResponse } from "next/server";
import { z } from "zod";
import { ageRestrictedResponse, getSession } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { ipSubject } from "@/lib/client-ip";
import {
  GUEST_VIEWER,
  discoverViewerFor,
} from "@/lib/discover/discover-cards";
import { DEFAULT_DISCOVER_SORT, DISCOVER_SORTS } from "@/lib/discover/discover-rank";
import { DISCOVER_TAG_MAX_LEN, searchPublicCharacters } from "@/lib/discover/discover-search";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { checkRateLimit } from "@/lib/rate-limit";
import { normalizeQuery, searchTerms } from "@/lib/search-terms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The per-subject brake: a search per settled keystroke plus "Show more" pages
// sits far under this; a scripted trigram scan does not. Fails open — a
// limiter hiccup must not blank the home page's search.
const SEARCH_PER_MIN = 90;
const SEARCH_PER_DAY = 3000;

const QuerySchema = z.object({
  q: z.string().optional(),
  tag: z.string().trim().max(DISCOVER_TAG_MAX_LEN).optional(),
  sort: z.enum(DISCOVER_SORTS).default(DEFAULT_DISCOVER_SORT),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * One page of Discover's search / tag filter, sorted and paged in SQL over
 * every live published character (`discover-search.ts`). PUBLIC — allowlisted
 * in src/proxy.ts and scripts/route-guard-tests.mjs: the grid it feeds is
 * public, and a logged-out visitor's search must answer. The session only
 * adds the per-viewer bits (saved, resume link), the way the page does; a
 * stored-minor account gets the same 403 every API route gives it.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const parsed = QuerySchema.safeParse({
    q: params.get("q") ?? undefined,
    tag: params.get("tag") ?? undefined,
    sort: params.get("sort") ?? undefined,
    offset: params.get("offset") ?? undefined,
  });
  if (!parsed.success) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const session = await getSession();
  const user = session?.user ?? null;
  if (user && isMinor(user)) return ageRestrictedResponse();

  const subject = user?.id ?? (ipSubject(req) ? `ip:${ipSubject(req)}` : null);
  if (subject) {
    const limited = await checkRateLimit({
      bucket: "discover_search",
      subject,
      perMin: SEARCH_PER_MIN,
      perDay: SEARCH_PER_DAY,
    });
    if (!limited.ok) {
      return NextResponse.json(
        { error: "Too many searches — wait a moment and try again.", code: "rate_limited", retryAfterSec: limited.retryAfterSec },
        { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } },
      );
    }
  }

  const { q, tag, sort, offset } = parsed.data;
  const { items, total } = await searchPublicCharacters(
    // Clipped at the boundary (`normalizeQuery`); "" = no search. A chip label
    // that trims to nothing is no tag.
    { terms: searchTerms(normalizeQuery(q)), tag: tag || null, sort, offset, limit: LIST_PAGE_SIZE },
    user ? await discoverViewerFor(user) : GUEST_VIEWER,
  );
  return NextResponse.json({ items, total });
}
