// Which managed models may serve a PRIVATE chat turn (private-chat.ts;
// docs/roadmap/engineering/private-encrypted-chats.md §5.3 "Model provider").
//
// A private turn is sent with `provider: { zdr: true }` (provider.ts
// `providerBlockFor`) and only on OpenRouter backends, so OpenRouter routes it
// to zero-data-retention endpoints or refuses it. Eligibility answers the
// question BEFORE the turn: does any OpenRouter backend of this model keep a
// strict-ZDR host inside its effective routing (routing-policy.ts
// `privateEligibleWith`)? The chat route refuses an ineligible model with 409
// `model_unavailable_private`; the model picker marks it.
//
// The facts come from OpenRouter's public `GET /api/v1/endpoints/zdr`
// (openrouter-endpoints.ts). Eligibility is a TRI-STATE (`PrivateEligibility`):
// a roster or catalog that cannot be loaded is `unknown` — never shown as
// "ineligible" (hygiene rule 13) — and a turn FAILS CLOSED on it with its own
// sentence: a private turn never runs on a guess.

import {
  getCredentialFrom,
  loadCharConfig,
  type CharBackend,
  type CharConfig,
  type CharModel,
} from "@/lib/billing/char-catalog";
import { isFakeInferenceEnabled } from "@/lib/billing/fake-inference";
import { getProvider } from "@/lib/connection/providers";
import { fetchZdrEndpoints, type ZdrIndex } from "@/lib/inference/openrouter-endpoints";
import {
  bareSlug,
  privateEligibleWith,
  REQUEST_PARAMS_BY_SHAPE,
  zdrHostsForBackend,
  type HostEndpoint,
} from "@/lib/inference/routing-policy";
import { reportError } from "@/lib/report-error";
import { PRIVATE_MODEL_UNAVAILABLE_CODE, type PrivateEligibility } from "@/lib/chat/private-chat";

/** A loaded roster is reused this long (shared by every user; the endpoint is
 *  public and ~1 MB, so it is fetched at most once per window per process). */
export const ZDR_TTL_MS = 15 * 60_000;
/** A FAILED load is retried no sooner than this — meanwhile private turns on
 *  managed models are refused (fail closed) instead of hammering OpenRouter. */
export const ZDR_RETRY_MS = 60_000;

// ponytail: a per-process memo, not `unstable_cache` — the raw payload is ~1 MB
// (near the Next data cache's 2 MB per-entry ceiling) and the parsed Map is not
// JSON-serializable. Ceiling: each replica fetches once per TTL; move to a
// shared cache if the replica count makes that matter.
let memo: { until: number; index: Promise<ZdrIndex | null> } | null = null;

/**
 * The strict-ZDR roster, or null when it could not be loaded. Never throws.
 * `fetchImpl` (tests) bypasses the memo.
 */
export async function loadZdrIndex(fetchImpl?: typeof fetch): Promise<ZdrIndex | null> {
  if (fetchImpl) {
    const res = await fetchZdrEndpoints({ fetchImpl });
    return res.ok ? res.byModel : null;
  }
  const now = Date.now();
  if (memo && memo.until > now) return memo.index;
  const entry: NonNullable<typeof memo> = { until: now + ZDR_TTL_MS, index: Promise.resolve(null) };
  // 10 s: the model picker waits on the first (cold) read.
  entry.index = fetchZdrEndpoints({ timeoutMs: 10_000 }).then((res) => {
    if (res.ok) return res.byModel;
    console.warn(`[private-inference] ZDR roster unavailable (${res.error}) — managed private turns refused until it loads`);
    entry.until = Date.now() + ZDR_RETRY_MS;
    return null;
  });
  memo = entry;
  return entry.index;
}

/** Test-only: drop the memo so a stubbed fetch is actually read. */
export function resetZdrMemoForTests(): void {
  memo = null;
}

/** Dev/test only: model ids forced INELIGIBLE under fake inference
 *  (`CHAR_FAKE_ZDR_INELIGIBLE=char-a,char-b`), so a booted suite can drive the
 *  409 without the network. */
