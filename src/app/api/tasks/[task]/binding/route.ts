import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { TASK_DEFS, llmTaskSchema, type LlmTask } from "@/lib/prompts/tasks";
import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { eligibleTaskModels } from "@/lib/prompts/task-binding";
import { SUGGESTION_PRICES_MICRO } from "@/lib/characters/creator-schema";
import { getProvider, isManagedSource } from "@/lib/connection/providers";
import { hasSecret } from "@/lib/connection/secrets";
import { readSettings, writeSettings, type ModelRef } from "@/lib/settings/settings";
import type { TaskBindingResponse, TaskModelChoice } from "@/lib/validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The task→model binding surface (task→model→route program): what a task's
// picker offers, and the ONE writer of `AppSettings.taskBindings`. The task is
// a PATH segment (§10 A1 — required identity never rides a query param, and it
// used to be `?task=` on GET and a body field on PUT: two spellings of the same
// thing). Validation
// lives HERE (write time) plus in the resolver (run time) — the stored doc's
// schema only checks shape (settings-schema.ts explains why).
//
// Internal / non-selectable tasks 400 on BOTH verbs: a binding for a screen
// task must not even be readable state ("generation may be BYOK; judgment
// never" — the resolver ignores such keys, this route refuses to create them).

/** Parse + policy-gate the task param shared by both verbs. */
function selectableTask(raw: unknown): { task: LlmTask } | { error: NextResponse } {
  const parsed = llmTaskSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: NextResponse.json({ error: "Unknown task" }, { status: 400 }) };
  }
  if (TASK_DEFS[parsed.data].userSelectable !== true) {
    return {
      error: NextResponse.json({ error: "This task's model is not selectable" }, { status: 400 }),
    };
  }
  return { task: parsed.data };
}

async function bindingState(userId: string, task: LlmTask): Promise<TaskBindingResponse> {
  const def = TASK_DEFS[task];
  const [settings, eligible, active] = await Promise.all([
    readSettings(userId),
    eligibleTaskModels(task),
    // The admin pin (what a null binding runs) — best-effort: a task with no
    // active prompt row yet simply omits the default marker.
    getActivePrompt(task).catch(() => null),
  ]);
  const choices: TaskModelChoice[] = eligible.map((m) => {
    const flat = task === "creator_suggestion" ? SUGGESTION_PRICES_MICRO[m.id] : undefined;
    return {
      id: m.id,
      name: m.name,
      description: m.description,
      contextWindow: m.contextWindow,
      ...(flat
        ? { flatPerCardMicro: flat.priceMicro }
        : { inputPerMillion: m.price.inputPerMillion, outputPerMillion: m.price.outputPerMillion }),
    };
  });
  return {
    task,
    byokAllowed: def.byok === true,
    binding: settings.taskBindings[task] ?? null,
    defaultModelId: active?.model,
    choices,
  };
}

type Ctx = { params: Promise<{ task: string }> };

export const GET = withUser(async (_req, ctx: Ctx, userId) => {
  const sel = selectableTask((await ctx.params).task);
  if ("error" in sel) return sel.error;
  return NextResponse.json(await bindingState(userId, sel.task));
});

const PutBodySchema = z.object({
  /** null = clear the binding (back to the admin default). */
  model: z.string().min(1).nullable(),
  /** Required with a non-null model — a model is meaningless detached from its
   *  source (the /api/connection/active rule). */
  source: z.string().optional(),
});

export const PUT = withUser(async (req, ctx: Ctx, userId) => {
  const parsed = await readJsonBody(req, PutBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const sel = selectableTask((await ctx.params).task);
  if ("error" in sel) return sel.error;
  const { task } = sel;
  const def = TASK_DEFS[task];

  const settings = await readSettings(userId);
  const next: Record<string, ModelRef> = { ...settings.taskBindings };

  if (parsed.data.model === null) {
    delete next[task];
  } else {
    const source = (parsed.data.source ?? "").trim();
    const model = parsed.data.model.trim();
    if (!source) {
      return NextResponse.json({ error: "Provide the model's source" }, { status: 400 });
    }
    if (isManagedSource(source)) {
      const eligible = await eligibleTaskModels(task);
      if (!eligible.some((m) => m.id === model)) {
        return NextResponse.json(
          { error: "That model is not available for this task" },
          { status: 400 },
        );
      }
    } else {
      // BYOK ref: the task must allow it, the provider must be real, and the
      // user must already hold a key for it (same bar as an ad-hoc connection
      // switch — /api/connection/active).
      const provider = getProvider(source);
      if (def.byok !== true) {
        return NextResponse.json(
          { error: "This task runs on managed models only" },
          { status: 400 },
        );
      }
      if (!provider || !provider.secretKey || provider.managed) {
        return NextResponse.json({ error: "Unknown provider" }, { status: 400 });
      }
      if (!(await hasSecret(userId, provider.secretKey))) {
        return NextResponse.json(
          { error: "That provider isn't configured yet. Add a key under Manage connections." },
          { status: 400 },
        );
      }
    }
    next[task] = { source, model };
  }

  await writeSettings(userId, { taskBindings: next });
  return NextResponse.json(await bindingState(userId, task));
});
