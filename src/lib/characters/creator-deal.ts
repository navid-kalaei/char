// Character Creator v2 slice 2 — "deal one hand" of suggestions.
//
// Design: docs/design_handoff_character_creator/, wireframe §01–02 + hi-fi §01–02.
// Three contracts, and every structural choice here exists to make one of them
// true rather than merely intended:
//
//  1. NO PROMISED COUNT. `cap` is a ceiling. Cards land one at a time as each
//     generation returns, and near-twins are dropped BEFORE display. Nothing in
//     this file ever tells the client how many are coming.
//     The cap is the row's, not a pass's: a re-leased deal finishes the hand it
//     started (`dealt` is stamped per card), so a lost runner can never charge a
//     second full hand.
//  2. CHARGED PER CARD DEALT, and dropped/failed cards are free. This is why the
//     generation is PLATFORM-paid (the image_screen / studio_opener shape) and
//     the user pays a COST-PLUS charge (managedChargeMicro) per card that
//     survives dedupe: a dup releases its reserve and is never debited, so
//     "charged == dealt" needs no refund path to get right. Per-token metering
//     through runTask would settle unconditionally and charge for drops.
//  3. IDEAS DEAL IN PARALLEL and dealing outlives the tab. The `creator_deal`
//     row IS the queue (the studio_turn pattern) — leased FOR UPDATE SKIP
//     LOCKED, so a fleet needs no advisory lock and a restart mid-deal resumes
//     instead of stranding the batch. Isolation between ideas is the partial
//     unique index, not a lock.
//
// Isolation (fragility rule 6): every wallet call, every read and every write
// here is scoped by the userId carried on the deal row, never by an id handed in
// from a request.

