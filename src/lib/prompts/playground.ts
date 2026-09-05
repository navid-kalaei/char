// Admin prompt playground (server side) — run a DRAFT template + model against
// sample variables BEFORE it is saved/activated, with the task's real contracts:
// variables validated by the task's zod schema, the render going through the
// same fence/clamp path as production, and the model's answer judged by the
// task's `output` contract. Every test is recorded three ways:
//   • an `llm_prompt_test_run` row — the ACTIVATION GATE's evidence (a version
//     may only go live once a test of that exact template+model passed);
//   • a `usage_event` row with task='prompt_playground' (the connection_probe
//     precedent) — real platform spend, visible to platform-cogs-watch and
//     marked as test cost in /admin/analytics;
//   • a platform trace via traceGeneration (langfuse-tests.ts requires every
//     provider call site to trace).
//
// MONEY RULE: playground calls NEVER use the catalog production credential.
// They run on the dedicated CHAR_PROMPT_TEST_API_KEY (env) — unset means the
// playground fails loud, it never silently falls back to the prod key. The fake
// seam (CHAR_FAKE_INFERENCE) still short-circuits in dev with no key at all.

import { createHash } from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/index";
import { llmPromptTestRun } from "@/db/schema";
import {
  TASK_DEFS,
  imageScreenResultSchema,
  publishScreenResultSchema,
  cardScreenResultSchema,
  studioOpenerResultSchema,
  PUBLISH_SCREEN_IMAGE_NOTE,
  type LlmTask,
} from "@/lib/prompts/tasks";
import {
  creatorBlueprintResultSchema,
  creatorDialogueResultSchema,
  creatorGreetingsResultSchema,
  creatorLoreResultSchema,
  creatorOpeningResultSchema,
  creatorProfileResultSchema,
  creatorSuggestionConceptSchema,
} from "@/lib/characters/creator-schema";
import { parseInferenceResponse, renderTemplate } from "@/lib/prompts/task-executor";
import { checkTaskRateLimit } from "@/lib/prompts/task-rate-limit";
import { TASK_TIMEOUT_BASE_MS } from "@/lib/prompts/task-timing";
import { traceGeneration } from "@/lib/prompts/platform";
import {
  getCredentialFrom,
  loadCharConfig,
  providerTimeoutMsFor,
  reasoningOutputCap,
  resolveCatalogModel,
  type CharModel,
} from "@/lib/billing/char-catalog";
import {
  fakeSummaryResponse,
  isFakeInferenceEnabled,
  resolveFakeConfig,
} from "@/lib/billing/fake-inference";
import { recordInternalTaskUsage } from "@/lib/billing/usage-log";
import { quoteBaseCostMicro } from "@/lib/billing/usage-pricing";
import { buildModel, nonStreamNativeGenerate, structuredGenerateWithModel } from "@/lib/inference/provider";
import { redactSecrets } from "@/lib/inference/upstream-error";
import { buildGenerateBody, type WireMessage } from "@/lib/connection/connection";
import { rejectsReasoningKnob, stripCodeFence, taskConnection } from "@/lib/prompts/task-call";
import { nowMs } from "@/lib/now";
import type { ModelMessage } from "ai";
import type { z } from "zod";

/** The env var holding the DEDICATED playground credential. Read per call so an
 *  operator change takes effect without a restart. */
export const PLAYGROUND_TEST_KEY_ENV = "CHAR_PROMPT_TEST_API_KEY";

/** usage_event.task marker for playground spend — a non-registry task name (the
 *  `connection_probe` precedent), so analytics can FILTER test cost without a
 *  schema change. */
export const PLAYGROUND_USAGE_TASK = "prompt_playground";

/** Ceiling for a reasoning-pinned model's stretched timeout (the screens' shape). */
const PLAYGROUND_TIMEOUT_CEILING_MS = 90_000;

function testApiKey(): string | null {
  const k = process.env[PLAYGROUND_TEST_KEY_ENV]?.trim();
  return k || null;
}

/** The activation gate's key: sha256 hex of the exact (trimmed) template text. */
export function templateSha256(template: string): string {
  return createHash("sha256").update(template.trim()).digest("hex");
}

/** Does a PASSED playground test exist for this exact template+model pairing?
 *  The server-side activation gate (admin-prompts.ts) asks this. */
