import { stForCurrentUser } from "./auth/st-provision";
import { stForManaged } from "./billing/managed";
import {
  isFakeInferenceEnabled,
  resolveFakeConfig,
  fakeSummaryResponse,
} from "./billing/fake-inference";
import type { ChatMessage } from "./chats";
import { applyTemplating } from "./templating";
import { buildGenerateBody, type StMessage } from "./connection";
import type { ConnectionSettings } from "./settings";
import { preloadTokenizer } from "./tokenizer";
import { estimateMessagesTokens, estimateTokens } from "./tokens";

interface GenerateResponse {
  choices?: Array<{ message?: { content?: string }; text?: string }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    /** OpenRouter's own billed cost in USD (with usage:{include:true}). */
    cost?: number;
  };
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
  /** Managed inference: run on loob's `loob-managed` ST account (OpenRouter key)
   * instead of the user's account, matching the chat turn that triggered it. */
  managed?: boolean;
}

export interface SummariseResult {
  text: string;
  /** Token counts for the usage log — only the summariser knows the prompt it
   * actually built, so it counts them here. Provider counts (exact, from the
   * non-stream response's `usage`) when available, else a tokenizer estimate. */
  promptTokens: number;
  completionTokens: number;
  /** Whether the counts above came from the provider or our estimate. */
  tokenSource: "provider" | "estimated";
  /** Provider's own billed cost in USD (OpenRouter), or null to estimate it. */
  costUsd: number | null;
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

  // Managed turns force the OpenRouter source so the non-stream response carries
  // OpenRouter's own billed `cost` (usage:{include:true}) — the charge basis.
  const genConnection = args.managed
    ? { ...args.connection, source: "openrouter" }
    : args.connection;
  const body = buildGenerateBody(genConnection, {
    model: sumModel,
    messages: promptMessages,
    temperature: 0.3,
    maxTokens: 600,
    stream: false,
  });

  // Dev/test seam: when faking inference on a managed turn, substitute the
  // provider's JSON response with synthetic usage/cost so the summary debit
  // runs for real without an OpenRouter call (see lib/billing/fake-inference).
  let res: Response;
  if (args.managed && isFakeInferenceEnabled()) {
    res = fakeSummaryResponse(resolveFakeConfig());
  } else {
    const st = args.managed ? await stForManaged() : await stForCurrentUser(args.userId);
    res = await st.fetch("/api/backends/chat-completions/generate", {
      method: "POST",
      body,
    });
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Summariser request failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  const json = (await res.json()) as GenerateResponse;
  if (json.error) throw new Error(json.error.message ?? "Summariser error");
  const text = (json.choices?.[0]?.message?.content ?? json.choices?.[0]?.text ?? "").trim();

  // Prefer the provider's exact counts from the non-stream response. They're
  // already here at no extra cost and reflect what's billed (including any
  // hidden reasoning tokens). Fall back to a tokenizer estimate when the source
  // omits usage — load the real tokenizer for this model first (the chat route
  // preloads its own model, not necessarily this one); on failure the estimate
  // degrades to the char/4 heuristic. All best-effort.
  const u = json.usage;
  if (
    u &&
    typeof u.prompt_tokens === "number" &&
    typeof u.completion_tokens === "number" &&
    Number.isFinite(u.prompt_tokens) &&
    Number.isFinite(u.completion_tokens)
  ) {
    return {
      text,
      promptTokens: u.prompt_tokens,
      completionTokens: u.completion_tokens,
      tokenSource: "provider",
      // OpenRouter reports its own billed cost; record it verbatim when present.
      costUsd:
        typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0
          ? u.cost
          : null,
    };
  }

  await preloadTokenizer(sumModel).catch(() => null);
  const promptTokens = estimateMessagesTokens(promptMessages, sumModel);
  const completionTokens = estimateTokens(text, sumModel);

  return { text, promptTokens, completionTokens, tokenSource: "estimated", costUsd: null };
}
