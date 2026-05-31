import { st } from "./st";
import type { ChatMessage } from "./chats";
import { applyTemplating } from "./templating";

interface GenerateBody {
  chat_completion_source: string;
  model: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  temperature: number;
  max_tokens: number;
  stream: boolean;
}

interface GenerateResponse {
  choices?: Array<{ message?: { content?: string }; text?: string }>;
  error?: { message?: string };
}

const COMPLETION_SOURCE = process.env.ST_COMPLETION_SOURCE ?? "openrouter";
const DEFAULT_MODEL = process.env.ST_MODEL ?? "openai/gpt-4o-mini";

function renderMessages(messages: ChatMessage[], charName: string, userName: string): string {
  return messages
    .map((m) => {
      const speaker = m.role === "user" ? userName : charName;
      return `${speaker}: ${applyTemplating(m.content, charName, userName)}`;
    })
    .join("\n\n");
}

interface SummariseArgs {
  characterName: string;
  userName: string;
  promptTemplate: string;
  previousSummary: string;
  messages: ChatMessage[];
  model?: string;
}

/**
 * Produce a refreshed running summary covering the given conversation slice.
 * `previousSummary` (if any) is folded in so the new summary supersedes it.
 */
export async function summariseSlice(args: SummariseArgs): Promise<string> {
  const { characterName, userName, promptTemplate, previousSummary, messages } = args;
  const instructions = applyTemplating(promptTemplate, characterName, userName);

  const transcript = renderMessages(messages, characterName, userName);
  const prior = previousSummary.trim()
    ? `### Previous summary (rewrite & extend, do not lose facts):\n${previousSummary.trim()}\n\n`
    : "";
  const userContent =
    `${prior}### New transcript to fold in:\n${transcript}\n\n` +
    `### Task:\n${instructions}\n\nReturn only the updated summary text, no preface.`;

  const body: GenerateBody = {
    chat_completion_source: COMPLETION_SOURCE,
    model: args.model || DEFAULT_MODEL,
    messages: [
      {
        role: "system",
        content:
          "You are a faithful continuity editor. Compress past roleplay events into a concise, third-person summary that preserves key facts, relationships, locations, and unresolved threads.",
      },
      { role: "user", content: userContent },
    ],
    temperature: 0.3,
    max_tokens: 600,
    stream: false,
  };

  const res = await st.fetch("/api/backends/chat-completions/generate", {
    method: "POST",
    body,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Summariser request failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  const json = (await res.json()) as GenerateResponse;
  if (json.error) throw new Error(json.error.message ?? "Summariser error");
  const text = json.choices?.[0]?.message?.content ?? json.choices?.[0]?.text ?? "";
  return text.trim();
}
