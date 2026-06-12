import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { getCharacter } from "@/lib/characters";
import { isImported } from "@/lib/character-trust";
import { getActivePersona } from "@/lib/personas";
import { readEffectiveSettings } from "@/lib/settings";
import { lorebookByRef, lorebooksForCharacter } from "@/lib/lorebooks";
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
import { estimateCost } from "@/lib/usage-pricing";
import { summariseSlice } from "@/lib/summariser";
import {
  insertMessages,
  queryMemory,
  fuseByRRF,
  type MemoryItem,
} from "@/lib/vector-memory";
import { buildGenerateBody } from "@/lib/connection";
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
const FINAL_MARKER = "\u0000\u0000LOOB_FINAL\u0000\u0000";

// Sentinel for errors that surface MID-stream (the HTTP status is already 200
// by then). Payload is `code\u0000message` — a classified, user-safe
// message, never the provider's raw error text. The client routes it to its
// error bar instead of rendering it as character dialogue.
const ERROR_MARKER = "\u0000\u0000LOOB_ERROR\u0000\u0000";
// Separates the code from the message inside an ERROR_MARKER payload.
const ERROR_SEP = "\u0000";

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
}

interface SseDelta {
  choices?: Array<{
    delta?: { content?: string };
    message?: { content?: string };
    text?: string;
  }>;
  error?: { message?: string };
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

  // The dry-run path returns the FULLY composed prompt — system prompt,
  // jailbreak, persona, character internals, recalled memories. That's an
  // authoring/debug surface, not something the chat UI needs, so it's off
  // unless explicitly enabled. Without this gate any caller could dump every
  // character's hidden prompt by POSTing {dryRun:true}.
  if (dryRun && process.env.LOOB_PROMPT_INSPECTOR !== "1") {
    return NextResponse.json(
      { error: "Prompt inspector is disabled. Set LOOB_PROMPT_INSPECTOR=1 to enable." },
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

  // The active persona may reference a lorebook by name or id (ST's
  // persona→world binding). Merge it into the scan set — entries still go
  // through the same keyword matching and WI token budget as every other book —
  // unless character linkage / global-enable already pulled it in.
  const personaBook = await lorebookByRef(userId, persona?.lorebook);
  const lorebooks =
    personaBook && !characterBooks.some((b) => b.id === personaBook.id)
      ? [...characterBooks, personaBook]
      : characterBooks;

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
        });
        await setSummary(userId, chat.id, summary.text, keepFrom);
        chat.summary = summary.text;
        chat.summarisedThrough = keepFrom;

        // Record the summariser inference (fire-and-forget, best-effort).
        const sumModel = settings.summaryModel || settings.connection.model;
        const sumCost = estimateCost(sumModel, summary.promptTokens, summary.completionTokens);
        void recordUsage({
          userId,
          kind: "summary",
          provider: settings.connection.source,
          model: sumModel,
          chatId: chat.id,
          characterId,
          promptTokens: summary.promptTokens,
          completionTokens: summary.completionTokens,
          tokenSource: "estimated",
          costUsd: sumCost.costUsd,
          priceKnown: sumCost.priceKnown,
        });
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

  const composed = compose({
    character,
    persona,
    settings,
    lorebooks,
    history,
    summary: chat.summary,
    summarisedThrough: chat.summarisedThrough,
    maxContextTokens: settings.maxContextTokens,
    reservedReplyTokens: settings.connection.maxTokens,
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

  const generatePayload = buildGenerateBody(settings.connection, {
    messages: composed.messages,
    stream: true,
    stop,
  });

  let upstream: Response;
  try {
    const stc = await stForCurrentUser(userId);
    upstream = await stc.fetch("/api/backends/chat-completions/generate", {
      method: "POST",
      body: generatePayload,
    });
  } catch (err) {
    // The raw error names internal hosts/ports — log it, tell the user the
    // backend is unreachable without describing the plumbing.
    logUpstreamError("chat/generate", null, err);
    return NextResponse.json(
      { error: messageForCode("backend_unreachable"), code: "backend_unreachable" },
      { status: 502 }
    );
  }

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    logUpstreamError("chat/generate", upstream.status, detail);
    // Classify instead of forwarding: an expired key shouldn't read as a bare
    // "400" — and the raw body (request IDs, endpoints, echoed headers) stays
    // in the server log.
    const friendly = classifyUpstreamError(upstream.status, detail);
    return NextResponse.json(
      { error: friendly.message, code: friendly.code },
      { status: upstream.status === 200 ? 502 : upstream.status }
    );
  }

  const chatIdForPersist = chat.id;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      const reader = upstream.body!.getReader();
      let buffer = "";
      let finished = false;
      let assembled = "";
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
              const delta = extractDeltaText(json);
              if (delta) {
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
          await persist.catch((err) => {
            console.warn("Failed to persist assistant turn:", err);
          });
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
          // Prompt tokens are exact: preloadTokenizer(model) ran before compose,
          // and composed.messages is the exact array sent to the model (continue
          // nudge included). Completion counts `cleaned` — the NEW text only —
          // so continue mode doesn't re-bill the base reply it extends.
          const model = settings.connection.model;
          const promptTokens = estimateMessagesTokens(composed.messages, model);
          const completionTokens = estimateTokens(cleaned, model);
          const cost = estimateCost(model, promptTokens, completionTokens);
          void recordUsage({
            userId,
            kind: "chat",
            provider: settings.connection.source,
            model,
            chatId: chatIdForPersist,
            characterId,
            promptTokens,
            completionTokens,
            tokenSource: "estimated",
            costUsd: cost.costUsd,
            priceKnown: cost.priceKnown,
          });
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
