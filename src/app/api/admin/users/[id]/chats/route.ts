import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { resolveUserRef } from "@/lib/auth/user-refs";
import { listUserChatsForAdmin } from "@/lib/chat/admin-chat-list";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { normalizeQuery } from "@/lib/search-terms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const PageQuerySchema = z.object({ offset: z.coerce.number().int().min(0).default(0) });

/** One page of the account's chats for the admin viewer: `?q=` searched over
 *  titles, character names and EVERY message body in SQL, `?offset=` paged.
 *  The page renders page 0 itself; every search and "Show more" reads here. */
export const GET = withAdmin(async (req, ctx: Ctx, _adminId) => {
  const targetId = await resolveUserRef(decodeURIComponent((await ctx.params).id));
  if (!targetId) return NextResponse.json({ error: "User not found." }, { status: 404 });
  const params = new URL(req.url).searchParams;
  const parsed = PageQuerySchema.safeParse({ offset: params.get("offset") ?? undefined });
  if (!parsed.success) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const page = await listUserChatsForAdmin(targetId, {
    q: normalizeQuery(params.get("q")),
    offset: parsed.data.offset,
    limit: LIST_PAGE_SIZE,
  });
  return NextResponse.json(page, { headers: { "Cache-Control": "no-store, private" } });
});
