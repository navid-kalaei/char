// The zero-balance studio queue — the turn row IS the queue (status='queued' +
// next_attempt_at + the partial lease index; no separate job table).
//
// Flow: a zero-balance send persists a queued turn. The runner
// (startStudioQueueLoop, instrumentation-node.ts) leases due turns with
// FOR UPDATE SKIP LOCKED (fleet-safe without an advisory lock), re-checks the
// balance, and runs the SAME pipeline as the HTTP route (deriveAssistant →
// generateImage loop). Balance re-checks make ANY credit path fire the turn
// within a couple of minutes; the Stripe webhook's kickQueuedStudioTurns()
// merely accelerates that to "immediately after payment". A turn still queued
// after STALE_MS fails as payment_timeout (nothing was ever charged).

import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { toSessionRow } from "@/lib/studio/sessions";
import { db } from "@/db/index";
import { studioSession, studioTurn } from "@/db/schema/studio";
import { getBalance } from "@/lib/billing/wallet";
import { readSettings } from "@/lib/settings/settings";
import { reportError } from "@/lib/report-error";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import { nowMs } from "@/lib/now";
import { tierPriceMicro } from "@/lib/studio/models";
import { toTurnRow, studioLockKey, type StudioSessionRow, type StudioTurnRow } from "@/lib/studio/sessions";
import { withChatTx } from "@/lib/chat/chat-locks";
import {
  deriveAssistant,
  generateStudioTurnImage,
  recordTurnFailure,
  type DerivedTurn,
} from "@/lib/studio/turns";
import { findUserImage } from "@/lib/images/library";

/** How long one lease covers (a full task + 4×90s image wall clocks fit). */
const LEASE_MS = 15 * 60_000;
/** Re-check cadence while the wallet is still empty. */
const RECHECK_MS = 2 * 60_000;
/** Task-step attempts before the turn fails for good. */
const MAX_ATTEMPTS = 3;
/** Queued longer than this without credit → payment_timeout. */
const STALE_MS = 24 * 60 * 60_000;
/** Silent per-image retries in the background path (mirrors the client's ×2). */
const IMAGE_RETRIES = 2;

/**
 * Payment landed for `userId` → pull every queued turn's wake time to NOW so
 * the next runner tick fires it. Called from the payment webhooks; NEVER
 * throws (a studio bug must not 500 a money webhook) and is idempotent — a
 * Stripe redelivery just re-runs a no-op UPDATE.
 *
 * A LEASED row is skipped (audit ST-F4): a kick landing while replica A is
 * mid-derive must not hand the same turn to replica B — that was a second
 * user-metered LLM charge and 2×N renders. The lease expiring (runner crash)
 * makes the row due again on its own.
 */
export async function kickQueuedStudioTurns(userId: string): Promise<void> {
  try {
    const now = nowMs();
    await db
      .update(studioTurn)
      .set({ nextAttemptAt: now })
      .where(
        and(
          eq(studioTurn.userId, userId),
          eq(studioTurn.status, "queued"),
          or(isNull(studioTurn.leasedUntil), lte(studioTurn.leasedUntil, now)),
        ),
      );
  } catch (err) {
    reportError("studio.queue/kick", err);
  }
}

/** Lease ONE due queued turn (fleet-safe): pushes its wake time out by the
 *  lease window so no sibling instance picks it up mid-run, and stamps
 *  `leased_until` so a payment kick cannot pull it back in either. */
export async function leaseDueStudioTurn(): Promise<StudioTurnRow | null> {
  const now = nowMs();
  const res = await db.execute<Record<string, unknown>>(sql`
    UPDATE ${studioTurn} SET next_attempt_at = ${now + LEASE_MS}, leased_until = ${now + LEASE_MS}
    WHERE id = (
      SELECT id FROM ${studioTurn}
      WHERE status = 'queued' AND next_attempt_at <= ${now}
      ORDER BY next_attempt_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *
  `);
  const raw = res.rows[0];
  if (!raw) return null;
  // Raw SQL returns snake_case; re-read through drizzle for the typed row.
  const rows = await db
    .select()
    .from(studioTurn)
    .where(eq(studioTurn.id, String(raw.id)))
    .limit(1);
  const row = rows[0];
  return row ? toTurnRow(row) : null;
}