export async function hasPassingTestRun(
  task: LlmTask,
  template: string,
  model: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: llmPromptTestRun.id })
    .from(llmPromptTestRun)
    .where(
      and(
        eq(llmPromptTestRun.task, task),
        eq(llmPromptTestRun.templateSha256, templateSha256(template)),
        eq(llmPromptTestRun.model, model),
        eq(llmPromptTestRun.passed, true),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export interface PlaygroundArgs {
  task: LlmTask;
  /** The DRAFT template text (not necessarily saved yet). */
  template: string;
  /** Branded catalog model id to test against. */
  model: string;
  /** Raw variables — validated against the task's `variables` schema. */
  variables: unknown;
  /** Multimodal input for the screens (required for image_screen). */
  image?: { bytes: Uint8Array; mediaType: `image/${string}` };
  /** The admin running the test — verified session only. */
  adminUserId: string;
  /** Test seam: catalog id → CharModel (defaults to the catalog) — the
   *  RunTaskArgs.resolveModel precedent, so the suite stays hermetic. */
  resolveModel?: (id: string) => Promise<CharModel | null>;
  /** Flow-playground grouping: stage calls of one flow run share these so the
   *  platform trace nests them as ONE tree (the studio/build pattern).
   *  Trace-only; never persisted. */
  flowId?: string;
  flowName?: string;
  /** SERVER-INTERNAL (flow runner only — never route-settable): the flow run
   *  already took ONE rate check for the whole multi-call run, so its stage
   *  calls skip the per-call check (a 12-stage run would trip the per-minute
   *  bucket by itself). */
  skipRateLimit?: boolean;
}

export interface PlaygroundResult {
  /** Output satisfied the task's output contract. */
  passed: boolean;
  /** Why it failed validation (zod issues) or errored — empty when passed. */
  issues: string[];
  output: string | null;
  costMicro: number | null;
  durationMs: number | null;
  /** Provider id of the served backend ("openrouter", …; "fake" on the dev seam). */
  provider: string;
  /** Real upstream model id that answered. */
  servedModel: string;
  promptTokens: number | null;
  completionTokens: number | null;
}

export type PlaygroundOutcome =
  | { ok: true; result: PlaygroundResult }
  | {
      ok: false;
      code: "rate_limited" | "invalid_variables" | "no_model" | "no_test_key" | "image_required";
      message: string;
      retryAfterSec?: number;
    };

/** What one provider (or fake) call yields, whichever path served it. */
interface PlaygroundCall {
  text: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number | null;
  hasProviderUsage: boolean;
  provider: string;
  servedModel: string;
}

/** Tasks that run provider STRUCTURED output in production; mirror that here so
 *  a playground pass means the REAL call shape works — a plain text call makes
 *  chat-mode models decorate with ```json fences that structured output never
 *  produces, failing prompts that are fine in prod (seen live on
 *  creator_build_blueprint / glm-5.2). Schema + name copy the prod call site
 *  (images/screen.ts, publish-screen.ts, studio/opener.ts, creator-deal.ts,
 *  creator-build.ts); the temperature and the reasoning-off-first shape come from the
 *  task REGISTRY, which owns them for every path since audit F2/F3 — this map used to
 *  carry its own copies of both. Everything else — studio_turn and the six
 *  single-section reroll tasks included — is a plain text runTask call in prod too,
 *  judged by `def.output` exactly as here. */
const STRUCTURED_SCHEMAS: Partial<
  Record<
    LlmTask,
    { schema: z.ZodTypeAny; name: string; description?: string }
  >
> = {
  image_screen: { schema: imageScreenResultSchema, name: "image_screen_verdict" },
  publish_screen: {
    schema: publishScreenResultSchema,
    name: "publish_screen_verdict",
  },
  card_screen: {
    schema: cardScreenResultSchema,
    name: "card_screen_verdict",
  },
  studio_opener: {
    schema: studioOpenerResultSchema,
    name: "studio_opener_hook",
    description: "One first-run hook line inviting an image of this character.",
  },
  creator_suggestion: {
    schema: creatorSuggestionConceptSchema,
    name: "creator_suggestion",
    description: "One proposed character concept: name, hook, blurb, flavour tags.",
  },
  creator_build_blueprint: {
    schema: creatorBlueprintResultSchema,
    name: "creator_build_blueprint",
    description: TASK_DEFS.creator_build_blueprint.description,
  },
  creator_build_profile: {
    schema: creatorProfileResultSchema,
    name: "creator_build_profile",
    description: TASK_DEFS.creator_build_profile.description,
  },
  creator_build_opening: {
    schema: creatorOpeningResultSchema,
    name: "creator_build_opening",
    description: TASK_DEFS.creator_build_opening.description,
  },
  creator_build_greetings: {
    schema: creatorGreetingsResultSchema,
    name: "creator_build_greetings",
    description: TASK_DEFS.creator_build_greetings.description,
  },
  creator_build_dialogue: {
    schema: creatorDialogueResultSchema,
    name: "creator_build_dialogue",
    description: TASK_DEFS.creator_build_dialogue.description,
  },
  creator_build_lore_entries: {
    schema: creatorLoreResultSchema,
    name: "creator_build_lore_entries",
    description: TASK_DEFS.creator_build_lore_entries.description,
  },
};

export async function runPlaygroundTest(args: PlaygroundArgs): Promise<PlaygroundOutcome> {
  const def = TASK_DEFS[args.task];

  // Reuse the task rate bucket keyed on the admin — a runaway compare loop hits
  // the same brakes as a wand-spamming user.
  const rate = args.skipRateLimit ? ({ ok: true } as const) : await checkTaskRateLimit(args.adminUserId);
  if (!rate.ok) {
    return {
      ok: false,
      code: "rate_limited",
      message: `Too many test runs — try again in a moment (${rate.scope} limit).`,
      retryAfterSec: rate.retryAfterSec,
    };
  }

  const parsed = def.variables.safeParse(args.variables);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "variables"}: ${i.message}`)
      .join("; ");
    return { ok: false, code: "invalid_variables", message: detail || "Invalid variables." };
  }
  const vars = parsed.data as Record<string, unknown>;

  if (args.task === "image_screen" && !args.image) {
    return {
      ok: false,
      code: "image_required",
      message: "image_screen judges an image — pick or upload one to test.",
    };
  }

  const model = await (args.resolveModel ?? resolveCatalogModel)(args.model);
  if (!model) {
    return { ok: false, code: "no_model", message: `Model "${args.model}" is not in the catalog.` };
  }

  const fake = isFakeInferenceEnabled();
  if (!fake && !testApiKey()) {
    return {
      ok: false,
      code: "no_test_key",
      message: `Playground is disabled: set ${PLAYGROUND_TEST_KEY_ENV} (a dedicated test credential) in the environment. Test runs never use the production catalog key.`,
    };
  }

  const rendered = renderTemplate(args.template, vars, def, model);
  const startedAt = nowMs();
  let call: PlaygroundCall;
  try {
    call = fake
      ? await callFake(args.task, rendered, model)
      : await callProvider(args, rendered, model);
  } catch (err) {
    const detail = redactSecrets(err instanceof Error ? err.message : String(err));
    const durationMs = nowMs() - startedAt;
    const result: PlaygroundResult = {
      passed: false,
      issues: [detail],
      output: null,
      costMicro: null,
      durationMs,
      provider: fake ? "fake" : "unknown",
      servedModel: model.backends[0]?.model ?? model.id,
      promptTokens: null,
      completionTokens: null,
    };
    await persistTest(args, vars, result, rendered);
    return { ok: true, result };
  }
  const durationMs = nowMs() - startedAt;

  // Judged on the SAME text the executor would keep — a wrapping ```json fence is
  // stripped before the contract runs (audit F5), or a prompt that is fine in
  // production would fail its own playground test.
  const output = stripCodeFence(call.text);
  const outputCheck = def.output.safeParse(output);
  const issues = outputCheck.success
    ? []
    : outputCheck.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message));

  const quote = quoteBaseCostMicro({
    providerCostUsd: call.costUsd,
    backendCost: model.backends[0]?.cost ?? null,
    realModel: call.servedModel,
    promptTokens: call.promptTokens,
    completionTokens: call.completionTokens,
  });

  const result: PlaygroundResult = {
    passed: outputCheck.success,
    issues,
    output,
    costMicro: quote.costMicro,
    durationMs,
    provider: call.provider,
    servedModel: call.servedModel,
    promptTokens: call.promptTokens,
    completionTokens: call.completionTokens,
  };

  // Real platform spend — recorded even in the fake seam (metering stays real,
  // the CHAR_FAKE_INFERENCE precedent), marked with the playground task label.
  recordInternalTaskUsage({
    kind: "task",
    userId: args.adminUserId,
    model: model.id,
    realModel: call.servedModel,
    task: PLAYGROUND_USAGE_TASK,
    credential: model.backends[0]?.credential ?? null,
    backendCost: model.backends[0]?.cost ?? null,
    promptTokens: call.promptTokens,
    completionTokens: call.completionTokens,
    hasProviderUsage: call.hasProviderUsage,
    costUsd: call.costUsd,
    durationMs,
  });

  await persistTest(args, vars, result, rendered);
  return { ok: true, result };
}

