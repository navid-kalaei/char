// Daily provider-snapshot sweep — the impure driver around the pure diff in
// provider-reconcile.ts. For each configured rail: (1) exportSnapshots() pulls
// the provider's own records into provider_snapshot (windowed re-pull, no
// cursor state — a wedged run self-heals next tick); (2) the snapshot facts are
// diffed against our payment_topup mirror; (3) each drift fires ONE
// alertPaymentAnomaly per process (alerted-once dedupe, same posture as the
// nowpayments sweep). Runs on the CHAR_SNAPSHOT_INTERVAL_MS loop
// (instrumentation-node.ts) under its own advisory lock.

import { sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): also loaded by the strip-only script
// loader (scripts/ts-register.mjs), which honours neither alias nor dir import.
import { db } from "@/db/index";
import { numEnv } from "@/lib/env-flags";
import { PAYMENT_PROVIDER_IDS, type PaymentProviderId } from "@/lib/billing/payment-providers";
import { PAYMENT_PROVIDER_BACKENDS, activeProviderIds } from "@/lib/billing/payment-providers-server";
import {
  diffProviderFacts,
  type LocalFact,
  type ProviderDrift,
  type SnapshotFact,
} from "@/lib/billing/provider-reconcile";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

const MICRO_PER_CENT = 10_000;
export const DEFAULT_SNAPSHOT_WINDOW_DAYS = 30;
/** Local rows are windowed TIGHTER than provider snapshots so a top-up created
 * right at the snapshot boundary can't read as "unknown at provider". */
const LOCAL_WINDOW_MARGIN_DAYS = 2;

// One alert per (provider, kind, ref) per process — the sweep re-runs daily and
// a still-broken row must not re-alert every tick; a redeploy re-alerting is a
// feature (same posture as nowpayments.ts alertedOnce).
const alerted = new Set<string>();

function snapshotWindowDays(): number {
  const days = numEnv(process.env.CHAR_SNAPSHOT_WINDOW_DAYS, DEFAULT_SNAPSHOT_WINDOW_DAYS);
  return days > 0 ? days : DEFAULT_SNAPSHOT_WINDOW_DAYS;
}

/** Build the provider-side facts from stored snapshots (NOT from live API
 * calls — the diff must reflect what we durably archived). */
async function snapshotFactsFor(provider: PaymentProviderId, windowDays: number): Promise<SnapshotFact[]> {
  if (provider === "stripe") {
    // Settled checkout sessions are the credit-driving object (provider_ref =
    // session id on the topup row).
    const { rows } = await db.execute<{ external_id: string; amount_total: string | null }>(
      sql`SELECT external_id, payload->>'amount_total' AS amount_total
            FROM provider_snapshot
           WHERE provider = 'stripe' AND kind = 'checkout_session'
             AND payload->>'payment_status' = 'paid'
             AND fetched_at > now() - make_interval(days => ${windowDays + LOCAL_WINDOW_MARGIN_DAYS})`
    );
    return rows.map((r) => ({
      provider,
      externalId: r.external_id,
      amountMicro: Number(r.amount_total ?? 0) * MICRO_PER_CENT,
      settled: true,
    }));
  }
  // nowpayments: finished payments; topup rows are repointed to `pay:<id>`.
  const { rows } = await db.execute<{ external_id: string; price_amount: string | null }>(
    sql`SELECT external_id, payload->>'price_amount' AS price_amount
          FROM provider_snapshot
         WHERE provider = 'nowpayments' AND kind = 'payment'
           AND payload->>'payment_status' = 'finished'
           AND fetched_at > now() - make_interval(days => ${windowDays + LOCAL_WINDOW_MARGIN_DAYS})`
  );
  return rows.map((r) => ({
    provider,
    externalId: `pay:${r.external_id}`,
    amountMicro: Math.round(Number(r.price_amount ?? 0) * MICRO_PER_USD),
    settled: true,
  }));
}

async function localFactsFor(provider: PaymentProviderId, windowDays: number): Promise<Map<string, LocalFact>> {
  const localDays = Math.max(1, windowDays - LOCAL_WINDOW_MARGIN_DAYS);
  const { rows } = await db.execute<{ provider_ref: string; status: string; amount_micro: string }>(
    sql`SELECT provider_ref, status, amount_micro FROM payment_topup
         WHERE provider = ${provider}
           AND created_at > now() - make_interval(days => ${localDays})`
  );
  return new Map(
    rows.map((r) => [r.provider_ref, { status: r.status, amountMicro: Number(r.amount_micro) }])
  );
}

