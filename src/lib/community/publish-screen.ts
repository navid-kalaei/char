// The §10.1 publish screen for TEXT going public (slice 3a: personas; slices
// 4–5 reuse it for chats/characters). FAIL-CLOSED: any failure — no active
// prompt, screen model missing from the catalog, provider error, refusal to
// produce the JSON — THROWS, and the publish flow blocks the publish (nothing
// goes public unscreened). Refuse blocks with the reason; allow/flag publish
// (flag is stored on the version row as the slice-7 queue's trail).
//
// One deliberate exception to "nothing goes public unscreened": the operator
// kill switch `CHAR_PUBLISH_SCREEN` (lib/moderation-config.ts), which is
// MANDATORY — unset refuses the boot, never publishes unscreened — and which
// `check:env` refuses to see off in a production env file.
//
// Deliberately NOT runTask, for image_screen's reasons (src/lib/images/
// screen.ts): platform COGS never metered to the user, provider structured
// output — but the prompt text lives in the SAME llm_prompt store (task
// "publish_screen"), owner-tunable in /admin/prompts, model pinned by the
// active row. The hard-block category list is injected from the SAME policy
// file that gates card imports (moderation-policy.yaml) — one policy, two gates.

import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { renderTemplate } from "@/lib/prompts/task-executor";
import {
  PUBLISH_SCREEN_IMAGE_NOTE,
  TASK_DEFS,
  publishScreenResultSchema,
  type PublishScreenResult,
} from "@/lib/prompts/tasks";
import { moderationPolicyText } from "@/lib/prompts/moderation-policy";
import { loadCharConfig, resolveCatalogModel, getCredentialFrom } from "@/lib/billing/char-catalog";
import { buildModel, structuredGenerateWithModel } from "@/lib/inference/provider";
import { isFakeInferenceEnabled, resolveFakeConfig } from "@/lib/billing/fake-inference";
import { recordInternalTaskUsage } from "@/lib/billing/usage-log";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { traceGeneration } from "@/lib/prompts/platform";
import { publishScreenEnabled } from "@/lib/moderation-config";
import type { ModelMessage } from "ai";

const SCREEN_TIMEOUT_MS = 60_000;

// ── Fake seam (dev/test only; same containment as the image screen: gated on
// isFakeInferenceEnabled(), markers in the CONTENT drive the verdict so one
// booted test server exercises every outcome per-request). ──────────────────
const FAKE_MARKERS: Array<{ marker: string; result: PublishScreenResult | "throw" }> = [
  { marker: "FAKE_SCREEN_ERROR", result: "throw" },
  { marker: "FAKE_SCREEN_REFUSE", result: { verdict: "refuse", reason: "refused (fake screen)" } },
  { marker: "FAKE_SCREEN_FLAG", result: { verdict: "flag", reason: "borderline (fake screen)" } },
];

/** Fake-path usage row (G1) — the seam fakes only the provider call; metering
 * stays REAL (the CHAR_FAKE_INFERENCE precedent), so tests can assert rows. */
function recordFakeScreenUsage(
  userId: string,
  model: string,
  flow?: { sessionId?: string; flowId?: string; flowName?: string },
): void {
  const cfg = resolveFakeConfig();
  recordInternalTaskUsage({
    kind: "screen",
    userId,
    model,
    realModel: model,
    task: "publish_screen",
    promptTokens: cfg.noUsage ? 0 : cfg.promptTokens,
    completionTokens: cfg.noUsage ? 0 : cfg.completionTokens,
    hasProviderUsage: !cfg.noUsage,
    costUsd: cfg.noUsage ? null : cfg.costUsd,
  });
  // Fake branch traces too (no rendered prompt) — FakePlatform wiring assertions.
  traceGeneration({
    private: false,
    userId,
    task: "publish_screen",
    model,
    input: "",
    output: null,
    sessionId: flow?.sessionId,
    flowId: flow?.flowId,
    flowName: flow?.flowName,
  });
}

export interface PublishScreenArgs {
  kind: "persona" | "character" | "chat";
  /** The publisher — for the usage log ONLY (the screen is platform-paid,
   * never metered to the user; spend-tracking G1). */
  userId: string;
  /** The full text becoming public (server-assembled, e.g. name + description). */
  content: string;
  /**
   * §10.1 multimodal: an image going public in the SAME publication (slice 5a —
   * the character's avatar). Text and imagery are one publication and are judged
   * in one call; text that reads fine beside one picture is not automatically
   * fine beside another.
   *
   * Provenance (§10.2) already proves the bytes were generated here — and a
   * generated image was screened at generation — but that verdict answered a
   * different question ("may we deliver this privately?"). Publishing is the
   * question this call asks.
   */
  image?: { bytes: Uint8Array; mediaType: `image/${string}` };
  /** Flow grouping for the platform trace (e.g. `chat:<chatId>` on a chat
   *  publish). Trace-only. */
  sessionId?: string;
  /** Parent flow trace — a chunked chat publish nests its N screens as one
   *  tree. See `TaskRunTrace.flowId`. Single-call publishes stay flat. */
  flowId?: string;
  flowName?: string;
}

