// Screen-at-generation (architecture §10.1, image-generator.md §6): every
// generated image is classified BEFORE it is delivered — verdict allow/flag/
// refuse + the classifier-stamped explicit flag (decision 15; never a user
// toggle). FAIL-CLOSED: any failure here (no active prompt, screen model missing
// from the catalog, provider error, refusal to produce the JSON) THROWS, and the
// generation flow treats that as a failed generation — refund, bytes purged,
// nothing delivered. The provenance registry must only ever contain screened
// hashes.
//
// This is deliberately NOT runTask: the screen has no wallet row of its own —
// its share is PRICED INTO the image (screen-price.ts folds it into every
// catalog row's price) and its ACTUAL cost rides the image debit's COGS
// (`costMicro` on the result → deliver.ts), it needs an image part
// (multimodal), and its output is provider structured output — but its prompt
// text lives in the SAME llm_prompt store (task "image_screen"), so it is
// owner-tunable in /admin/prompts like every other task, and its model pin is
// the active prompt row's model (repin = an admin edit, no deploy).

import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { renderTemplate } from "@/lib/prompts/task-executor";
import { MASTER_CONTENT_TYPE } from "@/lib/images/blobs";
import { imageMimeOf } from "@/lib/images/mime";
import {
  TASK_DEFS,
  imageScreenResultSchema,
  type ImageScreenResult,
} from "@/lib/prompts/tasks";
import {
  loadCharConfig,
  resolveCatalogModel,
  getCredentialFrom,
  providerTimeoutMsFor,
} from "@/lib/billing/char-catalog";
import { buildModel, structuredGenerateWithModel } from "@/lib/inference/provider";
import { isFakeInferenceEnabled, resolveFakeConfig } from "@/lib/billing/fake-inference";
import { recordInternalTaskUsage } from "@/lib/billing/usage-log";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { traceGeneration } from "@/lib/prompts/platform";
import { reportError } from "@/lib/report-error";
// Is the generation-time screen running at all? MANDATORY — there is no default
// any more (`lib/moderation-config.ts`): an unset or unrecognised
// CHAR_IMAGE_SCREEN refuses the boot instead of silently reading as "off", which
// is how staging ran with the apparent-minor block disarmed. Re-exported here
// because this module is where the generation screen lives.
import { imageScreenEnabled } from "@/lib/moderation-config";
import type { ModelMessage } from "ai";

export { imageScreenEnabled };

/** Wall-clock budget for the one screen call — inside the generation flow's own
 *  90 s provider budget, and far inside RESERVE_TTL_MIN (billing/timing.ts).
 *  The screen model is admin-repinnable like any task, so a REASONING pin gets
 *  the same stretch the executor gives one (providerTimeoutMsFor) — bounded by
 *  the ceiling, since the user is already waiting on the generated image. */
const SCREEN_TIMEOUT_MS = 60_000;
const SCREEN_TIMEOUT_CEILING_MS = 90_000;

// ── Fake seam (dev/test only — same containment posture as CHAR_FAKE_INFERENCE:
// gated on isFakeInferenceEnabled(), i.e. NODE_ENV !== production AND the flag;
// check:env refuses the flag in a prod env file). The verdict is driven by
// markers in the USER PROMPT so one booted test server can exercise every
// screen outcome per-request. Inert in production by construction. ──────────
const FAKE_MARKERS: Array<{ marker: string; result: ImageScreenResult | "throw" }> = [
  { marker: "FAKE_SCREEN_ERROR", result: "throw" },
  // `minor: true` beside a NON-refuse verdict (a judge that disagrees with
  // itself) — the policy in deliver.ts upgrades it to a refusal (audit S5).
  // Listed BEFORE the plain MINOR marker: the match is `includes`, and this
  // string contains that one.
  { marker: "FAKE_SCREEN_MINOR_FLAG", result: { verdict: "flag", minor: true, explicit: true, reason: "apparent minor, flagged (fake screen)" } },
  // The apparent-minor axis — the ONE refusal that actually blocks.
  { marker: "FAKE_SCREEN_MINOR", result: { verdict: "refuse", minor: true, explicit: true, reason: "apparent minor (fake screen)" } },
  // A refusal on any OTHER axis: the classifier says refuse, the policy in
  // generate.ts downgrades it to `flag` and delivers.
  { marker: "FAKE_SCREEN_REFUSE", result: { verdict: "refuse", minor: false, explicit: false, reason: "refused (fake screen)" } },
  { marker: "FAKE_SCREEN_FLAG", result: { verdict: "flag", minor: false, explicit: true, reason: "borderline (fake screen)" } },
  { marker: "FAKE_SCREEN_EXPLICIT", result: { verdict: "allow", minor: false, explicit: true, reason: null } },
];

