import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { parseImageSort, parsePublishedFilter } from "@/lib/images/arrange";
import { imageLibrarySummary, listImagePage, listImageSubjects } from "@/lib/images/library";
import { LIST_PAGE_SIZE } from "@/lib/list-page";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  // A short ref; anything longer is not one of ours.
  subject: z.string().min(1).max(64).nullable(),
});

/**
 * My images, one page at a time (mobile M-24): sorted, filtered and paged in
 * SQL. `sort`/`status` parse leniently like the page's URL (unknown → the
 * default). Page 0 also carries the subject list and the library summary.
 */
export const GET = withUser(async (req, _ctx, userId) => {
  const params = new URL(req.url).searchParams;
  const parsed = QuerySchema.safeParse({
    offset: params.get("offset") ?? undefined,
    subject: params.get("subject"),
  });
  if (!parsed.success) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const { offset, subject } = parsed.data;
  const view = {
    sort: parseImageSort(params.get("sort")),
    subject,
    published: parsePublishedFilter(params.get("status")),
  };
  const [page, head] = await Promise.all([
    listImagePage(userId, view, { offset, limit: LIST_PAGE_SIZE }),
    offset === 0
      ? Promise.all([listImageSubjects(userId), imageLibrarySummary(userId)])
      : Promise.resolve(null),
  ]);
  return NextResponse.json(
    head
      ? { ...page, subjects: head[0], libraryTotal: head[1].total, newestAt: head[1].newestAt }
      : page,
  );
});
