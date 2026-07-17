import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { llmTaskSchema } from "@/lib/prompts/tasks";
import { getPromptRuns, recordRunsAccess } from "@/lib/prompts/admin-prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The R15 minimal-visibility gate: recent runs carry raw user-authored input/output
// (the deepest, most privacy-sensitive view), so they are NOT shipped with the page —
// an admin reveals them here explicitly, and the access is LOGGED (who + when + how
// many rows) BEFORE the raw content is returned, even if the response never arrives.
// admin + 2FA via withAdmin; identity is the verified session, never the body.
const RunsSchema = z.object({ task: llmTaskSchema, limit: z.number().int().min(1).max(100).default(25) });

export const POST = withAdmin(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, RunsSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { task, limit } = parsed.data;

  const runs = await getPromptRuns(task, limit);
  await recordRunsAccess({ task, actorUserId: userId, runCount: runs.length });
  return NextResponse.json({ runs });
});
