// Provider catalog mirroring SillyTavern's chat-completion sources.
//
// Each entry maps a provider to its ST `chat_completion_source` id and the ST
// secret key its API key is stored under. `listsModels` records whether ST's
// `/api/backends/chat-completions/status` returns a live model list for the
// source (the switch in st/src/endpoints/backends/chat-completions.js). Sources
// without live listing fall back to `suggestedModels` + free-text entry.
//
// This module is shared by client and server — keep it dependency-free.

export type ConnectionFieldKey =
  | "reverseProxy"
  | "proxyPassword"
  | "customUrl"
  | "customIncludeHeaders"
  | "customIncludeBody"
  | "azureBaseUrl"
  | "azureDeploymentName"
  | "azureApiVersion"
  | "workersAiAccountId";

export interface ProviderField {
  key: ConnectionFieldKey;
  label: string;
  placeholder?: string;
  type?: "text" | "password" | "textarea";
  required?: boolean;
  help?: string;
}

export interface ProviderDef {
  /** ST `chat_completion_source` value. */
  id: string;
  label: string;
  /** ST secret key (SECRET_KEYS value); empty when the source needs no key. */
  secretKey: string;
  /** ST `/status` returns a live model list for this source. */
  listsModels: boolean;
  /** Whether the source supports an OpenAI-style reverse-proxy override. */
  proxyable?: boolean;
  /** Extra connection fields beyond key + model. */
  fields?: ProviderField[];
  /** Curated models for sources without (or in addition to) live listing. */
  suggestedModels?: string[];
  /**
   * Provider supports dynamic authorization (OAuth PKCE) — the user clicks
   * "Authorize" and a key is minted without manual paste. Currently only
   * OpenRouter. The value names the flow so the UI/endpoint can branch.
   */
  oauth?: "openrouter";
  /** Where to grab an API key. */
  keyUrl?: string;
  /** One-line description. */
  blurb?: string;
  /** Marks the most common picks so the UI can float them to the top. */
  popular?: boolean;
  /**
   * Managed inference: this provider runs on char's OWN server-side credentials
   * and meters the user's prepaid wallet — the user brings no key. Models come
   * from the admin-defined Char catalog (lib/billing/char-catalog), not ST
   * `/status`, so `listsModels` is false and `secretKey` is empty.
   */
  managed?: boolean;
}

const PROXY_FIELDS: ProviderField[] = [
  {
    key: "reverseProxy",
    label: "Reverse proxy URL (optional)",
    placeholder: "https://my-proxy.example.com/v1",
    help: "Route requests through an OpenAI-compatible proxy instead of the official endpoint.",
  },
  {
    key: "proxyPassword",
    label: "Proxy password (optional)",
    type: "password",
    help: "Sent as the bearer token when a reverse proxy is set, in place of your saved key.",
  },
];

const CUSTOM_FIELDS: ProviderField[] = [
  {
    key: "customUrl",
    label: "Endpoint URL",
    placeholder: "http://localhost:11434/v1",
    required: true,
    help: "Any OpenAI-compatible /chat/completions base URL (Ollama, LM Studio, vLLM, TabbyAPI…).",
  },
  {
    key: "customIncludeHeaders",
    label: "Additional headers (YAML, optional)",
    type: "textarea",
    placeholder: "X-Title: Char\nHTTP-Referer: http://localhost",
  },
  {
    key: "customIncludeBody",
    label: "Additional body params (YAML, optional)",
    type: "textarea",
    placeholder: "repetition_penalty: 1.05",
  },
];

const AZURE_FIELDS: ProviderField[] = [
  {
    key: "azureBaseUrl",
    label: "Resource base URL",
    placeholder: "https://my-resource.openai.azure.com",
    required: true,
  },
  {
    key: "azureDeploymentName",
    label: "Deployment name",
    placeholder: "gpt-4o",
    required: true,
  },
  {
    key: "azureApiVersion",
    label: "API version",
    placeholder: "2024-08-01-preview",
    required: true,
  },
];

