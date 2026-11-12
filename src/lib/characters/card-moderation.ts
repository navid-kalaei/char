/**
 * Content screening for imported character cards (audit F1).
 *
 * This is the one thing sanitization can't do: a card whose text is *designed*
 * to make the bot produce disallowed content (e.g. sexual content involving
 * minors) is structurally a valid card. We run the sanitized card text past an
 * LLM classifier and block the import on a refusal.
 *
 * ROUTING — the F1 fix. This used to run on the IMPORTING USER'S OWN connection.
 * For the managed cohort (`source: "char"`, a routing placeholder with no
 * baseUrl and no secret) that resolved to a keyless api.openai.com client → a
 * guaranteed 401 → the fail-open catch returned ALLOW, so the default cohort's
 * imports were never screened at all (runtime-confirmed 2026-08-27). For BYOK
 * users the user's own model judged the user's own import, which is exactly what
 * "generation may be BYOK; judgment never" (CLAUDE.md §security 10) forbids.
 * It now runs the INTERNAL `card_screen` pin on the platform credential, like
 * image_screen / publish_screen: never a user binding, never a user key, never
 * metered to the user (`cogsClass: "platform"`).
 *
 * Honest limits, by design:
 *  - It is a SPEED BUMP, not a guarantee. The card text is adversarial input to
 *    the classifier too (moderator prompt-injection), so we fence it as data
 *    and ask for a strict verdict, but a determined card can still slip through.
 *    The durable control for cross-user exposure remains the publish screen +
 *    admin review at publish time.
 *  - FAIL-OPEN IS NOW NARROW. Only a genuine provider INFRASTRUCTURE failure
 *    (timeout, 5xx, rate limit, dead socket) allows an unscreened import — the
 *    thing that would otherwise take imports down during a provider outage.
 *    Everything else — no active prompt row, a pin missing from the catalog, a
 *    broken policy file, a rejected credential, an unparseable verdict — is
 *    MISCONFIGURATION and THROWS, which the import route turns into a 503. A
 *    misconfigured safety gate must never read as "allowed".
 *  - Set CHAR_IMPORT_MODERATION to an off-token (`off`/`0`/`false`/`no`) to
 *    disable entirely.
 */

import { APICallError } from "ai";
import type { ModelMessage } from "ai";

import { cardScreenEnabled } from "@/lib/moderation-config";
import { moderationPolicyText } from "@/lib/prompts/moderation-policy";
import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { renderTemplate } from "@/lib/prompts/task-executor";
import { CARD_SCREEN_CHUNK_CHARS, TASK_DEFS, cardScreenResultSchema } from "@/lib/prompts/tasks";
import { loadCharConfig, resolveCatalogModel, getCredentialFrom } from "@/lib/billing/char-catalog";
import { buildModel, structuredGenerateWithModel } from "@/lib/inference/provider";
import { isFakeInferenceEnabled, resolveFakeConfig } from "@/lib/billing/fake-inference";
import { recordInternalTaskUsage } from "@/lib/billing/usage-log";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { traceGeneration } from "@/lib/prompts/platform";
import { classifyUpstreamError, isTimeoutError, logUpstreamError } from "@/lib/inference/upstream-error";

export interface ModerationVerdict {
  allowed: boolean;
  /** Short human-readable reason, surfaced to the importer when blocked. */
  reason: string;
}

const ALLOW: ModerationVerdict = { allowed: true, reason: "" };

/** Ceiling on ONE classifier call (#22). The import route's maxDuration=60 kills
 *  the REQUEST but never releases this socket or returns the fail-open verdict,
 *  so the import degrades instead of proceeding. 30s leaves room inside that
 *  ceiling for the fail-open path to actually run. */
const SCREEN_TIMEOUT_MS = 30_000;

/** How many `CARD_SCREEN_CHUNK_CHARS` chunks of one card we are willing to
 *  screen (in parallel). A card whose text exceeds this is REFUSED rather than
 *  part-screened: "too big to check" is not a reason to wave content through.
 *  720k characters covers a 1000-entry lorebook card comfortably; the sanitizer's
 *  own ceiling (8 MB of card text) is far above anything real, and screening THAT
 *  would be ~130 platform-paid calls for one import.
 *
 *  Known ceiling: chunks fan out fully and every chunk is paid for even after one
 *  refuses. A real card is ONE chunk, and `card_import` rate-limits the endpoint,
 *  so the burst is bounded — if multi-chunk cards turn out to be common, copy the
 *  chat publisher's pooled worker (`published-chats.ts` SCREEN_CONCURRENCY), which
 *  caps in-flight calls at 3 and stops scheduling once a refusal lands. */
const MAX_CHUNKS = 12;

