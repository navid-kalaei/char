// Executes ONE bounded slice of a memory-backfill job. Called by the worker loop
// (startMemoryBackfillLoop, instrumentation-node.ts) and by the test suite directly.
//
// Every path here re-resolves the chat under the job's OWN userId, so a job row can
// never reach another user's chat even if it were somehow written with a mismatched
// pair.

import { readChatById, setVectorIndexed } from "@/lib/chat/chats";
import { readEffectiveSettings } from "@/lib/settings/settings";
import { getCharacter } from "@/lib/characters/characters";
import { getActivePersona } from "@/lib/personas/personas";
import { insertMessages, type MemoryItem } from "@/lib/memory/vector-memory";
import { runManualExtraction } from "@/lib/memory/memory-extract-on-demand";
import {
  completeJob,
  failJob,
  requeueJob,
  type MemoryJob,
} from "@/lib/memory/memory-jobs";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { reportError } from "@/lib/report-error";
import { assertNever } from "@/lib/utils";

/**
 * Messages embedded per vector slice. Embedding is local and free but CPU-bound, so
 * a long history is drained in chunks rather than in one blocking burst — this is the
 * "buffered, not eager" property the queue exists for.
 */
export const VECTOR_BATCH = 200;

/** Progress of one slice: is there more to do? */
type SliceOutcome = { done: boolean };

/**
 * Run one slice. Returns nothing — it drives the job row itself (complete / requeue /
 * fail), because only it knows whether the pointer reached the end.
 */
export async function runMemoryJob(job: MemoryJob): Promise<void> {
  try {
    const outcome = await runSlice(job);
    if (outcome.done) await completeJob(job.id);
    else await requeueJob(job.id);
  } catch (err) {
    // An out-of-funds backfill must not retry forever burning attempts — it's a
    // terminal state the user has to act on (top up), and the drawer says so.
    const raw = err instanceof Error ? err.message : String(err);
    const terminal = /insufficient|no funds|balance|payment required/i.test(raw);
    reportError("memory-job", err, { kind: job.kind, chatId: job.chatId });
    await failJob(job, publicErrorMessage(err, "Memory backfill failed."), terminal);
  }
}

async function runSlice(job: MemoryJob): Promise<SliceOutcome> {
  switch (job.kind) {
    case "vector_backfill":
      return runVectorSlice(job);
    case "memory_backfill":
      return runExtractionSlice(job);
    default:
      return assertNever(job.kind);
  }
}

/**
 * Embed the next VECTOR_BATCH messages of the chat's history. Deliberately mirrors
 * the live indexing in chat-memory.ts `recallMemories`: the same protect-recent
 * window, the same hidden-message exclusion, and the same `"<speaker>: <raw text>"`
 * embedding format — a backfilled vector must be indistinguishable from one written
 * on a live turn, or recall would score them differently.
 */
async function runVectorSlice(job: MemoryJob): Promise<SliceOutcome> {
  const { userId, chatId } = job;
  const chat = await readChatById(userId, chatId);
  if (!chat) return { done: true }; // chat deleted mid-backfill — nothing to do

  const settings = await readEffectiveSettings(userId);
  if (!settings.vectorMemoryEnabled) return { done: true };

  const history = chat.messages;
  const total = history.length;
  // The most-recent turns are always in context verbatim, so they are not embedded
  // until they age past the protect window.
  const indexTarget = Math.max(0, total - settings.vectorProtectRecent);
  const from = chat.vectorIndexedThrough;
  if (from >= indexTarget) return { done: true };

  const to = Math.min(from + VECTOR_BATCH, indexTarget);

  const character = chat.lineageId ? await getCharacter(userId, chat.lineageId) : null;
  const characterName = character?.name ?? "Character";
  const persona = await getActivePersona(userId).catch(() => null);
  const userLabel = (persona?.name ?? "User").trim() || "User";

  const items: MemoryItem[] = history
    .slice(from, to)
    .map((m, i) => ({ m, index: from + i }))
    .filter(({ m }) => !m.hidden)
    .map(({ m, index }) => ({
      index,
      text: `${m.role === "user" ? userLabel : characterName}: ${m.content}`,
    }));

  if (items.length > 0) {
    const ok = await insertMessages(userId, chat.id, items);
    if (!ok) throw new Error("Vector index write failed");
  }
  // Advance even when the slice was entirely hidden messages — otherwise the pointer
  // would never move past them and the job would spin forever.
  await setVectorIndexed(userId, chat.id, to);

  return { done: to >= indexTarget };
}

/**
 * Run ONE forced extraction pass over the unprocessed window. `runManualExtraction`
 * already bounds itself (MAX_EXTRACTION_CHUNKS_PER_TURN = 8 chunks per pass) and
 * advances `extractedThrough` per committed chunk, so calling it repeatedly across
 * leases drains an arbitrarily long backlog without any one call running long.
 */
async function runExtractionSlice(job: MemoryJob): Promise<SliceOutcome> {
  const { userId, chatId } = job;
  const before = await readChatById(userId, chatId);
  if (!before) return { done: true };
  if (before.extractedThrough >= before.messages.length) return { done: true };

  const outcome = await runManualExtraction(userId, chatId);
  if (!outcome.ok) {
    // "disabled" = the user turned memory off; that's an answer, not a failure.
    if (outcome.reason === "disabled") return { done: true };
    return { done: true }; // not_found — the chat is gone
  }

  const after = await readChatById(userId, chatId);
  if (!after) return { done: true };
  if (after.extractedThrough >= after.messages.length) return { done: true };

  // No forward progress despite a pass that didn't throw. This is a REAL state, not a
  // paranoia guard: the extractor deliberately HOLDS the pointer when a response is
  // truncated (it recovers the complete objects, writes them, and leaves the slice to
  // be retried — see entity-extraction.ts), and it holds it on a refusal too. Either
  // way, re-queueing immediately would spin on the same slice forever, so we fail the
  // attempt: that routes it through the backoff, and after MAX_ATTEMPTS it parks as
  // `failed` with a reason instead of burning tokens in a loop. Any entities it did
  // manage to write are kept.
  if (after.extractedThrough <= before.extractedThrough) {
    throw new Error("Couldn’t finish reading this chat’s history. Some memories may still have been saved.");
  }
  return { done: false };
}
