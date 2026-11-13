// Request-context builder for a chat turn — parse, authorise, load, and resolve
// everything the turn needs BEFORE composing/inferring. Lifted verbatim
// (behavior-preserving) out of the top of api/chat/route.ts's POST.
//
// Unlike the other chat-* modules this one is deliberately HTTP-coupled: it owns
// every can-fail precondition (validation, rate limit, dry-run gate,
// managed misconfig, chat ownership, swipe/continue guards) and returns the
// user-facing error response for each. The route stays a thin orchestrator:
//   const prep = await prepareChatTurn(req, userId);
//   if (!prep.ok) return prep.response;
//   const { ... } = prep.ctx;   // run the turn
//
// All side effects of the original preamble are preserved: the per-chat
// author's-note override, the persisted (or dry-run-only) user-turn append, and
// the swipe/continue history setup.

import { privateChatsEntitled, privatePassLapsedResponse } from "@/lib/privacy/entitlement";
import { z } from "zod";
import { NextResponse } from "next/server";
import { accountDisplayName, getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { checkChatRateLimit } from "@/lib/billing/chat-rate-limit";
import {
  catalogTokenizerId,
  forChatTurn,
  resolveCatalogModel,
  isCharCatalogEnabled,
  type CharModel,
} from "@/lib/billing/char-catalog";
import { modelMaxOutputFor, resolveReplyCap } from "@/lib/billing/reply-cap";
import { getModelCapabilities } from "@/lib/connection/model-capabilities";
import { computeContextBudget, resolveContextWindow } from "@/lib/prompts/context-budget";
import { isExactTokenizer, preloadTokenizer } from "@/lib/prompts/tokenizer";
import { type FakeInferenceOverride } from "@/lib/billing/fake-inference";
import {
  getCharacterById,
  getCharacterSnapshot,
  type Character,
} from "@/lib/characters/characters";
import {
  appendMessage,
  readChatById,
  readChatMetaById,
  type ChatMessage,
  type ChatSession,
} from "@/lib/chat/chats";
import {
  lorebookByRef,
  lorebooksForCharacter,
  mergePersonaLorebook,
} from "@/lib/lorebooks/lorebooks";
import { type Lorebook } from "@/lib/lorebooks/lorebook-types";
import {
  characterPresentInScene,
  memoryBookForTurn,
  sceneForTurn,
  type SceneState,
} from "@/lib/memory/chat-memory-entities";
import { getActivePersona } from "@/lib/personas/personas";
import { type Persona } from "@/lib/personas/persona-types";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { readEffectiveSettings, type AppSettings } from "@/lib/settings/settings";
import { isManagedSource } from "@/lib/connection/providers";
import { resolveEffectiveSampling } from "@/lib/inference/sampling";
import { messageForCode } from "@/lib/inference/upstream-error";
import { readJsonBody } from "@/lib/validation";
import { truthyEnv } from "@/lib/env-flags";
import { MAX_MESSAGE_CHARS } from "@/lib/text-limits";
import { unlockAchievement } from "@/lib/achievements/unlock";
import {
  CIPHERTEXT_IN_PROMPT_CODE,
  containsCiphertext,
  isPrivateChat,
  PrivateTurnBodySchema,
  type PrivateTurnBody,
} from "@/lib/chat/private-chat";
import { reportError } from "@/lib/report-error";
import { privateEligibility, privateRefusal } from "@/lib/inference/private-inference";
import type { ZdrIndex } from "@/lib/inference/openrouter-endpoints";

// The chat is IDENTITY, so since §10 A3/A2 it rides the path
// (`POST /api/chats/[id]/messages`) rather than the body, and the character is
// derived from it — a turn belongs to exactly one chat, and that chat already
// knows its character. The old body carried `characterId` (required) plus an
// OPTIONAL `chatId` that fell back to "the character's active chat, created if
// absent"; that fallback is what made `/api/chat` a second, quieter chat-create
// door, and it is gone.
export const ChatRequestSchema = z.object({
  /** When provided we'll persist this as the next user turn. Pass null/empty
   * to "regenerate" — reuse the existing history without appending.
   *
   * Capped at the one shared message-prose ceiling (§11.21). This is the
   * "is this input insane?" guard — it does NOT replace the composer's
   * per-turn clamp, which answers the different question "does this fit THIS
   * model's window?". A message far under this cap can still overflow a
   * 4k-context model, and the composer is what bounds it there. */
  message: z.string().max(MAX_MESSAGE_CHARS).optional(),
  // NOTE: there is deliberately no `userName` here. It used to exist as a
  // client-supplied override, no client ever sent it, and it took precedence
  // over the server's own persona lookup. The name is now resolved server-side
  // below (resolveUserName) from the active persona + the account display name.
  /** ST-style swipe: regenerate the LAST character reply as a new alternative. */
  swipe: z.boolean().optional(),
  /** ST-style continue: extend the LAST character reply in place. */
  continue: z.boolean().optional(),
  /** Set true to return the composed prompt and skip the model call. */
  dryRun: z.boolean().optional(),
  /** Dev/test only: synthetic usage for the fake-inference seam (honoured only
   * when isFakeInferenceEnabled; ignored in prod). resolveFakeConfig validates it. */
  fakeInference: z.custom<FakeInferenceOverride>().optional(),
  /** The PRIVATE turn body (`PrivateTurnBodySchema`) is refused here: a normal
   *  chat composes from its stored history, never from a client transcript. */
  transcript: z.never({ error: "This chat isn't private: send `message`, not `transcript`." }).optional(),
});

/** Everything the turn pipeline needs once the request is validated + loaded. */
interface ChatTurnContext {
  /** Dev/test only — the fake-inference override from either body shape. */
  fakeInference: FakeInferenceOverride | undefined;
  /** Private turn: the id the browser will store the reply under (metadata
   *  for usage + traces; nothing is persisted server-side). Null otherwise. */
  replyMessageId: string | null;
  /** The character IDENTITY (lineageId) that usage is logged under.
   *
   *  It used to be the pinned snapshot cardId, "keeping analytics
   *  snapshot-grained" — but nothing could consume that grain: every reader
   *  joins `usage_event.character_id` against a lineage (the usage page's name
   *  map, and `?character=<ref>`, which resolves a short ref to
   *  `character_lineage.id`). A cardId never matched either, so character names
   *  silently rendered as raw ids and the filter returned zero rows. The
   *  snapshot a turn composed against is still recoverable — the chat's
   *  `characterId` column holds it. */
  characterId: string;
  /** Same value as `characterId` above; kept because trust (isImported) reads
   *  it under this name. */
  lineageId: string;
  /** The PINNED snapshot this turn composed against, logged beside the lineage.
   *  It is the key the Discover usage fan-in joins on — a cloner chats the same
   *  shared card under their own lineage, so only the card counts them in. */
  cardId: string;
  dryRun: boolean;
  swipe: boolean;
  continueTurn: boolean;
  character: Character;
  persona: Persona | null;
  /** What `{{user}}` expands to and what the model is told the player is
   *  called — resolved once here (persona → account first name → "you") so no
   *  downstream consumer invents its own fallback. */
  userName: string;
  settings: AppSettings;
  lorebooks: Lorebook[];
  chat: ChatSession;
  charModel: CharModel | null;
  isManaged: boolean;
  /** The history the prompt is composed against (swipe drops the last reply).
   *  A PRIVATE turn's comes from the request body, and `chat` carries no
   *  messages (metadata-only read). */
  history: ChatMessage[];
  swipeIndex: number;
  continueIndex: number;
  continueBase: ChatMessage | null;
  /** Roadmap P2 — the chat's tracked scene + whether the bound character is
   *  present in it. Loaded ONCE per turn (extraction writes post-reply, so it is
   *  stable across the route's pre-flight probe and the real compose — probe
   *  parity). Null when no scene is tracked or memory is disabled. */
  scene: { state: SceneState; charPresent: boolean } | null;
  /** Private managed turn: the strict-ZDR roster the eligibility gate judged
   *  this turn on — handed to `resolveUpstream` so the call narrows on the SAME
   *  snapshot (no second memo read that could expire in between). Undefined
   *  for every other turn. */
  zdrRoster: ZdrIndex | undefined;
}

export type PrepareResult =
  | { ok: false; response: NextResponse }
  | { ok: true; ctx: ChatTurnContext };

/** Validate, authorise, and load a chat turn. Returns the populated context or
 * the user-facing error response for the first failing precondition.
 *
 * `chatId` is the INTERNAL chat id, already resolved from the route's `[id]`
 * segment under this `userId` — so by the time this runs, ownership of the chat
 * is settled and the character is whatever that chat is bound to. */
export async function prepareChatTurn(
  req: Request,
  userId: string,
  chatId: string,
  /** The chat's privacy, already read by the route's ref resolution — it picks
   *  which body this turn must carry. Re-checked against the row below. */
  isPrivate: boolean,
): Promise<PrepareResult> {
  // A private chat takes ONLY the private body (a `message` would be appended
  // as plaintext), a normal one only the normal body — both refusals are 400s
  // from the schemas (`.strict()` / the `transcript: never` key).
  let privateBody: PrivateTurnBody | null = null;
  let message: string | undefined;
  let fakeInference: FakeInferenceOverride | undefined;
  let dryRun = false;
  let swipe: boolean;
  let continueTurn: boolean;
  if (isPrivate) {
    const parsed = await readJsonBody(req, PrivateTurnBodySchema);
    if (!parsed.ok) return { ok: false, response: NextResponse.json({ error: parsed.error }, { status: parsed.status }) };
    privateBody = parsed.data;
    // What the browser supplies is the ONLY text a private turn composes from
    // that the server didn't author, so it is the only place ciphertext could
    // arrive (a browser that sent a sealed message or the sealed note). Scan
    // exactly that, before composing — not the composed prompt, where a card
    // that merely contains an envelope-shaped string would fail every turn.
    // The stored note never gets here: it is replaced by the body's below.
    if (containsCiphertext([...privateBody.transcript.map((m) => m.content), privateBody.authorsNote ?? ""])) {
      console.error(`[chat] private turn refused: ciphertext in the request transcript user=${userId}`);
      reportError("chat/private-ciphertext-in-prompt", new Error("ciphertext in a private turn's transcript"), { userId });
      return {
        ok: false,
        response: NextResponse.json(
          { error: "This message couldn't be sent. Reload the chat and try again.", code: CIPHERTEXT_IN_PROMPT_CODE },
          { status: 400 },
        ),
      };
    }
    fakeInference = privateBody.fakeInference;
    swipe = privateBody.mode === "swipe";
    continueTurn = privateBody.mode === "continue";
  } else {
    const parsed = await readJsonBody(req, ChatRequestSchema);
    if (!parsed.ok) return { ok: false, response: NextResponse.json({ error: parsed.error }, { status: parsed.status }) };
    const body = parsed.data;
    message = body.message;
    fakeInference = body.fakeInference;
    dryRun = body.dryRun === true;
    swipe = body.swipe === true;
    continueTurn = body.continue === true;
  }
  if (swipe && continueTurn) {
    return {
      ok: false,
      response: NextResponse.json({ error: "swipe and continue are mutually exclusive" }, { status: 400 }),
    };
  }

  // Per-user rate limit on inference. The wallet caps managed SPEND, but nothing
  // else caps request RATE (and BYOK users have no wallet brake) — so a single
  // account could hammer the provider/infra. Admins are exempt; the dry-run
  // prompt inspector is exempt (dev/test surface, fires in bulk from harnesses).
  if (!dryRun) {
    const session = await getSession();
    // Exempt only 2FA-satisfied admins — an un-enrolled admin doesn't keep the
    // rate-limit exemption (consistent with every other admin elevation).
    if (!isActiveAdmin(session?.user)) {
      const rl = await checkChatRateLimit(userId);
      if (!rl.ok) {
        const msg =
          rl.scope === "day"
            ? "You've reached today's message limit. Please try again later."
            : "You're sending messages too fast — wait a moment and try again.";
        return {
          ok: false,
          response: NextResponse.json(
            { error: msg, code: "rate_limited", retryAfterSec: rl.retryAfterSec },
            { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
          ),
        };
      }
    }
  }

  // The dry-run path returns the FULLY composed prompt — system prompt,
  // jailbreak, persona, character internals, recalled memories. That's an
  // authoring/debug surface, not something the chat UI needs, so it's off
  // unless explicitly enabled. Without this gate any caller could dump every
  // character's hidden prompt by POSTing {dryRun:true}.
  if (dryRun && !truthyEnv(process.env.CHAR_PROMPT_INSPECTOR)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Prompt inspector is disabled. Set CHAR_PROMPT_INSPECTOR=1 to enable." },
        { status: 403 }
      ),
    };
  }

  // The chat is the subject of this route, so it is read FIRST and the character
  // follows from it — the reverse of the old order, where a client-named
  // character decided which chat to use. `readChatById` is userId-scoped, but the
  // route already resolved the ref under this user, so a miss here means the row
  // vanished between the two reads.
  // A private chat is read as METADATA only: its rows hold ciphertext the
  // server cannot open, and the history arrives in the body instead.
  let chat = isPrivate ? await readChatMetaById(userId, chatId) : await readChatById(userId, chatId);
  if (!chat) {
    return { ok: false, response: NextResponse.json({ error: "Chat session not found" }, { status: 404 }) };
  }
  const lineageId = chat.lineageId;
  // A private chat (private-chat.ts): no server-side memory is READ for it
  // either — no memory book, no scene — and a managed turn must run on a
  // zero-data-retention route (gate below).
  const privateTurn = isPrivateChat(chat);
  // `private` never flips, so this cannot fire — but a body shape chosen on a
  // stale flag must never reach the append below.
  if (privateTurn !== isPrivate) {
    return { ok: false, response: NextResponse.json({ error: "Chat changed. Reload and try again." }, { status: 409 }) };
  }
  // The Privacy Pass (private-encrypted-chats.md §11.2): a lapsed pass makes a
  // private chat read-only — every turn mode refused here. AFTER ownership (the
  // row above is userId-scoped) and BEFORE the wallet reserve (runTurn, later),
  // so an entitled user with an empty wallet still gets `insufficient_credit`
  // and a lapsed one gets `private_pass_lapsed`, never a credit error.
  if (privateTurn && !(await privateChatsEntitled(userId))) {
    return { ok: false, response: privatePassLapsedResponse() };
  }

  // `current` resolves the lineage's live snapshot; the chat may be PINNED to an
  // older one (see getCharacterSnapshot below).
  const [current, persona, settings, accountName] = await Promise.all([
    getCharacterById(userId, lineageId),
    getActivePersona(userId),
    readEffectiveSettings(userId),
    // The fallback for `{{user}}` when no persona is active. Folded into the
    // fetch that already runs, so it costs no extra round trip.
    accountDisplayName(userId),
  ]);

  // The ONE resolution of what the model calls the player. Everything
  // downstream — the composer's {{user}} substitution, the style guard, stop
  // strings, the summariser and the entity extractor — reads this value rather
  // than re-deriving its own fallback.
  const userName = resolveUserName(persona?.name, accountName);

  if (!current) {
    return { ok: false, response: NextResponse.json({ error: "Character not found" }, { status: 404 }) };
  }
  // `?keep=chats` keeps the conversation READABLE, not continuable: the
  // character was deleted, so there is nothing left to speak as. 409 rather
  // than 404 — the chat genuinely exists and the user can still open it.
  if (current.deleted) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "This character was deleted. The conversation is read-only.", code: "character_deleted" },
        { status: 409 },
      ),
    };
  }
  const characterBooks = await lorebooksForCharacter(userId, lineageId);

  // Managed inference (Char catalog: char's own server-side credentials +
  // prepaid wallet) vs BYOK. A turn is managed iff the user picked the "char"
  // provider AND the chosen branded model resolves in the admin catalog — all
  // server-resolved, never from the request body. When managed we gate on the
  // wallet, route through the catalog's backends, and bill at the branded price;
  // BYOK skips all of that. A "char" source whose model is unknown/disabled, or
  // a catalog that isn't configured, is a misconfiguration → 503.
  const charModel: CharModel | null =
    isManagedSource(settings.connection.source)
      ? await resolveCatalogModel(settings.connection.model)
      : null;
  const isManaged = charModel !== null;
  if (isManagedSource(settings.connection.source) && !charModel && !dryRun) {
    const code = (await isCharCatalogEnabled()) ? "managed_model_unavailable" : "managed_unconfigured";
    return {
      ok: false,
      response: NextResponse.json({ error: messageForCode("backend_unreachable"), code }, { status: 503 }),
    };
  }
  // The active persona may reference a lorebook by name or id (ST's
  // persona→world binding). Merge it into the scan set — entries still go
  // through the same keyword matching and WI token budget as every other book —
  // unless character linkage / global-enable already pulled it in.
  const personaBook = await lorebookByRef(userId, persona?.lorebook);
  const { lorebooks } = mergePersonaLorebook(characterBooks, personaBook);
  // The dynamic per-chat entity store rides the SAME injection engine: it's
  // merged in as one more in-memory "memory book" below (once `chat` is known),
  // so it shares selectEntries()'s keyword matching + world-info token budget.
  // See src/lib/chat-memory-entities.ts (buildMemoryBook).

  // Merge the chat's dynamic entity store as a synthetic in-memory book (no DB
  // row). It flows into compose({ lorebooks }) → selectEntries() exactly like the
  // character/global/persona books, sharing the world-info budget. Gated by the
  // user's memory setting; best-effort (a memory failure never blocks the turn).
  if (settings.memoryEnabled && !privateTurn) {
    const memoryBook = await memoryBookForTurn(chat.id);
    if (memoryBook) lorebooks.push(memoryBook);
  }

  // Compose against the chat's PINNED snapshot — editing the character never
  // disturbs a running chat. Falls back to the current snapshot for legacy chats.
  const character =
    (await getCharacterSnapshot(userId, lineageId, chat.characterId)) ?? current;

  // Roadmap P2 — load the chat's scene snapshot and decide presence ONCE per
  // turn, against the pinned snapshot's name (what the model roleplays as).
  // Same memoryEnabled gate as the memory book; best-effort (sceneForTurn never
  // throws). characterPresentInScene fails OPEN: no scene / empty present → present.
  let scene: ChatTurnContext["scene"] = null;
  if (settings.memoryEnabled && !privateTurn) {
    const snap = await sceneForTurn(chat.id);
    if (snap) {
      scene = {
        state: snap.scene,
        charPresent: characterPresentInScene(snap.scene, character.name),
      };
    }
  }

  // Per-chat author's note wins over the settings default (ST parity: the note
  // travels with the chat; settings only provide the fallback). Position/depth/
  // role still come from settings either way. A private chat's stored note is
  // an envelope the composer must never see — the browser sends it decrypted.
  const chatNote = privateBody ? (privateBody.authorsNote ?? "") : chat.authorsNote;
  if (chatNote.trim()) {
    settings.authorsNote = chatNote;
  }

  // Effective generation sampling, resolved once here where the connection, the
  // character, and the chat are all in scope. Precedence (weakest → strongest):
  // connection (already carries the seeded managed-model default) → character
  // card → per-chat override (future). Only fields a layer sets override. Baked
  // into settings.connection so the rest of the pipeline — and both the managed
  // and BYOK inference paths — read a single resolved value.
  settings.connection = {
    ...settings.connection,
    ...resolveEffectiveSampling(settings.connection, character.sampling),
  };

  // Append the new user turn before composing — so it's part of the history.
  // Dry-run requests don't mutate the persisted chat — they only preview.
  // Never reached by a private turn (its body has no `message`; the store would
  // refuse the plaintext anyway): the browser stores its own ciphertext.
  // A private "reply" is the browser having stored the user's (encrypted)
  // message itself — the same moment for the achievement.
  let userMessageSent = privateBody?.mode === "reply";
  if (!privateTurn && message && message.trim()) {
    if (swipe || continueTurn) {
      return {
        ok: false,
        response: NextResponse.json({ error: "swipe/continue cannot include a new message" }, { status: 400 }),
      };
    }
    if (dryRun) {
      chat.messages.push({ role: "user", content: message.trim(), at: Date.now() });
    } else {
      chat = await appendMessage(userId, chat.id, {
        role: "user",
        content: message.trim(),
      });
      userMessageSent = true;
    }
  }
  // Achievement: the user's first message, AFTER the append committed.
  // Best-effort by contract — it can never fail the turn.
  if (userMessageSent) void unlockAchievement(userId, "first_message");

  // A private managed turn on a model with no zero-data-retention route is
  // refused HERE — before the wallet hold and any provider call — never
  // silently re-routed to a retaining host or another model. BYOK is the user's
  // own provider (disclosed, §11.6); dry-run calls nothing. (Slice 2: the
  // server appends nothing for a private turn, so this simply precedes the
  // reserve; the browser already stored its own encrypted message.)
  let zdrRoster: ZdrIndex | undefined;
  if (privateTurn && charModel && !dryRun) {
    const { eligibility, zdr } = await privateEligibility(charModel);
    // `unknown` (roster/catalog unreadable) fails closed too, with its own copy.
    if (eligibility !== "eligible") {
      return { ok: false, response: NextResponse.json(privateRefusal(eligibility), { status: 409 }) };
    }
    zdrRoster = zdr ?? undefined;
  }

  // Swipe mode regenerates the LAST character reply as a new alternative: the
  // prompt must be composed as if that reply hadn't been written yet, so every
  // downstream consumer (summariser, vector memory, composer) works off the
  // history WITHOUT it. The reply being swiped keeps its place in the file —
  // the generated text lands as a new swipe on it, never as a new turn.
  //
  // A PRIVATE turn's history is the request's transcript, taken as given: its
  // swipe arrives with the reply being re-rolled already dropped (nothing is
  // sliced off), and continue extends the transcript's last message. `at` is
  // unused by composition, and these messages are never stored.
  const source: ChatMessage[] = privateBody
    ? privateBody.transcript.map((m) => ({ role: m.role, content: m.content, at: 0, ...(m.hidden ? { hidden: true } : {}) }))
    : chat.messages;
  const swipeIndex = source.length - 1;
  if (swipe && !privateBody) {
    const last = source[swipeIndex];
    if (!last || last.role !== "character") {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Nothing to swipe — the last message is not a character reply" },
          { status: 400 }
        ),
      };
    }
  }
  const history = swipe && !privateBody ? source.slice(0, swipeIndex) : source;

  // Continue mode extends the LAST character reply in place: the prompt keeps
  // the full history (reply included) plus a final nudge to pick up where it
  // left off, and the generated text is glued onto that reply — never a new
  // turn. Capture the base text now so the persist step appends to exactly
  // what was composed against.
  const continueIndex = source.length - 1;
  const continueBase = continueTurn ? (source[continueIndex] ?? null) : null;
  if (continueTurn) {
    if (!continueBase || continueBase.role !== "character") {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Nothing to continue — the last message is not a character reply" },
          { status: 400 }
        ),
      };
    }
    if (continueBase.hidden) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Cannot continue a message that is hidden from the prompt" },
          { status: 400 }
        ),
      };
    }
  }

  return {
    ok: true,
    ctx: {
      fakeInference,
      replyMessageId: privateBody?.replyMessageId ?? null,
      // Usage/analytics log under the character IDENTITY — see the field doc.
      characterId: lineageId,
      lineageId,
      cardId: character.cardId,
      dryRun,
      swipe,
      continueTurn,
      character,
      persona,
      userName,
      settings,
      lorebooks,
      chat,
      charModel,
      isManaged,
      history,
      swipeIndex,
      continueIndex,
      continueBase,
      scene,
      zdrRoster,
    },
  };
}

