// Executes ONE bounded slice of a memory-backfill job. Called by the worker loop
// (startMemoryBackfillLoop, instrumentation-node.ts) and by the test suite directly.
//
// Every path here re-resolves the chat under the job's OWN userId, so a job row can
// never reach another user's chat even if it were somehow written with a mismatched
// pair.

import { readChatById, setVectorIndexed } from "@/lib/chat/chats";
import { readEffectiveSettings } from "@/lib/settings/settings";
import { getCharacterById } from "@/lib/characters/characters";
import { getActivePersona } from "@/lib/personas/personas";
import { accountDisplayName } from "@/lib/auth/current-user";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { insertMessages, type MemoryItem } from "@/lib/memory/vector-memory";
import { runManualExtraction } from "@/lib/memory/memory-extract-on-demand";
import { sliceCapForAttempt } from "@/lib/entity-extraction/budgeting";
import {
  completeJob,
  failJob,
  requeueJob,
  type MemoryJob,
} from "@/lib/memory/memory-jobs";
import { publicErrorMessage, type UpstreamErrorCode } from "@/lib/inference/upstream-error";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import { reportError } from "@/lib/report-error";
import { isChatPrivateById } from "@/lib/memory/private-guard";
import { isPrivateChat } from "@/lib/chat/private-chat";

/** A slice failure that carries the extraction pass's CLASSIFIED upstream code,
 *  so the retry decision below can be made on the code, not message-sniffing. */
class SliceError extends Error {
  // No constructor parameter property: this module is also loaded by the
  // strip-only script loader (ts-register), which can't lower that syntax.
  readonly code?: UpstreamErrorCode;
  constructor(message: string, code?: UpstreamErrorCode) {
    super(message);
    this.name = "SliceError";
    this.code = code;
  }
}
import { assertNever } from "@/lib/utils";

/**
 * Messages embedded per vector slice. Embedding is local and free but CPU-bound, so
 * a long history is drained in chunks rather than in one blocking burst — this is the
 * "buffered, not eager" property the queue exists for.
 */
export const VECTOR_BATCH = 200;

/** Progress of one slice: is there more to do? (+ message count when known, for
 *  the completion event's props). */
type SliceOutcome = { done: boolean; totalMessages?: number };

/**
 * Run one slice. Returns nothing — it drives the job row itself (complete / requeue /
 * fail), because only it knows whether the pointer reached the end.
 */
export async function runMemoryJob(job: MemoryJob): Promise<void> {
  try {
    // A job that somehow meets a private chat is dropped unrun (enqueue refuses
    // them, so this only fires on a chat flipped/imported around the queue).
    if (await isChatPrivateById(job.userId, job.chatId)) {
      await completeJob(job.id);
      return;
    }
    const outcome = await runSlice(job);
    if (outcome.done) {
      await completeJob(job.id);
      emitJobEvent(job.userId, "job_succeeded", {
        kind: "memory_job",
        job_id: job.id,
        chat_id: job.chatId,
        task: job.kind,
        attempts: job.attempts,
        duration_ms: Date.now() - job.createdAt,
      });
      // Admin observability: one row per finished backfill with its whole-job
      // wall time (enqueue → done, spanning every lease + backoff). Best-effort.
      if (job.kind === "memory_backfill") {
        await recordEvent({
          userId: job.userId,
          name: "memory_backfill_done",
          props: {
            chat_id: job.chatId,
            wall_ms: Date.now() - job.createdAt,
            messages: outcome.totalMessages,
            attempts: job.attempts,
          },
        }).catch(() => {});
      }
    } else await requeueJob(job.id);
  } catch (err) {
    // A failure the user has to ACT on must not retry forever burning attempts:
    // out-of-funds (top up), provider quota (fix their provider billing), or a
    // dead/missing API key (fix Connection settings). Retrying those five times
    // with backoff is ~7 minutes of pointless calls against a state only the
    // user can change. The classified code (SliceError) is authoritative; the
    // message regex stays as the fallback for paths that don't classify.
    const raw = err instanceof Error ? err.message : String(err);
    const code = err instanceof SliceError ? err.code : undefined;
    const terminal =
      code === "quota" ||
      code === "auth" ||
      code === "no_key" ||
      /insufficient|no funds|balance|payment required/i.test(raw);
    reportError("memory-job", err, { kind: job.kind, chatId: job.chatId });
    // Reason for the lifecycle event when this park is terminal: an empty
    // wallet / provider-quota class is the user-actionable "zero_balance";
    // auth/no_key is the provider-config class.
    const failureReason = terminal
      ? code === "quota" || /insufficient|no funds|balance|payment required/i.test(raw)
        ? ("zero_balance" as const)
        : ("provider_error" as const)
      : undefined;
    await failJob(job, publicErrorMessage(err, "Memory backfill failed."), terminal, failureReason);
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
  if (isPrivateChat(chat)) return { done: true };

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

  const character = chat.lineageId ? await getCharacterById(userId, chat.lineageId) : null;
  const characterName = character?.name ?? "Character";
  const persona = await getActivePersona(userId).catch(() => null);
  const userLabel = resolveUserName(
    persona?.name,
    await accountDisplayName(userId).catch(() => null),
  );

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
  if (before.extractedThrough >= before.messages.length)
    return { done: true, totalMessages: before.messages.length };

  // A retry gets a SMALLER chunk (halved per attempt): the chunk that just failed
  // — truncated at the output cap or timed out — fails the same way at the same
  // size, so re-sending it verbatim only burns the remaining attempts.
  const outcome = await runManualExtraction(userId, chatId, { sliceTokensCap: sliceCapForAttempt(job.attempts) });
  if (!outcome.ok) {
    // "disabled" = the user turned memory off; that's an answer, not a failure.
    switch (outcome.reason) {
      case "disabled":
      case "not_found": // the chat is gone
        return { done: true };
      // Billing audit F5 — the wallet ran dry mid-build. "balance" matches the
      // terminal regex below, so this parks at once (no retries) with a reason the
      // panel shows; its Resume continues from the pointer after a top-up.
      case "insufficient_balance":
        throw new SliceError("Your balance ran out. Add funds, then resume the memory build.");
      default:
        return assertNever(outcome.reason);
    }
  }

  const after = await readChatById(userId, chatId);
  if (!after) return { done: true };
  if (after.extractedThrough >= after.messages.length)
    return { done: true, totalMessages: after.messages.length };

  // No forward progress despite a pass that didn't throw. This is a REAL state, not a
  // paranoia guard: the extractor deliberately HOLDS the pointer when a response is
  // truncated (it recovers the complete objects, writes them, and leaves the slice to
  // be retried — see entity-extraction.ts), and it holds it on a refusal too. Either
  // way, re-queueing immediately would spin on the same slice forever, so we fail the
  // attempt: that routes it through the backoff, and after MAX_ATTEMPTS it parks as
  // `failed` with a reason instead of burning tokens in a loop. Any entities it did
  // manage to write are kept.
  //
  // The pass outcome carries the CLASSIFIED cause (refusal / truncation / drift /
  // a hard error's upstream code) — put THAT on the job row instead of a generic
  // "couldn't finish", so the drawer and the maintainer see the real reason.
  if (after.extractedThrough <= before.extractedThrough) {
    const failure = outcome.pass.failure;
    throw new SliceError(
      failure?.message ??
        "Couldn’t finish reading this chat’s history. Some memories may still have been saved.",
      failure?.code
    );
  }
  return { done: false };
}
