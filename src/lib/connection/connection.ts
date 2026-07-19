// Translates Char's ConnectionSettings into the OpenAI-compatible chat-completions
// request body sent DIRECTLY to the provider (via the AI SDK — see
// inference/provider.ts). Centralising it keeps the chat route, summariser,
// extractor, task executor and connection-test route on one wire shape.
//
// HISTORICAL NOTE: this used to build request bodies for a SillyTavern server at
// `/api/backends/chat-completions/{generate,status}`. That server is gone — there is
// no ST runtime anywhere in src/ — and the endpoint path and its source file no
// longer exist. Don't go looking for them, and don't validate this shape against
// ST's contract; the provider's OpenAI-compatible API is the contract now.
// (SillyTavern remains a genuine INTERCHANGE format elsewhere: chat-import/st-*,
// character cards v2/v3, lorebook types.)

import type { ConnectionSettings } from "@/lib/settings/settings";
import { getProvider } from "@/lib/connection/providers";
import type { WireRole } from "@/lib/inference/message-roles";

export interface WireMessage {
  role: WireRole;
  content: string;
}

export interface ModelInfo {
  id: string;
  name?: string;
}

/**
 * Normalise the various shapes an OpenAI-compatible `/models` response can take
 * into a sorted, de-duped `{id,name?}[]`. Most sources return
 * `{ data: [...] }`; some (pollinations) return a bare array; a few nest under
 * `data.data`. Shared by the connection-test route and the model-list endpoint.
 */
export function parseModels(data: unknown): ModelInfo[] {
  if (!data || typeof data !== "object") return [];
  const obj = data as Record<string, unknown>;
  const list = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(data)
      ? (data as unknown[])
      : Array.isArray((obj.data as Record<string, unknown>)?.data)
        ? ((obj.data as Record<string, unknown>).data as unknown[])
        : [];
  const seen = new Set<string>();
  const out: ModelInfo[] = [];
  for (const m of list) {
    if (m && typeof m === "object" && typeof (m as ModelInfo).id === "string") {
      const id = (m as ModelInfo).id;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: (m as { name?: string }).name });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The fields ROUTING keys off the connection source: reverse proxy, custom
 * endpoint, Azure deployment, Workers AI account. Shared by the generate and
 * model-list paths so a successful test guarantees the routing the real chat uses.
 */
function connectionFields(c: ConnectionSettings): Record<string, unknown> {
  const provider = getProvider(c.source);
  const out: Record<string, unknown> = {};

  if (provider?.proxyable && c.reverseProxy.trim()) {
    out.reverse_proxy = c.reverseProxy.trim();
    if (c.proxyPassword) out.proxy_password = c.proxyPassword;
  }

  if (c.source === "custom") {
    out.custom_url = c.customUrl.trim();
    if (c.customIncludeHeaders.trim()) out.custom_include_headers = c.customIncludeHeaders;
    if (c.customIncludeBody.trim()) out.custom_include_body = c.customIncludeBody;
  }

  if (c.source === "azure_openai") {
    out.azure_base_url = c.azureBaseUrl.trim();
    out.azure_deployment_name = c.azureDeploymentName.trim();
    out.azure_api_version = c.azureApiVersion.trim();
  }

  if (c.source === "workers_ai") {
    out.workers_ai_account_id = c.workersAiAccountId.trim();
  }

  return out;
}

interface GenerateOverrides {
  messages: WireMessage[];
  model?: string;
  stream?: boolean;
  temperature?: number;
  maxTokens?: number;
  /** Stop strings, forwarded to every provider's `stop` param. */
  stop?: string[];
}

/** Build the OpenAI-compatible chat-completions request body. */
export function buildGenerateBody(
  c: ConnectionSettings,
  o: GenerateOverrides
): Record<string, unknown> {
  return {
    chat_completion_source: c.source,
    model: o.model ?? c.model,
    messages: o.messages,
    temperature: o.temperature ?? c.temperature,
    max_tokens: o.maxTokens ?? c.maxTokens,
    top_p: c.topP,
    frequency_penalty: c.frequencyPenalty,
    presence_penalty: c.presencePenalty,
    stream: o.stream ?? false,
    // Ask OpenAI-compatible sources to append a final usage chunk to the stream
    // (empty choices + a `usage` object) so we can record the provider's exact
    // token counts instead of a tokenizer estimate. Sources that don't support
    // it simply omit the chunk and we fall back to the estimate. Only added when
    // streaming — the non-stream response already carries usage inline.
    ...(o.stream ? { stream_options: { include_usage: true } } : {}),
    // OpenRouter cost accounting: with `usage:{include:true}` the response (and
    // the final stream chunk) carries OpenRouter's OWN billed `cost` in USD plus
    // a cached/reasoning token breakdown. We record that cost verbatim — exact
    // by definition, and it absorbs prompt-cache discounts, reasoning-token
    // billing, tiered pricing, and any price change, none of which our static
    // price table can track. OpenRouter-only: OpenAI proper rejects this param.
    // Keyed off the provider's `sdk` (the single routing seam), not a literal id.
    ...(getProvider(c.source)?.sdk === "openrouter" ? { usage: { include: true } } : {}),
    ...(o.stop && o.stop.length ? { stop: o.stop } : {}),
    ...connectionFields(c),
  };
}

/**
 * Derive the ConnectionSettings for ONE Char-catalog backend attempt: swap the
 * source to the credential's provider, the model to the backend's real id, and
 * the proxy fields to the credential's (cleared otherwise so a user's saved
 * proxy can't leak across). Sampling falls back to the catalog model's defaults
 * then the user's. The credential's API key is NOT here — the caller resolves it
 * from the per-credential managed key in char-models.yaml and passes it separately.
 * `buildGenerateBody` is then reused unchanged for the attempt.
 */
export function resolveBackendConnection(
  base: ConnectionSettings,
  cred: { provider: string; reverseProxy?: string; proxyPassword?: string },
  backend: { model: string },
  maxTokens: number,
  sampling?: { temperature?: number; topP?: number }
): ConnectionSettings {
  const proxy = cred.reverseProxy?.trim() ?? "";
  return {
    ...base,
    source: cred.provider,
    model: backend.model,
    maxTokens,
    temperature: sampling?.temperature ?? base.temperature,
    topP: sampling?.topP ?? base.topP,
    reverseProxy: proxy,
    proxyPassword: proxy && cred.proxyPassword ? cred.proxyPassword : "",
  };
}
