// Dev/test-only seam to exercise the metered-billing pipeline WITHOUT a real,
// paid OpenRouter call. It fakes ONLY the provider's HTTP response — a synthetic
// stream (or JSON, for the summariser) carrying known token counts + a known
// `usage.cost`. Everything downstream — reserveForTurn, the SSE parsing,
// quoteFromProviderCostMicro/quoteFromTokensMicro, settleTurn, the ledger write
// and the balance cache — runs as REAL production code. The wallet still debits
// for real; the debit is computed by the same pricing code from the synthetic
// cost. There is NO path here that grants free inference or alters the debit
// math — that substitution is the only thing faked.
//
// SAFETY — triple-contained so it can never run in production:
//   1. isFakeInferenceEnabled() requires NODE_ENV !== "production" AND the flag,
//      so even a leaked flag in a prod env is refused (belt + suspenders).
//   2. Default off — absent flag means normal real inference.
//   3. scripts/check-env.mjs ERRORS if CHAR_FAKE_INFERENCE appears in a prod
//      env file, so the flag can never ship through the deploy pipeline.
// Server-only (lib/billing, never imported client-side), no NEXT_PUBLIC mirror.
// Each invocation logs a loud warning, and fake costs are clamped so a typo
// cannot write a wild ledger entry.

import { truthyEnv } from "@/lib/env-flags";

export interface FakeInferenceConfig {
  promptTokens: number;
  completionTokens: number;
  /** Synthetic provider cost in USD. `null` omits `usage.cost`, deliberately
   *  exercising the token-estimate fallback in the COST debit path. */
  costUsd: number | null;
  /** Omit the usage chunk ENTIRELY (no token counts, no cost) — simulates a
   *  source that doesn't report usage at all, so the route estimates BOTH the
   *  tokens and the cost (tokenSource becomes "estimated"). */
  noUsage: boolean;
  reply: string;
  /** Char-catalog fallback testing: make the first N backend attempts return a
   *  non-ok response (failStatus) so the REAL fallback loop runs; attempt N+1
   *  succeeds with the synthetic stream. 0 = primary serves. */
  failFirst: number;
  /** HTTP status for the failed attempts (default 503 — a failover-worthy 5xx). */
  failStatus: number;
  /** Hold the synthetic CHAT stream open this long before the first delta, so a
   *  fake turn occupies a concurrency slot the way a real one does (the image
   *  pipeline's load tests have the same knob). 0 = instant, the default.
   *  Honoured by fakeChatStreamResponse only — the summary/screen fakes are
   *  non-streaming and ignore it. */
  delayMs: number;
}

/** Per-request override (from the gated chat request body) — all fields optional. */
export type FakeInferenceOverride = Partial<FakeInferenceConfig>;

const DEFAULTS: FakeInferenceConfig = {
  promptTokens: 1000,
  completionTokens: 300,
  costUsd: 0.01,
  noUsage: false,
  reply:
    "*(fake-inference reply)* This is a synthetic response used to test billing — no real model was called.",
  failFirst: 0,
  failStatus: 503,
  delayMs: 0,
};

/** Ceiling on the fake stream delay — a typo'd `delayms=600000` would pin a
 *  concurrency slot for the whole run instead of a few seconds. */
const MAX_FAKE_DELAY_MS = 60_000;

/** Hard ceiling on a fake cost so a typo can't write a wild ledger entry. */
const MAX_FAKE_COST_USD = 5;

/**
 * True only in a non-production runtime with CHAR_FAKE_INFERENCE set. The
 * NODE_ENV guard is the belt to the flag's suspenders: even a leaked flag in a
 * prod env is refused. Callers MUST check this before honouring any fake input.
 */
export function isFakeInferenceEnabled(): boolean {
  return process.env.NODE_ENV !== "production" && truthyEnv(process.env.CHAR_FAKE_INFERENCE);
}

function clampTokens(n: number | undefined, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.min(1_000_000, Math.max(1, Math.round(n)));
}

function sanitizeCost(c: number | null | undefined, fallback: number | null): number | null {
  if (c === null) return null;
  if (typeof c !== "number" || !Number.isFinite(c)) return fallback;
  // Out of range → drop to null so the debit takes the token-estimate fallback
  // rather than charging a nonsense amount.
  if (c < 0 || c > MAX_FAKE_COST_USD) return null;
  return c;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Parse a `key=value;key=value` env string into a partial override. A bare
 *  `1`/`true` means "use the defaults". `cost=` (empty/none/null) forces the
 *  null-cost fallback path. */
function parseEnvConfig(raw: string | undefined): FakeInferenceOverride {
  if (!raw || raw === "1" || raw === "true") return {};
  const out: FakeInferenceOverride = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key === "cost") {
      out.costUsd = val === "" || val === "none" || val === "null" ? null : Number(val);
    } else if (key === "prompt") {
      out.promptTokens = Number(val);
    } else if (key === "completion") {
      out.completionTokens = Number(val);
    } else if (key === "reply") {
      out.reply = val;
    } else if (key === "failfirst") {
      out.failFirst = Number(val);
    } else if (key === "failstatus") {
      out.failStatus = Number(val);
    } else if (key === "delayms") {
      out.delayMs = Number(val);
    } else if (key === "nousage") {
      // The provider reported no usage — the path where a cost-plus charge
      // must fall back to OUR token estimate instead of pricing 0/0 as free.
      out.noUsage = val === "1" || val === "true";
    }
  }
  return out;
}

