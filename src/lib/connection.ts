// Translates Loob's ConnectionSettings into SillyTavern request bodies for the
// `/api/backends/chat-completions/{generate,status}` endpoints. Centralising
// this keeps the chat route, summariser, and connection-test route in lockstep
// with the SillyTavern contract (st/src/endpoints/backends/chat-completions.js).

import type { ConnectionSettings } from "./settings";
import { getProvider } from "./providers";

export interface StMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * The fields ST keys off the connection source: reverse proxy, custom endpoint,
 * Azure deployment, Workers AI account. Shared by both generate and status so a
 * successful test guarantees the same routing the real chat will use.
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
  messages: StMessage[];
  model?: string;
  stream?: boolean;
  temperature?: number;
  maxTokens?: number;
  /** Stop strings; ST forwards these to every provider's `stop` param. */
  stop?: string[];
}

/** Build the body for ST `/api/backends/chat-completions/generate`. */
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
    ...(o.stop && o.stop.length ? { stop: o.stop } : {}),
    ...connectionFields(c),
  };
}

/** Build the body for ST `/api/backends/chat-completions/status`. */
export function buildStatusBody(c: ConnectionSettings): Record<string, unknown> {
  return {
    chat_completion_source: c.source,
    ...connectionFields(c),
  };
}
