import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { ADMIN_USER_SEARCH_MAX, searchUsersForAdmin } from "@/lib/auth/user-refs";
import type { AdminUserSearchResponse } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QuerySchema = z.object({
  // normalizeQuery clips it to SEARCH_MAX_QUERY_LEN before it reaches SQL.
  q: z.string().default(""),
  limit: z.coerce.number().int().min(1).max(ADMIN_USER_SEARCH_MAX).default(ADMIN_USER_SEARCH_MAX),
});

/**
 * The admin billing picker's search: ILIKE over EVERY account's email, name and
 * `short_id` in SQL (trigram-indexed, migration 0100). Admin + 2FA via
 * withAdmin. Rows carry the short ref only — never the Better Auth uuid (§10 A2).
 */
export const GET = withAdmin(async (req, _ctx, _userId) => {
  const params = new URL(req.url).searchParams;
  const parsed = QuerySchema.safeParse({
    q: params.get("q") ?? undefined,
    limit: params.get("limit") ?? undefined,
  });
  if (!parsed.success) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const payload: AdminUserSearchResponse = {
    items: await searchUsersForAdmin(parsed.data.q, parsed.data.limit),
  };
  return NextResponse.json(payload);
});