import { randomUUID } from "crypto";
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { db } from "@/db/index";
import { creatorDeal, creatorSuggestion } from "@/db/schema/creator";
import {
  cogsFromQuote,
  getBalance,
  recordSettleInputs,
  releaseReserve,
  reserveForTurn,
  settleTurn,
} from "@/lib/billing/wallet";
import { quoteBaseCostMicro, MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { traceGeneration } from "@/lib/prompts/platform";
import {
  loadCharConfig,
  getCredentialFrom,
  reasoningOutputCap,
  type CharModel,
} from "@/lib/billing/char-catalog";
import { recordInternalTaskUsage } from "@/lib/billing/usage-log";
import { isFakeInferenceEnabled, resolveFakeConfig } from "@/lib/billing/fake-inference";
import { buildModel, structuredGenerateWithModel } from "@/lib/inference/provider";
import { TASK_DEFS } from "@/lib/prompts/tasks";
import { tagKey } from "@/lib/community/types";
import { checkRateLimit } from "@/lib/rate-limit";
import { numEnv } from "@/lib/env-flags";
import { readSettings } from "@/lib/settings/settings";
import { reportError } from "@/lib/report-error";
import { nowMs } from "@/lib/now";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import {
  CREATOR_BUILD_HOLD_MICRO,
  creatorSuggestionConceptSchema,
  type CreatorSuggestionConcept,
} from "@/lib/characters/creator-schema";
import { dealCardQuote, type DealCardQuote } from "@/lib/characters/creator-deal-price";
import { managedChargeMicro } from "@/lib/billing/cost-plus";
import { enqueueBuilds, runDueCreatorBuilds } from "@/lib/characters/creator-build";
import { estimateTokens } from "@/lib/prompts/tokens";
import { CHARGE_BASIS_KEY } from "@/lib/billing/margin-sql";
import { resolveTaskExecution } from "@/lib/prompts/task-binding";
import { rejectsReasoningKnob } from "@/lib/prompts/task-call";
import {
  getIdea,
  ideaDedupeContext,
  libraryDedupeContext,
  recordSuggestion,
  type DedupeSubject,
} from "@/lib/characters/creator-store";

/** The reserve's `model` string and the ledger-meta `kind` for a dealt card.
 *  Declared once so the writer here and any later money query can't drift
 *  (fragility rule 3 — the IMAGE_RESERVE_MODEL_PREFIX precedent). */
export const CREATOR_RESERVE_MODEL = "creator:suggestion";
export const CREATOR_LEDGER_META_KIND = "creator_suggestion";

/** One lease covers a whole batch's wall clock with room to spare. */
const LEASE_MS = 5 * 60_000;
/** A deal still queued this long after it was created never finished — the
 *  runner died between lease and terminal write. Reaped, so the per-idea live
 *  unique index can never stay wedged. */
const STALE_MS = 30 * 60_000;
const GENERATE_TIMEOUT_MS = 45_000;
/** How many already-taken characters ride into the prompt's `avoid` list. The
 *  full library still gates the post-hoc check — this is only what fits in a
 *  prompt usefully (the renderer clamps it again by token budget anyway). */
const AVOID_PROMPT_LIMIT = 40;
/** The per-user brake on dealing. Generous — a human exploring an idea deals a
 *  handful of hands a minute at most — but finite, because one tap is up to
 *  `cap` provider calls and the dropped ones are platform-paid. `numEnv`, not
 *  `Number(...)`: a typo'd value must fall back, not read as 0 (= disabled). */
const RATE_PER_MIN = numEnv(process.env.CHAR_CREATOR_DEAL_RATE_PER_MIN, 6);
const RATE_PER_DAY = numEnv(process.env.CHAR_CREATOR_DEAL_RATE_PER_DAY, 150);

/**
 * One creative lens per card in a batch.
 *
 * Load-bearing, not decoration: the cards in a deal run in PARALLEL and cannot
 * see each other's output, so with an identical prompt they converge and dedupe
 * throws most of the batch away — at platform cost, since drops aren't billed.
 * Indexed by card position, so a cap-8 deal needs at least 8 of them.
 *
 * Every lens is INTERIOR: it varies how the character feels from inside — what
 * they want, what it costs them, how they push, the register, where you meet
 * them — and never WHO they are. The previous set diversified by reassigning
 * identity ("an inversion… the power, age, or motive flipped", "a supporting
 * figure from the edge of that world", "the antagonist of the obvious reading"),
 * which is what dealt a stepDAD and the stepmother's SISTER for the idea "step
 * mom", and made the user the robot for "a female broken robot" (flaws audit
 * 2026-09-04 §1). A batch stays diverse through the interior spread plus the
 * prompt's `avoid` list — never by changing the seed's character.
 *
 * Exported for the drift guard in creator-deal.test.ts, which fails if an
 * identity-changing lens comes back.
 */
export const ANGLES: readonly string[] = [
  "the most obvious, straight reading of the idea — the character the user probably pictured",
  "what they privately want from the reader and would never say out loud",
  "what this role costs them — what they resent, hide, or gave up to hold it",
  "their power stance toward the reader: commanding, used to being obeyed, no apology in it",
  "their power stance toward the reader: sideways — need, guilt, favours and leverage rather than force",
  "a warmer, softer emotional register: the same want carried as affection and care",
  "a sharper, hungrier emotional register: appetite stated plainly, little pretence",
  "the entry moment — an unusual time, place or interruption to first meet them in",
];

// ── Dedupe ───────────────────────────────────────────────────────────────────

/**
 * The running "already taken" set for one deal. Names AND tag combinations,
 * both normalized through `tagKey` — the app's one and only tag normalizer, so
 * dedupe and every tag surface agree about what a tag IS.
 *
 * Mutated as each card lands, which is what makes siblings in the same parallel
 * batch dedupe against EACH OTHER and not just against history. Safe without a
 * lock: `claim()` never awaits between its check and its write, and Node runs
 * one of them at a time.
 */
/**
 * TEMPORARILY DISABLED (owner decision, 2026-08-18): the near-twin drop was
 * causing more harm than benefit — its lexical rules (same FIRST name, or 2
 * shared tags with any one taken card) drop genuinely distinct concepts,
 * because every concept for a specific idea converges on the same obvious
 * genre/tone tags and common first names repeat. A whole top-up hand twinned
 * out to zero cards in live use. Every generated card now DEALS (and is
 * charged — CHARGED == DEALT still holds); only the drop is off, the ledger
 * and its tests are kept and re-arm by flipping this flag.
 *
 * Revisit: docs/operations/creator-near-twin-dedupe-2026-08-18.md (backlog —
 * replace the lexical check with something semantic, or retire it).
 */
export const NEAR_TWIN_DROP_ENABLED = false;

class TakenSet {
  private readonly fullNames = new Set<string>();
  private readonly firstNames = new Set<string>();
  private readonly tagSets: Set<string>[] = [];

  constructor(subjects: readonly DedupeSubject[]) {
    for (const s of subjects) this.add(s.name, s.tags);
  }

  private add(name: string, tags: readonly string[]): void {
    const tokens = name.trim().split(/\s+/).map(tagKey).filter(Boolean);
    const full = tokens.join("");
    // An empty/unnamed subject must never be added: "" would then match every
    // later concept and the whole batch would drop.
    if (full) this.fullNames.add(full);
    const first = tokens[0];
    if (first) this.firstNames.add(first);
    const keys = new Set(tags.map(tagKey).filter(Boolean));
    if (keys.size > 0) this.tagSets.push(keys);
  }

  /**
   * Claim this concept, or report it a near-twin (wireframe §02's "name /
   * tag-overlap check"). A twin is: the same normalized full name, the same
   * given name, or 2+ shared tags with something already taken — two of three
   * flavour chips matching is the same pitch wearing a different name.
   */
  claim(concept: CreatorSuggestionConcept): boolean {
    const tokens = concept.name.trim().split(/\s+/).map(tagKey).filter(Boolean);
    const full = tokens.join("");
    if (!full) return false; // nameless concept — nothing worth dealing
    if (this.fullNames.has(full)) return false;
    const first = tokens[0];
    if (first && this.firstNames.has(first)) return false;
    const keys = new Set(concept.tags.map(tagKey).filter(Boolean));
    if (keys.size >= 2) {
      for (const taken of this.tagSets) {
        let shared = 0;
        for (const k of keys) if (taken.has(k)) shared += 1;
        if (shared >= 2) return false;
      }
    }
    this.add(concept.name, concept.tags);
    return true;
  }
}

/** The prompt's `avoid` block — "Name — tag, tag" lines, newest first. */
function avoidBlock(subjects: readonly DedupeSubject[]): string {
  return subjects
    .filter((s) => s.name.trim().length > 0)
    .slice(0, AVOID_PROMPT_LIMIT)
    .map((s) => (s.tags.length > 0 ? `${s.name} — ${s.tags.join(", ")}` : s.name))
    .join("\n");
}

// ── Generation (platform-paid) ───────────────────────────────────────────────

/** Dev/test-only forced-failure and forced-collision markers, mirroring
 *  screen.ts's FAKE_SCREEN_ERROR. Inert in production (gated on
 *  isFakeInferenceEnabled()); they let a suite reach the drop paths without a
 *  provider, which is the only way to assert "a dropped card is never billed". */
export const FAKE_SUGGEST_ERROR = "FAKE_SUGGEST_ERROR";
export const FAKE_SUGGEST_DUP = "FAKE_SUGGEST_DUP";
export const FAKE_SUGGEST_TAGDUP = "FAKE_SUGGEST_TAGDUP";

/** Deterministic fake concepts, one per angle index. */
const FAKE_NAMES = [
  "Maren Voss",
  "Ilya Petrov",
  "Edda Skarsvag",
  "Tobias Renn",
  "Sunniva Aalto",
  "Casimir Bly",
  "Odile Ferrant",
  "Grigor Haas",
] as const;

function fakeConcept(index: number, idea: string): CreatorSuggestionConcept | null {
  if (idea.includes(FAKE_SUGGEST_ERROR)) return null;
  // Same name for every card ⇒ card 1 deals, the rest drop as name twins.
  const name = idea.includes(FAKE_SUGGEST_DUP)
    ? FAKE_NAMES[0]
    : (FAKE_NAMES[index % FAKE_NAMES.length] ?? `Fake ${index}`);
  // Distinct names but one tag set ⇒ the tag-overlap branch instead.
  const tags = idea.includes(FAKE_SUGGEST_TAGDUP)
    ? ["melancholy", "coastal-gothic"]
    : [`angle-${index}`, `flavour-${index}`];
  return {
    name: name ?? `Fake ${index}`,
    hook: `fake hook ${index}`,
    blurb: `fake blurb ${index}`,
    // Alternating so a fake hand exercises both subject anchors, and a fixed
    // adult age so the 18+ floor is never the thing a fake test trips on.
    gender: index % 2 === 0 ? "female" : "male",
    age: 30 + (index % 5),
    tags,
  };
}

/**
 * One generated card: the concept, plus what it actually COST the platform.
 *
 * The cost rides back with the concept on purpose: the debit seam REQUIRES a
 * `DebitCogs` (billing/wallet.ts), and the honest figure is only in hand in the
 * call that spent the money — where the provider's reported cost is — not in a
 * second, separately-failable catalog lookup.
 */
interface GeneratedCard {
  concept: CreatorSuggestionConcept;
  /** What the charge is computed from (cost-plus, `managedChargeMicro`). */
  model: CharModel;
  promptTokens: number;
  completionTokens: number;
  costUsd: number | null;
  baseCostMicro: number;
  /** False when the base is a table estimate rather than a reported/declared
   *  cost — stamped on the ledger so margin can tell a quote from a guess. */
  baseCostKnown: boolean;
}

/**
 * One concept from the task's active prompt, on the card's priced `quote`
 * (dealCardQuote — the same render the hold was sized from). Never throws.
 */
/**
 * The tokens a card is CHARGED on. A provider that reports no usage leaves
 * 0/0, and cost-plus over 0/0 is a free card (the flat price this replaced
 * charged regardless — B13 regression). Same fallback `runTask` has: our own
 * tokenizer estimate — the quote's prompt count and the text that came back.
 */
function billableTokens(
  quote: DealCardQuote,
  usage: { promptTokens: number; completionTokens: number; hasProviderUsage: boolean },
  text: string,
): { promptTokens: number; completionTokens: number } {
  if (usage.hasProviderUsage) return usage;
  const tokModel = quote.model.backends[0]?.model ?? quote.model.id;
  return {
    promptTokens: quote.promptTokens,
    // The tokenizer was preloaded by `dealCardQuote`; never below one token.
    completionTokens: Math.max(1, estimateTokens(text, tokModel, quote.model.tokenizer ?? null)),
  };
}

async function generateConcept(
  userId: string,
  quote: DealCardQuote,
  index: number,
  idea: string,
  sessionId?: string,
  flowId?: string,
  /** The idea this hand is dealt for — trace metadata, filterable in Langfuse. */
  ideaId?: string,
): Promise<GeneratedCard | null> {
  try {
    const { active, model, messages } = quote;
    const def = TASK_DEFS.creator_suggestion;

    if (isFakeInferenceEnabled()) {
      console.warn("⚠ FAKE CREATOR SUGGESTION ACTIVE — no model call.");
      const cfg = resolveFakeConfig();
      const concept = fakeConcept(index, idea);
      if (!concept) return null;
      const usage = {
        ...billableTokens(
          quote,
          { promptTokens: cfg.promptTokens, completionTokens: cfg.completionTokens, hasProviderUsage: !cfg.noUsage },
          JSON.stringify(concept),
        ),
        costUsd: cfg.noUsage ? null : cfg.costUsd,
      };
      recordInternalTaskUsage({
        kind: "task",
        userId,
        model: model.id,
        realModel: model.id,
        task: "creator_suggestion",
        hasProviderUsage: !cfg.noUsage,
        ...usage,
      });
      // Fake branch traces too (no rendered prompt) — FakePlatform wiring assertions.
      traceGeneration({
        private: false,
        userId,
        task: "creator_suggestion",
        model: model.id,
        input: "",
        output: JSON.stringify(concept),
        sessionId,
        flowId,
        flowName: "creator_deal",
        metadata: { ideaId },
        promptId: active.id,
        promptVersion: active.version,
        variant: active.variant,
      });
      const fakeBase = quoteBaseCostMicro({
        providerCostUsd: usage.costUsd,
        realModel: active.model,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      });
      return {
        concept,
        model,
        ...usage,
        baseCostMicro: fakeBase.costMicro,
        baseCostKnown: fakeBase.priceKnown,
      };
    }

    const cfg = await loadCharConfig();
    if (!cfg) return null;
    const primary = model.backends[0];
    if (!primary) return null;
    const cred = getCredentialFrom(cfg, primary.credential);

    // A character pitch is four short fields — there is nothing here worth
    // thinking about, and a thinking model bills its chain of thought as
    // completion and truncates the JSON before it closes (measured on glm-5.2:
    // 2 of 3 cards lost with reasoning on, 3 of 3 without). So the FIRST
    // attempt always asks the provider to skip reasoning. But some endpoints
    // HARD-REJECT that knob ("Reasoning is mandatory for this endpoint" —
    // aion-2.0, measured live 2026-08-12; see creator-build.ts, which never
    // sends it for exactly this reason), and since the nominee model is now
    // USER-CHOSEN (task→model binding), the dealer can meet such a model any
    // day. Rather than a new per-model catalog flag, retry ONCE without the
    // knob, with the catalog's reasoning headroom on the output cap — the
    // reject is an immediate 4xx, so the failed first attempt costs nothing.
    const attempt = async (disableReasoning: boolean) => {
      const languageModel = buildModel(
        cred.provider,
        primary.model,
        cred.apiKey,
        {
          reverse_proxy: cred.reverseProxy,
          proxy_password: cred.proxyPassword,
        },
        // `managed`: the catalog credential, so it takes the P5 routing pin.
        // `managed` + the backend's own prefs (the GLM host lock rides the latter).
        { ...(disableReasoning ? { disableReasoning: true } : {}), managed: true, routing: primary.routing },
      );
      return structuredGenerateWithModel(languageModel, {
        messages,
        schema: creatorSuggestionConceptSchema,
        schemaName: "creator_suggestion",
        schemaDescription: "One proposed character concept: name, hook, blurb, flavour tags.",
        maxOutputTokens: disableReasoning ? def.outputTokenCap : reasoningOutputCap(model, def.outputTokenCap),
        // Warm (0.9): a batch of eight concepts from one sentence needs spread, and
        // near-twins are dropped anyway. The value lives in the registry (audit F2), so
        // the reroll path through runTask samples this task identically.
        temperature: def.temperature,
        signal: AbortSignal.timeout(GENERATE_TIMEOUT_MS),
      });
    };
    let result;
    try {
      result = await attempt(def.disableReasoning === true);
    } catch (err) {
      // NARROW on purpose: only an endpoint refusing the "don't think" knob is
      // worth a second paid call. A blanket catch doubled the spend of every
      // timeout, 429 and upstream 5xx, and doubled the real per-stage wall clock
      // against the lease budget. `rejectsReasoningKnob`'s own docstring names
      // this site as the wrong one.
      if (!rejectsReasoningKnob(err)) throw err;
      result = await attempt(false);
    }
    const billed = billableTokens(quote, result, result.text);
    // Platform-paid: this usage never touches the user's wallet. Their charge is
    // cost-plus over the same tokens, settled by the caller only if the card survives.
    recordInternalTaskUsage({
      kind: "task",
      userId,
      model: model.id,
      realModel: primary.model,
      task: "creator_suggestion",
      credential: primary.credential,
      backendCost: primary.cost ?? null,
      ...billed,
      hasProviderUsage: result.hasProviderUsage,
      costUsd: result.costUsd,
      durationMs: result.durationMs,
      servedHost: result.servedHost,
      finishReason: result.finishReason,
    });
    traceGeneration({
      private: false,
      userId,
      task: "creator_suggestion",
      model: model.id,
      input: messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n\n"),
      // The rejected text, not null — see the same seam in creator-build.ts: a
      // "no_object" is usually OUR schema refusing a body the model wrote fine.
      output: result.object ? JSON.stringify(result.object) : result.text || null,
      sessionId,
      flowId,
      flowName: "creator_deal",
      promptId: active.id,
      promptVersion: active.version,
      variant: active.variant,
      costMicro: result.costUsd != null ? Math.round(result.costUsd * MICRO_PER_USD) : null,
      durationMs: result.durationMs,
      metadata: { servedModel: primary.model, ideaId },
      ...(result.object
        ? {}
        : {
            level: "ERROR" as const,
            statusMessage: `no_object: ${result.finishReason ?? "unknown"} (textLen=${result.text.length})`,
          }),
    });
    if (!result.object) {
      // A card that billed the platform for a call and produced no usable object
      // is otherwise INVISIBLE: it throws nothing, writes no suggestion row (not
      // even `dropped_dup`), and just makes the hand smaller. Measured live at
      // 2 of 6 on char-concept, so it is a real rate, not a freak event — this
      // line is what makes it countable against the usage_event rows.
      console.warn(
        `[creator] suggestion card produced no object (model=${model.id}, completion=${result.completionTokens})`,
      );
      return null;
    }
    const base = quoteBaseCostMicro({
      providerCostUsd: result.costUsd,
      backendCost: primary.cost ?? null,
      realModel: primary.model,
      ...billed,
    });
    return {
      concept: result.object,
      model,
      ...billed,
      costUsd: result.costUsd,
      baseCostMicro: base.costMicro,
      baseCostKnown: base.priceKnown,
    };
  } catch (err) {
    reportError("creator.deal/generate", err, { userId });
    return null;
  }
}

// ── Enqueue ──────────────────────────────────────────────────────────────────

/** What a "Create directly" press must find AVAILABLE before anything starts:
 *  every card's suggestion hold plus every card's build hold. The most the
 *  press can cost, so the wallet can never run dry between the hand landing
 *  and its builds starting on account of this press. Pure, for the suite. */
export function autoBuildRequiredMicro(cap: number, cardHoldMicro: number): number {
  return cap * (cardHoldMicro + CREATOR_BUILD_HOLD_MICRO);
}

export type EnqueueDealResult =
  | { ok: true; dealId: string; cap: number }
  | {
      ok: false;
      code: "not_found" | "already_dealing" | "insufficient_balance" | "rate_limited" | "unavailable";
      message: string;
      requiredMicro?: number;
      availableMicro?: number;
      retryAfterSec?: number;
    };

/**
 * Start a batch for `ideaId`, or say why not.
 *
 * The cap is read from SETTINGS here, server-side, and frozen onto the row —
 * that is what makes it a spend ceiling rather than a client hint, and it means
 * changing the setting mid-deal can't retroactively widen a batch. A per-press
 * `requestedCount` ("just 2 more" on the Suggestions screen) may only NARROW
 * that ceiling, never widen it, and never touches the sticky setting.
 *
 * Unlike the studio there is no zero-balance queue: nothing has been typed and
 * lost, so an empty wallet is an honest 402 with a top-up, not a deferred job.
 */
export async function enqueueDeal(
  userId: string,
  ideaId: string,
  requestedCount?: number,
  opts: { autoBuild?: boolean } = {},
): Promise<EnqueueDealResult> {
  const autoBuild = opts.autoBuild === true;
  if (!(await getIdea(userId, ideaId))) {
    return { ok: false, code: "not_found", message: "Idea not found." };
  }

  // The abuse/infra brake, and it lives HERE rather than in the route for the
  // same reason the cap and the balance gate do — a direct API call must be
  // bounded identically to a tap. It is not redundant with the wallet: a card
  // that dedupe drops is platform-paid and never debited, so an idea farm can
  // burn provider spend at zero user cost. Fails open (rate-limit.ts).
  const rate = await checkRateLimit({
    bucket: "creator_deal",
    subject: userId,
    perMin: RATE_PER_MIN,
    perDay: RATE_PER_DAY,
  });
  if (!rate.ok) {
    return {
      ok: false,
      code: "rate_limited",
      message: `Too many hands dealt — try again in ${rate.retryAfterSec}s (${rate.scope} limit).`,
      retryAfterSec: rate.retryAfterSec,
    };
  }

  const settings = await readSettings(userId);
  const ceiling = settings.creatorMaxSuggestions;
  const cap = requestedCount == null ? ceiling : Math.max(1, Math.min(requestedCount, ceiling));

  // Task→model binding (task→model→route): the user's nominee model choice,
  // resolved through the SAME resolver runTask uses (this flow bypasses runTask,
  // so this call IS its binding enforcement layer — a BYOK or ineligible ref
  // resolves to null and the hand runs the admin pin). Both the model AND its
  // per-card estimate are FROZEN on the row. The estimate is a record of the
  // quote, not a price — every card is charged cost-plus at settle (runCard).
  const exec = await resolveTaskExecution({
    task: "creator_suggestion",
    def: TASK_DEFS.creator_suggestion,
    settings,
    userId,
  });
  const boundId = exec.kind === "managed" ? (exec.bound?.id ?? null) : null;
  // The empty-vars render understates a big `avoid` list; the run-time hold is
  // re-sized from the real prompt, so this only gates the obviously-empty wallet.
  const quote = await dealCardQuote(boundId, { idea: "", angle: ANGLES[0] ?? "-", avoid: "" });
  if (!quote) {
    return { ok: false, code: "unavailable", message: "Suggestions are unavailable right now." };
  }

  const { availableMicro } = await getBalance(userId);
  // A plain hand gates on ONE card (the reserve loop then deals what the wallet
  // covers). "Create directly" is all-or-nothing over the WHOLE press, like the
  // Build bar it replaces: every card's hold plus every card's build hold, so a
  // wallet that can't finish the job never starts it — no half-dealt hand of
  // characters that then can't be built.
  const requiredMicro = autoBuild ? autoBuildRequiredMicro(cap, quote.holdMicro) : quote.holdMicro;
  if (availableMicro < requiredMicro) {
    return {
      ok: false,
      code: "insufficient_balance",
      message: autoBuild ? "Add credit to create characters." : "Add credit to deal suggestions.",
      requiredMicro,
      availableMicro,
    };
  }

  const now = nowMs();
  const rows = await db
    .insert(creatorDeal)
    .values({
      id: randomUUID(),
      userId,
      ideaId,
      status: "queued",
      cap,
      modelId: boundId,
      priceMicro: quote.estimateMicro,
      dealt: 0,
      attempts: 0,
      autoBuild,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    })
    // The partial unique index (one queued deal per idea) IS the double-tap
    // guard: a second tap while the first hand is still dealing inserts nothing.
    .onConflictDoNothing()
    .returning({ id: creatorDeal.id });
  const row = rows[0];
  if (!row) {
    return { ok: false, code: "already_dealing", message: "This idea is already dealing." };
  }
  emitJobEvent(userId, "job_enqueued", { kind: "creator_deal", job_id: row.id });
  return { ok: true, dealId: row.id, cap };
}

// ── Queue: lease, run, reap ──────────────────────────────────────────────────

interface DealRow {
  id: string;
  userId: string;
  ideaId: string;
  cap: number;
  /** FROZEN at enqueue: the user's bound model (null = admin pin). */
  modelId: string | null;
  /** Cards already dealt by an EARLIER pass over this row (see `bumpDealt`).
   *  The cap applies to the row, not to a pass, so this is what a resume
   *  subtracts — without it a re-lease deals a second full hand. */
  dealt: number;
  attempts: number;
  /** FROZEN at enqueue: build every dealt card the moment the hand lands. */
  autoBuild: boolean;
  /** The hand's own cards are the idea's `dealt` cards created since this —
   *  one live deal per idea (creator_deal_live_uq) makes that exact. */
  createdAt: number;
}

/** Lease ONE due deal (fleet-safe): pushes its wake time out by the lease window
 *  so no sibling instance — or the route's own kick — picks it up mid-run. */
export async function leaseDueDeal(): Promise<DealRow | null> {
  const now = nowMs();
  const res = await db.execute<Record<string, unknown>>(sql`
    UPDATE ${creatorDeal} SET next_attempt_at = ${now + LEASE_MS}, attempts = attempts + 1
    WHERE id = (
      SELECT id FROM ${creatorDeal}
      WHERE status = 'queued' AND next_attempt_at <= ${now}
      ORDER BY next_attempt_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `);
  const raw = res.rows[0];
  if (!raw) return null;
  // Raw SQL returns snake_case; re-read through drizzle for the typed row.
  const rows = await db
    .select()
    .from(creatorDeal)
    .where(eq(creatorDeal.id, String(raw.id)))
    .limit(1);
  const row = rows[0];
  return row
    ? {
        id: row.id,
        userId: row.userId,
        ideaId: row.ideaId,
        cap: row.cap,
        modelId: row.modelId,
        dealt: row.dealt,
        attempts: row.attempts,
        autoBuild: row.autoBuild,
        createdAt: row.createdAt,
      }
    : null;
}

/** Count a card the moment it is charged, not at the end of the pass.
 *
 * This is what makes the cap survive a lost runner. A deal that dies between
 * lease and terminal write is re-leased once its lease lapses; if `dealt` were
 * only written by `finishDeal`, that second pass would read 0 and deal (and
 * charge) another FULL cap — "charged per suggestion dealt, never above the
 * cap" broken by a restart. `dealt = dealt + 1` in SQL, so the parallel cards
 * of one pass can't lose an increment to each other.
 */
async function bumpDealt(deal: DealRow): Promise<void> {
  await db
    .update(creatorDeal)
    .set({ dealt: sql`${creatorDeal.dealt} + 1`, updatedAt: nowMs() })
    .where(and(eq(creatorDeal.userId, deal.userId), eq(creatorDeal.id, deal.id)));
}

async function finishDeal(
  deal: DealRow,
  set: { status: "done" | "failed"; dealt: number; failure?: string | null },
): Promise<void> {
  await db
    .update(creatorDeal)
    .set({
      status: set.status,
      dealt: set.dealt,
      failure: set.failure ?? null,
      nextAttemptAt: null,
      updatedAt: nowMs(),
    })
    .where(and(eq(creatorDeal.userId, deal.userId), eq(creatorDeal.id, deal.id)));
  emitJobEvent(deal.userId, set.status === "done" ? "job_succeeded" : "job_failed", {
    kind: "creator_deal",
    job_id: deal.id,
    ...(set.status === "failed"
      ? {
          reason:
            set.failure === "insufficient_balance"
              ? ("zero_balance" as const)
              : ("provider_error" as const),
          code: set.failure ?? undefined,
        }
      : {}),
  });
}

type CardOutcome = "dealt" | "dropped" | "failed";

/**
 * One card, end to end: hold the money, write the concept, then either keep the
 * hold (dealt) or give it back (dropped / failed). Never throws.
 *
 * The reserve is taken by the CALLER before generation, so an unaffordable card
 * never reaches a provider.
 */
async function runCard(
  deal: DealRow,
  hold: { reserveId: string; quote: DealCardQuote },
  args: { idea: string; index: number; taken: TakenSet },
): Promise<CardOutcome> {
  const { reserveId } = hold;
  try {
    return await runCardUnguarded(deal, hold, args);
  } catch (err) {
    // "Never throws" has to be true: a throw here (a suggestion write, the
    // settle) would reject the hand's Promise.all and strand every sibling's
    // hold. Releasing a reserve that already settled is a no-op.
    reportError("creator.deal/card", err, { userId: deal.userId });
    await releaseReserve(deal.userId, reserveId).catch(() => {});
    return "failed";
  }
}

async function runCardUnguarded(
  deal: DealRow,
  hold: { reserveId: string; quote: DealCardQuote },
  args: { idea: string; index: number; taken: TakenSet },
): Promise<CardOutcome> {
  const { reserveId } = hold;
  const card = await generateConcept(
    deal.userId,
    hold.quote,
    args.index,
    args.idea,
    `deal:${deal.id}`,
    deal.id,
    deal.ideaId,
  );
  if (!card) {
    await releaseReserve(deal.userId, reserveId).catch(() => {});
    return "failed";
  }
  const { concept } = card;

  // Claim-then-persist, with no await between the check and the claim, so two
  // siblings resolving in the same tick can't both take the same name.
  if (NEAR_TWIN_DROP_ENABLED && !args.taken.claim(concept)) {
    // Recorded, never shown, never charged — the dedupe audit trail (slice 1's
    // `dropped_dup`).
    await recordSuggestion(deal.userId, deal.ideaId, { ...concept, status: "dropped_dup" });
    await releaseReserve(deal.userId, reserveId).catch(() => {});
    return "dropped";
  }

  const suggestionId = await recordSuggestion(deal.userId, deal.ideaId, {
    ...concept,
    status: "dealt",
  });
  if (!suggestionId) {
    // The idea vanished under us (deleted mid-deal) — nothing was shown, so
    // nothing is charged.
    await releaseReserve(deal.userId, reserveId).catch(() => {});
    return "failed";
  }

  // Cost-plus, the ONE managed-charge seam (B13): never a flat per-card price.
  const charge = managedChargeMicro({
    providerCostUsd: card.costUsd,
    price: card.model.price,
    promptTokens: card.promptTokens,
    completionTokens: card.completionTokens,
    model: card.model.id,
    scope: "task:creator_suggestion",
  });
  // COGS is REQUIRED at the debit seam — see `DebitCogs` (billing/wallet.ts).
  const meta = {
    kind: CREATOR_LEDGER_META_KIND,
    dealId: deal.id,
    suggestionId,
    model: card.model.id,
    [CHARGE_BASIS_KEY]: charge.basis,
  };
  const cogs = cogsFromQuote(card.baseCostMicro, card.baseCostKnown);
  // Anchor BEFORE debiting: if the settle is lost, reconcileUnsettledReserves
  // finishes it at the right price instead of abandoning it. The awaited order
  // here is load-bearing (see wallet.ts + images/generate.ts).
  await recordSettleInputs({
    userId: deal.userId,
    reserveId,
    actualCostMicro: charge.costMicro,
    cogs,
    meta,
  }).catch((e) => console.warn("[creator] settle-anchor write failed (swallowed):", e));
  await settleTurn({
    userId: deal.userId,
    reserveId,
    actualCostMicro: charge.costMicro,
    cogs,
    meta,
  }).catch((e) => reportError("creator.deal/settle", e, { userId: deal.userId }));
  // Charged, therefore counted — a card the row doesn't know about is a card a
  // resumed pass would deal again.
  await bumpDealt(deal).catch((e) =>
    reportError("creator.deal/count", e, { userId: deal.userId }),
  );
  return "dealt";
}

/**
 * Run one leased deal to completion. Never throws — a deal always reaches a
 * terminal status, because `status='queued'` is what the client polls on and
 * what the per-idea unique index keys on.
 */
export async function runDeal(deal: DealRow): Promise<number> {
  let dealtNow = 0;
  let queued = 0;
  /** Terminal `done`. A "Create directly" hand builds its cards FIRST, so the
   *  idea reads `dealing` until the cast members exist — the cast page never
   *  shows a gap where the cards are neither coming nor building. */
  const done = async (dealt: number, failure: string | null = null) => {
    if (deal.autoBuild && dealt > 0) queued = await autoBuildHand(deal);
    await finishDeal(deal, { status: "done", dealt, failure });
  };
  // Holds taken but not yet handed to a card: if the hold loop throws midway
  // (a quote render, a wallet blip) these are released here — at the cost-plus
  // ceiling a stranded hold is ~$0.05 of the user's balance until the TTL sweep.
  let unstarted: string[] = [];
  // The cap belongs to the ROW, not to this pass: a re-leased deal finishes the
  // hand it started instead of dealing a second one.
  const remaining = deal.cap - deal.dealt;
  try {
    if (remaining <= 0) {
      await done(deal.dealt);
      return queued;
    }

    const idea = await getIdea(deal.userId, deal.ideaId);
    if (!idea) {
      // Idea deleted under us; the row is about to cascade away anyway.
      await finishDeal(deal, { status: "failed", dealt: deal.dealt, failure: "idea_gone" });
      return queued;
    }

    const [ideaSubjects, librarySubjects] = await Promise.all([
      ideaDedupeContext(deal.userId, deal.ideaId),
      libraryDedupeContext(deal.userId),
    ]);
    // The idea's own cast first: those are the names the user is looking at
    // right now, so they are the ones worth spending prompt budget on.
    const subjects = [...ideaSubjects, ...librarySubjects];
    const taken = new TakenSet(subjects);
    const avoid = avoidBlock(subjects);

    // Reserve first, sequentially: the reserve IS the affordability clamp, so a
    // wallet that covers three cards produces exactly three holds and three
    // generations — never a provider call that can't be paid for, and never a
    // silent mid-batch 402.
    // Each hold is sized from that card's own rendered prompt (dealCardQuote),
    // the same render generation then sends.
    const holds: { reserveId: string; quote: DealCardQuote }[] = [];
    // WHY the loop stopped short decides what the user is told: an unpriceable
    // model is OUR outage, never "add credit".
    let unpriceable = false;
    // The wallet stopped the hand short: recorded on the row even when cards
    // DID land, so the idea page can say "add credit" for the missing seats.
    let thin = false;
    for (let i = 0; i < remaining; i++) {
      // Angles continue where the last pass stopped, so a resumed hand offers
      // fresh lenses rather than re-running the ones that already landed.
      const index = deal.dealt + i;
      const angle = ANGLES[index % ANGLES.length] ?? ANGLES[0] ?? "a fresh reading of the idea";
      const quote = await dealCardQuote(deal.modelId, { idea: idea.text, angle, avoid });
      if (!quote) {
        unpriceable = true;
        break;
      }
      const reservation = await reserveForTurn({
        userId: deal.userId,
        maxCostMicro: quote.holdMicro,
        priceKnown: true,
        model: CREATOR_RESERVE_MODEL,
      });
      if (!reservation.ok) {
        thin = true;
        break;
      }
      holds.push({ reserveId: reservation.reserveId, quote });
      unstarted.push(reservation.reserveId);
    }
    if (holds.length === 0) {
      // A resumed hand whose wallet has since emptied is DONE, not failed —
      // cards already landed, and `failed` is reserved for "nothing dealt".
      if (deal.dealt > 0) await done(deal.dealt);
      else
        await finishDeal(deal, {
          status: "failed",
          dealt: 0,
          failure: unpriceable ? "unavailable" : "insufficient_balance",
        });
      return queued;
    }

    // From here every hold belongs to a card, and `runCard` gives it back itself.
    unstarted = [];

    // Cards run in PARALLEL, each with its own angle; they land in the
    // suggestions table one at a time, as each returns.
    const outcomes = await Promise.all(
      holds.map((hold, i) => runCard(deal, hold, { idea: idea.text, index: deal.dealt + i, taken })),
    );
    dealtNow = outcomes.filter((o) => o === "dealt").length;
    const total = deal.dealt + dealtNow;
    // Zero dealt is a legitimate hand (every card a near-twin) — `done`, not a
    // failure. `failed` is reserved for "we could not deal at all".
    const gotSomething = total > 0 || outcomes.some((o) => o === "dropped");
    if (gotSomething) await done(total, thin ? "insufficient_balance" : null);
    else await finishDeal(deal, { status: "failed", dealt: total, failure: "generation_failed" });
  } catch (err) {
    reportError("creator.deal/run", err, { userId: deal.userId });
    for (const id of unstarted) await releaseReserve(deal.userId, id).catch(() => {});
    await finishDeal(deal, {
      status: "failed",
      dealt: deal.dealt + dealtNow,
      failure: "generation_failed",
    }).catch(() => {});
  }
  return queued;
}

/**
 * "Create directly": pick every card this hand dealt and start its build,
 * through `enqueueBuilds` — the SAME core the Build bar calls, so the build's
 * money is untouched by this feature: its own balance gate, the frozen
 * `CREATOR_BUILD_HOLD_MICRO` hold, cost-plus settle, refund on total failure.
 * Returns how many builds were queued. Never throws.
 *
 * A refusal (the wallet was spent elsewhere between the enqueue gate and now,
 * or the build brake) builds NOTHING — `enqueueBuilds` is all-or-nothing — and
 * the cards stay `dealt`: pickable on the idea page, and the cast page says
 * they are waiting. Nothing is lost and no build is charged.
 */
async function autoBuildHand(deal: DealRow): Promise<number> {
  try {
    const cards = await db
      .select({ ref: creatorSuggestion.shortId })
      .from(creatorSuggestion)
      .where(
        and(
          eq(creatorSuggestion.userId, deal.userId),
          eq(creatorSuggestion.ideaId, deal.ideaId),
          eq(creatorSuggestion.status, "dealt"),
          gte(creatorSuggestion.createdAt, deal.createdAt),
        ),
      )
      .orderBy(asc(creatorSuggestion.createdAt));
    if (cards.length === 0) return 0;
    const result = await enqueueBuilds(deal.userId, deal.ideaId, {
      suggestionRefs: cards.map((c) => c.ref),
    });
    if (!result.ok) {
      console.warn(`[creator] auto-build refused for deal ${deal.id}: ${result.code}`);
      return 0;
    }
    return result.members.length;
  } catch (err) {
    reportError("creator.deal/auto-build", err, { userId: deal.userId });
    return 0;
  }
}

/** Lease and run at most one due deal. Called by the background loop AND fired
 *  detached from the deal route, so the first card starts immediately instead of
 *  waiting for a tick. Double-firing is safe: SKIP LOCKED plus the pushed-out
 *  lease mean the two can never run the same row. */
export async function runDueCreatorDeals(): Promise<boolean> {
  const deal = await leaseDueDeal();
  if (!deal) return false;
  const queued = await runDeal(deal);
  // An auto-built hand starts building NOW, one detached kick per build (the
  // cast route's shape); the build loop is the restart-durability backstop.
  for (let i = 0; i < queued; i++) {
    void runDueCreatorBuilds().catch((err) => reportError("creator.build/kick", err, { userId: deal.userId }));
  }
  return true;
}

/** The reaper: a deal left queued past STALE_MS lost its runner (a restart
 *  between lease and terminal write). Failing it frees the idea's live slot. */
export async function expireStaleDeals(): Promise<number> {
  const now = nowMs();
  const res = await db
    .update(creatorDeal)
    .set({ status: "failed", failure: "stale", nextAttemptAt: null, updatedAt: now })
    .where(and(eq(creatorDeal.status, "queued"), lt(creatorDeal.createdAt, now - STALE_MS)))
    .returning({ userId: creatorDeal.userId, id: creatorDeal.id });
  for (const row of res) {
    emitJobEvent(row.userId, "job_canceled", {
      kind: "creator_deal",
      job_id: row.id,
      reason: "timeout",
      code: "stale",
    });
  }
  return res.length;
}