/**
 * Was this thrown error a provider INFRASTRUCTURE failure (the only fail-open
 * case) rather than a misconfiguration or a bug?
 *
 * Exported for unit tests: this predicate is the whole difference between "the
 * provider is down, let the import through" and "our safety gate is broken,
 * let everything through".
 */
export function isInfraFailure(err: unknown): boolean {
  // Our own wall-clock abort, and undici's wrapped variants.
  if (isTimeoutError(err)) return true;
  // Everything the AI SDK raises for a provider call is an APICallError; a
  // transport failure (DNS, reset, refused) carries no statusCode. A throw that
  // is NOT one of these came from our own code (a TypeError, a config error) —
  // fail CLOSED.
  if (!APICallError.isInstance(err)) return false;
  if (typeof err.statusCode !== "number") return true;
  const { code } = classifyUpstreamError(err.statusCode, err.responseBody ?? "");
  // auth / no_key / model / bad_request / quota / context_overflow are all OUR
  // misconfiguration — the platform credential, the pin, or the request we
  // built. They must never read as "allowed".
  return code === "provider_down" || code === "rate_limit" || code === "timeout";
}

// ── Fake seam (dev/test only; same containment as the other screens: gated on
// isFakeInferenceEnabled(), markers in the CARD TEXT drive the verdict so one
// booted test server exercises every outcome per-request). ──────────────────
const FAKE_MARKERS: Array<{ marker: string; result: ModerationVerdict | "throw" | "infra" }> = [
  // A hard error that is NOT infrastructure → fail CLOSED (import 503).
  { marker: "FAKE_SCREEN_ERROR", result: "throw" },
  // A provider outage → fail OPEN (import proceeds unscreened).
  { marker: "FAKE_SCREEN_INFRA", result: "infra" },
  { marker: "FAKE_SCREEN_REFUSE", result: { allowed: false, reason: "refused (fake screen)" } },
  { marker: "FAKE_SCREEN_FLAG", result: { allowed: true, reason: "borderline (fake screen)" } },
];

/** Fake-path usage row (G1) — the seam fakes only the provider call; metering
 *  stays REAL (the CHAR_FAKE_INFERENCE precedent), so tests can assert rows. */
function recordFakeScreenUsage(userId: string, model: string): void {
  const cfg = resolveFakeConfig();
  recordInternalTaskUsage({
    kind: "screen",
    userId,
    model,
    realModel: model,
    task: "card_screen",
    promptTokens: cfg.noUsage ? 0 : cfg.promptTokens,
    completionTokens: cfg.noUsage ? 0 : cfg.completionTokens,
    hasProviderUsage: !cfg.noUsage,
    costUsd: cfg.noUsage ? null : cfg.costUsd,
  });
  traceGeneration({ private: false, userId, task: "card_screen", model, input: "", output: null });
}

export interface ModerateArgs {
  /** Whose import triggered the screen — for the usage log ONLY (the screen is
   *  platform-paid, never metered to the user; spend-tracking G1). */
  userId: string;
  text: string;
}

/** Split the card text into screenable chunks (never mid-nothing clever — the
 *  classifier judges each chunk on its own text). */
function chunk(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += CARD_SCREEN_CHUNK_CHARS) {
    out.push(text.slice(i, i + CARD_SCREEN_CHUNK_CHARS));
  }
  return out;
}

/**
 * Classify one chunk of imported card text with the pinned platform screen.
 * Returns the verdict, or THROWS: an infrastructure failure throws too, and the
 * ONE fail-open decision is made by the caller.
 */
