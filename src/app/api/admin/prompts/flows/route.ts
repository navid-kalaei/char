import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { assertNever } from "@/lib/utils";
import { flowInputsSchema, listFlowRuns, startFlowRun } from "@/lib/prompts/flow-playground";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Flow playground: start one multi-stage test run (POST) / list recent runs
// (GET). Admin + 2FA. The run executes DETACHED — the response returns the run
// id immediately and the client polls /flows/[id]; a flow is many provider
// calls on the dedicated test credential, far too long for one request.

const LIMIT_SCHEMA = z.coerce.number().int().min(1).max(50).catch(20);

export const POST = withAdmin(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, flowInputsSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const out = await startFlowRun({ inputs: parsed.data, adminUserId: userId });
  if (!out.ok) {
    switch (out.code) {
      case "rate_limited":
        return NextResponse.json(
          { error: out.message, retryAfterSec: out.retryAfterSec },
          { status: 429 },
        );
      case "already_running":
        return NextResponse.json({ error: out.message }, { status: 409 });
      case "no_versions":
        return NextResponse.json({ error: out.message }, { status: 400 });
      default:
        return assertNever(out.code);
    }
  }
  return NextResponse.json({ runId: out.runId });
});

export const GET = withAdmin(async (req) => {
  const limit = LIMIT_SCHEMA.parse(new URL(req.url).searchParams.get("limit") ?? undefined);
  return NextResponse.json({ runs: await listFlowRuns(limit) });
});