export const PROVIDERS: ProviderDef[] = [
  {
    id: "char",
    label: "Char",
    secretKey: "",
    listsModels: false,
    managed: true,
    popular: true,
    blurb: "Managed inference on your prepaid balance — curated models, one bill.",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    secretKey: "api_key_openrouter",
    listsModels: true,
    oauth: "openrouter",
    keyUrl: "https://openrouter.ai/keys",
    blurb: "One key, 300+ models from every major lab.",
    popular: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    secretKey: "api_key_openai",
    listsModels: true,
    proxyable: true,
    fields: PROXY_FIELDS,
    keyUrl: "https://platform.openai.com/api-keys",
    blurb: "GPT-4o, GPT-4.1, o-series.",
    popular: true,
    suggestedModels: ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini", "o3", "o4-mini"],
  },
  {
    id: "claude",
    label: "Anthropic (Claude)",
    secretKey: "api_key_claude",
    listsModels: false,
    proxyable: true,
    fields: PROXY_FIELDS,
    keyUrl: "https://console.anthropic.com/settings/keys",
    blurb: "Claude Opus & Sonnet — superb at roleplay.",
    popular: true,
    suggestedModels: [
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-opus-4-5",
      "claude-sonnet-4-5",
      "claude-haiku-4-5",
      "claude-3-7-sonnet-latest",
      "claude-3-5-sonnet-latest",
    ],
  },
  {
    id: "makersuite",
    label: "Google AI Studio (Gemini)",
    secretKey: "api_key_makersuite",
    listsModels: true,
    proxyable: true,
    fields: PROXY_FIELDS,
    keyUrl: "https://aistudio.google.com/app/apikey",
    blurb: "Gemini 2.x — huge context windows.",
    popular: true,
    suggestedModels: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    secretKey: "api_key_deepseek",
    listsModels: true,
    proxyable: true,
    fields: PROXY_FIELDS,
    keyUrl: "https://platform.deepseek.com/api_keys",
    blurb: "deepseek-chat & deepseek-reasoner.",
    suggestedModels: ["deepseek-chat", "deepseek-reasoner"],
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    secretKey: "api_key_xai",
    listsModels: true,
    proxyable: true,
    fields: PROXY_FIELDS,
    keyUrl: "https://console.x.ai",
    suggestedModels: ["grok-4", "grok-3", "grok-3-mini"],
  },
  {
    id: "mistralai",
    label: "Mistral AI",
    secretKey: "api_key_mistralai",
    listsModels: true,
    proxyable: true,
    fields: PROXY_FIELDS,
    keyUrl: "https://console.mistral.ai/api-keys",
    suggestedModels: ["mistral-large-latest", "mistral-small-latest"],
  },
  {
    id: "groq",
    label: "Groq",
    secretKey: "api_key_groq",
    listsModels: true,
    keyUrl: "https://console.groq.com/keys",
    blurb: "Blazing-fast open models.",
  },
  {
    id: "cohere",
    label: "Cohere",
    secretKey: "api_key_cohere",
    listsModels: true,
    keyUrl: "https://dashboard.cohere.com/api-keys",
    suggestedModels: ["command-r-plus", "command-r"],
  },
  {
    id: "perplexity",
    label: "Perplexity",
    secretKey: "api_key_perplexity",
    listsModels: false,
    keyUrl: "https://www.perplexity.ai/settings/api",
    suggestedModels: ["sonar", "sonar-pro", "sonar-reasoning"],
  },
  {
    id: "moonshot",
    label: "Moonshot (Kimi)",
    secretKey: "api_key_moonshot",
    listsModels: true,
    proxyable: true,
    fields: PROXY_FIELDS,
    keyUrl: "https://platform.moonshot.ai/console/api-keys",
    suggestedModels: ["kimi-k2-0905-preview", "moonshot-v1-128k"],
  },
  {
    id: "fireworks",
    label: "Fireworks AI",
    secretKey: "api_key_fireworks",
    listsModels: true,
    keyUrl: "https://fireworks.ai/account/api-keys",
  },
  {
    id: "nanogpt",
    label: "NanoGPT",
    secretKey: "api_key_nanogpt",
    listsModels: true,
    keyUrl: "https://nano-gpt.com/api",
  },
  {
    id: "chutes",
    label: "Chutes",
    secretKey: "api_key_chutes",
    listsModels: true,
    keyUrl: "https://chutes.ai",
  },
  {
    id: "electronhub",
    label: "ElectronHub",
    secretKey: "api_key_electronhub",
    listsModels: true,
    keyUrl: "https://electronhub.ai",
  },
  {
    id: "aimlapi",
    label: "A/ML API",
    secretKey: "api_key_aimlapi",
    listsModels: true,
    keyUrl: "https://aimlapi.com/app/keys",
  },
  {
    id: "ai21",
    label: "AI21 (Jamba)",
    secretKey: "api_key_ai21",
    listsModels: false,
    keyUrl: "https://studio.ai21.com/account/api-key",
    suggestedModels: ["jamba-large", "jamba-mini"],
  },
  {
    id: "pollinations",
    label: "Pollinations",
    secretKey: "api_key_pollinations",
    listsModels: true,
    blurb: "Free, no-key text models.",
  },
  {
    id: "custom",
    label: "Custom (OpenAI-compatible)",
    secretKey: "api_key_custom",
    listsModels: true,
    fields: CUSTOM_FIELDS,
    blurb: "Point at any local or self-hosted endpoint.",
    popular: true,
  },
  {
    id: "azure_openai",
    label: "Azure OpenAI",
    secretKey: "api_key_azure_openai",
    listsModels: true,
    fields: AZURE_FIELDS,
  },
  {
    id: "workers_ai",
    label: "Cloudflare Workers AI",
    secretKey: "api_key_workers_ai",
    listsModels: true,
    fields: [
      {
        key: "workersAiAccountId",
        label: "Account ID",
        required: true,
        placeholder: "Your Cloudflare account ID",
      },
    ],
  },
];

export function getProvider(id: string): ProviderDef | undefined {
  return PROVIDERS.find((p) => p.id === id);
}