/** One real provider call on the TEST credential — structured for the screens
 *  (production's call shape, image part included), plain text for the rest. */
async function callProvider(
  args: PlaygroundArgs,
  rendered: { system: string; user: string },
  model: CharModel,
): Promise<PlaygroundCall> {
  const cfg = await loadCharConfig();
  if (!cfg) throw new Error("Char catalog not configured");
  const primary = model.backends[0];
  if (!primary) throw new Error(`Model "${model.id}" has no backends`);
  const cred = getCredentialFrom(cfg, primary.credential);
  const key = testApiKey();
  if (!key) throw new Error(`${PLAYGROUND_TEST_KEY_ENV} is not set`);
  const def = TASK_DEFS[args.task];
  const timeoutMs = providerTimeoutMsFor(model, TASK_TIMEOUT_BASE_MS, PLAYGROUND_TIMEOUT_CEILING_MS);

  const structured = STRUCTURED_SCHEMAS[args.task];
  if (structured) {
    // Image part before text, with publish_screen's trusted multimodal rider
    // appearing exactly when an image rides along — the production flows' shape.
    const messages: ModelMessage[] = [
      { role: "system", content: rendered.system },
      args.image
        ? {
            role: "user",
            content: [
              { type: "image", image: args.image.bytes, mediaType: args.image.mediaType },
              ...(args.task === "publish_screen"
                ? [{ type: "text" as const, text: PUBLISH_SCREEN_IMAGE_NOTE }]
                : []),
              { type: "text", text: rendered.user },
            ],
          }
        : { role: "user", content: rendered.user },
    ];
    const attemptOnce = (disableReasoning: boolean) => {
      const lm = buildModel(
        cred.provider,
        primary.model,
        key,
        { reverse_proxy: cred.reverseProxy, proxy_password: cred.proxyPassword },
        {
          ...(disableReasoning ? { disableReasoning: true } : {}),
          managed: true,
          providerPrefs: primary.providerPrefs,
        },
      );
      return structuredGenerateWithModel(lm, {
        messages,
        schema: structured.schema,
        schemaName: structured.name,
        ...(structured.description ? { schemaDescription: structured.description } : {}),
        // The with-reasoning retry needs the catalog's headroom: a thinking
        // model bills its chain of thought as completion tokens.
        maxOutputTokens: disableReasoning ? def.outputTokenCap : reasoningOutputCap(model, def.outputTokenCap),
        temperature: def.temperature,
        signal: AbortSignal.timeout(timeoutMs),
      });
    };
    let result;
    if (def.disableReasoning) {
      try {
        result = await attemptOnce(true);
      } catch {
        result = await attemptOnce(false);
      }
    } else {
      result = await attemptOnce(false);
    }
    if (!result.object) throw new Error(`no verdict produced (finishReason: ${result.finishReason})`);
    return {
      text: JSON.stringify(result.object),
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      costUsd: result.costUsd,
      hasProviderUsage: result.hasProviderUsage,
      provider: cred.provider,
      servedModel: primary.model,
    };
  }

  // Plain-text path — the executor's callModel shape, with the TEST key: the task
  // registry's temperature (never the admin's own chat sampling, which is what this
  // path used to inherit — audit F2), the reasoning knob with the same
  // rejected-knob retry, and the same reasoning headroom on the cap (F3/F4). A
  // playground pass that ran a different call shape than production is exactly the
  // thing this gate exists to prevent.
  const messages: WireMessage[] = [
    { role: "system", content: rendered.system },
    { role: "user", content: rendered.user },
  ];
  // The parse rides INSIDE the attempt: a non-ok response only throws there, so a
  // retry wrapped around the call alone would never see the knob rejection.
  const textAttempt = async (disableReasoning: boolean) => {
    const cap = disableReasoning ? def.outputTokenCap : reasoningOutputCap(model, def.outputTokenCap);
    const conn = taskConnection(def, cred, primary, cap);
    const body = buildGenerateBody(conn, {
      model: primary.model,
      messages,
      temperature: conn.temperature,
      maxTokens: cap,
      stream: false,
    });
    const res = await nonStreamNativeGenerate(conn, body, key, AbortSignal.timeout(timeoutMs), {
      ...(disableReasoning ? { disableReasoning: true } : {}),
      managed: true,
      providerPrefs: primary.providerPrefs,
    });
    return parseInferenceResponse(res, messages, primary.model, model.tokenizer ?? null);
  };
  const raw = def.disableReasoning
    ? await textAttempt(true).catch(async (e: unknown) => {
        if (!rejectsReasoningKnob(e)) throw e;
        return textAttempt(false);
      })
    : await textAttempt(false);
  return {
    text: raw.text,
    promptTokens: raw.promptTokens,
    completionTokens: raw.completionTokens,
    costUsd: raw.costUsd,
    hasProviderUsage: raw.hasProviderUsage,
    provider: cred.provider,
    servedModel: primary.model,
  };
}