async function sessionForTurn(turn: StudioTurnRow): Promise<StudioSessionRow | null> {
  const rows = await db
    .select()
    .from(studioSession)
    .where(and(eq(studioSession.userId, turn.userId), eq(studioSession.id, turn.sessionId)))
    .limit(1);
  const row = rows[0];
  return row ? toSessionRow(row) : null;
}

async function updateQueuedTurn(
  turn: StudioTurnRow,
  set: Partial<typeof studioTurn.$inferInsert>,
): Promise<void> {
  await withChatTx(studioLockKey(turn.userId, turn.sessionId), async (tx) => {
    await tx
      .update(studioTurn)
      .set(set)
      .where(and(eq(studioTurn.userId, turn.userId), eq(studioTurn.id, turn.id)));
  });
}

async function failTurn(turn: StudioTurnRow, code: "assistant_failed" | "payment_timeout"): Promise<void> {
  await updateQueuedTurn(turn, {
    status: "failed",
    nextAttemptAt: null,
    failures: [...turn.failures, { code, at: nowMs() }].slice(-10),
  });
  emitJobEvent(turn.userId, "job_failed", {
    kind: "studio_turn",
    job_id: turn.id,
    session_id: turn.sessionId,
    reason: code === "payment_timeout" ? "timeout" : "provider_error",
    code,
    attempts: turn.attempts,
  });
}

/**
 * Run one leased queued turn end-to-end. Every failure path either re-queues
 * (balance still short, rate limited) or fails the turn — never throws out.
 * The lease is released on EVERY exit (finally): while it is held the wire
 * reports the turn as `filling`, so the client polls and shows spinner tiles
 * instead of a Retry chip for images the runner is still making.
 */
export async function runQueuedStudioTurn(turn: StudioTurnRow): Promise<void> {
  try {
    await runLeasedTurn(turn);
  } finally {
    await updateQueuedTurn(turn, { leasedUntil: null }).catch((err: unknown) =>
      reportError("studio.queue/unlease", err),
    );
  }
}

