// Upstream resolution for a chat turn — produce a streamable provider response.
//
// Lifted verbatim (behavior-preserving) out of src/app/api/chat/route.ts's
// inline backend loop. Owns the INFERENCE policy: a managed (Char-catalog) turn
// tries its backends in priority order with transparent FAILOVER before any byte
// streams; a BYOK turn is a single attempt on the user's own key. It returns a
// streamable 200 OR a terminal error — and deliberately touches NO wallet state
// (the route owns reserve/release around this), so the failover taxonomy is
// independently testable. scripts/billing-catalog-routing-tests.ts imports
// isFailoverWorthy from here to stay in lockstep with the real route.
//
// Invariants preserved: no abort signal on the fetch (drain-to-persist must
// outlive a client disconnect); 200-but-unstreamable normalises to 502;
// mid-stream failures are never failed over (the user has seen partial text).

import { buildGenerateBody, resolveBackendConnection, type WireMessage } from "@/lib/connection/connection";
import {
  getCredentialFrom,
  loadCharConfig,
  type CharConfig,
  type CharModel,
} from "@/lib/billing/char-catalog";
import {
  fakeChatStreamResponse,
  isFakeInferenceEnabled,
  resolveFakeConfig,
  type FakeInferenceOverride,
} from "@/lib/billing/fake-inference";
import { streamNativeGenerate } from "@/lib/inference";
import {
  providerBlockFor,
  type BuildModelOptions,
  type OpenRouterProviderBlock,
} from "@/lib/inference/provider";
import { privateRefusal, strictZdrHosts, zdrIndexFor } from "@/lib/inference/private-inference";
import { PRIVATE_MODEL_UNAVAILABLE_CODE } from "@/lib/chat/private-chat";
import type { ZdrIndex } from "@/lib/inference/openrouter-endpoints";
import type { HostEndpoint } from "@/lib/inference/routing-policy";
import { getProvider } from "@/lib/connection/providers";
import { readSecretValue } from "@/lib/connection/secrets";
import { alertPaymentAnomaly } from "@/lib/report-error";
import { refreshModelCost } from "@/lib/inference/cost-auto";
import type { ConnectionSettings } from "@/lib/settings/settings-schema";
import {
  classifyUpstreamError,
  handleUpstreamError,
  logUpstreamError,
  messageForCode,
  isManagedCredentialFailure,
  type UpstreamError,
} from "@/lib/inference/upstream-error";

/**
 * Whether a failed Char-catalog backend attempt is worth failing over to the
 * next backend (decision: infra + auth + rate-limit). 5xx / 408 / 429 are
 * transient infra; 401 / 403 mean THIS credential's key is bad, so a different
 * credential may work. A 400-class request-shape error is identical on every
 * backend → fail fast (terminal), don't burn more paid attempts. Mid-stream
 * failures are never failed over — the user has already seen partial text.
 */
export function isFailoverWorthy(status: number): boolean {
  if (status >= 500) return true;
  return status === 408 || status === 429 || status === 401 || status === 403;
}

/** Which catalog backend actually served (after failover) — for the ledger's
 * COGS attribution. Null for BYOK. */
export interface ServedBackend {
  model: string;
  credential: string;
}

/** A classified upstream failure plus the HTTP status to return it with — the
 * user-safe {@link UpstreamError} the client sees, never a raw provider body. */
export type TerminalError = Omit<UpstreamError, "code"> & {
  code: UpstreamError["code"] | typeof PRIVATE_MODEL_UNAVAILABLE_CODE;
  status: number;
};

/** A private managed turn refused for retention (409, its own copy):
 *  `ineligible` — no strict zero-retention route; `unknown` — the roster could
 *  not be read, so nothing can be proven and nothing is sent. */
function privateTerminal(why: "ineligible" | "unknown"): TerminalError {
  const r = privateRefusal(why);
  return { message: r.error, code: r.code, status: 409 };
}
const PRIVATE_UNAVAILABLE = privateTerminal("ineligible");