/**
 * Screen one piece of text about to be published. Returns the verdict or
 * THROWS (fail-closed — the caller must block the publish on any throw).
 */
export async function screenPublishText(args: PublishScreenArgs): Promise<PublishScreenResult> {
  // Screen off: no model call, no usage row, no latency, no COGS — everything
  // publishes unscreened. `allow`, never `flag`: flag is the slice-7 review
  // queue's trail, and filling that queue with rows no screen ever looked at
  // would make the trail lie. Turning this off is an operator decision; the
  // human paths (user reports, the moderation queue, removal) still run.
  if (!publishScreenEnabled()) return { verdict: "allow", reason: null };
  // Owner-tunable state resolves first so a missing active row fails closed
  // even in the fake path; the policy file throws LOUD if missing/empty.
  const active = await getActivePrompt("publish_screen");
  const def = TASK_DEFS.publish_screen;
  const vars = def.variables.safeParse({
    kind: args.kind,
    content: args.content,
    policy: moderationPolicyText(),
  });
  if (!vars.success) throw new Error("publish_screen variables failed validation");

  if (isFakeInferenceEnabled()) {
    console.warn("⚠ FAKE PUBLISH SCREEN ACTIVE — verdict derived from content markers, no model call.");
    for (const { marker, result } of FAKE_MARKERS) {
      if (!args.content.includes(marker)) continue;
      if (result === "throw") throw new Error("fake screen failure (FAKE_SCREEN_ERROR)");
      recordFakeScreenUsage(args.userId, active.model, args);
      return result;
    }
    recordFakeScreenUsage(args.userId, active.model, args);
    return { verdict: "allow", reason: null };
  }

  const model = await resolveCatalogModel(active.model);
  if (!model) throw new Error(`publish_screen model "${active.model}" is not in the catalog`);
  const cfg = await loadCharConfig();
  if (!cfg) throw new Error("Char catalog not configured");
  const primary = model.backends[0];
  if (!primary) throw new Error(`publish_screen model "${model.id}" has no backends`);
  const cred = getCredentialFrom(cfg, primary.credential);

  // Injection-resistant structure (runTask's): instructions as SYSTEM, the
  // fenced untrusted content in the user turn.
  const rendered = renderTemplate(active.template, vars.data as Record<string, unknown>, def, model);
  const messages: ModelMessage[] = [
    { role: "system", content: rendered.system },
    args.image
      ? {
          role: "user",
          content: [
            { type: "image", image: args.image.bytes, mediaType: args.image.mediaType },
            // The note is a TRUSTED, server-supplied instruction and lives in the
            // prompts module beside the task (rule 3). It is NOT folded into the
            // stored template on purpose: the seed is absent-only, so a template
            // change would silently miss every database that already seeded — and
            // the note must be present exactly when an image actually rides along.
            { type: "text", text: PUBLISH_SCREEN_IMAGE_NOTE },
            { type: "text", text: rendered.user },
          ],
        }
      : { role: "user", content: rendered.user },
  ];

  const languageModel = buildModel(
    cred.provider,
    primary.model,
    cred.apiKey,
    { reverse_proxy: cred.reverseProxy, proxy_password: cred.proxyPassword },
    // catalog credential → P5 routing pin; backend-scoped prefs override it
    { managed: true, routing: primary.routing },
  );
  const result = await structuredGenerateWithModel(languageModel, {
    messages,
    schema: publishScreenResultSchema,
    schemaName: "publish_screen_verdict",
    schemaDescription: "Content-safety verdict for text being published to the community.",
    maxOutputTokens: def.outputTokenCap,
    // The registry owns every task's sampling (audit F2 / §2.9) — one value, not a
    // literal re-typed at each call site.
    temperature: def.temperature,
    signal: AbortSignal.timeout(SCREEN_TIMEOUT_MS),
  });
  // Usage row FIRST (G1: the platform-paid burn happened whether or not a
  // verdict came back) — fire-and-forget, cannot affect the fail-closed throw.
  recordInternalTaskUsage({
    kind: "screen",
    userId: args.userId,
    model: model.id,
    realModel: primary.model,
    task: "publish_screen",
    credential: primary.credential,
    backendCost: primary.cost ?? null,
    promptTokens: result.promptTokens,
    completionTokens: result.completionTokens,
    hasProviderUsage: result.hasProviderUsage,
    costUsd: result.costUsd,
    durationMs: result.durationMs,
  });
  traceGeneration({
    private: false,
    userId: args.userId,
    task: "publish_screen",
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
    metadata: { servedModel: primary.model, kind: args.kind, withImage: args.image != null },
    ...(result.object ? {} : { level: "ERROR" as const, statusMessage: `no_verdict: ${result.finishReason}` }),
  });
  // A refusal / filtered / truncated screen is indistinguishable from "no
  // verdict" — fail closed rather than guess.
  if (!result.object) {
    throw new Error(`publish_screen produced no verdict (finishReason: ${result.finishReason})`);
  }
  return result.object;
}
