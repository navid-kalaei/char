import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { CHAT_SORT_PARAM, CHAT_VIEW_PARAM, parseChatSort, parseChatView } from "@/lib/chat/chat-list-arrange";
import { loadChatListPage } from "@/lib/chat/chat-list-page";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { displayNowMs } from "@/lib/now";
import { normalizeQuery } from "@/lib/search-terms";
import { TIMEFRAME_PARAM, parseTimeframe } from "@/lib/timeframe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PageQuerySchema = z.object({ offset: z.coerce.number().int().min(0).default(0) });

/** One page of the /chats list (mobile M-24): `?view=`, `?sort=`, `?time=`
 *  (unknown → the default, like the page), `?q=` and `?offset=`. The page
 *  renders the first page itself; "Show more" and every filter change read
 *  here. The "Active" window is measured against THIS server's clock, the same
 *  `displayNowMs` the page used. */
export const GET = withUser(async (req, _ctx, userId) => {
  const params = new URL(req.url).searchParams;
  const parsed = PageQuerySchema.safeParse({ offset: params.get("offset") ?? undefined });
  if (!parsed.success) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const page = await loadChatListPage(userId, {
    view: parseChatView(params.get(CHAT_VIEW_PARAM)),
    sort: parseChatSort(params.get(CHAT_SORT_PARAM)),
    time: parseTimeframe(params.get(TIMEFRAME_PARAM)),
    // Clipped at the boundary (`normalizeQuery`); "" = no search.
    q: normalizeQuery(params.get("q")),
    offset: parsed.data.offset,
    limit: LIST_PAGE_SIZE,
    now: displayNowMs(),
  });
  return NextResponse.json(page);
});