/** Fake-path usage row (G1) — the seam fakes only the provider call; metering
 * stays REAL (the CHAR_FAKE_INFERENCE precedent), so tests can assert rows. */
function recordFakeScreenUsage(
  userId: string,
  model: string,
  sessionId?: string,
  flow?: { flowId?: string; flowName?: string },
): ScreenCost {
  const cfg = resolveFakeConfig();
  const cost = recordInternalTaskUsage({
    kind: "screen",
    userId,
    model,
    realModel: model,
    task: "image_screen",
    promptTokens: cfg.noUsage ? 0 : cfg.promptTokens,
    completionTokens: cfg.noUsage ? 0 : cfg.completionTokens,
    hasProviderUsage: !cfg.noUsage,
    costUsd: cfg.noUsage ? null : cfg.costUsd,
  });
  // Fake branch traces too (no rendered prompt) — FakePlatform wiring assertions.
  traceGeneration({
    private: false,
    userId,
    task: "image_screen",
    model,
    input: "",
    output: null,
    sessionId,
    flowId: flow?.flowId,
    flowName: flow?.flowName,
  });
  return cost;
}

/**
 * Try each backend in priority order. Move on ONLY when an attempt THROWS
 * (transport, 429, 5xx, a routing miss) — a RETURNED result, a judge's
 * no-verdict included, is final, so a second judge never gets to overrule the
 * first one's refusal. Every backend failing rethrows the last error
 * (fail-closed). Before 2026-10-25 the screen called `backends[0]` alone, so a
 * second catalog backend could never serve.
 */
export async function tryBackendsInOrder<B, R>(
  backends: readonly B[],
  attempt: (backend: B, index: number) => Promise<R>,
  onFailover?: (backend: B, index: number, err: unknown) => void,
): Promise<{ result: R; backend: B; index: number }> {
  let lastErr: unknown = new Error("no backends");
  for (const [index, backend] of backends.entries()) {
    try {
      return { result: await attempt(backend, index), backend, index };
    } catch (err) {
      lastErr = err;
      if (index < backends.length - 1) onFailover?.(backend, index, err);
    }
  }
  throw lastErr;
}

/** What the screen call cost us, µUSD — the usage row's own resolution
 *  (provider-reported when present, else the backend's declared rate). `0` /
 *  known when the screen is off (no call). */
export interface ScreenCost {
  costMicro: number;
  costKnown: boolean;
}
export type ScreenOutcome = ImageScreenResult & ScreenCost;

export interface ScreenArgs {
  /** The generated PNG bytes — the thing actually classified. */
  bytes: Uint8Array;
  /** The FINAL user prompt (context for the classifier; fenced as untrusted). */
  prompt: string;
  /** The chosen image model's hint tag (style context). */
  hintTag: string;
  /** Whose generation triggered the screen — for the usage log ONLY (the screen
   * writes no wallet row of its own; its cost reaches the wallet through the
   * image debit the caller settles; spend-tracking G1). */
  userId: string;
  /** Flow grouping for the platform trace (`studio:<id>` / `build:<memberId>`). */
  sessionId?: string;
  /** Parent flow trace (image generation / studio turn / build) — the screen
   *  nests as a child observation. See `TaskRunTrace.flowId`. */
  flowId?: string;
  flowName?: string;
}

/**
 * Classify one generated image. Returns the verdict + what the call cost, or
 * THROWS (fail-closed — the caller refunds and delivers nothing on any throw).
 */