async function runLeasedTurn(turn: StudioTurnRow): Promise<void> {
  try {
    const session = await sessionForTurn(turn);
    if (!session) return; // session cascade-deleted the turn under us — done

    const settings = await readSettings(turn.userId);
    const tier = settings.studioQuality;
    const priceMicro = await tierPriceMicro(tier);
    if (priceMicro == null) {
      await updateQueuedTurn(turn, { nextAttemptAt: nowMs() + RECHECK_MS });
      return; // tier unconfigured — operator problem; keep waiting
    }

    // Still can't afford it → push the wake out WITHOUT burning an attempt.
    const { availableMicro } = await getBalance(turn.userId);
    if (availableMicro < priceMicro) {
      await updateQueuedTurn(turn, { nextAttemptAt: nowMs() + RECHECK_MS });
      return;
    }

    const attempt = turn.attempts + 1;
    if (attempt > MAX_ATTEMPTS) {
      await failTurn(turn, "assistant_failed");
      return;
    }
    await updateQueuedTurn(turn, { attempts: attempt });

    // ST-F3: the enqueue froze the SETTINGS count (the wallet was empty, so no
    // clamp was possible then). Clamp here, like the live path does, so a $2
    // top-up on a 4-image tier makes 1–2 images the turn ADMITS to, not 1–2 of
    // 4 with silence about the rest. >= 1 is established by the check above.
    const affordable = Math.max(1, Math.floor(availableMicro / priceMicro));
    const outcome = await deriveAssistant(
      turn.userId,
      {
        session,
        tier,
        imagesPerTurn: Math.min(turn.imagesRequested, affordable),
        referenceImageId: turn.referenceImageId,
      },
      turn.userText,
      turn.id,
    );
    if (!outcome.ok) {
      if (outcome.code === "insufficient_balance") {
        await updateQueuedTurn(turn, { nextAttemptAt: nowMs() + RECHECK_MS });
      } else if (outcome.code === "rate_limited") {
        await updateQueuedTurn(turn, {
          nextAttemptAt: nowMs() + (outcome.retryAfterSec ?? 60) * 1000,
        });
      } else {
        // tier_restricted (BYOK edge) — a queued turn can never succeed.
        await failTurn(turn, "assistant_failed");
      }
      return;
    }

    const derived: DerivedTurn = outcome.derived;
    await updateQueuedTurn(turn, {
      status: derived.status,
      assistant: derived.assistant,
      imagePrompt: derived.imagePrompt,
      modelId: derived.modelId,
      orientation: derived.orientation,
      imagesRequested: derived.imagesRequested,
      // The explicit ↪ pick survives; a canonical default is decided here too.
      referenceImageId: derived.referenceImageId,
      nextAttemptAt: null,
      ...(derived.failure ? { failures: [...turn.failures, { code: derived.failure, at: nowMs() }] } : {}),
    });
    // Lifecycle: the queued turn reached a terminal status. `declined` is the
    // assistant refusing the request (screen-blocked class); `failed` is a
    // derive-level failure the update above just recorded.
    const lifecycleBase = {
      kind: "studio_turn" as const,
      job_id: turn.id,
      session_id: turn.sessionId,
      character_id: session.characterLineageId,
      attempts: attempt,
      duration_ms: nowMs() - turn.createdAt,
    };
    if (derived.status === "ready") {
      emitJobEvent(turn.userId, "job_succeeded", lifecycleBase);
    } else {
      emitJobEvent(turn.userId, "job_failed", {
        ...lifecycleBase,
        reason: derived.status === "declined" ? "screen_blocked" : "provider_error",
        code: derived.failure ?? undefined,
      });
    }
    if (derived.status !== "ready" || derived.imagesRequested === 0) return;

    // ↪ Reference pre-check: a reference deleted (or otherwise dead) while the
    // turn sat in the queue can never render — record ONE failure instead of
    // burning the per-slot retries below on guaranteed misses. Nothing was
    // reserved, so nothing to refund; the turn stays ready with its failure
    // entry (the delivered-short Retry UI, same as the HTTP path).
    if (derived.referenceImageId) {
      const ref = await findUserImage(turn.userId, derived.referenceImageId);
      if (!ref || ref.characterLineageId !== session.characterLineageId) {
        await recordTurnFailure(turn.userId, turn, "generation_failed");
        return;
      }
    }

    // Sequential image loop with the client's silent-retry discipline.
    // ponytail: concurrency 1 in the background path; parallelize when queue
    // latency ever matters.
    for (let i = 0; i < derived.imagesRequested; i++) {
      let done = false;
      for (let r = 0; r <= IMAGE_RETRIES && !done; r++) {
        // Ref-keyed since §10 A2 — `turn.id` is the uuid PK the queue works in.
        // Durable (ST-F5): a provider past the deadline hands the job to the
        // sweeper, which attaches the image to this turn — instead of a refund
        // and a fresh job per retry with the first ones still rendering.
        const res = await generateStudioTurnImage(turn.userId, turn.shortId, { durable: true });
        if (res.ok || res.code === "pending") done = true;
        else if (
          (res.code === "rate_limited" || res.code === "busy") &&
          res.retryAfterSec &&
          res.retryAfterSec <= 120
        ) {
          const waitMs = res.retryAfterSec * 1000;
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          r -= 1; // a rate/concurrency brake is not a failure attempt
        } else if (res.code !== "generation_failed") {
          return; // refused / balance ran out mid-loop / turn complete — stop
        }
      }
    }
  } catch (err) {
    reportError("studio.queue/run", err);
    await updateQueuedTurn(turn, { nextAttemptAt: nowMs() + RECHECK_MS }).catch(() => {});
  }
}

/** The reaper: queued turns that never saw credit fail as payment_timeout. */
export async function expireStaleStudioTurns(): Promise<number> {
  const cutoff = nowMs() - STALE_MS;
  const res = await db.execute<{ user_id: string; id: string; session_id: string }>(sql`
    UPDATE ${studioTurn}
    SET status = 'failed', next_attempt_at = NULL,
        failures = failures || jsonb_build_array(jsonb_build_object('code', 'payment_timeout', 'at', ${nowMs()}::bigint))
    WHERE status = 'queued' AND created_at < ${cutoff}
    RETURNING user_id, id, session_id
  `);
  for (const row of res.rows) {
    emitJobEvent(String(row.user_id), "job_canceled", {
      kind: "studio_turn",
      job_id: String(row.id),
      session_id: String(row.session_id),
      reason: "timeout",
      code: "payment_timeout",
    });
  }
  return res.rowCount ?? 0;
}
