// The provider catalog: one entry per chat-completion source we can talk to.
//
// Each entry carries the source id used on the wire, the key its API credential is
// stored under, and `listsModels` — whether the provider's `/models` endpoint
// returns a live list (see nativeListModels). Sources without live listing fall
// back to `suggestedModels` + free-text entry.
//
// HISTORICAL NOTE: the source ids and secret-key names originally mirrored
// SillyTavern's `chat_completion_source` values, and `listsModels` mirrored a switch
// in an ST source file. Both are now OUR contract — the ST server is gone and that
// file does not exist in this repo. The names are kept only because they are
// persisted in user settings and stored credentials, not because ST defines them.
//
// This module is shared by client and server — keep it dependency-free.

type ConnectionFieldKey =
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
  /** "url" brings up the phone keyboard with `/` and `.com`. */
  inputMode?: "url";
  required?: boolean;
  help?: string;
}

/**
 * Which client the inference seam builds for a provider (`buildModel` in
 * `inference/provider.ts` switches on this with an exhaustive `assertNever`, so a
 * new provider with an unhandled `sdk` is a COMPILE error, never a silent
 * mis-route):
 *   • `anthropic`     — `@ai-sdk/anthropic` createAnthropic (Claude).
 *   • `openrouter`    — `@openrouter/ai-sdk-provider` (uses the SDK, not baseUrl).
 *   • `openai-compat` — `@ai-sdk/openai` createOpenAI pointed at `baseUrl` (or a
 *     per-connection reverse-proxy / custom / Workers-AI URL). The default bucket.
 *   • `azure`         — Azure OpenAI's deployment-in-path + `?api-version=` +
 *     `api-key`-header shape, which createOpenAI-with-baseURL can't express. Not
 *     yet wired: the branch fails LOUD rather than silently hitting api.openai.com.
 */
type ProviderSdk = "anthropic" | "openrouter" | "openai-compat" | "azure";

export interface ProviderDef {
  /** The `chat_completion_source` value sent on the wire (ST-derived name, ours now). */
  id: string;
  /** Inference client to build for this provider — see {@link ProviderSdk}. */
  sdk: ProviderSdk;
  /**
   * Static OpenAI-compatible base URL for `openai-compat` sources with a fixed
   * endpoint (and the `/models` listing base for `openrouter`). Omitted when the
   * base is per-connection (`custom` → customUrl, `workers_ai` → account id) or
   * the sdk doesn't use one (`anthropic`, `azure`). A reverse-proxy override
   * always wins over this at call time. This is the ONLY provider base-URL list —
   * there is no separate map to keep in sync.
   */
  baseUrl?: string;
  label: string;
  /** Key this source's credential is stored under; empty when it needs no key. */
  secretKey: string;
  /** The provider's `/models` endpoint returns a live model list for this source. */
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
   * from the admin-defined Char catalog (lib/billing/char-catalog) rather than a
   * provider listing, so `listsModels` is false and `secretKey` is empty.
   */
  managed?: boolean;
  /**
   * The provider's OWN acceptable-use stance on adult sexual content — the
   * compliance seam for MANAGED catalog credentials (BYOK is the user's key and
   * their risk; this flag is not consulted there).
   *   • `adult_ok`  — verified tolerant (OpenRouter: moderation is per-model on
   *     the underlying host; `custom`: self-chosen endpoint).
   *   • `sfw_only`  — AUP prohibits explicit sexual content (OpenAI, Anthropic,
   *     Google, Azure). A managed backend on such a provider for an adult-content
   *     model is an account-ban risk, not a preference.
   *   • ABSENT      — unverified. Catalog validation (`check:catalog`) treats
   *     absent as NOT adult-safe (fail closed): verify a provider's AUP before
   *     flipping it to `adult_ok`, never default into it.
   */
  contentPolicy?: "adult_ok" | "sfw_only";
  /**
   * BYOK sources trusted to honor NATIVE strict structured output (JSON schema /
   * forced tool call) with a content policy no stricter than a normal chat turn —
   * so the memory extractor may force provider structured output instead of the
   * tolerant free-text parser (Item 11 — was the hardcoded `STRUCTURED_BYOK_SOURCES`
   * set in model-capabilities.ts; a new provider flips this flag instead of being
   * silently excluded by omission). Consulted ONLY on the BYOK path and only when
   * the connection has NO custom reverse-proxy/base-URL override (an arbitrary
   * proxy can't be assumed to honor strict json_schema). Managed catalog models
   * opt in per-model via the catalog `structuredOutput` flag instead. Extraction
   * always falls back to free-text on a hard error, so this is a preventive gate,
   * not a guarantee. See `structuredExtractionCapability`.
   */
  byokStructuredOutput?: boolean;
}

