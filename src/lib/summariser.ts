import { stForCurrentUser } from "./auth/st-provision";
import type { ChatMessage } from "./chats";
import { applyTemplating } from "./templating";
import { buildGenerateBody } from "./connection";
import type { ConnectionSettings } from "./settings";

interface GenerateResponse {
  choices?: Array<{ message?: { content?: string }; text?: string }>;
  error?: { message?: string };
}

function renderMessages(messages: ChatMessage[], charName: string, userName: string): string {
  return messages
    .map((m) => {
      const speaker = m.role === "user" ? userName : charName;
      return `${speaker}: ${applyTemplating(m.content, charName, userName)}`;
    })
    .join("\n\n");
}

interface SummariseArgs {
  /** Whose ST account performs the summarisation generation call. */
  userId: string;
  characterName: string;
  userName: string;
  promptTemplate: string;
  previousSummary: string;
  messages: ChatMessage[];
  connection: ConnectionSettings;
  /** Optional model override; falls back to the connection's chat model. */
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

  const body = buildGenerateBody(args.connection, {
    model: args.model || args.connection.model,
    messages: [
      {
        role: "system",
        content:
          "You are a faithful continuity editor. Compress past roleplay events into a concise, third-person summary that preserves key facts, relationships, locations, and unresolved threads.",
      },
      { role: "user", content: userContent },
    ],
    temperature: 0.3,
    maxTokens: 600,
    stream: false,
  });

  const st = await stForCurrentUser(args.userId);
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
