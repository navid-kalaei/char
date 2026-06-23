import { NextResponse } from "next/server";
import { requireUserIdApi, getSession } from "@/lib/auth/current-user";
import { checkChatRateLimit } from "@/lib/billing/chat-rate-limit";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { getCharacter, characterIsNsfw } from "@/lib/characters";
import { viewerIsAdult } from "@/lib/auth/nsfw-gate";
import { isImported } from "@/lib/character-trust";
import { getActivePersona } from "@/lib/personas";
import { readEffectiveSettings } from "@/lib/settings";
import {
  lorebookByRef,
  lorebooksForCharacter,
  mergePersonaLorebook,
} from "@/lib/lorebooks";
import {
  addSwipe,
  appendMessage,
  editMessage,
  getOrCreateActiveChat,
  readChatById,
  setSummary,
  setVectorIndexed,
  type ChatMessage,
} from "@/lib/chats";
import { compose } from "@/lib/prompt-composer";
import { preloadTokenizer } from "@/lib/tokenizer";
import { estimateMessagesTokens, estimateTokens } from "@/lib/tokens";
import { recordUsage } from "@/lib/usage-log";
import {
  estimateCost,
  quoteFromProviderCostMicro,
  quoteFromTokensMicro,
  quoteMaxFromPriceMicro,
  quoteFromTokensPriceMicro,
  effectiveMaxCompletion,
  MICRO_PER_USD,
} from "@/lib/usage-pricing";
import { summariseSlice } from "@/lib/summariser";
import { stForCredential } from "@/lib/billing/managed";
import {
  resolveCatalogModel,
  isCharCatalogEnabled,
  getCredentialFrom,
  loadCharConfig,
  type CharModel,
} from "@/lib/billing/char-catalog";
import {
  reserveForTurn,
  settleTurn,
  releaseReserve,
  debit as debitWallet,
} from "@/lib/billing/wallet";
import { maybeNotifyLowBalance } from "@/lib/billing/notify";
import {
  isFakeInferenceEnabled,
  resolveFakeConfig,
  fakeChatStreamResponse,
  type FakeInferenceOverride,
} from "@/lib/billing/fake-inference";
import {
  insertMessages,
  queryMemory,
  fuseByRRF,
  type MemoryItem,
} from "@/lib/vector-memory";
import { buildGenerateBody, resolveBackendConnection } from "@/lib/connection";
import { streamNativeGenerate } from "@/lib/inference";
import { nativeInference } from "@/lib/decouple-flags";
import { readSecretValue } from "@/lib/secrets";
import { getProvider } from "@/lib/providers";
import { buildStopStrings, cleanResponse } from "@/lib/response-cleaner";
import { applyTemplating } from "@/lib/templating";
import {
  classifyUpstreamError,
  logUpstreamError,
  messageForCode,
} from "@/lib/upstream-error";

// Sentinel that separates the live stream from the canonical cleaned reply the
// server emits once generation finishes. A NUL-delimited marker can't collide
// with model text. The client swaps its displayed message to whatever follows,
// so what the user ends up seeing matches exactly what we persist.
const FINAL_MARKER = "\u0000\u0000CHAR_FINAL\u0000\u0000";

// Sentinel for errors that surface MID-stream (the HTTP status is already 200
// by then). Payload is `code\u0000message` — a classified, user-safe
// message, never the provider's raw error text. The client routes it to its
// error bar instead of rendering it as character dialogue.
const ERROR_MARKER = "\u0000\u0000CHAR_ERROR\u0000\u0000";
// Separates the code from the message inside an ERROR_MARKER payload.
const ERROR_SEP = "\u0000";

// ST-style continue nudge — the final user-role message in continue mode,
// telling the model to extend its last reply rather than answer it.
const CONTINUE_NUDGE =
  "[Continue your last message. Do not repeat any part of it — pick up " +
  "exactly where it left off, with capitalization and punctuation as if the " +
  "new text were part of the same message.]";

/**
 * Whether a failed Char-catalog backend attempt is worth failing over to the
 * next backend (decision: infra + auth + rate-limit). 5xx / 408 / 429 are
 * transient infra; 401 / 403 mean THIS credential's key is bad, so a different
 * credential may work. A 400-class request-shape error is identical on every
 * backend → fail fast (terminal), don't burn more paid attempts. Mid-stream
 * failures are never failed over — the user has already seen partial text.
 */
function isFailoverWorthy(status: number): boolean {
  if (status >= 500) return true;
  return status === 408 || status === 429 || status === 401 || status === 403;
}

/** Glue a continuation onto the existing reply: a single space, unless the new
 * text opens with punctuation that binds to the previous word. */
