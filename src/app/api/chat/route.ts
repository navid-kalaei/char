import { NextResponse } from "next/server";
import { st } from "@/lib/st";
import { getCharacter } from "@/lib/characters";
import { getActivePersona } from "@/lib/personas";
import { readSettings } from "@/lib/settings";
import { lorebooksForCharacter } from "@/lib/lorebooks";
import {
  appendMessage,
  getOrCreateActiveChat,
  readChatById,
  setSummary,
  type ChatMessage,
} from "@/lib/chats";
import { compose } from "@/lib/prompt-composer";
import { summariseSlice } from "@/lib/summariser";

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
  /** Set true to return the composed prompt and skip the model call. */
  dryRun?: boolean;
}

const COMPLETION_SOURCE = process.env.ST_COMPLETION_SOURCE ?? "openrouter";
const MODEL = process.env.ST_MODEL ?? "openai/gpt-4o-mini";
const MAX_TOKENS = Number(process.env.ST_MAX_TOKENS ?? 512);
const TEMPERATURE = Number(process.env.ST_TEMPERATURE ?? 0.9);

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
  let body: ChatRequest;
  try {
    body = (await req.json()) as ChatRequest;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { characterId, chatId, message, dryRun } = body;
  if (!characterId) {
    return NextResponse.json({ error: "characterId required" }, { status: 400 });
  }

  const [character, persona, settings, lorebooks] = await Promise.all([
    getCharacter(characterId),
    getActivePersona(),
    readSettings(),
    lorebooksForCharacter(characterId),
  ]);

  if (!character) {
    return NextResponse.json({ error: "Character not found" }, { status: 404 });
  }

  // Resolve the chat session: explicit chatId wins, otherwise active chat.
  let chat = chatId
    ? await readChatById(chatId)
    : await getOrCreateActiveChat(characterId);
  if (!chat) {
    return NextResponse.json({ error: "Chat session not found" }, { status: 404 });
  }
  if (chat.characterId !== characterId) {
    return NextResponse.json(
      { error: "Chat session does not belong to this character" },
      { status: 400 }
    );
  }

  // Append the new user turn before composing — so it's part of the history.
  // Dry-run requests don't mutate the persisted chat — they only preview.
  if (message && message.trim()) {
    if (dryRun) {
      chat.messages.push({ role: "user", content: message.trim(), at: Date.now() });
    } else {
      chat = await appendMessage(chat.id, {
        role: "user",
        content: message.trim(),
      });
    }
  }

  // === Summarise older messages if we've grown past the threshold. =========
  if (
    settings.summaryEnabled &&
    chat.messages.length - chat.summarisedThrough > settings.summaryThreshold
  ) {
    const total = chat.messages.length;
    const keepFrom = Math.max(chat.summarisedThrough, total - settings.summaryKeepRecent);
    const slice = chat.messages.slice(chat.summarisedThrough, keepFrom);
    if (slice.length > 0) {
      try {
        const newSummary = await summariseSlice({
          characterName: character.name,
          userName: persona?.name ?? body.userName ?? "User",
          promptTemplate: settings.summaryPrompt,
          previousSummary: chat.summary,
          messages: slice,
          model: settings.summaryModel || undefined,
        });
        await setSummary(chat.id, newSummary, keepFrom);
        chat.summary = newSummary;
        chat.summarisedThrough = keepFrom;
      } catch (err) {
        console.warn("Summariser failed; carrying on without summary refresh", err);
      }
    }
  }

  const composed = compose({
    character,
    persona,
    settings,
    lorebooks,
    history: chat.messages,
    summary: chat.summary,
    userNameOverride: body.userName,
  });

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
    });
  }

  const generatePayload = {
    chat_completion_source: COMPLETION_SOURCE,
    model: MODEL,
    messages: composed.messages,
    temperature: TEMPERATURE,
    max_tokens: MAX_TOKENS,
    stream: true,
  };

  let upstream: Response;
  try {
    upstream = await st.fetch("/api/backends/chat-completions/generate", {
      method: "POST",
      body: generatePayload,
    });
  } catch (err) {
    const messageStr = err instanceof Error ? err.message : "Unknown ST error";
    return NextResponse.json(
      { error: `Could not reach SillyTavern: ${messageStr}` },
      { status: 502 }
    );
  }

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => "");
    return NextResponse.json(
      {
        error: `ST /generate returned ${upstream.status}`,
        detail: detail.slice(0, 500),
      },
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
                emit(`\n\n[error: ${json.error.message}]`);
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
        const messageStr = err instanceof Error ? err.message : "stream error";
        emit(`\n\n[stream error: ${messageStr}]`);
      } finally {
        // Persist the assistant turn FIRST, before touching the controller. A
        // disconnected client leaves the controller closed, so controller.close()
        // throws here — doing it before the append would skip the append and
        // silently drop the reply (the exact "messages not stored" bug).
        if (assembled.trim()) {
          await appendMessage(chatIdForPersist, {
            role: "character",
            content: assembled.trim(),
          } as Omit<ChatMessage, "at">).catch((err) => {
            console.warn("Failed to persist assistant turn:", err);
          });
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
