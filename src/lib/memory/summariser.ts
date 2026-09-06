import { loadCharConfig, getCredentialFrom, type CharModel } from "@/lib/billing/char-catalog";
import {
  isFakeInferenceEnabled,
  resolveFakeConfig,
  fakeSummaryResponse,
} from "@/lib/billing/fake-inference";
import type { ChatMessage } from "@/lib/chat/chats";
import { applyTemplating } from "@/lib/prompts/templating";
import { SUMMARY_MAX_TOKENS } from "@/lib/prompts/context-budget";
import { renderTranscript, previousSummaryBlock, TASK_HEADER } from "@/lib/memory/memory-prompts";
import { SUMMARISER_PERSONA } from "@/lib/prompts/memory";
import { buildGenerateBody, resolveBackendConnection, type WireMessage } from "@/lib/connection/connection";
import { nonStreamNativeGenerate } from "@/lib/inference";
import { completionText, readCompletionBody } from "@/lib/inference/completion-response";
import { normalizeFinishReason, type FinishReason } from "@/lib/inference/finish-reason";
import { readSecretValue } from "@/lib/connection/secrets";
import { getProvider } from "@/lib/connection/providers";
import type { ConnectionSettings } from "@/lib/settings/settings";
import { preloadTokenizer } from "@/lib/prompts/tokenizer";
import { estimateMessagesTokens, estimateTokens } from "@/lib/prompts/tokens";

/** Sampling temperature for the summary call — slightly higher than extraction so
 *  the recap reads naturally, still low for faithfulness (audit #10, per-task temp).
 *  One const shared by the managed + BYOK branches (was duplicated). */
const SUMMARY_TEMPERATURE = 0.3;

/** Hard ceiling on the summariser's provider call (#22). Without a signal the AI SDK
 *  waits on the socket forever: this runs from the memory-job worker, which has no
 *  deadline of its own, so one dead provider pins a worker permanently and its retry
 *  backoff never fires (the call never returns). 60s matches the task executor's
 *  budget and stays far inside RESERVE_TTL_MIN, so a timeout can't outlive the wallet
 *  reserve the turn is holding. */
const SUMMARISER_TIMEOUT_MS = 60_000;

interface SummariseArgs {
  /** Whose ST account performs the summarisation generation call. */
  userId: string;
  characterName: string;
  userName: string;
  promptTemplate: string;
  /** System persona for the summariser — the same configurable seam as the user
   *  turn (`promptTemplate`). Sourced from `settings.summaryPersona`; omit to use
   *  the shipped default (SUMMARISER_PERSONA), which is byte-identical to the old
   *  hardcoded literal. */
  persona?: string;
  previousSummary: string;
  messages: ChatMessage[];
  connection: ConnectionSettings;
  /** Optional model override; falls back to the connection's chat model. */
  model?: string;
  /** Char-catalog turn: run the summary on the branded model's PRIMARY backend
   * (no fallback — best-effort) instead of the user's account, matching the chat
   * turn that triggered it. The caller bills it at the branded price. */
  charModel?: CharModel;
  /** P0: hard summary length ceiling in tokens (memory doc §3.1 step 4). Drives
   * both the prompt instruction and the completion cap so a small model gets a
   * terser summary; omit for the legacy fixed length. */
  summaryBudgetTokens?: number;
  /** Test seam: per-call provider timeout (defaults to SUMMARISER_TIMEOUT_MS).
   *  Mirrors `TaskArgs.providerTimeoutMs` — a seam, not an env var, so the
   *  no-mystery-vars guard stays satisfied. No production caller passes it. */
  providerTimeoutMs?: number;
  /** Eval-harness money rule (scripts/evals): run the MANAGED call on the
   *  dedicated CHAR_PROMPT_TEST_API_KEY instead of the production catalog
   *  credential (the playground precedent). No production caller passes it. */
  testApiKey?: string;
}

/**
 * Resolve the summariser's system persona through the configurable seam: use the
 * caller-supplied value (settings.summaryPersona), falling back to the shipped
 * default (SUMMARISER_PERSONA) when absent or blank. Exported + pure so the seam
 * is unit-testable without a live model call. The default is byte-identical to the
 * old hardcoded literal, so the wire + token counts are unchanged out of the box.
 */
export function resolveSummaryPersona(persona?: string): string {
  return (persona ?? SUMMARISER_PERSONA).trim() || SUMMARISER_PERSONA;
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
  /** The exact prompt sent (system + user, joined) — for the platform trace. */
  promptText: string;
  /** Provider stop reason, normalized (audit S1). `content_filter` is the ENTIRE
   *  refusal signal the caller's escalation router keys off — detection stays
   *  STRUCTURAL, never prose keyword-sniffing (a summary of NSFW RP legitimately
   *  contains "she refused"). */
  finishReason: FinishReason;
}

/**
 * Did this attempt fail to produce a usable summary? Structural only: a provider
 * content-filter stop, or no text at all. Both used to be written straight into
 * `chat.summary` — an empty string ERASED the running summary and advanced the
 * pointer, losing the folded slice permanently. The caller escalates on this and
 * refuses to commit when even the escalation fails.
 */
