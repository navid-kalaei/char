// Provider-neutral webhook archive, shared by every payment rail's webhook
// ROUTE. Lives in its own module (not payment-providers-server.ts) so provider
// modules can import it without creating a server-registry ↔ provider cycle.
//
// Provider-loss resilience: webhook_event now stores each SIGNATURE-VERIFIED
// delivery's raw body — if a provider account is terminated (dashboard + API
// gone), this archive is the complete, replayable history of every money event
// they ever sent us. Written BEFORE dispatch so a mid-processing crash still
// archives; outcome stamped after.
//
// ⚠️ NEVER an idempotency gate. Money idempotency is the ledger's
// (source, ref_id) unique key — nothing may skip dispatch because an archive
// row exists, or a mid-failure + provider retry would be blocked as "already
// seen" and the credit lost. onConflictDoNothing keeps the FIRST delivery's
// body; replays change nothing.
//
// PII: raw bodies carry customer emails/last4. The retention prune
// (instrumentation-node.ts, CHAR_WEBHOOK_ARCHIVE_RETENTION_DAYS) NULLs bodies
// past the window keeping the structured row, and account erasure scrubs rows
// carrying the erased user's id. Only verified payloads reach this module, so
// an unsigned attacker cannot grow the table.

import { db, webhookEvent } from "@/db/index";
import { sql, and, eq } from "drizzle-orm";

/** Bound a pathological-but-validly-signed payload; typical events are <10 KB. */
const MAX_ARCHIVED_BODY_BYTES = 64 * 1024;

/** Archive one verified delivery. Call AFTER signature verification, BEFORE
 * dispatch. Best-effort (never throws): archiving must not break crediting. */
export async function archiveWebhookEvent(
  provider: string,
  event: { id: string; type: string; rawBody?: string; userId?: string | null }
): Promise<void> {
  let payload: Record<string, unknown> | null = null;
  if (event.rawBody !== undefined) {
    try {
      const parsed: unknown = JSON.parse(event.rawBody);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      // raw_body is the truth; a parse failure just leaves payload null.
    }
  }
  await db
    .insert(webhookEvent)
    .values({
      provider,
      eventId: event.id,
      type: event.type,
      rawBody: event.rawBody?.slice(0, MAX_ARCHIVED_BODY_BYTES) ?? null,
      payload,
      userId: event.userId ?? null,
    })
    .onConflictDoNothing()
    .catch(() => {});
}

/** Stamp how dispatch went. Best-effort bookkeeping — never throws, and a
 * missing stamp (crash between archive and here) just reads as outcome NULL. */
export async function markWebhookOutcome(
  provider: string,
  eventId: string,
  outcome: "ok" | "error"
): Promise<void> {
  await db
    .update(webhookEvent)
    .set({ outcome, processedAt: sql`now()` })
    .where(and(eq(webhookEvent.provider, provider), eq(webhookEvent.eventId, eventId)))
    .catch(() => {});
}
