import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { llmTaskSchema } from "@/lib/prompts/tasks";
import { getPromptRuns, recordRunsAccess } from "@/lib/prompts/admin-prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The R15 minimal-visibility gate: recent runs carry raw user-authored input/output
// (the deepest, most privacy-sensitive view), so they are NOT shipped with the page —
// an admin reveals them here explicitly, and the access is LOGGED (who + when + how
// many rows) BEFORE the raw content is returned, even if the response never arrives.
// admin + 2FA via withAdmin; identity is the verified session, never the body.
//
// GET, with the task as a path segment and `?limit=` shaping the window (§10
// A1/A7) — it was a POST carrying both in a body. The access-log write is NOT a
// state change the caller asked for: it is our bookkeeping ABOUT the read, which
// is why a safe verb is still the honest one here. It stays ordered BEFORE the
// content is returned, so a response that never arrives is still logged.
const LIMIT_SCHEMA = z.coerce.number().int().min(1).max(100).catch(25);

type Ctx = { params: Promise<{ task: string }> };

export const GET = withAdmin(async (req, ctx: Ctx, userId) => {
  const parsed = llmTaskSchema.safeParse(decodeURIComponent((await ctx.params).task));
  if (!parsed.success) return NextResponse.json({ error: "Unknown task" }, { status: 400 });
  const task = parsed.data;
  const limit = LIMIT_SCHEMA.parse(new URL(req.url).searchParams.get("limit") ?? undefined);

  const runs = await getPromptRuns(task, limit);
  await recordRunsAccess({ task, actorUserId: userId, runCount: runs.length });
  return NextResponse.json({ runs });
});
