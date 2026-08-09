// Provider-neutral webhook bookkeeping, shared by every payment rail's webhook
// handler. Lives in its own module (not payment-providers-server.ts) so provider
// modules can import it without creating a server-registry ↔ provider cycle.

import { db, webhookEvent } from "@/db/index";

/** Record the event for audit (cheap dedup of no-op deliveries). NOT the
 * idempotency guard — that's the ledger's (source, ref_id) uniqueness keyed on
 * the event id. Record AFTER processing so a mid-failure + provider retry still
 * re-runs the (idempotent) credit rather than being blocked as "already seen". */
export async function recordWebhookEvent(
  provider: string,
  event: { id: string; type: string }
): Promise<void> {
  await db
    .insert(webhookEvent)
    .values({ provider, eventId: event.id, type: event.type })
    .onConflictDoNothing()
    .catch(() => {});
}
