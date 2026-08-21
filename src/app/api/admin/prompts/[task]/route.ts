import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { assertNever } from "@/lib/utils";
import { llmTaskSchema } from "@/lib/prompts/tasks";
import { MAX_FALLBACK_CHAIN, saveDraftVersion, activateVersion } from "@/lib/prompts/admin-prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Two privileged prompt mutations, both admin + 2FA (withAdmin). `saveVersion`
// appends a new draft version (never mutates a prior one); `activate` flips the
// active flag (rollback = activating an older version) and writes the audit trail.
// The identity that lands in the R16 trail comes ONLY from the verified session
// (the `userId` withAdmin supplies), never the request body.
//
// The TASK is the path segment (§10 A1) — it used to be a body field on a route
// whose path spelled the verb (`/api/admin/prompts/edit`, which §10 A5 rules
// out). PATCH, because both actions modify an existing task's prompt state.
const EditSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("saveVersion"),
    template: z.string().min(1).max(100_000),
    model: z.string().min(1),
    fallbackModels: z.array(z.string().min(1)).max(MAX_FALLBACK_CHAIN).default([]),
    notes: z.string().max(2000).default(""),
  }),
  z.object({
    action: z.literal("activate"),
    promptId: z.string().uuid(),
  }),
]);

type Ctx = { params: Promise<{ task: string }> };

export const PATCH = withAdmin(async (req, ctx: Ctx, userId) => {
  const task = llmTaskSchema.safeParse(decodeURIComponent((await ctx.params).task));
  if (!task.success) return NextResponse.json({ error: "Unknown task" }, { status: 400 });
  const parsed = await readJsonBody(req, EditSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  try {
    switch (body.action) {
      case "saveVersion":
        return NextResponse.json({
          view: await saveDraftVersion({
            task: task.data,
            template: body.template,
            model: body.model,
            fallbackModels: body.fallbackModels,
            notes: body.notes,
            actorUserId: userId,
          }),
        });
      case "activate":
        return NextResponse.json({
          view: await activateVersion({ task: task.data, promptId: body.promptId, actorUserId: userId }),
        });
      default:
        return assertNever(body);
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Edit failed" },
      { status: 400 },
    );
  }
});
