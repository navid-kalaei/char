import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { isImported } from "@/lib/characters/character-trust";
import {
  addSwipe,
  appendMessage,
  editMessage,
  readChatById,
  resolveChatRef,
  type ChatMessage,
} from "@/lib/chat/chats";
import { prepareChatTurn } from "@/lib/chat/prepare-chat-turn";
import { recallMemories } from "@/lib/memory/chat-memory";
import { maybeSummarise } from "@/lib/memory/chat-summarisation";
import { maybeExtractEntities } from "@/lib/entity-extraction";
import { hasLiveMemoryJob } from "@/lib/memory/memory-jobs";
import { combinedOwnsSummary, isMemoryMaintenanceTurn } from "@/lib/memory/memory-maintenance";
import { canRunMemoryWork } from "@/lib/prompts/entitlement";
import { rollbackEntities } from "@/lib/memory/chat-memory-entities";
import { compose } from "@/lib/prompts/prompt-composer";
import { traceGeneration } from "@/lib/prompts/platform";
import { randomUUID } from "node:crypto";
import { preloadTokenizer, isExactTokenizer } from "@/lib/prompts/tokenizer";
import { catalogTokenizerId } from "@/lib/billing/char-catalog";
import { computeContextBudget, resolveContextWindow } from "@/lib/prompts/context-budget";
import { getModelCapabilities } from "@/lib/connection/model-capabilities";
import { estimateMessagesTokens, estimateTokens } from "@/lib/prompts/tokens";
import { recordUsage } from "@/lib/billing/usage-log";
import { MANAGED_SOURCE } from "@/lib/connection/providers";
import { estimateCost, MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { modelMaxOutputFor, resolveReplyCap } from "@/lib/billing/reply-cap";
import { releaseReserve } from "@/lib/billing/wallet";
import { resolveUpstream } from "@/lib/inference/chat-inference";
import { checkPrivateServedHost } from "@/lib/inference/private-inference";
import type { FinishReason } from "@/lib/inference/finish-reason";
import { assertNever } from "@/lib/utils";
import { isPrivateChat } from "@/lib/chat/private-chat";
import { isFakeInferenceEnabled } from "@/lib/billing/fake-inference";
import { errForLog } from "@/lib/sentry-scrub";
import { reportError } from "@/lib/report-error";
import { LegalHoldError } from "@/lib/community/legal-hold";
import { chatReasoningDisabled, forChatTurn } from "@/lib/billing/char-catalog";
import { acquireChatSlot, CHAT_BUSY_RETRY_AFTER_SEC } from "@/lib/inference/chat-concurrency";
import { reserveTurn, settleMeteredTurn } from "@/lib/billing/chat-billing";
import { pumpTurn, type PumpResult } from "@/lib/inference/pump";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import { encodeNotice, type TrimSource } from "@/lib/inference/protocol";
import { buildStopStrings, cleanResponse } from "@/lib/inference/response-cleaner";
import { applyTemplating } from "@/lib/prompts/templating";
import {
  handleUpstreamError,
  logUpstreamError,
  messageForCode,
} from "@/lib/inference/upstream-error";


// ST-style continue nudge — the final user-role message in continue mode,
// telling the model to extend its last reply rather than answer it.
const CONTINUE_NUDGE =
  "[Continue your last message. Do not repeat any part of it — pick up " +
  "exactly where it left off, with capitalization and punctuation as if the " +
  "new text were part of the same message.]";

/** Glue a continuation onto the existing reply: a single space, unless the new
 * text opens with punctuation that binds to the previous word. */
function joinContinuation(base: string, next: string): string {
  const b = base.replace(/\s+$/, "");
  if (!b) return next;
  if (/^[,.;:!?)\]}…]/.test(next)) return b + next;
  return `${b} ${next}`;
}

// Fraction of the context window at which the budget trace escalates to a "near
// the limit" warning (below this it's info-level). A heads-up threshold only —
// the allocator itself never overflows.
const NEAR_LIMIT_WARN_RATIO = 0.9;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One chat turn. Wrapped by the concurrency guard below (`POST`), which owns the
 * slot: `claimSlot()` hands it to the pump for the streaming phase, and every
 * other exit from here — early return, 400/402/502, a throw — releases it in the
 * wrapper's finally. Nothing in this function needs to think about it.
 */