export interface SnapshotSweepReport {
  exported: Array<{ provider: string; kind: string; upserted: number }>;
  drifts: ProviderDrift[];
  /** Rails skipped (unconfigured or no exporter). */
  skipped: PaymentProviderId[];
}

/** Diff STORED snapshots against the topup mirror for one rail — no provider
 * API calls, so the admin endpoint can compute this live and cheaply. */
export async function computeProviderDrifts(provider: PaymentProviderId): Promise<ProviderDrift[]> {
  const windowDays = snapshotWindowDays();
  const [snapshots, locals] = await Promise.all([
    snapshotFactsFor(provider, windowDays),
    localFactsFor(provider, windowDays),
  ]);
  return diffProviderFacts(provider, snapshots, locals);
}

/** One export+reconcile pass — the loop tick body, exported so tests and the
 * admin providers endpoint can drive/read it directly. */
export async function runProviderSnapshotSweep(): Promise<SnapshotSweepReport> {
  const windowDays = snapshotWindowDays();
  const exported: SnapshotSweepReport["exported"] = [];
  const drifts: ProviderDrift[] = [];
  const skipped: PaymentProviderId[] = [];

  for (const provider of PAYMENT_PROVIDER_IDS) {
    const backend = PAYMENT_PROVIDER_BACKENDS[provider];
    if (!backend.configured() || !backend.exportSnapshots) {
      skipped.push(provider);
      continue;
    }
    // Per-rail isolation: one provider's API failure must not skip the other's
    // export or diff. The failed rail's export retries next tick; its diff
    // still runs over whatever snapshots we already hold.
    try {
      const results = await backend.exportSnapshots({ windowDays });
      for (const r of results) exported.push({ provider, ...r });
    } catch (err) {
      console.error(`[provider-snapshots] ${provider} export failed (will retry next tick):`, err);
    }

    const providerDrifts = await computeProviderDrifts(provider);
    drifts.push(...providerDrifts);
    for (const drift of providerDrifts) {
      const key =
        drift.kind === "unknown_at_provider"
          ? `${provider}:${drift.kind}:${drift.providerRef}`
          : `${provider}:${drift.kind}:${drift.externalId}`;
      if (alerted.has(key)) continue;
      alerted.add(key);
      // Lazy import keeps Sentry out of the type-stripped script loader.
      void import("@/lib/report-error")
        .then((m) => m.alertPaymentAnomaly("provider-drift", { ...drift }))
        .catch(() => {});
    }
  }
  return { exported, drifts, skipped };
}

export interface ProviderStatus {
  provider: PaymentProviderId;
  configured: boolean;
  /** Configured AND switched on in CHAR_PAYMENT_RAILS — can start top-ups. */
  active: boolean;
  lastWebhookAt: string | null;
  lastExportAt: string | null;
  snapshotCount: number;
}

/** Per-rail health facts for the admin providers endpoint. */
export async function providerStatuses(): Promise<ProviderStatus[]> {
  const [webhooks, snapshots] = await Promise.all([
    db.execute<{ provider: string; last: string | null }>(
      sql`SELECT provider, MAX(received_at) AS last FROM webhook_event GROUP BY provider`
    ),
    db.execute<{ provider: string; last: string | null; n: string }>(
      sql`SELECT provider, MAX(fetched_at) AS last, COUNT(*) AS n
            FROM provider_snapshot GROUP BY provider`
    ),
  ]);
  const webhookByProvider = new Map(webhooks.rows.map((r) => [r.provider, r.last]));
  const snapshotByProvider = new Map(snapshots.rows.map((r) => [r.provider, r]));
  const active = activeProviderIds();
  return PAYMENT_PROVIDER_IDS.map((provider) => ({
    provider,
    configured: PAYMENT_PROVIDER_BACKENDS[provider].configured(),
    active: active.includes(provider),
    lastWebhookAt: webhookByProvider.get(provider) ?? null,
    lastExportAt: snapshotByProvider.get(provider)?.last ?? null,
    snapshotCount: Number(snapshotByProvider.get(provider)?.n ?? 0),
  }));
}
