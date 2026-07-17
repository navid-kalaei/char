// POST /api/tasks/generate — run one managed LLM "task" generation (iteration 2).
// A thin HTTP mapper over `runTask`: withUser supplies the verified identity, zod
// validates the envelope, and the executor owns every gate (kill switch, tier,
// wallet, rate limit, idempotency) so a direct API call is enforced identically to
// the UI. No new public route — nothing added to proxy.ts.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { llmTaskSchema } from "@/lib/prompts/tasks";
import { runTask, type TaskErrorCode } from "@/lib/prompts/task-executor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({
  task: llmTaskSchema,
  // Per-task shape is validated by the executor against the task's own schema.
  variables: z.unknown(),
  groupId: z.string().uuid(),
  attempt: z.number().int().min(1),
});

const STATUS: Record<TaskErrorCode, number> = {
  feature_disabled: 403,
  invalid_variables: 400,
  tier_restricted: 403,
  insufficient_balance: 402,
  rate_limited: 429,
  duplicate: 409,
  prompt_unavailable: 503,
  generation_failed: 502,
};

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { task, variables, groupId, attempt } = parsed.data;

  const result = await runTask({ userId, task, variables, groupId, attempt });
  if (result.ok) {
    return NextResponse.json({
      runId: result.runId,
      groupId: result.groupId,
      attempt: result.attempt,
      model: result.model,
      output: result.output,
    });
  }

  const headers = result.retryAfterSec ? { "Retry-After": String(result.retryAfterSec) } : undefined;
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
      ...(result.availableMicro != null ? { availableMicro: result.availableMicro } : {}),
      ...(result.requiredMicro != null ? { requiredMicro: result.requiredMicro } : {}),
    },
    { status: STATUS[result.code], headers },
  );
});