/**
 * Per-backend OpenRouter serving-host preferences (catalog `backends[].providerPrefs`)
 * — the declared half of that backend's routing (deriveRouting adds the policy). Lives here
 * (the dependency-free leaf both the catalog and the inference seam import) so the
 * config shape and the wire consumer share ONE declaration (fragility rule 11).
 * Prototype lesson (char_generator): provider prefs pinned globally break the
 * moment two backends run different models — they are backend-scoped data.
 */
export interface OpenRouterProviderPrefs {
  /** Serving hosts to prefer, in order (OpenRouter `provider.order`). Measured
   *  2026-09-06: `order` beats `sort`, and `max_price` filters BEFORE `order`
   *  (a pinned host over the ceiling is skipped, or 404s when
   *  `allowFallbacks:false`). A tag ("baseten/fp4") or a bare slug both route. */
  order?: string[];
  /** ALLOWLIST of serving hosts (OpenRouter `provider.only`). Prefer `order` +
   *  fallbacks, or `ignore`; an allowlist makes an outage of the named hosts a
   *  total outage of the model. */
  only?: string[];
  /** Host ranking when no `order` is pinned (OpenRouter `provider.sort`). The
   *  routing policy defaults chat to "latency"; the default OpenRouter ranking
   *  is price-weighted and blind to speed and quality. */
  sort?: OpenRouterSort;
  /** Route only to hosts that support EVERY parameter the request carries
   *  (OpenRouter `provider.require_parameters`). Measured 2026-09-06: a
   *  `frequency_penalty: 0` counts as specified, so the app omits zero-valued
   *  penalties. */
  requireParameters?: boolean;
  /** "deny" excludes hosts that may store or train on prompts (OpenRouter
   *  `provider.data_collection`). */
  dataCollection?: OpenRouterDataCollection;
  /** Restrict to zero-data-retention endpoints (OpenRouter `provider.zdr`). */
  zdr?: boolean;
  /** Acceptable quantizations (OpenRouter `provider.quantizations`) — pin what
   *  users can feel; an fp8 fallback of a model users chose by name is a silent
   *  quality change, not an infra detail. */
  quantizations?: string[];
  /** Serving hosts to EXCLUDE (OpenRouter `provider.ignore`). A denylist, so it
   *  composes with `allow_fallbacks: true`: it removes the one host that can't
   *  honour a guarantee (a short context window, a quantization we won't ship)
   *  while every other host stays available as failover. Prefer this over an
   *  `order` + `allowFallbacks: false` allowlist, which buys the same guarantee
   *  by making a two-host outage a total outage. */
  ignore?: string[];
  /** Default true — a pin without fallbacks is an availability risk. */
  allowFallbacks?: boolean;
}

/** OpenRouter `provider.sort` values. */
export const OPENROUTER_SORTS = ["price", "throughput", "latency"] as const;
export type OpenRouterSort = (typeof OPENROUTER_SORTS)[number];
/** OpenRouter `provider.data_collection` values. */
export const OPENROUTER_DATA_COLLECTION = ["allow", "deny"] as const;
export type OpenRouterDataCollection = (typeof OPENROUTER_DATA_COLLECTION)[number];

/**
 * The EFFECTIVE routing sent on a managed call — the operator's declared
 * `OpenRouterProviderPrefs` after `deriveRouting()` (src/lib/inference/
 * routing-policy.ts) has applied the policy defaults, merged quarantined hosts
 * into `ignore`, and derived the price ceiling. `maxPrice` is DERIVED ONLY: it
 * is computed from the model's estimate and `PRICE_CEILING_FACTOR`, never
 * authored in YAML (`asProviderPrefs` rejects it), so the ceiling the router
 * enforces and the ceiling the charge clamps at cannot disagree.
 */
export interface OpenRouterRouting extends OpenRouterProviderPrefs {
  /** OpenRouter `provider.max_price`, USD per MILLION tokens per leg
   *  (measured 2026-09-06: `{prompt: 1}` ⇒ hosts at ≤ $1/M). */
  maxPrice?: { prompt: number; completion: number };
}