export interface UpstreamResolution {
  /** A streamable 200, or null if every attempt failed. */
  upstream: Response | null;
  /** Set iff `upstream` is null — the user-safe error to return. */
  terminalError: TerminalError | null;
  servedBackend: ServedBackend | null;
  /** The OpenRouter `provider` block computed for the attempt that SERVED
   *  (`providerBlockFor` — the same value `buildModel` sends); null for BYOK or
   *  when nothing served. Computed before the fake-inference branch, so a
   *  fake-mode suite observes the real decision (the turn route exposes it as a
   *  response header under fake inference only). */
  providerBlock: OpenRouterProviderBlock | null;
  /** Private managed turn: the strict-ZDR hosts the serving attempt was
   *  narrowed to — what the settle compares `servedHost` against
   *  (private-inference.ts `checkPrivateServedHost`). Null otherwise. */
  strictHosts: HostEndpoint[] | null;
}

export interface ResolveUpstreamArgs {
  userId: string;
  /** The resolved catalog model for a managed turn; null for BYOK. */
  charModel: CharModel | null;
  /** The active connection settings (BYOK source/key/sampling). */
  connection: ConnectionSettings;
  /** The composed prompt messages. */
  messages: WireMessage[];
  /** Built stop strings for this turn. */
  stop: string[];
  /** Completion cap (clamped to the context budget). */
  effMaxTokens: number;
  /** Thinking allowance inside `effMaxTokens` (reply-cap.ts `reasoningBudget`),
   *  sent as the provider's reasoning bound on managed calls; 0 = send nothing. */
  reasoningMaxTokens?: number;
  /** Send `reasoning:{enabled:false}` on the managed call (catalog
   *  `reasoningInChat: false` — see char-catalog.ts `chatReasoningDisabled`). */
  disableReasoning?: boolean;
  /** Dev/test fake-inference override (body.fakeInference). */
  fakeOverride?: FakeInferenceOverride;
  /** A PRIVATE chat turn (private-chat.ts): managed calls send `zdr: true` and
   *  run on OpenRouter backends only; every log/report of a failure carries the
   *  status + classified code, never the provider's body. BYOK routing is
   *  untouched (the user's key, the user's routing). */
  privateTurn: boolean;
  /** Private managed turn: the roster snapshot the eligibility gate already
   *  judged on (prepare-chat-turn). Omitted → read here (cached). */
  zdrRoster?: ZdrIndex;
}

/**
 * Resolve the upstream streaming response for one turn. Either ends with a
 * streamable 200 (`upstream`) or a `terminalError`; never both. Touches no
 * wallet state — the caller reserves/releases around this.
 */