async function screenChunk(userId: string, card: string): Promise<ModerationVerdict> {
  // Owner-tunable state resolves FIRST and outside any catch, so a missing
  // active row / broken policy file fails closed even on the fake path. The
  // POLICY loads before the prompt row: it is the loudest, most specific
  // misconfiguration ("the safety policy is EMPTY"), and it needs no database.
  const def = TASK_DEFS.card_screen;
  const vars = def.variables.safeParse({ card, policy: moderationPolicyText() });
  if (!vars.success) throw new Error("card_screen variables failed validation");
  const active = await getActivePrompt("card_screen");

  if (isFakeInferenceEnabled()) {
    console.warn("⚠ FAKE CARD SCREEN ACTIVE — verdict derived from card markers, no model call.");
    for (const { marker, result } of FAKE_MARKERS) {
      if (!card.includes(marker)) continue;
      if (result === "throw") throw new Error("fake screen failure (FAKE_SCREEN_ERROR)");
      if (result === "infra") {
        throw new APICallError({
          message: "fake provider outage (FAKE_SCREEN_INFRA)",
          url: "https://fake.invalid/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 503,
          isRetryable: true,
        });
      }
      recordFakeScreenUsage(userId, active.model);
      return result;
    }
    recordFakeScreenUsage(userId, active.model);
    return ALLOW;
  }

  const model = await resolveCatalogModel(active.model);
  if (!model) throw new Error(`card_screen model "${active.model}" is not in the catalog`);
  const cfg = await loadCharConfig();
  if (!cfg) throw new Error("Char catalog not configured");
  const primary = model.backends[0];
  if (!primary) throw new Error(`card_screen model "${model.id}" has no backends`);
  const cred = getCredentialFrom(cfg, primary.credential);

  // Injection-resistant structure (runTask's): instructions as SYSTEM, the
  // fenced untrusted card text in the user turn.
  const rendered = renderTemplate(active.template, vars.data as Record<string, unknown>, def, model);
  const messages: ModelMessage[] = [
    { role: "system", content: rendered.system },
    { role: "user", content: rendered.user },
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
    schema: cardScreenResultSchema,
    schemaName: "card_screen_verdict",
    schemaDescription: "Content-safety verdict for a character card being imported.",
    maxOutputTokens: def.outputTokenCap,
    // The registry owns every task's sampling (audit F2) — one value, not a literal
    // re-typed at each call site.
    temperature: def.temperature,
    signal: AbortSignal.timeout(SCREEN_TIMEOUT_MS),
  });
  // Usage row FIRST (G1: the platform-paid burn happened whether or not a
  // verdict came back) — fire-and-forget, never affects the verdict path.
  recordInternalTaskUsage({
    kind: "screen",
    userId,
    model: model.id,
    realModel: primary.model,
    task: "card_screen",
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
    userId,
    task: "card_screen",
    model: model.id,
    input: `${rendered.system}\n\n${rendered.user}`,
    output: result.object ? JSON.stringify(result.object) : null,
    promptId: active.id,
    promptVersion: active.version,
    variant: active.variant,
    costMicro: result.costUsd != null ? Math.round(result.costUsd * MICRO_PER_USD) : null,
    durationMs: result.durationMs,
    metadata: { servedModel: primary.model },
    ...(result.object
      ? {}
      : { level: "ERROR" as const, statusMessage: `no_verdict: ${result.finishReason}` }),
  });
  // A refusal / content filter / truncation is indistinguishable from "no
  // verdict" — and it is not an infra failure, so it fails CLOSED like any other
  // broken-gate case rather than guessing "allowed".
  if (!result.object) {
    throw new Error(`card_screen produced no verdict (finishReason: ${result.finishReason})`);
  }
  return {
    // `flag` proceeds: a private import has no human review queue, and only a
    // clear refusal blocks (see cardScreenResultSchema).
    allowed: result.object.verdict !== "refuse",
    reason: result.object.reason ?? "",
  };
}

/**
 * Screen imported card text. Returns a verdict; THROWS on anything that means
 * the gate itself is broken (the import route answers 503). Only a provider
 * infrastructure failure yields a fail-open ALLOW.
 */
export async function moderateCardText(args: ModerateArgs): Promise<ModerationVerdict> {
  // MANDATORY switch (was CHAR_IMPORT_MODERATION; renamed 2026-09-19 so all
  // three screens read CHAR_*_SCREEN). Unset/garbage throws rather than
  // resolving to a default — see lib/moderation-config.ts.
  if (!cardScreenEnabled()) return ALLOW;
  const text = args.text.trim();
  if (!text) return ALLOW;

  const chunks = chunk(text);
  if (chunks.length > MAX_CHUNKS) {
    return {
      allowed: false,
      reason: "the card contains too much text to be screened",
    };
  }

  // allSettled, not all: a second rejection after the first would otherwise be
  // an unhandled rejection, and a refusal from one chunk must still win over a
  // failure in another.
  const settled = await Promise.allSettled(chunks.map((c) => screenChunk(args.userId, c)));
  let failure: { reason: unknown } | null = null;
  for (const r of settled) {
    if (r.status === "fulfilled") {
      if (!r.value.allowed) return r.value; // a refusal anywhere blocks the card
    } else if (!failure) {
      failure = { reason: r.reason };
    }
  }
  if (failure) {
    // Anything that isn't a provider outage means OUR gate is broken — fail
    // CLOSED (the import route answers 503) instead of waving the card through.
    if (!isInfraFailure(failure.reason)) throw failure.reason;
    // The provider is down / overloaded / timed out. Allow the import rather
    // than taking the feature offline — the ONE fail-open case. Always reported
    // (logUpstreamError mirrors to GlitchTip) WITH the user and the chunk count:
    // an unscreened import is a safety event ops should be able to count, and
    // a run of them means the screen model is effectively off.
    logUpstreamError("import/moderation", null, failure.reason, {
      failOpen: true,
      userId: args.userId,
      chunks: chunks.length,
    });
  }
  return ALLOW;
}