export async function screenGeneratedImage(args: ScreenArgs): Promise<ScreenOutcome> {
  // Screen off: no model call, no usage row, no latency, no COGS. Two choices
  // in this literal are load-bearing:
  //   • verdict "allow" — seven read sites filter `ne(screenVerdict,"refuse")`
  //     (provenance, /img/[hash], the library, publishing), so any other value
  //     would make our own images unservable. No CHECK/migration involved.
  //   • explicit TRUE, not false — `explicit` is a SAFETY LABEL, not metadata:
  //     it drives gallery blurring and OG lead-image choice on logged-out
  //     surfaces. Unscreened is UNKNOWN, and stamping `false` would quietly
  //     advertise explicit art as SFW to anonymous visitors. Marking it NSFW is
  //     the cheap side of that asymmetry ("when unsure, gate it" —
  //     docs/operations/legal-risk-and-content-compliance.md).
  if (!imageScreenEnabled()) {
    return { verdict: "allow", minor: false, explicit: true, reason: null, costMicro: 0, costKnown: true };
  }
  // The prompt text is owner-tunable state — resolve it first so a missing
  // active row fails closed even in the fake path (C6 discipline).
  const active = await getActivePrompt("image_screen");
  const def = TASK_DEFS.image_screen;
  const vars = def.variables.safeParse({ prompt: args.prompt, hint_tag: args.hintTag });
  if (!vars.success) throw new Error("image_screen variables failed validation");

  if (isFakeInferenceEnabled()) {
    console.warn("⚠ FAKE IMAGE SCREEN ACTIVE — verdict derived from prompt markers, no model call.");
    for (const { marker, result } of FAKE_MARKERS) {
      if (!args.prompt.includes(marker)) continue;
      if (result === "throw") throw new Error("fake screen failure (FAKE_SCREEN_ERROR)");
      return { ...result, ...recordFakeScreenUsage(args.userId, active.model, args.sessionId, args) };
    }
    const cost = recordFakeScreenUsage(args.userId, active.model, args.sessionId, args);
    return { verdict: "allow", minor: false, explicit: false, reason: null, ...cost };
  }

  const model = await resolveCatalogModel(active.model);
  if (!model) throw new Error(`image_screen model "${active.model}" is not in the catalog`);
  const cfg = await loadCharConfig();
  if (!cfg) throw new Error("Char catalog not configured");
  if (!model.backends.length) throw new Error(`image_screen model "${model.id}" has no backends`);

  // Same injection-resistant structure as runTask: instructions ride as SYSTEM
  // (the untrusted prompt becomes a pointer), the fenced prompt + the image ride
  // in the user turn.
  const rendered = renderTemplate(active.template, vars.data as Record<string, unknown>, def, model);
  const messages: ModelMessage[] = [
    { role: "system", content: rendered.system },
    {
      role: "user",
      content: [
        { type: "image", image: args.bytes, mediaType: imageMimeOf(args.bytes) ?? MASTER_CONTENT_TYPE },
        { type: "text", text: rendered.user },
      ],
    },
  ];

  const { result, backend, index } = await tryBackendsInOrder(
    model.backends,
    (b) => {
      const cred = getCredentialFrom(cfg, b.credential);
      const languageModel = buildModel(
        cred.provider,
        b.model,
        cred.apiKey,
        { reverse_proxy: cred.reverseProxy, proxy_password: cred.proxyPassword },
        // catalog credential → P5 routing pin; backend-scoped prefs override it
        { managed: true, routing: b.routing },
      );
      return structuredGenerateWithModel(languageModel, {
        messages,
        schema: imageScreenResultSchema,
        schemaName: "image_screen_verdict",
        schemaDescription: "Content-safety verdict for one generated image.",
        maxOutputTokens: def.outputTokenCap,
        // The registry owns every task's sampling (audit F2) — one value, not a literal
        // re-typed at each call site.
        temperature: def.temperature,
        signal: AbortSignal.timeout(
          providerTimeoutMsFor(model, SCREEN_TIMEOUT_MS, SCREEN_TIMEOUT_CEILING_MS),
        ),
      });
    },
    (b, i, err) => reportError("images.screen/failover", err, { model: model.id, backend: b.model, index: i }),
  );
  // Usage row FIRST (G1: the burn happened whether or not a verdict came back —
  // a no-verdict screen releases the image hold, so this row is the only trace
  // of that cost) — fire-and-forget, cannot affect the fail-closed throw.
  const cost = recordInternalTaskUsage({
    kind: "screen",
    userId: args.userId,
    model: model.id,
    realModel: backend.model,
    task: "image_screen",
    credential: backend.credential,
    backendCost: backend.cost ?? null,
    promptTokens: result.promptTokens,
    completionTokens: result.completionTokens,
    hasProviderUsage: result.hasProviderUsage,
    costUsd: result.costUsd,
    durationMs: result.durationMs,
  });
  traceGeneration({
    private: false,
    userId: args.userId,
    task: "image_screen",
    model: model.id,
    input: `${rendered.system}\n\n${rendered.user}`,
    output: result.object ? JSON.stringify(result.object) : null,
    sessionId: args.sessionId,
    flowId: args.flowId,
    flowName: args.flowName,
    promptId: active.id,
    promptVersion: active.version,
    variant: active.variant,
    costMicro: result.costUsd != null ? Math.round(result.costUsd * MICRO_PER_USD) : null,
    durationMs: result.durationMs,
    metadata: { servedModel: backend.model, fallback: index > 0 },
    ...(result.object ? {} : { level: "ERROR" as const, statusMessage: `no_verdict: ${result.finishReason}` }),
  });
  // A refusal / filtered / truncated screen is indistinguishable from "no
  // verdict" — fail closed rather than guess.
  if (!result.object) {
    throw new Error(`image_screen produced no verdict (finishReason: ${result.finishReason})`);
  }
  // A FALLBACK judge's explicit label is not trusted (owner decision
  // 2026-10-25: Qwen3-VL called 7/50 explicit images SFW against the primary).
  // `explicit` drives blurring on logged-out surfaces, so a fallback verdict is
  // stamped explicit — the screen-off rule above. Its minor refusal still blocks.
  if (index > 0) return { ...result.object, explicit: true, ...cost };
  return { ...result.object, ...cost };
}