export async function resolveUpstream(args: ResolveUpstreamArgs): Promise<UpstreamResolution> {
  const { userId, charModel, connection, messages, stop, effMaxTokens } = args;
  const logOpts = { private: args.privateTurn };

  let upstreamResp: Response | null = null;
  let terminalError: TerminalError | null = null;
  let servedBackend: ServedBackend | null = null;
  let providerBlock: OpenRouterProviderBlock | null = null;
  let strictHosts: HostEndpoint[] | null = null;

  if (charModel) {
    // Load the managed credential config. This await sits at the TOP of the
    // charModel branch — before the fix it lived outside any try, so a
    // malformed/unreadable char-models.yaml (parse error, fs failure) would
    // REJECT resolveUpstream. The route reserves credit just before calling
    // this and only releases on a RETURNED terminalError (route.ts:300), so a
    // reject leaked the hold for RESERVE_TTL (audit #22). Convert the throw into
    // a terminal error like every other failure here, honouring this function's
    // "never throws" contract so the existing release path runs.
    let config: CharConfig | null;
    try {
      config = isFakeInferenceEnabled() ? null : await loadCharConfig();
    } catch (err) {
      logUpstreamError(`chat/generate[char:${charModel.id}]`, null, err, undefined, logOpts);
      return {
        upstream: null,
        terminalError: {
          message: messageForCode("backend_unreachable"),
          code: "backend_unreachable",
          status: 502,
        },
        servedBackend: null,
        providerBlock: null,
        strictHosts: null,
      };
    }
    // Private: the strict zero-retention roster, read ONCE per resolution
    // (cached; synthetic and network-free under fake inference). Null when it
    // cannot be loaded → every backend below has no strict host → 409.
    const zdr = logOpts.private ? (args.zdrRoster ?? (await zdrIndexFor([charModel]))) : null;
    // No roster → nothing can be proven strict → refuse BEFORE any call.
    if (logOpts.private && !zdr) {
      return { upstream: null, terminalError: privateTerminal("unknown"), servedBackend: null, providerBlock: null, strictHosts: null };
    }
    const backends = charModel.backends;
    for (let i = 0; i < backends.length; i++) {
      const backend = backends[i];
      if (!backend) continue; // index within bounds; guard for the type system
      const hasNext = i < backends.length - 1;
      const tag = `chat/generate[char:${charModel.id}#${i}]`;
      // A private turn is only ever sent narrowed to the strict-ZDR hosts of
      // THIS backend (inside its routing). None → this backend is never sent
      // the prompt; the last one ends the turn with the private refusal.
      const strict = logOpts.private ? strictZdrHosts(zdr, backend, charModel) : null;
      if (strict && strict.length === 0) {
        if (hasNext) continue;
        terminalError = PRIVATE_UNAVAILABLE;
        break;
      }
      // The call's options, built ONCE: the real call sends them and the block
      // derived from them is what the fake-mode observer reports.
      // `managed: true` — OUR catalog credential, so this call takes the P5
      // routing pin. The BYOK branch below deliberately does not.
      const callOpts: BuildModelOptions = {
        managed: true,
        routing: backend.routing, // the backend's effective routing (policy + declared + quarantines)
        reasoningMaxTokens: args.reasoningMaxTokens,
        disableReasoning: args.disableReasoning,
        zdrOnly: strict ? strict.map((h) => h.slug) : undefined,
      };
      let resp: Response;
      let attemptBlock: OpenRouterProviderBlock | null = null;
      try {
        // The block this attempt sends, computed BEFORE the fake branch so the
        // fake-mode observer reports the real decision. A private block that
        // would admit any host throws here (PrivateRoutingError) — never sent.
        attemptBlock = providerBlockFor(callOpts);
        if (isFakeInferenceEnabled()) {
          // Dev/test seam: fake ONLY the provider HTTP response, per attempt —
          // the first `failFirst` attempts come back non-ok so the REAL fallback
          // loop runs. The reserve/settle/ledger/pricing all run for real. Skips
          // the managed credential key comes from char-models.yaml.
          resp = fakeChatStreamResponse(resolveFakeConfig(args.fakeOverride), i);
        } else {
          // config is non-null on the real path (a charModel only resolves when
          // the catalog loaded); the fake path above never reaches here. Guard
          // the file-absent null so it fails over like any transport error
          // (caught below) rather than a raw property-access TypeError.
          if (!config) throw new Error("char catalog not loaded");
          const cred = getCredentialFrom(config, backend.credential);
          // A private turn runs only where `zdr` can be enforced: `zdr` is an
          // OpenRouter routing field, so a direct-provider backend is skipped
          // (never sent the prompt). Eligibility (private-inference.ts) already
          // refused a model with no OpenRouter backend, so this only narrows a
          // mixed backend list.
          if (logOpts.private && getProvider(cred.provider)?.sdk !== "openrouter") {
            if (hasNext) continue;
            terminalError = PRIVATE_UNAVAILABLE;
            break;
          }
          // Don't pass the model's defaultSampling here: the effective sampling
          // (model default → user connection → character → chat) is already
          // resolved into `connection` upstream (prepare-chat-turn + adoption
          // seeding), so the connection's value must win — not be re-overridden.
          const attemptConn = resolveBackendConnection(connection, cred, backend, effMaxTokens);
          const payload = buildGenerateBody(attemptConn, {
            messages,
            stream: true,
            stop,
          });
          // Call the provider directly. The managed key lives in the catalog
          // credential (char-models.yaml). No abort signal: the route drains the
          // stream to persist the full reply even after a client disconnect.
          resp = await streamNativeGenerate(attemptConn, payload, cred.apiKey, undefined, callOpts);
        }
      } catch (err) {
        // Transport failure (DNS/timeout/reset, or a credential that failed to
        // provision) — worth failing over to the next backend.
        logUpstreamError(tag, null, err, undefined, logOpts);
        if (hasNext) continue;
        terminalError = {
          message: messageForCode("backend_unreachable"),
          code: "backend_unreachable",
          status: 502,
        };
        break;
      }
      if (!resp.ok || !resp.body) {
        const detail = await resp.text().catch(() => "");
        logUpstreamError(tag, resp.status, detail, undefined, logOpts);
        const friendly = classifyUpstreamError(resp.status, detail);
        // A routing miss (max_price ceiling, closed pin, guardrail) is a 404 no
        // host on THIS backend can cure — but the next backend may route, and a
        // miss costs nothing, so it fails over like infra. Alert only when it is
        // the terminal answer: that is the price ceiling refusing the model.
        const routingMiss = friendly.code === "routing_unavailable";
        if ((isFailoverWorthy(resp.status) || routingMiss) && hasNext) continue;
        // Not on a private turn: there the miss may be the ZDR filter, not the
        // price ceiling, and a false margin alert would page for it.
        if (routingMiss && !logOpts.private) {
          // Self-heal: re-observe this model's market now (throttled) so a price
          // spike lifts the estimate — and the ceiling — within minutes, not at
          // the nightly tick. Fire-and-forget; the refresh never throws.
          void refreshModelCost(charModel.id);
          alertPaymentAnomaly("price-ceiling-margin-exhausted", {
            model: charModel.id,
            backend: backend.model,
            status: resp.status,
            maxPrice: backend.routing?.maxPrice ?? null,
          });
        }
        // A credential-side failure here is OUR catalog key (out of credit, over
        // its daily limit, revoked) — nothing the user can fix, and the friendly
        // copy for those codes points at THEIR key / billing / Connection
        // settings. Tell them it's on our side; the raw cause is in GlitchTip.
        const ours = isManagedCredentialFailure(friendly.code);
        // A private turn's routing miss is "no zero-retention host can serve
        // this", never the price-ceiling copy.
        terminalError = routingMiss && logOpts.private
          ? PRIVATE_UNAVAILABLE
          : ours
          ? { message: messageForCode("provider_down"), code: "provider_down", status: 502 }
          : { message: friendly.message, code: friendly.code, status: resp.status === 200 ? 502 : resp.status };
        break;
      }
      upstreamResp = resp; // streamable 200 — done
      servedBackend = { model: backend.model, credential: backend.credential };
      providerBlock = attemptBlock;
      strictHosts = strict;
      break;
    }
  } else {
    // BYOK: the user's own key, single attempt (no failover).
    const genConnection = { ...connection, maxTokens: effMaxTokens };
    // Anthropic prefix caching (audit C1): mark the end of the composer's
    // stable-prefix head message as a cache breakpoint. Claude-only (other
    // providers cache automatically, and the SDK drops foreign namespaces
    // anyway); the user's own key pays the one-time +25% cache write and gets
    // the ~10× cached-read discount on every later turn. Guarded on the head
    // actually being a system message so a non-composer caller is a no-op.
    const head = messages[0];
    const byokMessages =
      connection.source === "claude" && head && head.role === "system"
        ? [
            { ...head, providerOptions: { anthropic: { cacheControl: { type: "ephemeral" as const } } } },
            ...messages.slice(1),
          ]
        : messages;
    const generatePayload = buildGenerateBody(genConnection, {
      messages: byokMessages,
      stream: true,
      stop,
    });
    try {
      // Dev/test seam: fake ONLY the provider HTTP response (single attempt — BYOK
      // has no failover). The route still runs for real; BYOK does zero wallet
      // mutations either way, so this lets a BYOK turn stream deterministically
      // (and the test prove "0 ledger rows") without a real key or spend. Guarded
      // by NODE_ENV !== production && CHAR_FAKE_INFERENCE, so prod is untouched.
      let resp: Response;
      if (isFakeInferenceEnabled()) {
        resp = fakeChatStreamResponse(resolveFakeConfig(args.fakeOverride), 0);
      } else {
        // Call the provider directly with the user's own key, read raw from the
        // char secret store. Null for keyless/proxied sources. No abort signal —
        // drain-to-persist must outlive the client connection.
        const secretKey = getProvider(genConnection.source)?.secretKey ?? "";
        const apiKey = secretKey ? await readSecretValue(userId, secretKey) : null;
        resp = await streamNativeGenerate(genConnection, generatePayload, apiKey);
      }
      if (!resp.ok || !resp.body) {
        const detail = await resp.text().catch(() => "");
        const friendly = handleUpstreamError("chat/generate", resp.status, detail, logOpts);
        terminalError = {
          message: friendly.message,
          code: friendly.code,
          status: resp.status === 200 ? 502 : resp.status,
        };
      } else {
        upstreamResp = resp;
      }
    } catch (err) {
      // The raw error names internal hosts/ports — log it, tell the user the
      // backend is unreachable without describing the plumbing.
      logUpstreamError("chat/generate", null, err, undefined, logOpts);
      terminalError = {
        message: messageForCode("backend_unreachable"),
        code: "backend_unreachable",
        status: 502,
      };
    }
  }

  return { upstream: upstreamResp, terminalError, servedBackend, providerBlock, strictHosts };
}