function joinContinuation(base: string, next: string): string {
  const b = base.replace(/\s+$/, "");
  if (!b) return next;
  if (/^[,.;:!?)\]}…]/.test(next)) return b + next;
  return `${b} ${next}`;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ChatRequest {
  characterId?: string;
  /** Specific chat session to use. Defaults to the character's active chat. */
  chatId?: string;
  /** When provided we'll persist this as the next user turn. Pass null/empty
   * to "regenerate" — reuse the existing history without appending. */
  message?: string;
  userName?: string;
  /** ST-style swipe: regenerate the LAST character reply as a new alternative.
   * The prompt is composed without that reply, and the generated text is
   * appended to its swipes (activating it) instead of replacing it or adding a
   * new turn. Mutually exclusive with `message`. */
  swipe?: boolean;
  /** ST-style continue: extend the LAST character reply in place. The prompt
   * keeps the full history (that reply included) plus a nudge to pick up where
   * it left off; the generated text is glued onto the reply (and its active
   * swipe), never appended as a new turn. Mutually exclusive with `message`
   * and `swipe`. */
  continue?: boolean;
  /** Set true to return the composed prompt and skip the model call. */
  dryRun?: boolean;
  /** Dev/test only: synthetic usage for the fake-inference seam. Honoured ONLY
   * when isFakeInferenceEnabled() (NODE_ENV !== "production" AND the flag set);
   * completely ignored in production. Lets a test drive a precise debit. */
  fakeInference?: FakeInferenceOverride;
}

interface SseDelta {
  choices?: Array<{
    delta?: { content?: string };
    message?: { content?: string };
    text?: string;
  }>;
  // Final chunk when stream_options.include_usage is honoured: empty choices
  // plus the provider's exact token accounting (includes hidden reasoning
  // tokens for o-series/thinking models, which a text estimate can't see).
  // `cost` is OpenRouter's own billed amount in USD (with usage:{include:true}).
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
  };
  error?: { message?: string };
}

/**
 * Provider-reported usage, when the source appended a usage chunk. `costUsd` is
 * present only when the provider reported its own billed cost (OpenRouter) — we
 * record that verbatim instead of estimating from the price table.
 */
function extractUsage(
  payload: SseDelta
): { promptTokens: number; completionTokens: number; costUsd: number | null } | null {
  const u = payload.usage;
  if (!u) return null;
  const p = u.prompt_tokens;
  const c = u.completion_tokens;
  if (typeof p !== "number" || typeof c !== "number") return null;
  if (!Number.isFinite(p) || !Number.isFinite(c)) return null;
  const costUsd =
    typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0
      ? u.cost
      : null;
  return { promptTokens: p, completionTokens: c, costUsd };
}

function extractDeltaText(payload: SseDelta): string {
  const choice = payload.choices?.[0];
  if (!choice) return "";
  return choice.delta?.content ?? choice.message?.content ?? choice.text ?? "";
}

