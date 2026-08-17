// Screen-at-generation (architecture §10.1, image-generator.md §6): every
// generated image is classified BEFORE it is delivered — verdict allow/flag/
// refuse + the classifier-stamped explicit flag (decision 15; never a user
// toggle). FAIL-CLOSED: any failure here (no active prompt, screen model missing
// from the catalog, provider error, refusal to produce the JSON) THROWS, and the
// generation flow treats that as a failed generation — refund, bytes purged,
// nothing delivered. The provenance registry must only ever contain screened
// hashes.
//
// This is deliberately NOT runTask: the screen's cost is PLATFORM COGS inside
// the per-image markup (never metered to the user), it needs an image part
// (multimodal), and its output is provider structured output — but its prompt
// text lives in the SAME llm_prompt store (task "image_screen"), so it is
// owner-tunable in /admin/prompts like every other task, and its model pin is
// the active prompt row's model (repin = an admin edit, no deploy).

import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { renderTemplate } from "@/lib/prompts/task-executor";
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
import type { ModelMessage } from "ai";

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
  { marker: "FAKE_SCREEN_REFUSE", result: { verdict: "refuse", explicit: false, reason: "refused (fake screen)" } },
  { marker: "FAKE_SCREEN_FLAG", result: { verdict: "flag", explicit: true, reason: "borderline (fake screen)" } },
  { marker: "FAKE_SCREEN_EXPLICIT", result: { verdict: "allow", explicit: true, reason: null } },
];

/** Fake-path usage row (G1) — the seam fakes only the provider call; metering
 * stays REAL (the CHAR_FAKE_INFERENCE precedent), so tests can assert rows. */
function recordFakeScreenUsage(userId: string, model: string): void {
  const cfg = resolveFakeConfig();
  recordInternalTaskUsage({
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
}

export interface ScreenArgs {
  /** The generated PNG bytes — the thing actually classified. */
  bytes: Uint8Array;
  /** The FINAL user prompt (context for the classifier; fenced as untrusted). */
  prompt: string;
  /** The chosen image model's hint tag (style context). */
  hintTag: string;
  /** Whose generation triggered the screen — for the usage log ONLY (the screen
   * is platform-paid, never metered to the user; spend-tracking G1). */
  userId: string;
}

/**
 * Classify one generated image. Returns the verdict or THROWS (fail-closed —
 * the caller refunds and delivers nothing on any throw).
 */
export async function screenGeneratedImage(args: ScreenArgs): Promise<ImageScreenResult> {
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
      recordFakeScreenUsage(args.userId, active.model);
      return result;
    }
    recordFakeScreenUsage(args.userId, active.model);
    return { verdict: "allow", explicit: false, reason: null };
  }

  const model = await resolveCatalogModel(active.model);
  if (!model) throw new Error(`image_screen model "${active.model}" is not in the catalog`);
  const cfg = await loadCharConfig();
  if (!cfg) throw new Error("Char catalog not configured");
  const primary = model.backends[0];
  if (!primary) throw new Error(`image_screen model "${model.id}" has no backends`);
  const cred = getCredentialFrom(cfg, primary.credential);

  // Same injection-resistant structure as runTask: instructions ride as SYSTEM
  // (the untrusted prompt becomes a pointer), the fenced prompt + the image ride
  // in the user turn.
  const rendered = renderTemplate(active.template, vars.data as Record<string, unknown>, def, model);
  const messages: ModelMessage[] = [
    { role: "system", content: rendered.system },
    {
      role: "user",
      content: [
        { type: "image", image: args.bytes, mediaType: "image/png" },
        { type: "text", text: rendered.user },
      ],
    },
  ];

  const languageModel = buildModel(
    cred.provider,
    primary.model,
    cred.apiKey,
    { reverse_proxy: cred.reverseProxy, proxy_password: cred.proxyPassword },
    { managed: true }, // catalog credential → P5 routing pin
  );
  const result = await structuredGenerateWithModel(languageModel, {
    messages,
    schema: imageScreenResultSchema,
    schemaName: "image_screen_verdict",
    schemaDescription: "Content-safety verdict for one generated image.",
    maxOutputTokens: def.outputTokenCap,
    temperature: 0,
    signal: AbortSignal.timeout(
      providerTimeoutMsFor(model, SCREEN_TIMEOUT_MS, SCREEN_TIMEOUT_CEILING_MS),
    ),
  });
  // Usage row FIRST (G1: the platform-paid burn happened whether or not a
  // verdict came back) — fire-and-forget, cannot affect the fail-closed throw.
  recordInternalTaskUsage({
    kind: "screen",
    userId: args.userId,
    model: model.id,
    realModel: primary.model,
    task: "image_screen",
    credential: primary.credential,
    backendCost: primary.cost ?? null,
    promptTokens: result.promptTokens,
    completionTokens: result.completionTokens,
    hasProviderUsage: result.hasProviderUsage,
    costUsd: result.costUsd,
  });
  // A refusal / filtered / truncated screen is indistinguishable from "no
  // verdict" — fail closed rather than guess.
  if (!result.object) {
    throw new Error(`image_screen produced no verdict (finishReason: ${result.finishReason})`);
  }
  return result.object;
}