function fakeIneligible(modelId: string): boolean {
  return envList("CHAR_FAKE_ZDR_INELIGIBLE").includes(modelId);
}

function envList(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The strict-ZDR host every backend has under fake inference unless
 *  `CHAR_FAKE_ZDR_HOSTS=<tag>,<tag>` names others. It passes every routing
 *  filter except `ignore`/`only`/a closed `order` — so a catalog backend that
 *  PINS hosts needs one of them listed there, exactly as the real path would
 *  need one of its pinned hosts to be strict-ZDR. */
export const FAKE_ZDR_DEFAULT_HOST = "fake-zdr";

const ALL_PARAMS = [...new Set([...Object.values(REQUEST_PARAMS_BY_SHAPE).flat(), "reasoning"])];

function fakeHost(tag: string): HostEndpoint {
  return {
    tag,
    slug: bareSlug(tag),
    providerName: tag,
    quantization: null,
    contextLength: null,
    maxCompletionTokens: null,
    supportedParameters: ALL_PARAMS,
    price: null,
    listWorst: null,
    discount: 0,
    timeVarying: false,
    uptime30m: null,
    uptime1d: null,
    latencyP50Ms: null,
    latencyP90Ms: null,
    throughputP50: null,
  };
}

/** Deterministic roster for fake inference: every backend of `models` gets the
 *  fixed strict hosts. No network. */
function fakeZdrIndex(models: readonly { backends: readonly { model: string }[] }[]): ZdrIndex {
  const tags = envList("CHAR_FAKE_ZDR_HOSTS");
  const hosts = (tags.length ? tags : [FAKE_ZDR_DEFAULT_HOST]).map(fakeHost);
  return new Map(models.flatMap((m) => m.backends.map((b) => [b.model, hosts] as const)));
}

/**
 * The strict-ZDR roster covering `models`: OpenRouter's (cached; null when it
 * cannot be loaded) or, under fake inference, the fixed synthetic one. The
 * eligibility gate and the turn's call-time narrowing both read THIS, so they
 * cannot disagree.
 */
export async function zdrIndexFor(models: readonly { backends: readonly { model: string }[] }[]): Promise<ZdrIndex | null> {
  return isFakeInferenceEnabled() ? fakeZdrIndex(models) : loadZdrIndex();
}

/** The strict-ZDR hosts a private chat turn on `backend` may be served by —
 *  inside its effective routing. Empty when the roster is unknown (fail closed). */
export function strictZdrHosts(
  zdr: ZdrIndex | null,
  backend: Pick<CharBackend, "model" | "routing">,
  model: Pick<CharModel, "reasoning" | "contextWindow">,
): HostEndpoint[] {
  return zdr ? zdrHostsForBackend(zdr, backend, model) : [];
}

/** OpenRouter-credentialed backends only: `zdr` is an OpenRouter routing field;
 *  a direct-provider backend cannot be held to it, so it never counts. */
function openRouterBackendOf(cfg: CharConfig) {
  return (backend: { credential: string }): boolean => {
    try {
      // The same test the turn applies when it skips a backend (chat-inference.ts).
      return getProvider(getCredentialFrom(cfg, backend.credential).provider)?.sdk === "openrouter";
    } catch {
      return false;
    }
  };
}

/** One eligibility read: the verdict per model, plus the roster it was judged
 *  on (null when it could not be loaded) — so a turn can reuse the gate's
 *  snapshot instead of re-reading a memo that may have expired in between. */
interface EligibilityRead {
  byModel: Map<string, PrivateEligibility>;
  zdr: ZdrIndex | null;
}

async function readEligibility(models?: readonly CharModel[]): Promise<EligibilityRead> {
  const byModel = new Map<string, PrivateEligibility>();
  const fake = isFakeInferenceEnabled();
  const cfg = fake && models ? null : await loadCharConfig().catch(() => null);
  const list = models ?? cfg?.catalog ?? [];
  if (fake) {
    // No credentials to inspect in fake mode: every backend counts as OpenRouter.
    const zdr = fakeZdrIndex(list);
    for (const m of list) {
      byModel.set(m.id, !fakeIneligible(m.id) && privateEligibleWith(m, zdr, () => true) ? "eligible" : "ineligible");
    }
    return { byModel, zdr };
  }
  const zdr = cfg ? await loadZdrIndex() : null;
  if (!cfg || !zdr) {
    // Couldn't LOOK — not "no". Turns refuse it with their own sentence.
    for (const m of list) byModel.set(m.id, "unknown");
    return { byModel, zdr: null };
  }
  const isOpenRouter = openRouterBackendOf(cfg);
  for (const m of list) byModel.set(m.id, privateEligibleWith(m, zdr, isOpenRouter) ? "eligible" : "ineligible");
  return { byModel, zdr };
}

/** Can this managed model serve a private chat turn? Plus the roster snapshot
 *  the answer came from (pass it to `resolveUpstream` as `zdrRoster`). */
export async function privateEligibility(model: CharModel): Promise<{ eligibility: PrivateEligibility; zdr: ZdrIndex | null }> {
  const read = await readEligibility([model]);
  return { eligibility: read.byModel.get(model.id) ?? "unknown", zdr: read.zdr };
}

/**
 * Eligibility for each of `models` (default: the whole catalog), by model id.
 * One roster read for the lot — the picker asks about every model at once.
 */
export async function privateEligibilityMap(models?: readonly CharModel[]): Promise<Map<string, PrivateEligibility>> {
  return (await readEligibility(models)).byModel;
}

/** Refusal copy for a private managed turn, by why it was refused. Never the
 *  price-ceiling copy: the cause is retention, and the fix is another model. */
export const PRIVATE_MODEL_UNAVAILABLE_MESSAGE =
  "This model can't be used in a private chat because none of its providers guarantee zero data retention — pick another model.";
export const PRIVATE_MODEL_UNKNOWN_MESSAGE =
  "Couldn't confirm a zero-retention provider for this model right now — try again in a moment, or pick another model.";

/** The 409 body for a private turn refused for `eligibility` (never "eligible"). */
export function privateRefusal(eligibility: Exclude<PrivateEligibility, "eligible">): {
  error: string;
  code: typeof PRIVATE_MODEL_UNAVAILABLE_CODE;
} {
  return {
    error: eligibility === "unknown" ? PRIVATE_MODEL_UNKNOWN_MESSAGE : PRIVATE_MODEL_UNAVAILABLE_MESSAGE,
    code: PRIVATE_MODEL_UNAVAILABLE_CODE,
  };
}

// --- the measured check: who actually served ---------------------------------

/** OpenRouter reports the serving host by NAME ("Sail Research", "BaseTen"),
 *  the roster by slug ("sail-research") and name — compare both, folded. */
function fold(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function servedByStrictHost(servedHost: string, strict: readonly Pick<HostEndpoint, "slug" | "providerName">[]): boolean {
  const n = fold(servedHost);
  return strict.some((h) => fold(h.slug) === n || fold(h.providerName) === n);
}

/**
 * After a private managed turn settles: `servedHost` is the only truth about
 * who served. If it is known and NOT one of the strict-ZDR hosts the request
 * was narrowed to, report it loudly — ids and names only, never text.
 * Returns whether it alerted (for the test).
 */
export function checkPrivateServedHost(args: {
  servedHost: string | null;
  strictHosts: readonly Pick<HostEndpoint, "slug" | "providerName">[] | null;
  model: string;
  backendModel: string | null;
  chatId: string;
}): boolean {
  if (!args.servedHost || !args.strictHosts) return false;
  if (servedByStrictHost(args.servedHost, args.strictHosts)) return false;
  const detail = {
    host: args.servedHost,
    model: args.model,
    backendModel: args.backendModel,
    chatId: args.chatId,
    allowed: args.strictHosts.map((h) => h.slug),
  };
  console.error("[private-chat] turn served OUTSIDE the strict zero-retention set", JSON.stringify(detail));
  reportError("private-chat/non-zdr-host", new Error("private turn served by a host outside the strict ZDR set"), detail);
  return true;
}
