// Shared prompt-building surface for the memory tier's two model calls — the
// running-summary path (summariser.ts) and the entity-extraction path
// (entity-extraction.ts). Both render the same transcript and embed the same
// section headers; keeping ONE copy here stops them silently drifting (audit
// item #6 — a "do not"/"don't" fragment had already diverged).
//
// This is a leaf module by design: it imports only `applyTemplating` and takes a
// structural message type (not `ChatMessage`), so it adds no edge to `chats.ts`
// and can't create an import cycle. It lives here rather than in `templating.ts`
// because templating is a generic {{char}}/{{user}} macro util with no domain
// concepts, whereas these fragments are memory-summarisation-specific.
//
// NOTE: chat-memory.ts's vector-store renderer is deliberately NOT built from
// `renderTranscript` — it embeds RAW message content (no templating) so recall
// reflects the literal text. Do not unify it here.

import { applyTemplating } from "@/lib/prompts/templating";

/** Render a conversation slice as `Speaker: text` lines joined by blank lines,
 *  with {{char}}/{{user}} macros expanded. The single source for the summariser
 *  and extractor transcripts — their output is byte-identical and pinned by test
 *  (scripts/memory-tests.ts). */
export function renderTranscript(
  messages: ReadonlyArray<{ role: string; content: string }>,
  charName: string,
  userName: string
): string {
  return messages
    .map((m) => `${m.role === "user" ? userName : charName}: ${applyTemplating(m.content, charName, userName)}`)
    .join("\n\n");
}

/** Header for the "fold the prior summary in" block, shared by the summariser and
 *  the combined extraction pass. One spelling ("don't") — this converged a real
 *  drift (summariser previously said "do not"); the extractor's wire is unchanged. */
const PREVIOUS_SUMMARY_HEADER = "### Previous summary (rewrite & extend, don't lose facts):";

/** The full prior-summary block both call sites embed: header + trimmed summary +
 *  a trailing blank line. Returns "" for an empty/blank summary is NOT this
 *  helper's job — callers gate on a non-empty summary first (their emptiness rules
 *  differ), so this always renders the block. */
export function previousSummaryBlock(summary: string): string {
  return `${PREVIOUS_SUMMARY_HEADER}\n${summary.trim()}\n\n`;
}

/** The task-instruction section header both prompts embed identically. */
export const TASK_HEADER = "### Task:";