/**
 * The context budget for the model a turn is about to call — the ONE
 * derivation the turn route and the private budget endpoint share, so the
 * numbers the browser trims by are the numbers the composer allocates with.
 *
 * C / O_max from the model about to be called: catalog (branded) → live
 * provider metadata (cached, public, no key) → static table → operator
 * fallback. O_max lets the reply reserve actually clamp on output-capped models
 * instead of assuming C. M reuses the SAME per-model reasoningReserveMultiplier
 * the billing reserve uses, so memory budgeting and the wallet hold agree.
 * Awaiting the tokenizer is load-bearing: `isExactTokenizer` is synchronous
 * and reads the map `preloadTokenizer` populates.
 */
export async function resolveTurnBudget(args: {
  settings: AppSettings;
  /** The RESOLVED catalog model (null = BYOK); `forChatTurn` is applied here. */
  catalogModel: CharModel | null;
  replyTokensOverride: number | null;
}) {
  const { settings } = args;
  // The model as THIS turn sees it: with `reasoningInChat: false` the reply
  // cap, the hold and the timeout all treat it as non-reasoning
  // (char-catalog.ts `forChatTurn`).
  const charModel = args.catalogModel ? forChatTurn(args.catalogModel) : null;
  // Item 13 SITE B — a managed turn's `settings.connection.model` is the BRANDED
  // id, which no name-sniffer recognises; resolve the real tokenizer from the
  // catalog. BYOK has no catalog → null → the connection model is sniffed.
  const turnTokenizerId = charModel ? catalogTokenizerId(charModel) : null;
  // Started together: the tokenizer read, BYOK capabilities (a managed turn has
  // the catalog and must not spend a provider round-trip), and the managed
  // model's real output limit (for "0 = model max").
  const [, byokCaps, managedMaxOutput] = await Promise.all([
    preloadTokenizer(settings.connection.model, turnTokenizerId),
    charModel ? null : getModelCapabilities(settings.connection.source, settings.connection.model),
    charModel ? modelMaxOutputFor(charModel, null) : null,
  ]);
  // `visible` is the user's reply length — the composer reserve and the
  // wallet's targetReply; `provider` is the max_tokens the model is sent.
  const replyCap = resolveReplyCap({
    userMaxTokens: settings.connection.maxTokens,
    chatOverride: args.replyTokensOverride,
    maxContextTokens: settings.maxContextTokens,
    modelMaxOutput: charModel ? managedMaxOutput : (byokCaps?.maxOutput ?? null),
    charModel,
  });
  const detected = charModel?.contextWindow ?? byokCaps?.contextWindow ?? null;
  const contextWindow = resolveContextWindow({
    detected,
    override: settings.connection.contextWindowOverride,
    fallback: settings.maxContextTokens,
  });
  const maxOutput = charModel?.contextWindow ?? byokCaps?.maxOutput ?? contextWindow;
  const contextBudget = computeContextBudget({
    contextWindow,
    maxOutput,
    targetReply: replyCap.visible,
    reasoningReserveMultiplier: charModel?.reasoningReserveMultiplier ?? 1,
    exactTokenizer: isExactTokenizer(settings.connection.model, turnTokenizerId),
  });
  return { charModel, turnTokenizerId, replyCap, detected, contextWindow, maxOutput, contextBudget };
}