async function runTurn(
  req: Request,
  userId: string,
  chatId: string,
  claimSlot: () => () => void
): Promise<Response> {
  // Parse, authorise, and load the turn — every can-fail precondition
  // (validation, rate limit, dry-run/managed gates, chat ownership,
  // swipe/continue guards) returns its own response from here.
  const prep = await prepareChatTurn(req, userId, chatId);
  if (!prep.ok) return prep.response;
  const {
    body,
    characterId,
    lineageId,
    cardId,
    dryRun,
    swipe,
    continueTurn,
    character,
    persona,
    userName,
    settings,
    lorebooks,
    chat,
    charModel: catalogModel,
    isManaged,
    history,
    swipeIndex,
    continueIndex,
    continueBase,
    scene,
    zdrRoster,
  } = prep.ctx;
  // The model as THIS turn sees it: with `reasoningInChat: false` the reply
  // cap, the hold and the timeout below all treat it as non-reasoning, and the
  // provider call is sent with reasoning disabled. One derivation for all of
  // them (char-catalog.ts `forChatTurn`).
  const charModel = catalogModel ? forChatTurn(catalogModel) : null;
  const disableReasoning = chatReasoningDisabled(catalogModel);
  // A PRIVATE chat (private-chat.ts, spec §5.3): its text goes to the one model
  // call that answers it and nowhere else. On this turn that means no summary,
  // no vector recall (it embeds), no post-reply extraction, redacted traces,
  // zero-data-retention routing and body-free error logs. The ONE derivation —
  // every branch below reads this, never `chat.private`.
  const privateTurn = isPrivateChat(chat);

  // Item 13 SITE B — the tokenizer for THIS turn. For a managed turn
  // `settings.connection.model` is the BRANDED id (e.g. "char-prime"), which no
  // name-sniffer recognises → it used to silently drop to char/4, skewing the
  // budget + overflow margin. Resolve the real tokenizer from the catalog
  // (explicit `tokenizer` field, else sniff the primary backend), and thread it
  // everywhere the branded id is passed as a tokenizer selector. BYOK has no
  // catalog → null → the connection model is name-sniffed as before.
  const turnTokenizerId = charModel ? catalogTokenizerId(charModel) : null;

  // Three independent loads, STARTED together and awaited where each is first
  // needed — they used to run back to back, putting a tokenizer read, a provider
  // round-trip and a Postgres query in series ahead of every single turn.
  //
  //  - the real tokenizer for the active model, so all budget math (summary
  //    keep-recent and the composer) is exact (unknown models keep char/4).
  //    It resolves into tokenizer.ts's module-level `loaded` map, which the
  //    SYNCHRONOUS `isExactTokenizer`/`countTokens` read — so it must be
  //    AWAITED before the budget below, not merely started. That ordering is
  //    the reason these are not one Promise.all at the far end.
  //  - BYOK capabilities. Kept behind the `charModel` ternary: a managed turn
  //    has the catalog and must not spend a provider round-trip here.
  //  - whether the card was imported (untrusted for prompt overrides).
  const tokenizerReady = preloadTokenizer(settings.connection.model, turnTokenizerId);
  const capsPending = charModel
    ? null
    : getModelCapabilities(settings.connection.source, settings.connection.model);
  const importedPending = isImported(userId, lineageId);
  // The model's real output limit (for "0 = model max" and to bound the reasoning
  // headroom) — managed: cached OpenRouter caps per backend; BYOK: folded into caps.
  const modelMaxPending = charModel ? modelMaxOutputFor(charModel, null) : null;

  // === P0: model-capability-aware context budget (memory doc §3.1). =========
  // Derive the input budget from the model ABOUT TO BE CALLED, every turn — so
  // in-chat model switching (200k → 8k → 200k) re-sizes history + summary
  // immediately. C: catalog contextWindow → BYOK provider metadata → the
  // operator's maxContextTokens fallback. M reuses the SAME per-model
  // reasoningReserveMultiplier the billing reserve uses, so memory budgeting and
  // the wallet hold agree. keepRecent + summary length are driven off this, not
  // fixed counts, so the summariser and composer always agree on the budget.
  // C / O_max from the model about to be called: catalog (branded) → live
  // provider metadata (cached, public, no key) → static table → operator
  // fallback. O_max lets the reply reserve actually clamp on output-capped
  // models instead of assuming C. M reuses the SAME per-model
  // reasoningReserveMultiplier the billing reserve uses.
  // Both in-flight since the top. Awaiting the tokenizer HERE is load-bearing:
  // `isExactTokenizer` below is synchronous and reads the map it populates.
  const [, byokCaps, managedMaxOutput] = await Promise.all([tokenizerReady, capsPending, modelMaxPending]);
  // Reply cap for this turn (billing/reply-cap.ts): `visible` is the user's reply
  // length — the composer reserve, the wallet's targetReply (reserveTurn widens it
  // by the reasoning multiplier ITSELF, so never hand it `provider`) — and
  // `provider` is the max_tokens the model is sent, with thinking room on top.
  const replyCap = resolveReplyCap({
    userMaxTokens: settings.connection.maxTokens,
    chatOverride: chat.replyTokensOverride,
    maxContextTokens: settings.maxContextTokens,
    modelMaxOutput: charModel ? managedMaxOutput : (byokCaps?.maxOutput ?? null),
    charModel,
  });
  const effMaxTokens = replyCap.visible;
  const detected = charModel?.contextWindow ?? byokCaps?.contextWindow ?? null;
  const contextWindow = resolveContextWindow({
    detected,
    override: settings.connection.contextWindowOverride,
    fallback: settings.maxContextTokens,
  });
  const maxOutput = charModel?.contextWindow ?? byokCaps?.maxOutput ?? contextWindow;
  const reasoningMult = charModel?.reasoningReserveMultiplier ?? 1;
  const contextBudget = computeContextBudget({
    contextWindow,
    maxOutput,
    targetReply: effMaxTokens,
    reasoningReserveMultiplier: reasoningMult,
    exactTokenizer: isExactTokenizer(settings.connection.model, turnTokenizerId),
  });

  // === Summarise older messages if we've grown past the threshold. =========
  // Mutates chat.summary / chat.summarisedThrough in place; best-effort (a
  // failure carries on without a refresh). Managed turns debit the summary too.
  // Concern 6 — co-gated with the post-reply extractor on ONE boundary
  // (isMemoryMaintenanceTurn, keyed on the extraction pointer + the extraction
  // cadence), so the two memory-write calls fire on the same turns instead of
  // independently. maybeSummarise keeps its own window/budget necessity check;
  // this only decides WHICH turns it's allowed to run on.
  // Imported cards are untrusted for prompt overrides — the composer demotes
  // their system_prompt/PHI so they can't replace the operator prompt or take
  // the jailbreak slot. Cards authored here aren't in the registry → trusted.
  // Resolved BEFORE the pre-flight gate below: it changes the system prompt, so
  // the gate's compose() must see the same value the real compose() will.
  const cardOverridesTrusted = !(await importedPending);

  // === Pre-flight context gate (runs BEFORE anything billable). =============
  // The composer clamps depth injections and degrades the droppable tiers, so
  // `overflow` means even the must-send block doesn't fit this window — a
  // pathological config (e.g. a catalog contextWindow smaller than the prompt
  // scaffolding). Reject here, ahead of the summariser (which debits the wallet
  // on a managed turn), the wallet reserve, and the provider call.
  //
  // Composing twice is safe AND cheap: `overflow` is derived (computeOverflow)
  // from the must-send block ALONE — the NON-droppable core only. computeOverflow
  // measures coreSystemContent, which excludes every part graceful degradation can
  // shed (isDroppableSystemPart: example dialogue, non-depth lorebook, summary), plus
  // the recalled-memory block is a separate message outside the must-send set. So the
  // flag depends only on inputs this probe and the real compose() SHARE, and is
  // invariant to the summary and the recalled memories — which is why passing the
  // pre-refresh summary and no memories yields the same flag the real compose() will.
  // (This must-send-only measurement is what closed a false-reject: counting a droppable
  // survivor made overflow depend on how deep degradation ran, hence on the memory
  // reserve the probe omits — see isDroppableSystemPart in prompt-composer.ts.) The
  // authoritative gate stays below.
  // Dry-run is exempt: the inspector must still be able to show the overflowing
  // prompt, which is the surface you debug it on.
  if (!dryRun) {
    const preflight = compose({
      character,
      persona,
      settings,
      lorebooks,
      history,
      summary: privateTurn ? "" : chat.summary,
      summarisedThrough: privateTurn ? 0 : chat.summarisedThrough,
      maxContextTokens: settings.maxContextTokens,
      reservedReplyTokens: effMaxTokens,
      budget: contextBudget,
      retrievedMemories: [],
      userName,
      model: settings.connection.model,
      tokenizer: turnTokenizerId ?? undefined,
      cardOverridesTrusted,
      // Roadmap P2 — loaded once in prepareChatTurn; extraction writes post-reply,
      // so the probe and the real compose below see the SAME scene (probe parity).
      scene,
    });
    if (preflight.budget.overflow) {
      console.warn(
        `[chat:budget] overflow (pre-flight) user=${userId} model=${settings.connection.model} ` +
          `window=${contextWindow} est=${preflight.budget.estimatedTokens}`
      );
      return NextResponse.json(
        { error: messageForCode("context_overflow"), code: "context_overflow" },
        { status: 400 }
      );
    }
  }

  const memoryEveryN = Math.max(1, Math.floor(settings.memoryExtractionEveryNTurns || 1));
  const maintenanceDue = isMemoryMaintenanceTurn(chat.extractedThrough, history.length, memoryEveryN);
  // Concern 6 — when the shared combined pass is on, the post-reply extractor ALSO
  // returns and writes the summary, so skip the standalone pre-compose summariser
  // to avoid a second billed call. This turn uses the prior summary; the combined
  // refresh lands next turn (a bounded one-turn lag). OFF by default.
  //
  // THE SKIP AND THE WRITE SHARE ONE GATE: `combinedOwnsSummary` is the same
  // predicate maybeExtractEntities uses to decide whether to ask for and persist the
  // summary — same settings, same chat, same budget. Skipping on a weaker condition
  // than the write requires is exactly how a chat ended up with no summary at all.
  const combinedOwns = combinedOwnsSummary({
    settings,
    extractionFailures: chat.extractionFailures,
    hasBudget: true, // contextBudget above is always constructed
    dryRun: dryRun === true,
  });
  // ONE Langfuse flow trace per chat turn: the pre-compose summary, the reply,
  // and the post-reply extraction all nest under it (platform.ts flowId).
  const turnFlowId = randomUUID();
  // Billing audit F5 — the summariser debits reserve-less and runs BEFORE
  // reserveTurn, so a managed user at or below $0 would still buy a summary on the
  // platform key and then 402. Skip it for them (BYOK always passes). No funded
  // turn's prompt changes: reserveForTurn refuses whenever available < the hold,
  // so a turn this gate skips never reaches the model.
  // ponytail: a balance gate, not reserve-first — moving the summariser after
  // reserveTurn changes the prompt the hold is sized on (needs prompt:ab). Ceiling:
  // a user just above $0 still buys one summary and dips slightly negative, then
  // this gate holds. A per-call hold would close that tail.
  if (!privateTurn && maintenanceDue && !combinedOwns && (await canRunMemoryWork(userId, settings))) {
    await maybeSummarise({
      userId,
      chat,
      history,
      settings,
      characterName: character.name,
      characterId,
      flowId: turnFlowId,
      userName,
      charModel,
      budget: contextBudget,
      model: settings.connection.model,
      dryRun: dryRun === true,
    });
  }

  // === Semantic memory: embed aged-out turns, recall the relevant ones. =====
  // Best-effort throughout — any failure leaves recall empty and the chat
  // proceeds on summary + verbatim history alone. Never for a private chat:
  // recall EMBEDS aged-out turns into vector_memory — a writer, not a read.
  const retrievedMemories = privateTurn
    ? []
    : await recallMemories({
        userId,
        chat,
        history,
        settings,
        characterName: character.name,
        userName,
        dryRun: dryRun === true,
      });

  const composed = compose({
    character,
    persona,
    settings,
    lorebooks,
    history,
    summary: privateTurn ? "" : chat.summary,
    summarisedThrough: privateTurn ? 0 : chat.summarisedThrough,
    maxContextTokens: settings.maxContextTokens,
    reservedReplyTokens: effMaxTokens,
    budget: contextBudget,
    retrievedMemories,
    userName,
    model: settings.connection.model,
    tokenizer: turnTokenizerId ?? undefined,
    cardOverridesTrusted,
    scene,
  });

  // Allocator trace for developers/auditing — full detail so an overflow or a
  // wrong override is debuggable, while the user only ever sees the friendly
  // upstream-error message. Warn when degraded or near the limit; info otherwise.
  const windowSrc = charModel ? "catalog" : detected != null ? "detected" : (settings.connection.contextWindowOverride > 0 ? "override" : "fallback");
  const near = composed.budget.estimatedTokens >= contextWindow * NEAR_LIMIT_WARN_RATIO;
  const trace =
    `[chat:budget] user=${userId} model=${settings.connection.model} src=${settings.connection.source} ` +
    `window=${contextWindow}(${windowSrc}) override=${settings.connection.contextWindowOverride} maxOut=${maxOutput} ` +
    `cap=${replyCap.visible}/${replyCap.provider}(${replyCap.source}) ` +
    `est=${composed.budget.estimatedTokens} history=${composed.budget.includedHistory} ` +
    `trimmed=depth:${composed.budget.depthTrimmed},history:${composed.budget.historyTrimmed} ` +
    `degraded=[${composed.budget.degraded.join(",")}]`;
  // A clamped newest turn means we truncated the user's OWN message to fit the
  // window — always worth a warn, never a silent info line (fragility rule 7).
  if (composed.budget.degraded.length > 0 || composed.budget.historyTrimmed > 0 || near) {
    console.warn(trace);
  } else console.info(trace);

  // Continue mode: one last user-role nudge AFTER everything (continuity
  // reminder and jailbreak included) telling the model to extend its reply.
  if (continueTurn) {
    composed.annotated.push({
      role: "user",
      content: CONTINUE_NUDGE,
      source: "composer.continueNudge",
    });
    composed.messages.push({ role: "user", content: CONTINUE_NUDGE });
  }

  if (dryRun) {
    return NextResponse.json({
      chatId: chat.id,
      messages: composed.annotated,
      userName: composed.userName,
      triggeredEntries: composed.triggeredEntries.map((e) => ({
        id: e.id,
        title: e.title,
        position: e.position,
      })),
      summary: chat.summary,
      summarisedThrough: chat.summarisedThrough,
      budget: composed.budget,
    });
  }

  // === Pre-flight context gate — the authoritative one. =====================
  // The pre-flight probe above rejects the overflowing turn before the summariser
  // debits anything, but it composes without the recalled memories. This gate sees
  // the REAL composed prompt, so it is the one that decides. It should be
  // unreachable in practice (overflow is invariant to the droppable tiers); it
  // stays because a silent divergence must still be a cheap 400 and not a held
  // reserve plus a provider error. Dry-run falls through above so the inspector
  // can still show the overflowing prompt.
  if (composed.budget.overflow) {
    console.warn(
      `[chat:budget] overflow user=${userId} model=${settings.connection.model} ` +
        `window=${contextWindow}(${windowSrc}) est=${composed.budget.estimatedTokens}`
    );
    return NextResponse.json(
      { error: messageForCode("context_overflow"), code: "context_overflow" },
      { status: 400 }
    );
  }

  const model = settings.connection.model;

  // === Pre-flight reserve gate (managed inference only). ====================
  // Estimate the turn's MAXIMUM possible cost (prompt tokens at the input rate +
  // the full completion cap at the output rate, + commission) and hold it
  // against the wallet. If available credit can't cover the ceiling, BLOCK the
  // request before any stream starts. Reserving the ceiling guarantees a started
  // stream can always finish; the unused reserve is released at settle.
  const reservation = await reserveTurn({
    userId,
    charModel,
    isManaged,
    messages: composed.messages,
    model,
    effMaxTokens,
    chatId: chat.id,
  });
  if (!reservation.ok) {
    emitJobEvent(userId, "job_failed", {
      kind: "chat_reply",
      job_id: turnFlowId,
      chat_id: chat.id,
      character_id: characterId,
      reason: "zero_balance",
    });
    return NextResponse.json(
      {
        error:
          "You don't have enough credit to run this turn. Add funds to continue.",
        code: "insufficient_credit",
        requiredUsd: reservation.requiredMicro / MICRO_PER_USD,
        availableUsd: Math.max(0, reservation.availableMicro) / MICRO_PER_USD,
      },
      { status: 402 }
    );
  }
  const reserveId = reservation.reserveId;

  // Stop strings keep the model from rolling on into the user's turn — the
  // usual cause of rambling/repetitive replies. Build them from the resolved
  // names plus any user-configured custom strings (with templating applied).
  const customStops = settings.customStopStrings
    .split("\n")
    .map((s) => applyTemplating(s, character.name, composed.userName));
  const stop = buildStopStrings({
    charName: character.name,
    userName: composed.userName,
    namesAsStopStrings: settings.namesAsStopStrings,
    customStopStrings: customStops,
  });

  // Resolve the upstream streaming response. A Char-catalog turn tries its
  // backends in priority order with FAILOVER (before any byte streams, so it's
  // transparent); BYOK is a single attempt on the user's own account. Either
  // way we get a streamable 200 in `upstream`, or `terminalError` set. No wallet
  // state is touched here — the reserve below is released on failure.
  const { upstream: upstreamResp, terminalError, servedBackend, providerBlock, strictHosts } =
    await resolveUpstream({
      userId,
      charModel,
      connection: settings.connection,
      messages: composed.messages,
      stop,
      effMaxTokens: replyCap.provider,
      reasoningMaxTokens: replyCap.reasoningBudget,
      disableReasoning,
      fakeOverride: body.fakeInference,
      privateTurn,
      zdrRoster,
    });

  if (!upstreamResp) {
    // No backend produced a streamable response. Nothing streamed, so the hold
    // is released — the credit returns to available and the user isn't charged.
    if (reserveId) await releaseReserve(userId, reserveId).catch(() => {});
    const e = terminalError ?? {
      message: messageForCode("backend_unreachable"),
      code: "backend_unreachable",
      status: 502,
    };
    emitJobEvent(userId, "job_failed", {
      kind: "chat_reply",
      job_id: turnFlowId,
      chat_id: chat.id,
      character_id: characterId,
      reason: "provider_error",
      code: e.code,
    });
    return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
  }
  const upstream: Response = upstreamResp;
  // Private managed turn: the strict-ZDR hosts the serving attempt was narrowed
  // to (the empty-stream retry below may re-resolve onto another backend).
  let servedStrictHosts = strictHosts;

  const chatIdForPersist = chat.id;

  // Usage capture + settle. Prefer the provider's exact counts (the figure they
  // bill, and the only source that sees hidden reasoning tokens); otherwise
  // estimate — prompt tokens are exact, completion counts `assembled` (the raw
  // text generated THIS call, not `cleaned` which strips billed text, nor the
  // continue base which isn't in `assembled`).
  async function settleBilling(
    args: Pick<
      PumpResult,
      | "assembled"
      | "cleaned"
      | "providerUsage"
      | "messageId"
      | "swipeId"
      | "ttftMs"
      | "durationMs"
      | "clientGone"
      | "finishReason"
      | "attempts"
    >,
  ): Promise<void> {
    if (args.cleaned) {
      const promptTokens = args.providerUsage
        ? args.providerUsage.promptTokens
        : estimateMessagesTokens(composed.messages, model, turnTokenizerId);
      const completionTokens = args.providerUsage
        ? args.providerUsage.completionTokens
        : estimateTokens(args.assembled, model, turnTokenizerId);
      // Prefer the provider's OWN billed cost (OpenRouter usage.cost) — exact
      // and inclusive of cache discounts / reasoning / tiers. Else estimate.
      const cost =
        args.providerUsage?.costUsd != null
          ? { costUsd: args.providerUsage.costUsd, priceKnown: true }
          : estimateCost(model, promptTokens, completionTokens);
      void recordUsage({
        // User spend: wallet-metered when managed, their own key on BYOK.
        metered: true,
        userId,
        kind: "chat",
        // A catalog turn logs the BRANDED model under provider "char" so admin
        // breakdowns group by branded model; BYOK logs the real source.
        provider: charModel ? MANAGED_SOURCE : settings.connection.source,
        model,
        // Per-serve attribution (C2): the real backend model + credential that
        // served this turn — on a failover, THIS is the only record of which
        // backend answered. BYOK turns have no catalog credential.
        servedModel: servedBackend?.model ?? (charModel ? null : settings.connection.model),
        servedCredential: servedBackend?.credential ?? null,
        chatId: chatIdForPersist,
        messageId: args.messageId,
        swipeId: args.swipeId,
        characterId,
        // The pinned snapshot, beside the lineage: the Discover usage fan-in
        // joins on this, because a cloner chats the same card under their own
        // lineage (lib/discover/discover-usage.ts).
        cardId,
        characterName: character?.name ?? null,
        promptTokens,
        completionTokens,
        // Reasoning/thinking tokens (subset of completion) when the provider
        // reports them; null on the estimate path (we can't infer thinking).
        reasoningTokens: args.providerUsage ? args.providerUsage.reasoningTokens : null,
        // Prefix-cache reads (subset of prompt tokens) — audit C1's hit-rate
        // metric; null on the estimate path.
        cachedTokens: args.providerUsage ? args.providerUsage.cachedTokens : null,
        tokenSource: args.providerUsage ? "provider" : "estimated",
        ttftMs: args.ttftMs,
        generationDurationMs: args.durationMs,
        costUsd: cost.costUsd,
        priceKnown: cost.priceKnown,
        // Per-HOST attribution + outcome (2026-09-06) — the host-health sweep's
        // input. Used to live on the Langfuse trace only.
        servedHost: args.providerUsage?.servedHost ?? null,
        finishReason: args.finishReason ?? null,
        attempts: args.attempts,
      });
      // Mirror the turn to the prompt platform (Langfuse) — the chat reply is
      // the app's biggest prompt surface. One trace per TURN (failover attempts
      // that never streamed are pre-stream and already in GlitchTip; servedModel
      // records who answered). Cost = the usage-log COGS semantic, not the
      // branded charge. Best-effort, off the client's critical path.
      traceGeneration({
        userId,
        task: "chat_reply",
        model,
        input: JSON.stringify(composed.messages),
        output: args.cleaned,
        sessionId: `chat:${chatIdForPersist}`,
        flowId: turnFlowId,
        flowName: "chat_turn",
        // Redacts input/output for a private chat (platform.ts); metadata
        // below is ids, codes and numbers only.
        private: privateTurn,
        costMicro: Math.round(cost.costUsd * MICRO_PER_USD),
        durationMs: args.durationMs,
        metadata: {
          chatId: chatIdForPersist,
          messageId: args.messageId,
          swipeId: args.swipeId,
          characterId,
          servedModel: servedBackend?.model ?? (charModel ? null : settings.connection.model),
          mode: swipe ? "swipe" : continueTurn ? "continue" : "append",
          ttftMs: args.ttftMs,
          cachedTokens: args.providerUsage?.cachedTokens ?? null,
          source: charModel ? MANAGED_SOURCE : settings.connection.source,
          // `length` here IS the half-finished-reply bug: the cap ran out. With
          // reasoning_tokens from usage, the trace shows who ate the pot.
          finishReason: args.finishReason,
          reasoningTokens: args.providerUsage?.reasoningTokens ?? null,
          attempts: args.attempts,
        },
      });
      // Managed: settle the reserve — debit the ACTUAL cost, release the unused
      // hold (idempotent on reserveId; durable anchor written first). No-op for
      // BYOK. Branded all-in charge + REAL-backend base cost for margin.
      await settleMeteredTurn({
        userId,
        charModel,
        isManaged,
        reserveId,
        billable: true,
        promptTokens,
        completionTokens,
        providerCostUsd: args.providerUsage?.costUsd ?? null,
        servedBackend,
        servedHost: args.providerUsage?.servedHost ?? null,
        chatId: chatIdForPersist,
        characterId,
        privateChat: privateTurn,
      });
      emitJobEvent(userId, "job_succeeded", {
        kind: "chat_reply",
        job_id: turnFlowId,
        chat_id: chatIdForPersist,
        character_id: characterId,
        duration_ms: args.durationMs,
      });
    } else {
      // A provider call WAS made (resolveUpstream returned a streamable 200) but
      // nothing billable came back — that turn must be visible to prompt work too.
      traceGeneration({
        userId,
        task: "chat_reply",
        model,
        input: JSON.stringify(composed.messages),
        output: null,
        sessionId: `chat:${chatIdForPersist}`,
        flowId: turnFlowId,
        flowName: "chat_turn",
        private: privateTurn,
        durationMs: args.durationMs,
        level: "ERROR",
        // The stop reason splits the two causes that used to look identical: a
        // provider that REFUSED the turn (`content_filter` — retrying refuses
        // again, and this is a content decision) versus a host that accepted and
        // went quiet (anything else — retried once, see the pump's `reopen`).
        statusMessage:
          args.finishReason === "content_filter"
            ? "provider_refused_content_filter"
            : args.finishReason === "length"
              ? "reply_budget_exhausted"
              : "empty_or_aborted_stream",
        metadata: {
          chatId: chatIdForPersist,
          characterId,
          mode: swipe ? "swipe" : continueTurn ? "continue" : "append",
          source: charModel ? MANAGED_SOURCE : settings.connection.source,
          finishReason: args.finishReason,
          // Which upstream went quiet. Only known when the host sent a usage
          // chunk despite the empty completion; null means it said nothing at
          // all, which is itself the useful signal.
          servedHost: args.providerUsage?.servedHost ?? null,
          servedModel: servedBackend?.model ?? null,
          // 2 ⇒ the empty-stream retry ran and still produced nothing.
          attempts: args.attempts,
        },
      });
      // The EMPTY turn also lands in usage_event (2026-09-06): metered=false,
      // cost 0, completion 0, with the host that went quiet, the stop reason and
      // the attempt count — so the host-health sweep can blame a host from
      // Postgres. Every product read (Discover, the export, admin turn counts)
      // filters completion_tokens > 0, so this row is never "a chat".
      void recordUsage({
        metered: false,
        userId,
        kind: "chat",
        provider: charModel ? MANAGED_SOURCE : settings.connection.source,
        model,
        servedModel: servedBackend?.model ?? (charModel ? null : settings.connection.model),
        servedCredential: servedBackend?.credential ?? null,
        chatId: chatIdForPersist,
        characterId,
        cardId,
        characterName: character?.name ?? null,
        promptTokens: args.providerUsage?.promptTokens ?? 0,
        completionTokens: 0,
        reasoningTokens: args.providerUsage?.reasoningTokens ?? null,
        cachedTokens: args.providerUsage?.cachedTokens ?? null,
        tokenSource: args.providerUsage ? "provider" : "estimated",
        ttftMs: args.ttftMs,
        generationDurationMs: args.durationMs,
        costUsd: 0,
        priceKnown: true,
        servedHost: args.providerUsage?.servedHost ?? null,
        finishReason: args.finishReason ?? null,
        attempts: args.attempts,
      });
      // No billable output (empty/aborted before any text) — release the hold
      // so the reserved credit returns to available immediately.
      await settleMeteredTurn({
        userId,
        charModel,
        isManaged,
        reserveId,
        billable: false,
        promptTokens: 0,
        completionTokens: 0,
        providerCostUsd: null,
        servedBackend,
        // Was hardcoded null: a host that sends a usage chunk with an empty
        // completion DOES name itself, and that is the only record of which
        // upstream produced nothing.
        servedHost: args.providerUsage?.servedHost ?? null,
        chatId: chatIdForPersist,
        characterId,
        privateChat: privateTurn,
      });
      // Lifecycle: a client disconnect before any text is the user walking
      // away (canceled); anything else here is the provider delivering nothing.
      emitJobEvent(
        userId,
        args.clientGone ? "job_canceled" : "job_failed",
        {
          kind: "chat_reply",
          job_id: turnFlowId,
          chat_id: chatIdForPersist,
          character_id: characterId,
          reason: args.clientGone ? "client_disconnected" : "provider_error",
          code:
            args.finishReason === "content_filter"
              ? "provider_refused_content_filter"
              : args.finishReason === "length"
                ? "reply_budget_exhausted"
                : "empty_or_aborted_stream",
          duration_ms: args.durationMs,
        },
      );
    }
  }

  // Post-reply memory write (P3): off the critical path — the stream is
  // already finished. If we mutated an existing reply (swipe/continue), roll
  // back its now-stale extracted entities first, then re-extract over the fresh
  // history (which now includes the just-persisted reply). Fire-and-forget +
  // best-effort so it never delays settle or the close. Everything it needs is
  // an outer local of this handler — it takes no arguments.
  function scheduleMemoryMaintenance(): void {
    void (async () => {
      try {
        if (swipe || continueTurn) {
          await rollbackEntities(userId, chatIdForPersist, swipe ? swipeIndex : continueIndex);
        }
        // While a "Build memory" backfill is draining this chat, PAUSE the
        // per-turn auto-pass: the job re-reads the chat each lease and extracts
        // messages sent mid-backfill itself, so running both only races the
        // commitExtraction CAS — correctness holds either way, but the CAS loser
        // is a real provider call we paid for and can't bill. Cadence resumes
        // on the first turn after the job completes.
        if (await hasLiveMemoryJob(userId, chatIdForPersist, "memory_backfill")) return;
        const fresh = await readChatById(userId, chatIdForPersist);
        if (fresh) {
          await maybeExtractEntities({
            userId,
            flowId: turnFlowId,
            chat: fresh,
            history: fresh.messages,
            settings,
            characterName: character.name,
            characterId,
                  userName,
            charModel,
            budget: contextBudget,
            model: settings.connection.model,
            dryRun: false,
          });
        }
      } catch (err) {
        console.warn("Post-reply entity extraction failed", errForLog(err));
      }
    })();
  }

  // Per-turn truncation notice (§11.19). The composer CLAMPS (never drops) three
  // non-droppable sources to fit the window — the newest turn (the user's own
  // message), the must-send card block, and the at-depth notes — and reports the
  // tokens cut as three budget counters. Any non-zero counter means the user is
  // silently losing content this turn; surface which sources were shortened so a
  // half-answered question or an ignored instruction isn't a mystery. All three
  // are 0 on a sane setup (recomputed every turn: a larger window makes the
  // notice vanish), so this stays empty in normal operation and no notice fires.
  const trimmedSources: TrimSource[] = [];
  if (composed.budget.historyTrimmed > 0) trimmedSources.push("message");
  if (composed.budget.fixedTrimmed > 0) trimmedSources.push("card");
  if (composed.budget.depthTrimmed > 0) trimmedSources.push("notes");
  // The notice is built AFTER the stream: its second half — the reply itself
  // cut at the cap (`finish_reason: length`) — is only knowable then. Nothing to
  // say ⇒ "" ⇒ no marker on the wire.
  const truncationNotice = (finishReason: FinishReason | null): string => {
    const replyCut = finishReason === "length";
    if (trimmedSources.length === 0 && !replyCut) return "";
    return encodeNotice({
      model: settings.connection.model,
      trimmed: trimmedSources,
      ...(replyCut ? { replyCut: true } : {}),
    });
  };

  // From here the PUMP owns the concurrency slot: it is released the moment the
  // model's stream ends (onStreamEnd), on every termination path including a
  // client disconnect. Claimed synchronously, before the Response is returned,
  // so the wrapper's finally can never free it out from under the stream.
  const releaseSlot = claimSlot();

  const stream = pumpTurn(upstream, {
    // Cleanup the finished reply: cut where the model starts writing the user's
    // turn, strip leaked speaker labels, drop a dangling half-sentence. Fall back
    // to the raw text if cleanup somehow empties an otherwise non-empty reply.
    cleanReply(assembled) {
      return (
        cleanResponse(assembled, {
          charName: character.name,
          userName: composed.userName,
          trimIncompleteSentences: settings.trimIncompleteSentences,
          collapseNewlines: settings.collapseNewlines,
          stopStrings: stop,
        }) || assembled.trim()
      );
    },
    // Continue mode glues the new text onto the existing reply — the joined whole
    // is what gets persisted and shown. Identity for ordinary turns / swipes.
    finalize(cleaned) {
      return continueTurn && continueBase
        ? joinContinuation(continueBase.content, cleaned)
        : cleaned;
    },
    // Swipe: the new text joins the existing reply's alternatives (and becomes
    // active). Continue: rewrite the reply in place (editMessage keeps the active
    // swipe in sync and invalidates derived summary/vector state). Otherwise:
    // append a new character turn.
    async persistReply({ cleaned, finalText }) {
      const persist = swipe
        ? addSwipe(userId, chatIdForPersist, swipeIndex, cleaned)
        : continueTurn
          ? editMessage(userId, chatIdForPersist, continueIndex, finalText)
          : appendMessage(userId, chatIdForPersist, {
              role: "character",
              content: cleaned,
            });
      const persisted = await persist.catch((err) => {
        console.warn("Failed to persist assistant turn:", errForLog(err));
        return null;
      });
      if (!persisted) return null;
      // append → last message; swipe → swipeIndex; continue → continueIndex.
      const idx = swipe ? swipeIndex : continueTurn ? continueIndex : persisted.messages.length - 1;
      const m = persisted.messages[idx];
      return { messageId: m?.id ?? null, swipeId: m?.swipe_id ?? 0 };
    },
    // Provider errors mid-stream carry raw text (key fragments, request ids).
    // Log it; the client gets a classified message, not character dialogue.
    classifyMidStreamError(rawMessage) {
      const friendly = handleUpstreamError("chat/stream", null, rawMessage, { private: privateTurn });
      return { code: friendly.code, message: friendly.message };
    },
    // An EMPTY turn with a stop reason the user can act on. `length` here is not
    // the provider's fault: the reply-length setting is below what this model
    // needs to think, so the partition left nothing for the reply.
    emptyFinishError(finishReason) {
      switch (finishReason) {
        case "length":
          return {
            code: "reply_budget_exhausted",
            message:
              "The model used the whole reply budget thinking and had nothing left to write. Raise the reply length in the ⋯ menu and try again.",
          };
        case "content_filter":
          return { code: "content_filter", message: "The model declined to answer this turn. Try rephrasing, or pick a different model." };
        case "stop":
        case "tool_calls":
        case "other":
          return null;
        default:
          return assertNever(finishReason);
      }
    },
    classifyTransportError(err) {
      logUpstreamError("chat/stream", null, err, undefined, { private: privateTurn });
      return {
        code: "provider_down",
        message: "The connection to the model was interrupted. Try regenerating the reply.",
      };
    },
    // Usage capture + settle, then the memory write (fire-and-forget: the pump
    // never awaits this). Ordering is load-bearing — the memory pass only starts
    // once settlement has resolved, and only for a billable reply, so a failed
    // settle takes the memory work with it.
    async meterTurn({ assembled, cleaned, providerUsage, messageId, swipeId, ttftMs, durationMs, clientGone, finishReason, attempts }) {
      await settleBilling({
        assembled,
        cleaned,
        providerUsage,
        messageId,
        swipeId,
        ttftMs,
        durationMs,
        clientGone,
        finishReason,
        attempts,
      });
      // The measured check: `servedHost` is the only truth about who served. A
      // private turn served outside the strict zero-retention set alerts
      // (ids/names only). No-op for every other turn (strict hosts are null).
      checkPrivateServedHost({
        servedHost: providerUsage?.servedHost ?? null,
        strictHosts: servedStrictHosts,
        model,
        backendModel: servedBackend?.model ?? null,
        chatId: chatIdForPersist,
      });
      // Never for a private chat: extraction writes entities/scene from its text.
      if (cleaned && !privateTurn) scheduleMemoryMaintenance();
    },
  }, {
    notice: truncationNotice,
    onStreamEnd: releaseSlot,
    // ONE more attempt when the host accepted the request and then streamed
    // nothing. Re-running resolveUpstream re-enters the whole backend/failover
    // path, so a second host can serve it. Safe to repeat: no text reached the
    // client, nothing was persisted, and the wallet hold is still open (the
    // settle happens once, after the pump finishes). Returning null aborts the
    // retry and leaves the original empty result standing.
    reopen: async () => {
      const retry = await resolveUpstream({
        userId,
        charModel,
        connection: settings.connection,
        messages: composed.messages,
        stop,
        effMaxTokens: replyCap.provider,
        reasoningMaxTokens: replyCap.reasoningBudget,
        disableReasoning,
        fakeOverride: body.fakeInference,
        privateTurn,
        zdrRoster,
      });
      if (retry.upstream) servedStrictHosts = retry.strictHosts;
      return retry.upstream;
    },
  });

  // Lifecycle: the stream is live — the reply "job" has started. Terminal
  // events come from settleBilling (succeeded / failed / canceled-by-leave).
  emitJobEvent(userId, "job_started", {
    kind: "chat_reply",
    job_id: turnFlowId,
    chat_id: chatIdForPersist,
    character_id: characterId,
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      // Fake inference only (refused in production): the OpenRouter `provider`
      // block computed for the attempt that served — the leak suite asserts
      // `zdr: true` on a private managed turn from here, because a fake turn
      // never builds the real request body.
      ...(isFakeInferenceEnabled() && providerBlock
        ? { [FAKE_PROVIDER_BLOCK_HEADER]: JSON.stringify(providerBlock) }
        : {}),
    },
  });
}