export function summaryAttemptFailed(r: Pick<SummariseResult, "text" | "finishReason">): boolean {
  return r.finishReason === "content_filter" || r.text.trim().length === 0;
}

/**
 * Produce a refreshed running summary covering the given conversation slice.
 * `previousSummary` (if any) is folded in so the new summary supersedes it.
 * Returns the summary text plus token counts for the usage/audit log; the
 * caller records the usage row (it owns chat/character context).
 */
export async function summariseSlice(args: SummariseArgs): Promise<SummariseResult> {
  const { characterName, userName, promptTemplate, previousSummary, messages } = args;
  const timeoutMs = args.providerTimeoutMs ?? SUMMARISER_TIMEOUT_MS;
  const instructions = applyTemplating(promptTemplate, characterName, userName);

  const transcript = renderTranscript(messages, characterName, userName);
  // Hard length ceiling: target ~3.5 chars/token, leave headroom for the cap.
  const sumCap = args.summaryBudgetTokens && args.summaryBudgetTokens > 0
    ? Math.max(64, Math.min(SUMMARY_MAX_TOKENS, Math.floor(args.summaryBudgetTokens)))
    : SUMMARY_MAX_TOKENS;
  // Audit S2 — the ONE length + priority instruction. It used to be emitted only
  // with a budget, while `settings.summaryPrompt` carried a SECOND, half-disagreeing
  // "preserve" list and a bullet count that fought the token cap. `sumCap` is the
  // provider `maxTokens` either way, so the rule is always true and always stated;
  // the user template is style-only now (DEFAULT_SUMMARY_PROMPT).
  const lengthRule = `Compress to at most ${sumCap} tokens. Preserve, in priority order: the current scene/location, who is present, pinned facts, and unresolved threads.\n\n`;
  const prior = previousSummary.trim() ? previousSummaryBlock(previousSummary) : "";
  const userContent =
    `${lengthRule}${prior}### New transcript to fold in:\n${transcript}\n\n` +
    `${TASK_HEADER}\n${instructions}\n\nReturn only the updated summary text, no preface.`;

  // Model used for the token-estimate fallback / tokenizer: the real backend
  // model for a catalog turn, else the chosen chat/summary model.
  const sumModel = args.charModel
    ? args.charModel.backends[0]?.model || args.connection.model
    : args.model || args.connection.model;
  const promptMessages: WireMessage[] = [
    {
      role: "system",
      content: resolveSummaryPersona(args.persona),
    },
    { role: "user", content: userContent },
  ];
  const promptText = promptMessages.map((m) => m.content).join("\n\n");

  // Resolve where the summary call runs. A catalog turn uses the branded model's
  // PRIMARY backend (no failover — best-effort); BYOK uses the user's account.
  let res: Response;
  if (args.charModel && isFakeInferenceEnabled()) {
    // Dev/test seam: synthetic JSON response with known usage/cost so the summary
    // debit runs for real without a provider call (see lib/billing/fake-inference).
    res = fakeSummaryResponse(resolveFakeConfig());
  } else if (args.charModel) {
    const cfg = await loadCharConfig();
    if (!cfg) throw new Error("Char catalog not configured");
    const primary = args.charModel.backends[0];
    if (!primary) throw new Error("Char model has no backends");
    const cred = getCredentialFrom(cfg, primary.credential);
    const conn = resolveBackendConnection(
      args.connection,
      cred,
      primary,
      sumCap,
      args.charModel.defaultSampling
    );
    const body = buildGenerateBody(conn, {
      model: primary.model,
      messages: promptMessages,
      temperature: SUMMARY_TEMPERATURE,
      maxTokens: sumCap,
      stream: false,
    });
    // Managed key from the catalog credential, called directly → the backend's
    // effective routing (policy + declared + quarantines + ceiling).
    res = await nonStreamNativeGenerate(conn, body, args.testApiKey ?? cred.apiKey, AbortSignal.timeout(timeoutMs), {
      managed: true,
      routing: primary.routing,
    });
  } else {
    const body = buildGenerateBody(args.connection, {
      model: sumModel,
      messages: promptMessages,
      temperature: SUMMARY_TEMPERATURE,
      maxTokens: sumCap,
      stream: false,
    });
    // BYOK key read raw from the char secret store.
    const secretKey = getProvider(args.connection.source)?.secretKey ?? "";
    const apiKey = secretKey ? await readSecretValue(args.userId, secretKey) : null;
    res = await nonStreamNativeGenerate(
      args.connection,
      body,
      apiKey,
      AbortSignal.timeout(timeoutMs)
    );
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Summariser request failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  const json = await readCompletionBody(res, "memory/summarise");
  if (json.error) throw new Error(json.error.message ?? "Summariser error");
  const text = completionText(json);
  const choice = json.choices?.[0];
  const finishReason = normalizeFinishReason(
    choice?.finish_reason ?? choice?.native_finish_reason ?? json.stop_reason
  );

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
      promptText,
      finishReason,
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

  return {
    text,
    promptText,
    finishReason,
    promptTokens,
    completionTokens,
    tokenSource: "estimated",
    costUsd: null,
  };
}
