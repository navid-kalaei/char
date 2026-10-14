// The ONE entitlement seam for LLM task features (R10 / D13 / D14). Task features
// are managed-tier only AND metered from click 1, so the gate is: managed access
// (isManagedSource — the sole managed-vs-BYOK decider) AND a positive wallet
// balance. The two failure reasons are DISTINCT product states, never conflated:
//   • byok                 → the feature is tier-gated off (U3: disabled + upgrade).
//   • insufficient_balance → managed but out of credit (U4: enabled → top-up).
//
// This is the security boundary (the disabled control + tooltip is only UX). It is
// enforced in the executor (task-executor.ts), so a BYOK user calling the API
// directly is rejected regardless of the client. Swapping to an explicit plan/tier
// entity later (D13) touches only this function.

import { getBalance } from "@/lib/billing/wallet";
import { isManagedSource } from "@/lib/connection/providers";
import { readEffectiveSettings, type AppSettings } from "@/lib/settings/settings";

export type Entitlement =
  | { ok: true; availableMicro: number }
  | { ok: false; reason: "byok" }
  | { ok: false; reason: "insufficient_balance"; availableMicro: number };

/**
 * Whether `userId` may run LLM task features right now. Identity/tier come only
 * from the server-resolved settings + wallet — never from the request. Pass
 * `settings` when the caller already has it (the executor does), else it is read.
 */
export async function canUseLlmTasks(
  userId: string,
  settings?: AppSettings,
): Promise<Entitlement> {
  const s = settings ?? (await readEffectiveSettings(userId));
  if (!isManagedSource(s.connection.source)) return { ok: false, reason: "byok" };
  const { availableMicro } = await getBalance(userId);
  if (availableMicro <= 0) return { ok: false, reason: "insufficient_balance", availableMicro };
  return { ok: true, availableMicro };
}

/**
 * Billing audit F5 — whether memory work (the rolling summary, entity extraction,
 * a backfill) may run for `userId`. It debits reserve-less, so a managed user at or
 * below $0 is refused; BYOK always passes (it runs on the user's own key, and their
 * wallet is irrelevant). The same predicate as canUseLlmTasks, minus the tier gate.
 */
export async function canRunMemoryWork(userId: string, settings?: AppSettings): Promise<boolean> {
  const e = await canUseLlmTasks(userId, settings);
  return e.ok || e.reason === "byok";
}
