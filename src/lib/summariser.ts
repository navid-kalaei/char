import { stForCurrentUser } from "./auth/st-provision";
import type { ChatMessage } from "./chats";
import { applyTemplating } from "./templating";
import { buildGenerateBody, type StMessage } from "./connection";
import type { ConnectionSettings } from "./settings";
import { preloadTokenizer } from "./tokenizer";
import { estimateMessagesTokens, estimateTokens } from "./tokens";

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

export interface SummariseResult {
  text: string;
  /** Exact token counts for the usage log — only the summariser knows the
   * prompt it actually built, so it counts them here. */
  promptTokens: number;
  completionTokens: number;
}

/**
 * Produce a refreshed running summary covering the given conversation slice.
 * `previousSummary` (if any) is folded in so the new summary supersedes it.
 * Returns the summary text plus token counts for the usage/audit log; the
 * caller records the usage row (it owns chat/character context).
 */
export async function summariseSlice(args: SummariseArgs): Promise<SummariseResult> {
  const { characterName, userName, promptTemplate, previousSummary, messages } = args;
  const instructions = applyTemplating(promptTemplate, characterName, userName);

  const transcript = renderMessages(messages, characterName, userName);
  const prior = previousSummary.trim()
    ? `### Previous summary (rewrite & extend, do not lose facts):\n${previousSummary.trim()}\n\n`
    : "";
  const userContent =
    `${prior}### New transcript to fold in:\n${transcript}\n\n` +
    `### Task:\n${instructions}\n\nReturn only the updated summary text, no preface.`;

  const sumModel = args.model || args.connection.model;
  const promptMessages: StMessage[] = [
    {
      role: "system",
      content:
        "You are a faithful continuity editor. Compress past roleplay events into a concise, third-person summary that preserves key facts, relationships, locations, and unresolved threads.",
    },
    { role: "user", content: userContent },
  ];

  const body = buildGenerateBody(args.connection, {
    model: sumModel,
    messages: promptMessages,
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
  const text = (json.choices?.[0]?.message?.content ?? json.choices?.[0]?.text ?? "").trim();

  // Exact token counts for the usage log. Load the real tokenizer for this
  // model first (the chat route preloads its own model, not necessarily this
  // one); on failure these fall back to the char/4 heuristic — best-effort.
  await preloadTokenizer(sumModel).catch(() => null);
  const promptTokens = estimateMessagesTokens(promptMessages, sumModel);
  const completionTokens = estimateTokens(text, sumModel);

  return { text, promptTokens, completionTokens };
}
