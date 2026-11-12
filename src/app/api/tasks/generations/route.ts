// /api/tasks/generations — the wand's runs. POST creates one (run a managed LLM
// "task" generation, iteration 2); PATCH records its Accept/Regenerate/Edit
// outcome. Both act on a run, which is what makes the plural noun honest.
//
// The GET that used to sit here was NOT a read of runs — it was a one-line
// managed-vs-BYOK entitlement probe, so it moved to `/api/tasks/entitlement`
// rather than becoming a "list my generations" that returns `{managed}`.
//
// A thin HTTP mapper over `runTask`: withUser supplies the verified identity, zod
// validates the envelope, and the executor owns every gate (kill switch, tier,
// wallet, rate limit, idempotency) so a direct API call is enforced identically to
// the UI. No new public route — nothing added to proxy.ts.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { llmTaskSchema, taskOutcomeSchema, TASK_DEFS } from "@/lib/prompts/tasks";
import { runTask, recordTaskOutcome, type TaskErrorCode } from "@/lib/prompts/task-executor";
import { isPrivateChat, privateChatResponse } from "@/lib/chat/private-chat";
import { resolveChatRef } from "@/lib/chat/chats";
import { MAX_MESSAGE_CHARS } from "@/lib/text-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({
  task: llmTaskSchema,
  // Per-task shape is validated by the executor against the task's own schema.
  variables: z.unknown(),
  groupId: z.string().uuid(),
  attempt: z.number().int().min(1),
  /** The chat this run excerpts text from, when it does (the chat room's image
   *  prompt). Optional: the task also runs outside a chat. Lets the server refuse
   *  a private chat's text instead of trusting the client not to send it. */
  chatRef: z.string().min(1).max(200).optional(),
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
  // 504, not 502: the model never answered inside our budget. An access log
  // reading "502 in 60s" points the on-call at us; "504 in 60s" points at the
  // model pinned to this task.
  generation_timeout: 504,
};

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { task, variables, groupId, attempt, chatRef } = parsed.data;

  // `scene` is a chat-text excerpt that runTask stores in llm_task_run and traces.
  if (chatRef && task === "image_prompt_from_scene") {
    const chat = await resolveChatRef(userId, chatRef);
    if (!chat) return NextResponse.json({ error: "Chat not found." }, { status: 404 });
    if (isPrivateChat(chat)) return privateChatResponse("Image generation");
  }

  // Internal tasks (e.g. image_screen) run inside their own server flow with
  // platform-paid metering and server-assembled inputs — invoking one here would
  // bill the caller for a text-only run of a multimodal screen. Reject.
  if (TASK_DEFS[task].internal) {
    return NextResponse.json(
      { error: "This task cannot be invoked directly.", code: "invalid_variables" },
      { status: 400 },
    );
  }

  const result = await runTask({ userId, task, variables, groupId, attempt });
  if (result.ok) {
    return NextResponse.json({
      runRef: result.runRef,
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

// GET — the wand's entitlement probe (U3). Managed users get the ENABLED wand
// (zero balance is discovered on click → the top-up state, not disabled here);
// BYOK users get the DISABLED wand + upgrade tooltip. Only the managed-vs-BYOK
// split is exposed — balance is intentionally NOT read here (a $0 managed user
// keeps an enabled wand). This is UX only; the executor is the security gate.
// PATCH — record the Accept/Regenerate/Edit/dismiss outcome on a run row (R5).
// `runRef` is the run's humane short id (§10 A2) — the only form of this row's
// id that ever reaches a client — and it is scoped to the caller in
// recordTaskOutcome, so this can only ever touch the user's own row; a
// foreign/unknown ref is a 404 (never a cross-user write).
const OutcomeSchema = z.object({
  runRef: z.string().min(1).max(64),
  outcome: taskOutcomeSchema,
  // The kept text, only meaningful for `edited`; capped like any user-authored field.
  finalText: z.string().max(MAX_MESSAGE_CHARS).optional(),
});

export const PATCH = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, OutcomeSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { runRef, outcome, finalText } = parsed.data;

  const res = await recordTaskOutcome({ userId, runRef, outcome, finalText });
  if (!res.ok) return NextResponse.json({ error: "Run not found." }, { status: 404 });
  return NextResponse.json({ ok: true });
});
