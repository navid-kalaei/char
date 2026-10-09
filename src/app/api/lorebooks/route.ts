import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { z } from "zod";
import { createLorebook, LorebookError } from "@/lib/lorebooks/lorebooks";
import { listLorebookRows } from "@/lib/lorebooks/lorebook-list";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { LorebookInputSchema } from "@/lib/lorebooks/lorebook-types";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PageQuerySchema = z.object({ offset: z.coerce.number().int().min(0).default(0) });

/** One page of the /lorebooks manager (`listLorebookRows`, newest first). */
export const GET = withUser(async (req, _ctx, userId) => {
  const parsed = PageQuerySchema.safeParse({
    offset: new URL(req.url).searchParams.get("offset") ?? undefined,
  });
  if (!parsed.success) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  return NextResponse.json(
    await listLorebookRows(userId, { offset: parsed.data.offset, limit: LIST_PAGE_SIZE }),
  );
});

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, LorebookInputSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  try {
    const lorebook = await createLorebook(userId, parsed.data);
    return NextResponse.json({ lorebook }, { status: 201 });
  } catch (err) {
    if (err instanceof LorebookError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