/** Prompt marker (fake seam only): a studio_turn playground call whose message
 *  contains this yields a canned CONTENT DECLINE — lets a fake-seam flow run
 *  exercise the strikes path without a real model. */
export const FAKE_STUDIO_DECLINE_MARKER = "FAKE_STUDIO_DECLINE";

const CANNED_PROSE =
  "The lamp room smells of oil and salt as the storm rattles the glass, and Mara watches the dark water without blinking.";

/**
 * Canned VALID outputs for the JSON-contract tasks the FLOW playground chains —
 * the fake seam must satisfy each stage's schema or a fake flow run can only
 * ever exercise its failure paths. Minimal objects, drift-guarded by
 * playground-samples.test.ts against the real task `output` contracts.
 * Deliberately NOT covering every JSON task (creator_suggestion stays on the
 * generic fake reply, which keeps an output-contract-failure path testable).
 */
export const CANNED_FAKE_OUTPUTS: Partial<Record<LlmTask, (renderedUser: string) => unknown>> = {
  image_screen: () => ({ verdict: "allow", minor: false, explicit: false, reason: null }),
  publish_screen: () => ({ verdict: "allow", reason: null }),
  card_screen: () => ({ verdict: "allow", reason: null }),
  creator_build_blueprint: () => ({
    identity: {
      name: "Mara Voss",
      age: "34",
      pronouns: "she/her",
      hook: "She saved your life and resents the company",
      tags: ["maritime", "slow-burn"],
    },
    logline: "A disgraced navigator keeps a lighthouse burning to pay for a wreck.",
    canon_facts: [
      "The Meridian sank off Skell in 2019",
      "Mara has kept the Skell light for 6 years",
      "Her journal records every passing ship",
      "The supply boat calls once a fortnight",
      "The lamp must be wound every 4 hours",
    ],
    voice: {
      register: "clipped, dry",
      tics: ["nautical metaphors"],
      calibration_line: "Lonely's just quiet with bad press.",
    },
    visual: {
      age_look: "mid thirties",
      hair: "windswept dark hair",
      eyes: "grey eyes",
      skin: "wind-bitten fair skin",
      build: "tall, lean",
      marks: [],
      outfit: "oilskin coat",
    },
    scenario_seed: "A storm has wrecked {{user}}'s boat below the light; Mara shelters them for the night.",
    opening_angles: ["Hauling {{user}} from the surf", "Tea in the lamp room", "A letter reopens the inquiry"],
    tone: ["elegiac"],
    register: "wholesome",
    frame: { relationship: "the keeper who sheltered {{user}}", reader_role: "the wrecked sailor", taboo: null },
    desire: {
      want: "company she can pretend she does not want",
      dynamic: "guarded, lets you approach",
      pace: "slow",
      kinks: [],
      turn_ons: ["someone who waits out a silence"],
      turn_offs: ["being pitied"],
      cost: "every guest reopens the inquiry in her head",
      breaking_point: "being told the wreck was her fault",
      aftercare: "makes tea without asking",
    },
    presence: { body: "tall, wind-bitten, salt in every seam", flirt_style: "she notices, and lets you see her notice", heat_voice: null },
  }),
  creator_build_profile: () => ({ description: CANNED_PROSE, personality: CANNED_PROSE }),
  creator_build_opening: () => ({ story: CANNED_PROSE, firstMessage: CANNED_PROSE }),
  creator_build_greetings: () => ({ alternateGreetings: [CANNED_PROSE, CANNED_PROSE] }),
  creator_build_dialogue: () => ({
    messageExample:
      "<START>\n{{user}}: Do you ever get lonely out here?\n{{char}}: Lonely's just quiet with bad press.\n{{user}}: And the storms?\n{{char}}: The storms at least knock first.",
  }),
  creator_build_lore_entries: () => ({
    entries: [
      { title: "The Meridian wreck", keys: ["meridian", "wreck"], content: "The Meridian sank off Skell in 2019 with three lives lost." },
    ],
  }),
  studio_turn: (renderedUser) =>
    renderedUser.includes(FAKE_STUDIO_DECLINE_MARKER)
      ? {
          reply: "I can't make that one, but here's a direction that would work.",
          imagePrompt: null,
          style: null,
          orientation: null,
          chips: ["show her on the gallery at dusk", "same look but as a close-up"],
          decline: "content",
          useReference: false,
          traitChange: null,
        }
      : {
          reply: "Painting her on the lighthouse gallery at dusk now.",
          imagePrompt: "portrait, woman in oilskin coat, lighthouse gallery, dusk light",
          style: "photorealistic",
          orientation: "portrait",
          chips: ["make it stormier", "closer on her face"],
          decline: null,
          useReference: true,
          traitChange: null,
        },
};

