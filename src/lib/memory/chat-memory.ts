// Semantic recall for a chat turn — the orchestration half of vector memory.
//
// Lifted verbatim (behavior-preserving) out of src/app/api/chat/route.ts's
// inline memory block. The low-level primitives (embed/store/query/fuse) live in
// ./vector-memory; this file owns the per-turn POLICY: which aged-out turns to
// index now, and how to recall the relevant earlier ones for the prompt.
//
// Best-effort throughout, exactly like the primitives it calls — any failure
// here leaves recall empty and the chat proceeds on summary + verbatim history.

import { setVectorIndexed, type ChatMessage, type ChatSession } from "@/lib/chat/chats";
import { isPrivateChat } from "@/lib/chat/private-chat";
import type { AppSettings } from "@/lib/settings/settings";
import {
  fuseByRRF,
  insertMessages,
  queryMemory,
  type MemoryItem,
} from "@/lib/memory/vector-memory";

export interface RecallArgs {
  userId: string;
  /** The live chat session — read for id + vectorIndexedThrough. */
  chat: ChatSession;
  /** The history the prompt is composed against (post-swipe-slice). */
  history: ChatMessage[];
  settings: AppSettings;
  characterName: string;
  /** The resolved speaker label for the user's turns — persona name, else the
   *  account first name, else "you". Resolved ONCE by the caller via
   *  `resolveUserName` (prompts/speaker-names.ts); never re-derived here. */
  userName: string;
  /** Dry-run previews never mutate the store (no indexing). */
  dryRun: boolean;
}

/**
 * Index newly-aged-out turns and recall the relevant earlier messages for this
 * turn's prompt. Mirrors the route's original inline logic exactly:
 *  - index turns in [vectorIndexedThrough, total - vectorProtectRecent) that
 *    aren't hidden, embedding each with its speaker label;
 *  - recall via hybrid dual-query RRF (recent-window query + last-user query),
 *    filtered to messages older than the protect window, capped at topK.
 * Returns the recalled memories (empty if disabled / nothing qualifies / error).
 */
export async function recallMemories(args: RecallArgs): Promise<MemoryItem[]> {
  const { userId, chat, history, settings, characterName, dryRun } = args;
  // Private chat: no embedding, no indexing, no recall (before ANY work).
  if (isPrivateChat(chat) || !settings.vectorMemoryEnabled) return [];

  const total = history.length;
  // Keep the most-recent turns out of the store until they age past the
  // protect window — they're always in context verbatim, so embedding them
  // now would just waste work and pollute recall with near-duplicates.
  const indexTarget = Math.max(0, total - settings.vectorProtectRecent);
  const userLabel = args.userName;
  if (!dryRun && indexTarget > chat.vectorIndexedThrough) {
    const toIndex: MemoryItem[] = history
      .slice(chat.vectorIndexedThrough, indexTarget)
      .map((m, i) => ({ m, index: chat.vectorIndexedThrough + i }))
      // Hidden messages stay out of the vector store — recall would
      // resurface what "exclude from prompt" promised to keep out.
      .filter(({ m }) => !m.hidden)
      .map(({ m, index }) => ({
        index,
        // Embed with the speaker so recall preserves who said what. DELIBERATELY
        // NOT memory-prompts' `renderTranscript`: this embeds RAW `m.content` with
        // no {{char}}/{{user}} templating, because recall must reflect the literal
        // stored text. Keep it raw — do not "unify" it with the prompt renderer.
        text: `${m.role === "user" ? userLabel : characterName}: ${m.content}`,
      }));
    const ok = await insertMessages(userId, chat.id, toIndex);
    if (ok) await setVectorIndexed(userId, chat.id, indexTarget).catch(() => {});
  }

  if (settings.vectorRetrieveTopK <= 0) return [];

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
      queryMemory(userId, chat.id, q, perQuery, settings.vectorScoreThreshold)
    )
  );
  const recallCutoff = total - settings.vectorProtectRecent;
  return fuseByRRF(lists)
    .filter((m) => m.index < recallCutoff)
    .slice(0, settings.vectorRetrieveTopK);
}