/** Response header carrying the computed provider block under fake inference. */
const FAKE_PROVIDER_BLOCK_HEADER = "X-Char-Fake-Provider-Block";

/**
 * One chat turn: `POST /api/chats/[id]/messages`.
 *
 * The completion CREATES a message in exactly one chat, so the chat is identity
 * and rides the path (§10 A3) — it used to be an optional `chatId` in the body of
 * a flat `/api/chat`, with "the character's active chat, creating one if absent"
 * as the fallback. That made this a second, quieter chat-create door; starting a
 * chat is `POST /api/characters/[id]/chats` and only that.
 *
 * `[id]` is the chat's humane SHORT ref, resolved userId-scoped, so a foreign
 * chat answers with the same 404 as an unknown one (A10).
 */
export const POST = withUser(async (req, { params }: { params: Promise<{ id: string }> }, userId) => {
  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Per-process cap on concurrent turns (chat-concurrency.ts). The wallet
  // reserve bounds what a burst COSTS and the per-user limiter bounds how OFTEN
  // one account starts a turn; neither bounds how many streams are open at once,
  // which is what the box's memory actually pays for. Taken FIRST — before the
  // reserve, before any provider call — so a refused turn leaves no hold behind.
  const release = acquireChatSlot();
  if (!release) {
    return NextResponse.json(
      {
        error: "The server is busy right now — try again in a moment.",
        code: "busy",
        retryAfterSec: CHAT_BUSY_RETRY_AFTER_SEC,
      },
      { status: 503, headers: { "Retry-After": String(CHAT_BUSY_RETRY_AFTER_SEC) } }
    );
  }
  let pumpOwnsSlot = false;
  try {
    return await runTurn(req, userId, resolved.id, () => {
      pumpOwnsSlot = true;
      return release;
    });
  } catch (err) {
    // An unhandled throw is printed by Next — message, stack, Drizzle `params`
    // (a failed insert's message text) and the pg cause. A private turn logs
    // the safe rendering instead; Sentry gets the error through the scrubber.
    // A legal-hold refusal keeps withUser's ONE mapping (its message is generic).
    if (!isPrivateChat(resolved) || err instanceof LegalHoldError) throw err;
    console.error("[chat] private turn failed:", errForLog(err));
    reportError("chat/private-turn", err);
    return NextResponse.json({ error: messageForCode("unknown"), code: "unknown" }, { status: 500 });
  } finally {
    // Every exit that does NOT stream — validation, rate limit, dry-run, 402,
    // an unreachable backend, a throw — ends the turn right here. Only a claimed
    // slot outlives this function, and the pump always releases it.
    if (!pumpOwnsSlot) release();
  }
});