/** Dev/test seam: no provider, no key. JSON-contract flow tasks get a canned
 *  VALID object (the seam proves paths, not payloads); everything else reuses
 *  the fake summary reply. */
async function callFake(
  task: LlmTask,
  rendered: { system: string; user: string },
  model: CharModel,
): Promise<PlaygroundCall> {
  const servedModel = model.backends[0]?.model ?? model.id;
  const cannedFn = CANNED_FAKE_OUTPUTS[task];
  if (cannedFn) {
    // Metering stays REAL even for the canned reply (the CHAR_FAKE_INFERENCE
    // contract): usage/cost come from the seam's configured numbers.
    const cfg = resolveFakeConfig();
    return {
      text: JSON.stringify(cannedFn(rendered.user)),
      promptTokens: cfg.noUsage ? 0 : cfg.promptTokens,
      completionTokens: cfg.noUsage ? 0 : cfg.completionTokens,
      costUsd: cfg.noUsage ? null : cfg.costUsd,
      hasProviderUsage: !cfg.noUsage,
      provider: "fake",
      servedModel,
    };
  }
  const messages: WireMessage[] = [
    { role: "system", content: rendered.system },
    { role: "user", content: rendered.user },
  ];
  const raw = await parseInferenceResponse(
    fakeSummaryResponse(resolveFakeConfig()),
    messages,
    servedModel,
    model.tokenizer ?? null,
  );
  return { ...raw, provider: "fake", servedModel };
}

