// Request-context builder for a chat turn — parse, authorise, load, and resolve
// everything the turn needs BEFORE composing/inferring. Lifted verbatim
// (behavior-preserving) out of the top of api/chat/route.ts's POST.
//
// Unlike the other chat-* modules this one is deliberately HTTP-coupled: it owns
// every can-fail precondition (validation, rate limit, dry-run gate, NSFW gate,
// managed misconfig, chat ownership, swipe/continue guards) and returns the
// user-facing error response for each. The route stays a thin orchestrator:
//   const prep = await prepareChatTurn(req, userId);
//   if (!prep.ok) return prep.response;
//   const { ... } = prep.ctx;   // run the turn
//
// All side effects of the original preamble are preserved: the per-chat
// author's-note override, the persisted (or dry-run-only) user-turn append, and
// the swipe/continue history setup.

import { z } from "zod";
import { NextResponse } from "next/server";
import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { viewerIsAdult } from "@/lib/auth/nsfw-gate";
import { checkChatRateLimit } from "@/lib/billing/chat-rate-limit";
import {
  resolveCatalogModel,
  isCharCatalogEnabled,
  type CharModel,
} from "@/lib/billing/char-catalog";
import { type FakeInferenceOverride } from "@/lib/billing/fake-inference";
import {
  getCharacter,
  getCharacterSnapshot,
  characterIsNsfw,
  type Character,
} from "@/lib/characters/characters";
import {
  appendMessage,
  getOrCreateActiveChat,
  readChatById,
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
import { readEffectiveSettings, type AppSettings } from "@/lib/settings/settings";
import { isManagedSource } from "@/lib/connection/providers";
import { resolveEffectiveSampling } from "@/lib/inference/sampling";
import { messageForCode } from "@/lib/inference/upstream-error";
import { readJsonBody } from "@/lib/validation";
import { truthyEnv } from "@/lib/env-flags";
import { MAX_MESSAGE_CHARS } from "@/lib/text-limits";

const ChatRequestSchema = z.object({
  characterId: z.string().optional(),
  /** Specific chat session to use. Defaults to the character's active chat. */
  chatId: z.string().optional(),
  /** When provided we'll persist this as the next user turn. Pass null/empty
   * to "regenerate" — reuse the existing history without appending.
   *
   * Capped at the one shared message-prose ceiling (§11.21). This is the
   * "is this input insane?" guard — it does NOT replace the composer's
   * per-turn clamp, which answers the different question "does this fit THIS
   * model's window?". A message far under this cap can still overflow a
   * 4k-context model, and the composer is what bounds it there. */
  message: z.string().max(MAX_MESSAGE_CHARS).optional(),
  userName: z.string().optional(),
  /** ST-style swipe: regenerate the LAST character reply as a new alternative. */
  swipe: z.boolean().optional(),
  /** ST-style continue: extend the LAST character reply in place. */
  continue: z.boolean().optional(),
  /** Set true to return the composed prompt and skip the model call. */
  dryRun: z.boolean().optional(),
  /** Dev/test only: synthetic usage for the fake-inference seam (honoured only
   * when isFakeInferenceEnabled; ignored in prod). resolveFakeConfig validates it. */
  fakeInference: z.custom<FakeInferenceOverride>().optional(),
});

type ChatRequestBody = z.infer<typeof ChatRequestSchema>;

/** Everything the turn pipeline needs once the request is validated + loaded. */
interface ChatTurnContext {
  body: ChatRequestBody;
  /** The PINNED snapshot cardId the turn composes against (also what usage is
   *  logged under, keeping analytics snapshot-grained). */
  characterId: string;
  /** The character identity. Used for trust (isImported is keyed by lineage). */
  lineageId: string;
  dryRun: boolean;
  swipe: boolean;
  continueTurn: boolean;
  character: Character;
  persona: Persona | null;
  settings: AppSettings;
  lorebooks: Lorebook[];
  chat: ChatSession;
  charModel: CharModel | null;
  isManaged: boolean;
  /** The history the prompt is composed against (swipe drops the last reply). */
  history: ChatMessage[];
  swipeIndex: number;
  continueIndex: number;
  continueBase: ChatMessage | null;
  /** Roadmap P2 — the chat's tracked scene + whether the bound character is
   *  present in it. Loaded ONCE per turn (extraction writes post-reply, so it is
   *  stable across the route's pre-flight probe and the real compose — probe
   *  parity). Null when no scene is tracked or memory is disabled. */
  scene: { state: SceneState; charPresent: boolean } | null;
}

export type PrepareResult =
  | { ok: false; response: NextResponse }
  | { ok: true; ctx: ChatTurnContext };

/** Validate, authorise, and load a chat turn. Returns the populated context or
 * the user-facing error response for the first failing precondition. */
export async function prepareChatTurn(req: Request, userId: string): Promise<PrepareResult> {
  const parsed = await readJsonBody(req, ChatRequestSchema);
  if (!parsed.ok) return { ok: false, response: NextResponse.json({ error: parsed.error }, { status: parsed.status }) };
  const body = parsed.data;

  const { characterId, chatId, message } = body;
  const dryRun = body.dryRun === true;
  const swipe = body.swipe === true;
  const continueTurn = body.continue === true;
  if (!characterId) {
    return { ok: false, response: NextResponse.json({ error: "characterId required" }, { status: 400 }) };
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

  // characterId from the client is a lineageId (the character identity). `current`
  // resolves the lineage's live snapshot; the chat may be PINNED to an older one.
  const [current, persona, settings] = await Promise.all([
    getCharacter(userId, characterId),
    getActivePersona(userId),
    readEffectiveSettings(userId),
  ]);

  if (!current) {
    return { ok: false, response: NextResponse.json({ error: "Character not found" }, { status: 404 }) };
  }
  // Resolve the lineageId from `current` (getCharacter is tolerant of legacy
  // cardId values): lorebook attachments are re-keyed to lineageId, so querying
  // by the raw client id would miss them for a bare-cardId caller.
  const lineageId = current.id;
  const characterBooks = await lorebooksForCharacter(userId, lineageId);

  // NSFW age gate: chatting with an 18+ character requires a verified-adult
  // session (derived from the stored birthdate, never the request). This is the
  // authoritative block — the Discover/chat-page UI hides these from minors, but
  // a hand-crafted POST still can't get a reply for a mature character.
  if (characterIsNsfw(current) && !(await viewerIsAdult())) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "This character is marked 18+ and isn't available on your account.", code: "nsfw_age_restricted" },
        { status: 403 }
      ),
    };
  }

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

  // Resolve the chat session: explicit chatId wins, otherwise the active chat
  // (created/pinned to the lineage's current snapshot if none exists yet).
  let chat = chatId
    ? await readChatById(userId, chatId)
    : await getOrCreateActiveChat(userId, lineageId, current.cardId, {
        // Seed built-in canon into memory when this path is the one that first
        // creates the chat (idempotent + best-effort; skipped when it resumes one).
        seedCanon: {
          name: current.name,
          description: current.description,
          personality: current.personality,
          scenario: current.scenario,
        },
      });
  if (!chat) {
    return { ok: false, response: NextResponse.json({ error: "Chat session not found" }, { status: 404 }) };
  }
  if (chat.lineageId !== lineageId) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Chat session does not belong to this character" }, { status: 400 }),
    };
  }

  // Merge the chat's dynamic entity store as a synthetic in-memory book (no DB
  // row). It flows into compose({ lorebooks }) → selectEntries() exactly like the
  // character/global/persona books, sharing the world-info budget. Gated by the
  // user's memory setting; best-effort (a memory failure never blocks the turn).
  if (settings.memoryEnabled) {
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
  if (settings.memoryEnabled) {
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
  // role still come from settings either way.
  if (chat.authorsNote.trim()) {
    settings.authorsNote = chat.authorsNote;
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
  if (message && message.trim()) {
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
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Nothing to swipe — the last message is not a character reply" },
          { status: 400 }
        ),
      };
    }
  }
  const history = swipe ? chat.messages.slice(0, swipeIndex) : chat.messages;

  // Continue mode extends the LAST character reply in place: the prompt keeps
  // the full history (reply included) plus a final nudge to pick up where it
  // left off, and the generated text is glued onto that reply — never a new
  // turn. Capture the base text now so the persist step appends to exactly
  // what was composed against.
  const continueIndex = chat.messages.length - 1;
  const continueBase = continueTurn ? (chat.messages[continueIndex] ?? null) : null;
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
      body,
      // Usage/analytics log under the pinned snapshot cardId (snapshot-grained);
      // trust uses the lineageId.
      characterId: chat.characterId,
      lineageId,
      dryRun,
      swipe,
      continueTurn,
      character,
      persona,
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
    },
  };
}