/** True when CHAR_FAKE_INFERENCE sets its own `reply=` — a suite that chose
 *  the answer, which a canned task answer must never override. */
export function fakeReplyConfigured(): boolean {
  return Boolean(parseEnvConfig(process.env.CHAR_FAKE_INFERENCE).reply);
}

/**
 * Resolve the effective fake config: DEFAULTS < env string < per-request
 * override. The request override is honoured ONLY because the caller already
 * gated on isFakeInferenceEnabled() — it is inert in production.
 */
export function resolveFakeConfig(override?: FakeInferenceOverride): FakeInferenceConfig {
  const env = parseEnvConfig(process.env.CHAR_FAKE_INFERENCE);
  const merged = { ...DEFAULTS, ...stripUndefined(env), ...stripUndefined(override ?? {}) };
  return {
    promptTokens: clampTokens(merged.promptTokens, DEFAULTS.promptTokens),
    completionTokens: clampTokens(merged.completionTokens, DEFAULTS.completionTokens),
    costUsd: sanitizeCost(merged.costUsd, DEFAULTS.costUsd),
    noUsage: merged.noUsage === true,
    reply:
      typeof merged.reply === "string" && merged.reply.length > 0 ? merged.reply : DEFAULTS.reply,
    failFirst:
      typeof merged.failFirst === "number" && Number.isFinite(merged.failFirst)
        ? Math.max(0, Math.floor(merged.failFirst))
        : DEFAULTS.failFirst,
    failStatus:
      typeof merged.failStatus === "number" && Number.isFinite(merged.failStatus)
        ? Math.min(599, Math.max(400, Math.floor(merged.failStatus)))
        : DEFAULTS.failStatus,
    delayMs:
      typeof merged.delayMs === "number" && Number.isFinite(merged.delayMs)
        ? Math.min(MAX_FAKE_DELAY_MS, Math.max(0, Math.floor(merged.delayMs)))
        : DEFAULTS.delayMs,
  };
}

function warn(kind: string, cfg: FakeInferenceConfig): void {
  console.warn(
    `⚠ FAKE INFERENCE ACTIVE (${kind}) — no real model call. ` +
      `Synthetic usage drives a REAL wallet debit: ` +
      `prompt=${cfg.promptTokens} completion=${cfg.completionTokens} ` +
      `cost=${cfg.costUsd == null ? "null (token-estimate fallback)" : `$${cfg.costUsd}`}.`
  );
}

function usageObject(cfg: FakeInferenceConfig): Record<string, number> {
  const usage: Record<string, number> = {
    prompt_tokens: cfg.promptTokens,
    completion_tokens: cfg.completionTokens,
    total_tokens: cfg.promptTokens + cfg.completionTokens,
  };
  // Omit `cost` entirely when null so extractUsage()/the summariser see a
  // missing cost and take the token-estimate fallback.
  if (cfg.costUsd != null) usage.cost = cfg.costUsd;
  return usage;
}

/**
 * Build a synthetic streaming Response in the EXACT SSE shape the chat route
 * parses (see route.ts SseDelta / extractUsage / extractDeltaText): content
 * deltas, then a final usage chunk with empty choices, then `[DONE]`. Returned
 * in place of the upstream `stc.fetch(...)` response.
 */
export function fakeChatStreamResponse(cfg: FakeInferenceConfig, attemptIndex = 0): Response {
  // Char-catalog fallback testing: the first `failFirst` backend attempts return
  // a non-ok response (no body) so the REAL fallback loop fails over for real;
  // the next attempt streams the synthetic reply. With failFirst=0 the primary
  // (attempt 0) always serves — the normal single-attempt fake path.
  if (attemptIndex < cfg.failFirst) {
    return new Response(`fake-inference forced failure (attempt ${attemptIndex})`, {
      status: cfg.failStatus,
      headers: { "Content-Type": "text/plain" },
    });
  }
  warn("chat", cfg);
  const enc = new TextEncoder();
  // Split the reply into a few deltas so the streaming/assembly path is exercised.
  const words = cfg.reply.split(/(\s+)/).filter((w) => w.length > 0);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Hold the stream open like a real generation does, so load-shaped tests
      // (the concurrency cap) can overlap turns instead of racing an instant fake.
      if (cfg.delayMs > 0) await new Promise((r) => setTimeout(r, cfg.delayMs));
      for (const w of words) {
        const chunk = { choices: [{ delta: { content: w } }] };
        controller.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      // Omit the usage chunk when noUsage → the route sees no provider usage and
      // estimates both tokens and cost (tokenSource="estimated").
      if (!cfg.noUsage) {
        controller.enqueue(
          enc.encode(`data: ${JSON.stringify({ choices: [], usage: usageObject(cfg) })}\n\n`)
        );
      }
      controller.enqueue(enc.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/**
 * Build a synthetic non-stream Response matching the summariser's
 * GenerateResponse shape (`choices[0].message.content` + `usage`). Returned in
 * place of the summariser's upstream generate response.
 */
export function fakeSummaryResponse(cfg: FakeInferenceConfig): Response {
  warn("summary", cfg);
  const body = JSON.stringify({
    choices: [{ message: { content: cfg.reply } }],
    ...(cfg.noUsage ? {} : { usage: usageObject(cfg) }),
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