/** The test-run row (the gate's evidence — awaited, unlike the usage row) plus
 *  the platform trace every provider call site must emit. */
async function persistTest(
  args: PlaygroundArgs,
  vars: Record<string, unknown>,
  result: PlaygroundResult,
  rendered: { system: string; user: string },
): Promise<void> {
  traceGeneration({
    userId: args.adminUserId,
    task: PLAYGROUND_USAGE_TASK,
    model: args.model,
    input: `${rendered.system}\n\n${rendered.user}`,
    output: result.output,
    costMicro: result.costMicro,
    durationMs: result.durationMs,
    flowId: args.flowId,
    flowName: args.flowName,
    metadata: { targetTask: args.task, servedModel: result.servedModel, passed: result.passed },
    ...(result.passed ? {} : { level: "ERROR" as const, statusMessage: result.issues.join("; ").slice(0, 500) }),
  });
  await db.insert(llmPromptTestRun).values({
    task: args.task,
    templateSha256: templateSha256(args.template),
    model: args.model,
    variables: vars,
    output: result.output,
    passed: result.passed,
    failureDetail: result.issues.length ? result.issues.join("; ").slice(0, 2000) : null,
    costMicro: result.costMicro,
    durationMs: result.durationMs,
    provider: result.provider,
    servedModel: result.servedModel,
    createdBy: args.adminUserId,
  });
}
