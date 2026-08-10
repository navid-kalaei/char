// Pure provider-drift diff — no db import (mirrors margin-sql.ts/timing.ts), so
// vitest covers it without Postgres and scripts/ts-register.mjs can load it.
//
// The daily snapshot sweep (provider-snapshots.ts) pulls the provider's own
// records and this function answers: does OUR mirror agree? Three drift kinds,
// each an alertPaymentAnomaly at the call site:
// - settled_uncredited: the provider says money settled; our topup row never
//   reached a credited status. The user paid and got nothing — the worst one.
// - amount_mismatch: both sides know the object but disagree on the amount.
// - unknown_at_provider: we recorded a settled top-up the provider's records
//   don't contain — either our bug or their data loss; both need a human.

export interface SnapshotFact {
  provider: string;
  /** Keyed to match payment_topup.provider_ref for this rail. */
  externalId: string;
  amountMicro: number;
  /** True when the provider's record says the money settled. */
  settled: boolean;
}

export interface LocalFact {
  status: string;
  amountMicro: number;
}

/** payment_topup statuses that mean "the wallet was credited for this". */
const CREDITED_STATUSES = new Set(["succeeded", "finished"]);

export type ProviderDrift =
  | { kind: "settled_uncredited"; provider: string; externalId: string; amountMicro: number }
  | {
      kind: "amount_mismatch";
      provider: string;
      externalId: string;
      providerMicro: number;
      localMicro: number;
    }
  | { kind: "unknown_at_provider"; provider: string; providerRef: string };

/**
 * Diff one provider's settled records against our topup mirror.
 * `locals` is keyed by provider_ref; the caller pre-filters BOTH sides to the
 * same time window (with margin on the local side — see provider-snapshots.ts)
 * so boundary rows don't read as missing.
 */
export function diffProviderFacts(
  provider: string,
  snapshots: SnapshotFact[],
  locals: Map<string, LocalFact>
): ProviderDrift[] {
  const drifts: ProviderDrift[] = [];
  const settledAtProvider = new Set<string>();
  for (const snap of snapshots) {
    if (!snap.settled) continue;
    settledAtProvider.add(snap.externalId);
    const local = locals.get(snap.externalId);
    if (!local || !CREDITED_STATUSES.has(local.status)) {
      drifts.push({
        kind: "settled_uncredited",
        provider: snap.provider,
        externalId: snap.externalId,
        amountMicro: snap.amountMicro,
      });
      continue;
    }
    if (local.amountMicro !== snap.amountMicro) {
      drifts.push({
        kind: "amount_mismatch",
        provider: snap.provider,
        externalId: snap.externalId,
        providerMicro: snap.amountMicro,
        localMicro: local.amountMicro,
      });
    }
  }
  for (const [ref, local] of locals) {
    if (CREDITED_STATUSES.has(local.status) && !settledAtProvider.has(ref)) {
      drifts.push({ kind: "unknown_at_provider", provider, providerRef: ref });
    }
  }
  return drifts;
}