const PROXY_FIELDS: ProviderField[] = [
  {
    key: "reverseProxy",
    label: "Reverse proxy URL (optional)",
    inputMode: "url",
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
    inputMode: "url",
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
    inputMode: "url",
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

// Single source of truth. `as const satisfies` keeps each `id` a string literal
// (so `Source` below is the exact union) while the check enforces the ProviderDef
// shape — including the now-required `sdk`, so a new entry can't forget it.
const PROVIDER_DEFS = [
  {
    id: "char",
    // Managed: never routed directly — a managed turn swaps `source` to the
    // backend credential's real provider (resolveBackendConnection) before
    // buildModel. `sdk` is present only to satisfy exhaustiveness.
    sdk: "openai-compat",
    label: "Char",
    secretKey: "",
    listsModels: false,
    managed: true,
    popular: true,
    blurb: "Managed inference on your prepaid balance — curated models, one bill.",
  },
  {
    id: "openrouter",
    sdk: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    label: "OpenRouter",
    secretKey: "api_key_openrouter",
    listsModels: true,
    contentPolicy: "adult_ok",
    oauth: "openrouter",
    keyUrl: "https://openrouter.ai/keys",
    blurb: "One key, 300+ models from every major lab.",
    popular: true,
  },
  {
    id: "openai",
    sdk: "openai-compat",
    baseUrl: "https://api.openai.com/v1",
    label: "OpenAI",
    secretKey: "api_key_openai",
    listsModels: true,
    contentPolicy: "sfw_only",
    proxyable: true,
    fields: PROXY_FIELDS,
    keyUrl: "https://platform.openai.com/api-keys",
    blurb: "GPT-4o, GPT-4.1, o-series.",
    popular: true,
    // Native strict `response_format: json_schema` — trusted for the memory
    // extractor's structured path (BYOK, no custom endpoint). See ProviderDef.
    byokStructuredOutput: true,
    suggestedModels: ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini", "o3", "o4-mini"],
  },
  {
    id: "claude",
    sdk: "anthropic",
    label: "Anthropic (Claude)",
    secretKey: "api_key_claude",
    listsModels: false,
    contentPolicy: "sfw_only",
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
    sdk: "openai-compat",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    label: "Google AI Studio (Gemini)",
    secretKey: "api_key_makersuite",
    listsModels: true,
    contentPolicy: "sfw_only",
    proxyable: true,
    fields: PROXY_FIELDS,
    keyUrl: "https://aistudio.google.com/app/apikey",
    blurb: "Gemini 2.x — huge context windows.",
    popular: true,
    suggestedModels: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
  },
  {
    id: "deepseek",
    sdk: "openai-compat",
    baseUrl: "https://api.deepseek.com/v1",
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
    sdk: "openai-compat",
    baseUrl: "https://api.x.ai/v1",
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
    sdk: "openai-compat",
    baseUrl: "https://api.mistral.ai/v1",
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
    sdk: "openai-compat",
    baseUrl: "https://api.groq.com/openai/v1",
    label: "Groq",
    secretKey: "api_key_groq",
    listsModels: true,
    keyUrl: "https://console.groq.com/keys",
    blurb: "Blazing-fast open models.",
  },
  {
    id: "cohere",
    sdk: "openai-compat",
    baseUrl: "https://api.cohere.ai/compatibility/v1",
    label: "Cohere",
    secretKey: "api_key_cohere",
    listsModels: true,
    keyUrl: "https://dashboard.cohere.com/api-keys",
    suggestedModels: ["command-r-plus", "command-r"],
  },
  {
    id: "perplexity",
    sdk: "openai-compat",
    baseUrl: "https://api.perplexity.ai",
    label: "Perplexity",
    secretKey: "api_key_perplexity",
    listsModels: false,
    keyUrl: "https://www.perplexity.ai/settings/api",
    suggestedModels: ["sonar", "sonar-pro", "sonar-reasoning"],
  },
  {
    id: "moonshot",
    sdk: "openai-compat",
    baseUrl: "https://api.moonshot.ai/v1",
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
    sdk: "openai-compat",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    label: "Fireworks AI",
    secretKey: "api_key_fireworks",
    listsModels: true,
    keyUrl: "https://fireworks.ai/account/api-keys",
  },
  {
    id: "nanogpt",
    sdk: "openai-compat",
    baseUrl: "https://nano-gpt.com/api/v1",
    label: "NanoGPT",
    secretKey: "api_key_nanogpt",
    listsModels: true,
    keyUrl: "https://nano-gpt.com/api",
  },
  {
    id: "chutes",
    sdk: "openai-compat",
    baseUrl: "https://llm.chutes.ai/v1",
    label: "Chutes",
    secretKey: "api_key_chutes",
    listsModels: true,
    keyUrl: "https://chutes.ai",
  },
  {
    id: "electronhub",
    sdk: "openai-compat",
    baseUrl: "https://api.electronhub.ai/v1",
    label: "ElectronHub",
    secretKey: "api_key_electronhub",
    listsModels: true,
    keyUrl: "https://electronhub.ai",
  },
  {
    id: "aimlapi",
    sdk: "openai-compat",
    baseUrl: "https://api.aimlapi.com/v1",
    label: "A/ML API",
    secretKey: "api_key_aimlapi",
    listsModels: true,
    keyUrl: "https://aimlapi.com/app/keys",
  },
  {
    id: "ai21",
    sdk: "openai-compat",
    baseUrl: "https://api.ai21.com/studio/v1",
    label: "AI21 (Jamba)",
    secretKey: "api_key_ai21",
    listsModels: false,
    keyUrl: "https://studio.ai21.com/account/api-key",
    suggestedModels: ["jamba-large", "jamba-mini"],
  },
  {
    id: "pollinations",
    sdk: "openai-compat",
    baseUrl: "https://text.pollinations.ai/openai",
    label: "Pollinations",
    secretKey: "api_key_pollinations",
    listsModels: true,
    blurb: "Free, no-key text models.",
  },
  {
    id: "custom",
    // baseUrl is per-connection (the user's customUrl) — resolved at call time.
    sdk: "openai-compat",
    label: "Custom (OpenAI-compatible)",
    secretKey: "api_key_custom",
    listsModels: true,
    contentPolicy: "adult_ok",
    fields: CUSTOM_FIELDS,
    blurb: "Point at any local or self-hosted endpoint.",
    popular: true,
  },
  {
    id: "azure_openai",
    // Distinct URL/header shape — not wired yet; buildModel fails LOUD (see sdk docs).
    sdk: "azure",
    label: "Azure OpenAI",
    secretKey: "api_key_azure_openai",
    listsModels: true,
    contentPolicy: "sfw_only",
    // Azure OpenAI serves the SAME native strict json_schema as OpenAI, so the
    // capability flag is truthful. Moot until azure inference is wired (buildModel
    // fails loud today, so extraction fails-then-falls-back regardless); it
    // auto-activates correctly once wired. Item 11 — audit called out this
    // by-omission exclusion.
    byokStructuredOutput: true,
    fields: AZURE_FIELDS,
  },
  {
    id: "workers_ai",
    // OpenAI-compatible, but the base is per-connection (built from the account id
    // in resolveBaseUrl) — same dynamic-baseUrl mechanism as `custom`.
    sdk: "openai-compat",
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
] as const satisfies readonly ProviderDef[];

/**
 * The provider id union, derived from PROVIDER_DEFS so the two can never drift.
 * This is the INTERNAL type: `ConnectionSettings.source` stays a raw `string`
 * (it's parsed from untrusted request bodies / the doc-store), and the boundary
 * where a string becomes a known provider is `getProvider()` — string in, typed
 * `ProviderDef` out. Unknown source → `undefined` → callers' graceful fallback.
 */
type Source = (typeof PROVIDER_DEFS)[number]["id"];

/**
 * The catalog as the wide `ProviderDef[]` every consumer iterates — optional
 * fields (`suggestedModels`, `fields`, `blurb`…) stay accessible (the const array
 * narrows each entry, which would break those reads). `Source` above is derived
 * from the un-widened const; this binding is for iteration/lookup.
 */
export const PROVIDERS: readonly ProviderDef[] = PROVIDER_DEFS;

/** The single managed provider id — used where the literal is written (not compared). */
export const MANAGED_SOURCE = "char";

export function getProvider(id: string): ProviderDef | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

/**
 * Managed (char's own credentials + prepaid wallet) vs BYOK — the ONE decider,
 * reading the `managed` flag off the catalog. This is the billing seam: if it's
 * wrong for a provider we'd meter BYOK (charge users for their own keys) or fail
 * to meter managed (free inference). Tolerant of an unknown/edge source (→ false).
 */
export function isManagedSource(source: string): boolean {
  return getProvider(source)?.managed === true;
}