export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: ChatRequest;
  try {
    body = (await req.json()) as ChatRequest;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { characterId, chatId, message, dryRun } = body;
  const swipe = body.swipe === true;
  const continueTurn = body.continue === true;
  if (!characterId) {
    return NextResponse.json({ error: "characterId required" }, { status: 400 });
  }
  if (swipe && continueTurn) {
    return NextResponse.json(
      { error: "swipe and continue are mutually exclusive" },
      { status: 400 }
    );
  }

  // Per-user rate limit on inference. The wallet caps managed SPEND, but nothing
  // else caps request RATE (and BYOK users have no wallet brake) — so a single
  // account could hammer the provider/infra. Admins are exempt; the dry-run
  // prompt inspector is exempt (dev/test surface, fires in bulk from harnesses).
  if (!dryRun) {
    const session = await getSession();
    if ((session?.user as { role?: string } | undefined)?.role !== "admin") {
      const rl = await checkChatRateLimit(userId);
      if (!rl.ok) {
        const msg =
          rl.scope === "day"
            ? "You've reached today's message limit. Please try again later."
            : "You're sending messages too fast — wait a moment and try again.";
        return NextResponse.json(
          { error: msg, code: "rate_limited", retryAfterSec: rl.retryAfterSec },
          { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
        );
      }
    }
  }

  // The dry-run path returns the FULLY composed prompt — system prompt,
  // jailbreak, persona, character internals, recalled memories. That's an
  // authoring/debug surface, not something the chat UI needs, so it's off
  // unless explicitly enabled. Without this gate any caller could dump every
  // character's hidden prompt by POSTing {dryRun:true}.
  if (dryRun && process.env.CHAR_PROMPT_INSPECTOR !== "1") {
    return NextResponse.json(
      { error: "Prompt inspector is disabled. Set CHAR_PROMPT_INSPECTOR=1 to enable." },
      { status: 403 }
    );
  }

  const [character, persona, settings, characterBooks] = await Promise.all([
    getCharacter(userId, characterId),
    getActivePersona(userId),
    readEffectiveSettings(userId),
    lorebooksForCharacter(userId, characterId),
  ]);

  if (!character) {
    return NextResponse.json({ error: "Character not found" }, { status: 404 });
  }

  // NSFW age gate: chatting with an 18+ character requires a verified-adult
  // session (derived from the stored birthdate, never the request). This is the
  // authoritative block — the Discover/chat-page UI hides these from minors, but
  // a hand-crafted POST still can't get a reply for a mature character.
  if (characterIsNsfw(character) && !(await viewerIsAdult())) {
    return NextResponse.json(
      { error: "This character is marked 18+ and isn't available on your account.", code: "nsfw_age_restricted" },
      { status: 403 }
    );
  }

  // Managed inference (Char catalog: char's own server-side credentials +
  // prepaid wallet) vs BYOK. A turn is managed iff the user picked the "char"
  // provider AND the chosen branded model resolves in the admin catalog — all
  // server-resolved, never from the request body. When managed we gate on the
  // wallet, route through the catalog's backends, and bill at the branded price;
  // BYOK skips all of that. A "char" source whose model is unknown/disabled, or
  // a catalog that isn't configured, is a misconfiguration → 503.
  const charModel: CharModel | null =
    settings.connection.source === "char"
      ? await resolveCatalogModel(settings.connection.model)
      : null;
  const isManaged = charModel !== null;
  if (settings.connection.source === "char" && !charModel && !dryRun) {
    const code = (await isCharCatalogEnabled()) ? "managed_model_unavailable" : "managed_unconfigured";
    return NextResponse.json(
      { error: messageForCode("backend_unreachable"), code },
      { status: 503 }
    );
  }

  // The active persona may reference a lorebook by name or id (ST's
  // persona→world binding). Merge it into the scan set — entries still go
  // through the same keyword matching and WI token budget as every other book —
  // unless character linkage / global-enable already pulled it in.
  const personaBook = await lorebookByRef(userId, persona?.lorebook);
  const { lorebooks } = mergePersonaLorebook(characterBooks, personaBook);

  // Resolve the chat session: explicit chatId wins, otherwise active chat.
  let chat = chatId
    ? await readChatById(userId, chatId)
    : await getOrCreateActiveChat(userId, characterId);
  if (!chat) {
    return NextResponse.json({ error: "Chat session not found" }, { status: 404 });
  }
  if (chat.characterId !== characterId) {
    return NextResponse.json(
      { error: "Chat session does not belong to this character" },
      { status: 400 }
    );
  }

  // Per-chat author's note wins over the settings default (ST parity: the note
  // travels with the chat; settings only provide the fallback). Position/depth/
  // role still come from settings either way.
  if (chat.authorsNote.trim()) {
    settings.authorsNote = chat.authorsNote;
  }

  // Append the new user turn before composing — so it's part of the history.
  // Dry-run requests don't mutate the persisted chat — they only preview.
  if (message && message.trim()) {
    if (swipe || continueTurn) {
      return NextResponse.json(
        { error: "swipe/continue cannot include a new message" },
        { status: 400 }
      );
    }
    if (dryRun) {
      chat.messages.push({ role: "user", content: message.trim(), at: Date.now() });
    } else {
      chat = await appendMessage(userId, chat.id, {
        role: "user",
        content: message.trim(),
      });
    }
  }

  // Swipe mode regenerates the LAST character reply as a new alternative: the
  // prompt must be composed as if that reply hadn't been written yet, so every
  // downstream consumer (summariser, vector memory, composer) works off the
  // history WITHOUT it. The reply being swiped keeps its place in the file —
  // the generated text lands as a new swipe on it, never as a new turn.
  const swipeIndex = chat.messages.length - 1;
  if (swipe) {
    const last = chat.messages[swipeIndex];
    if (!last || last.role !== "character") {
      return NextResponse.json(
        { error: "Nothing to swipe — the last message is not a character reply" },
        { status: 400 }
      );
    }
  }
  const history = swipe ? chat.messages.slice(0, swipeIndex) : chat.messages;

  // Continue mode extends the LAST character reply in place: the prompt keeps
  // the full history (reply included) plus a final nudge to pick up where it
  // left off, and the generated text is glued onto that reply — never a new
  // turn. Capture the base text now so the persist step appends to exactly
  // what was composed against.
  const continueIndex = chat.messages.length - 1;
  const continueBase = continueTurn ? chat.messages[continueIndex] : null;
  if (continueTurn) {
    if (!continueBase || continueBase.role !== "character") {
      return NextResponse.json(
        { error: "Nothing to continue — the last message is not a character reply" },
        { status: 400 }
      );
    }
    if (continueBase.hidden) {
      return NextResponse.json(
        { error: "Cannot continue a message that is hidden from the prompt" },
        { status: 400 }
      );
    }
  }

  // === Summarise older messages if we've grown past the threshold. =========
  if (
    !dryRun &&
    settings.summaryEnabled &&
    history.length - chat.summarisedThrough > settings.summaryThreshold
  ) {
    const total = history.length;
    const keepFrom = Math.max(chat.summarisedThrough, total - settings.summaryKeepRecent);
    // Hidden messages are excluded from the prompt — keep them out of the
    // summary too, or their content would leak back in through it.
    const slice = history
      .slice(chat.summarisedThrough, keepFrom)
      .filter((m) => !m.hidden);
    if (slice.length > 0) {
      try {
        const summary = await summariseSlice({
          userId,
          characterName: character.name,
          userName: persona?.name ?? body.userName ?? "User",
          promptTemplate: settings.summaryPrompt,
          previousSummary: chat.summary,
          messages: slice,
          connection: settings.connection,
          model: settings.summaryModel || undefined,
          charModel: charModel ?? undefined,
        });
        await setSummary(userId, chat.id, summary.text, keepFrom);
        chat.summary = summary.text;
        chat.summarisedThrough = keepFrom;

        // Usage-log model + provider: a catalog turn records the BRANDED model id
        // under provider "char" (so admin breakdowns group by branded model);
        // BYOK records the real source/model. The real backend model only
        // matters for char's COGS, captured on the ledger base cost below.
        const sumModel = charModel ? charModel.id : settings.summaryModel || settings.connection.model;
        // Record the summariser inference (fire-and-forget, best-effort).
        // Prefer the provider's own billed cost (OpenRouter) over the estimate.
        const sumCost =
          summary.costUsd != null
            ? { costUsd: summary.costUsd, priceKnown: true }
            : estimateCost(sumModel, summary.promptTokens, summary.completionTokens);
        void recordUsage({
          userId,
          kind: "summary",
          provider: charModel ? "char" : settings.connection.source,
          model: sumModel,
          chatId: chat.id,
          characterId,
          characterName: character?.name ?? null,
          promptTokens: summary.promptTokens,
          completionTokens: summary.completionTokens,
          tokenSource: summary.tokenSource,
          costUsd: sumCost.costUsd,
          priceKnown: sumCost.priceKnown,
        });
        // Managed: debit the wallet for the summary too (not gated — it rides
        // along with the turn the user already passed the gate for). The charge
        // is the BRANDED price × tokens (decision A/B: all-in, no commission);
        // base cost = char's REAL backend spend, for margin. Idempotent on the
        // (chat, summarisedThrough) point so a retry can't double-charge.
        if (charModel) {
          const sumMicro = quoteFromTokensPriceMicro(
            charModel.price,
            summary.promptTokens,
            summary.completionTokens
          ).costMicro;
          const realModel = charModel.backends[0]?.model ?? charModel.id;
          const sumBaseMicro =
            summary.costUsd != null
              ? quoteFromProviderCostMicro(summary.costUsd, 0).costMicro
              : quoteFromTokensMicro(realModel, summary.promptTokens, summary.completionTokens, 0)
                  .costMicro;
          void debitWallet({
            userId,
            amountMicro: sumMicro,
            source: "summary",
            refId: `${chat.id}:${keepFrom}`,
            meta: {
              kind: "summary",
              model: charModel.id,
              realModel,
              characterId,
              baseCostMicro: sumBaseMicro,
              commissionPercent: 0,
            },
          }).catch((e) => console.warn("[billing] summary debit failed (swallowed):", e));
        }
      } catch (err) {
        console.warn("Summariser failed; carrying on without summary refresh", err);
      }
    }
  }

  // === Semantic memory: embed aged-out turns, recall the relevant ones. =====
  // Best-effort throughout — any failure here leaves `retrievedMemories` empty
  // and the chat proceeds on summary + verbatim history alone.
  let retrievedMemories: MemoryItem[] = [];
  if (settings.vectorMemoryEnabled) {
    const vecCfg = {
      source: settings.vectorMemorySource,
      model: settings.vectorMemoryModel || undefined,
    };
    const total = history.length;
    // Keep the most-recent turns out of the store until they age past the
    // protect window — they're always in context verbatim, so embedding them
    // now would just waste work and pollute recall with near-duplicates.
    const indexTarget = Math.max(0, total - settings.vectorProtectRecent);
    const userLabel = (persona?.name ?? body.userName ?? "User").trim() || "User";
    if (!dryRun && indexTarget > chat.vectorIndexedThrough) {
      const toIndex: MemoryItem[] = history
        .slice(chat.vectorIndexedThrough, indexTarget)
        .map((m, i) => ({ m, index: chat.vectorIndexedThrough + i }))
        // Hidden messages stay out of the vector store — recall would
        // resurface what "exclude from prompt" promised to keep out.
        .filter(({ m }) => !m.hidden)
        .map(({ m, index }) => ({
          index,
          // Embed with the speaker so recall preserves who said what.
          text: `${m.role === "user" ? userLabel : character.name}: ${m.content}`,
        }));
      const ok = await insertMessages(userId, chat.id, toIndex, vecCfg, settings.connection);
      if (ok) await setVectorIndexed(userId, chat.id, indexTarget).catch(() => {});
    }

    if (settings.vectorRetrieveTopK > 0) {
      // Hybrid recall: fuse two searches so the conversation never drifts out of
      // context. Query A = the recent window (keeps recall anchored to what's
      // happening now, and lets surrounding turns disambiguate a vague last
      // line like "what about that?"). Query B = the latest user message alone
      // (guarantees a topic pivot back to an earlier thread is surfaced even
      // when the recent turns are off-topic). RRF merges them by rank.
      const visibleHistory = history.filter((m) => !m.hidden);
      const contextQuery = visibleHistory
        .slice(-settings.vectorQueryMessageCount)
        .map((m) => m.content)
        .join("\n");
      const lastUser = [...visibleHistory].reverse().find((m) => m.role === "user");
      const queries = [contextQuery];
      if (lastUser?.content.trim() && lastUser.content !== contextQuery) {
        queries.push(lastUser.content);
      }
      const perQuery = settings.vectorRetrieveTopK * 2;
      const lists = await Promise.all(
        queries.map((q) =>
          queryMemory(userId, chat.id, q, perQuery, settings.vectorScoreThreshold, vecCfg, settings.connection)
        )
      );
      const recallCutoff = total - settings.vectorProtectRecent;
      retrievedMemories = fuseByRRF(lists)
        .filter((m) => m.index < recallCutoff)
        .slice(0, settings.vectorRetrieveTopK);
    }
  }

  // Load the real tokenizer for the active model so the composer's budget
  // math is exact (unknown models keep the char/4 heuristic).
  await preloadTokenizer(settings.connection.model);

  // Imported cards are untrusted for prompt overrides — the composer demotes
  // their system_prompt/PHI so they can't replace the operator prompt or take
  // the jailbreak slot. Cards authored here aren't in the registry → trusted.
  const cardOverridesTrusted = !(await isImported(userId, characterId));

  // Completion cap for this turn: a user's maxTokens has no hard upper bound, so
  // clamp it to the context budget. Used for the reply reservation, the reserve
  // ceiling, and the provider's max_tokens so all three agree (see
  // effectiveMaxCompletion). Not the over-spend defense — the reserve gate is.
  const effMaxTokens = effectiveMaxCompletion(
    settings.connection.maxTokens,
    settings.maxContextTokens
  );

  const composed = compose({
    character,
    persona,
    settings,
    lorebooks,
    history,
    summary: chat.summary,
    summarisedThrough: chat.summarisedThrough,
    maxContextTokens: settings.maxContextTokens,
    reservedReplyTokens: effMaxTokens,
    retrievedMemories,
    userNameOverride: body.userName,
    model: settings.connection.model,
    cardOverridesTrusted,
  });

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

  const model = settings.connection.model;

  // === Pre-flight reserve gate (managed inference only). ====================
  // Estimate the turn's MAXIMUM possible cost (prompt tokens at the input rate +
  // the full completion cap at the output rate, + commission) and hold it
  // against the wallet. If available credit can't cover the ceiling, BLOCK the
  // request before any stream starts. Reserving the ceiling guarantees a started
  // stream can always finish; the unused reserve is released at settle.
  let reserveId: string | null = null;
  if (isManaged && charModel) {
    const promptTokens = estimateMessagesTokens(composed.messages, model);
    // Reserve the MAXIMUM at the BRANDED all-in price (decision A/B: the user
    // pays the catalog price regardless of which backend serves, so the hold is
    // backend-independent). priceKnown is always true — the admin set the price.
    const maxQuote = quoteMaxFromPriceMicro(charModel.price, promptTokens, effMaxTokens);
    const reservation = await reserveForTurn({
      userId,
      maxCostMicro: maxQuote.costMicro,
      priceKnown: maxQuote.priceKnown,
      model,
      chatId: chat.id,
    });
    if (!reservation.ok) {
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
    reserveId = reservation.reserveId;
  }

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
  // way we end with a streamable 200 in `upstreamResp`, or `terminalError` set.
  let upstreamResp: Response | null = null;
  let terminalError: { message: string; code: string; status: number } | null = null;
  // Which catalog backend actually served (after failover) — for the ledger's
  // COGS attribution. Null for BYOK.
  let servedBackend: { model: string; credential: string } | null = null;

  if (charModel) {
    const config = isFakeInferenceEnabled() ? null : await loadCharConfig();
    const backends = charModel.backends;
    for (let i = 0; i < backends.length; i++) {
      const backend = backends[i];
      const hasNext = i < backends.length - 1;
      const tag = `chat/generate[char:${charModel.id}#${i}]`;
      let resp: Response;
      try {
        if (isFakeInferenceEnabled()) {
          // Dev/test seam: fake ONLY the provider HTTP response, per attempt —
          // the first `failFirst` attempts come back non-ok so the REAL fallback
          // loop runs. The reserve/settle/ledger/pricing all run for real. Skips
          // stForCredential so no managed ST account is needed.
          resp = fakeChatStreamResponse(resolveFakeConfig(body.fakeInference), i);
        } else {
          const cred = getCredentialFrom(config!, backend.credential);
          const attemptConn = resolveBackendConnection(
            settings.connection,
            cred,
            backend,
            effMaxTokens,
            charModel.defaultSampling
          );
          const payload = buildGenerateBody(attemptConn, {
            messages: composed.messages,
            stream: true,
            stop,
          });
          if (nativeInference()) {
            // Phase 2: call the provider directly. The managed key lives in the
            // catalog credential (char-models.yaml), not in an ST account. No
            // abort signal: the route drains the stream to persist the full reply
            // even after a client disconnect — tying it to req.signal would regress that.
            resp = await streamNativeGenerate(attemptConn, payload, cred.apiKey);
          } else {
            const stc = await stForCredential(cred);
            resp = await stc.fetch("/api/backends/chat-completions/generate", {
              method: "POST",
              body: payload,
            });
          }
        }
      } catch (err) {
        // Transport failure (DNS/timeout/reset, or a credential that failed to
        // provision) — worth failing over to the next backend.
        logUpstreamError(tag, null, err);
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
        logUpstreamError(tag, resp.status, detail);
        if (isFailoverWorthy(resp.status) && hasNext) continue;
        const friendly = classifyUpstreamError(resp.status, detail);
        terminalError = {
          message: friendly.message,
          code: friendly.code,
          status: resp.status === 200 ? 502 : resp.status,
        };
        break;
      }
      upstreamResp = resp; // streamable 200 — done
      servedBackend = { model: backend.model, credential: backend.credential };
      break;
    }
  } else {
    // BYOK: the user's own key on their own ST account, single attempt.
    const genConnection = { ...settings.connection, maxTokens: effMaxTokens };
    const generatePayload = buildGenerateBody(genConnection, {
      messages: composed.messages,
      stream: true,
      stop,
    });
    try {
      let resp: Response;
      if (nativeInference()) {
        // Phase 2: call the provider directly with the user's own key, read raw
        // from the char secret store (Phase 1). Null for keyless/proxied sources.
        const secretKey = getProvider(genConnection.source)?.secretKey ?? "";
        const apiKey = secretKey ? await readSecretValue(userId, secretKey) : null;
        // No abort signal — see the managed branch: drain-to-persist must outlive
        // the client connection.
        resp = await streamNativeGenerate(genConnection, generatePayload, apiKey);
      } else {
        const stc = await stForCurrentUser(userId);
        resp = await stc.fetch("/api/backends/chat-completions/generate", {
          method: "POST",
          body: generatePayload,
        });
      }
      if (!resp.ok || !resp.body) {
        const detail = await resp.text().catch(() => "");
        logUpstreamError("chat/generate", resp.status, detail);
        const friendly = classifyUpstreamError(resp.status, detail);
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
      logUpstreamError("chat/generate", null, err);
      terminalError = {
        message: messageForCode("backend_unreachable"),
        code: "backend_unreachable",
        status: 502,
      };
    }
  }

  if (!upstreamResp) {
    // No backend produced a streamable response. Nothing streamed, so the hold
    // is released — the credit returns to available and the user isn't charged.
    if (reserveId) await releaseReserve(userId, reserveId).catch(() => {});
    const e = terminalError ?? {
      message: messageForCode("backend_unreachable"),
      code: "backend_unreachable",
      status: 502,
    };
    return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
  }
  const upstream: Response = upstreamResp;

  const chatIdForPersist = chat.id;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      const reader = upstream.body!.getReader();
      // Server-observed generation timing. streamStart is "we began reading the
      // model's response body" (headers already received), firstTokenAt is the
      // first content delta, streamEnd is set in finally. TTFT = first − start
      // captures the model's prefill wait; duration = end − start is total wall
      // time. All best-effort observability — never gates the response.
      const streamStart = Date.now();
      let firstTokenAt: number | null = null;
      let buffer = "";
      let finished = false;
      let assembled = "";
      // Provider's exact token counts (and billed cost, on OpenRouter), if the
      // source appended a usage chunk. Stays null for sources that don't honour
      // stream_options.include_usage — we fall back to a tokenizer estimate.
      let providerUsage:
        | { promptTokens: number; completionTokens: number; costUsd: number | null }
        | null = null;
      // True once the client has disconnected. We stop forwarding bytes but
      // keep draining the model stream so the FULL reply is still persisted.
      let clientGone = false;

      const emit = (text: string) => {
        if (!text || clientGone) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          // The client disconnected and the controller is closed. Don't abort
          // — keep reading upstream below so the assistant turn is saved whole.
          clientGone = true;
        }
      };

      try {
        while (!finished) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let sepIdx;
          while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
            const rawEvent = buffer.slice(0, sepIdx);
            buffer = buffer.slice(sepIdx + 2);

            const dataLines = rawEvent
              .split("\n")
              .filter((l) => l.startsWith("data:"))
              .map((l) => l.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            const data = dataLines.join("\n");
            if (data === "[DONE]") {
              finished = true;
              break;
            }
            try {
              const json = JSON.parse(data) as SseDelta;
              if (json.error?.message) {
                // Provider errors mid-stream carry raw text (key fragments,
                // request IDs). Log it; send the client a classified message
                // through the error channel, not as character dialogue.
                logUpstreamError("chat/stream", null, json.error.message);
                const friendly = classifyUpstreamError(null, json.error.message);
                emit(ERROR_MARKER + friendly.code + ERROR_SEP + friendly.message);
                finished = true;
                break;
              }
              // The usage chunk arrives last with empty choices, so this never
              // collides with a content delta. Take the latest if repeated.
              const usage = extractUsage(json);
              if (usage) providerUsage = usage;
              const delta = extractDeltaText(json);
              if (delta) {
                if (firstTokenAt === null) firstTokenAt = Date.now();
                assembled += delta;
                emit(delta);
              }
            } catch {
              // skip non-JSON heartbeats/comments
            }
          }
        }
      } catch (err) {
        logUpstreamError("chat/stream", null, err);
        emit(
          ERROR_MARKER +
            "provider_down" +
            ERROR_SEP +
            "The connection to the model was interrupted. Try regenerating the reply."
        );
      } finally {
        const streamEnd = Date.now();
        // Apply SillyTavern-style cleanup to the finished reply: cut the model
        // off where it starts writing the user's turn, strip leaked speaker
        // labels, drop a dangling half-sentence. Fall back to the raw text if
        // cleanup somehow empties an otherwise non-empty reply.
        const cleaned =
          cleanResponse(assembled, {
            charName: character.name,
            userName: composed.userName,
            trimIncompleteSentences: settings.trimIncompleteSentences,
            collapseNewlines: settings.collapseNewlines,
            stopStrings: stop,
          }) || assembled.trim();

        // Persist the assistant turn FIRST, before touching the controller. A
        // disconnected client leaves the controller closed, so controller.close()
        // throws here — doing it before the append would skip the append and
        // silently drop the reply (the exact "messages not stored" bug).
        // Continue mode glues the new text onto the existing reply — the
        // joined whole is what gets persisted and what the client shows.
        const finalText =
          continueTurn && continueBase
            ? joinContinuation(continueBase.content, cleaned)
            : cleaned;
        // The exact message + swipe slot this generation produced, derived from
        // the persisted chat so the usage row can point back at it (per-message
        // export). Null when persistence failed or the message predates ids.
        let producedMessageId: string | null = null;
        let producedSwipeId: number | null = null;
        if (cleaned) {
          // Swipe mode: the new text joins the existing reply's alternatives
          // (and becomes active) instead of appending a new turn. Continue
          // mode rewrites the reply in place (editMessage keeps the active
          // swipe in sync and invalidates derived summary/vector state).
          const persist = swipe
            ? addSwipe(userId, chatIdForPersist, swipeIndex, cleaned)
            : continueTurn
              ? editMessage(userId, chatIdForPersist, continueIndex, finalText)
              : appendMessage(userId, chatIdForPersist, {
                  role: "character",
                  content: cleaned,
                } as Omit<ChatMessage, "at">);
          const persisted = await persist.catch((err) => {
            console.warn("Failed to persist assistant turn:", err);
            return null;
          });
          if (persisted) {
            // appendMessage → last message; swipe → swipeIndex; continue →
            // continueIndex. swipe_id is the active slot this generation filled.
            const idx = swipe
              ? swipeIndex
              : continueTurn
                ? continueIndex
                : persisted.messages.length - 1;
            const m = persisted.messages[idx];
            if (m) {
              producedMessageId = m.id ?? null;
              producedSwipeId = m.swipe_id ?? 0;
            }
          }
          // Hand the client the canonical cleaned text so what stays on screen
          // matches what we stored — no stale raw stream lingering until reload.
          emit(FINAL_MARKER + finalText);
        }
        try {
          if (!clientGone) controller.close();
        } catch {
          // controller already closed by a client disconnect — nothing to do.
        }
        try {
          reader.releaseLock();
        } catch {
          // reader may already be released if upstream errored.
        }

        // === Usage capture — fire-and-forget, AFTER the client is released. ==
        // No await: the stream is already closed above, so this can never delay
        // close or the client. recordUsage swallows all errors internally.
        // Runs on every termination path the finally reaches — including a
        // client disconnect (clientGone), same as the assistant-turn persist.
        if (cleaned) {
          // Prefer the provider's exact counts when the source returned a usage
          // chunk — that's the figure they bill, and the only source that sees
          // hidden reasoning tokens (o-series / thinking models). Otherwise
          // estimate: prompt tokens are exact (preloadTokenizer ran before
          // compose; composed.messages is the array actually sent, continue
          // nudge included), and completion counts `assembled` — the raw text
          // the model generated THIS call (not `cleaned`, which strips text the
          // provider still generated and billed; not the continue base, which
          // isn't in `assembled`). This keeps the estimate close to the bill.
          const promptTokens = providerUsage
            ? providerUsage.promptTokens
            : estimateMessagesTokens(composed.messages, model);
          const completionTokens = providerUsage
            ? providerUsage.completionTokens
            : estimateTokens(assembled, model);
          // Prefer the provider's OWN billed cost (OpenRouter usage.cost) — exact
          // and inclusive of cache discounts / reasoning / tiers. Else estimate
          // from the price table.
          const cost =
            providerUsage?.costUsd != null
              ? { costUsd: providerUsage.costUsd, priceKnown: true }
              : estimateCost(model, promptTokens, completionTokens);
          void recordUsage({
            userId,
            kind: "chat",
            // A catalog turn logs the BRANDED model under provider "char" so
            // admin breakdowns group by branded model; BYOK logs the real source.
            provider: charModel ? "char" : settings.connection.source,
            model,
            chatId: chatIdForPersist,
            messageId: producedMessageId,
            swipeId: producedSwipeId,
            characterId,
            characterName: character?.name ?? null,
            promptTokens,
            completionTokens,
            tokenSource: providerUsage ? "provider" : "estimated",
            ttftMs: firstTokenAt !== null ? firstTokenAt - streamStart : null,
            generationDurationMs: streamEnd - streamStart,
            costUsd: cost.costUsd,
            priceKnown: cost.priceKnown,
          });
          // Managed: settle the reserve — debit the ACTUAL cost and release the
          // unused portion of the hold. Idempotent on reserveId. The charge is
          // the BRANDED all-in price × tokens (decision A/B), independent of
          // which backend served; base cost = char's REAL backend spend (the
          // provider's own billed figure when present), so per-turn margin =
          // actual − base stays exact on the ledger row.
          if (charModel && reserveId) {
            const actualMicro = quoteFromTokensPriceMicro(
              charModel.price,
              promptTokens,
              completionTokens
            ).costMicro;
            const realModel = servedBackend?.model ?? charModel.backends[0]?.model ?? charModel.id;
            const baseMicro =
              providerUsage?.costUsd != null
                ? quoteFromProviderCostMicro(providerUsage.costUsd, 0).costMicro
                : quoteFromTokensMicro(realModel, promptTokens, completionTokens, 0).costMicro;
            void settleTurn({
              userId,
              reserveId,
              actualCostMicro: actualMicro,
              meta: {
                model: charModel.id,
                realModel,
                credential: servedBackend?.credential ?? null,
                chatId: chatIdForPersist,
                characterId,
                baseCostMicro: baseMicro,
                commissionPercent: 0,
              },
            })
              .then(() => maybeNotifyLowBalance(userId))
              .catch((e) => console.warn("[billing] settle failed (swallowed):", e));
          }
        } else if (isManaged && reserveId) {
          // No billable output (empty/aborted before any text) — release the
          // hold so the reserved credit returns to available immediately.
          void releaseReserve(userId, reserveId).catch(() => {});
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
