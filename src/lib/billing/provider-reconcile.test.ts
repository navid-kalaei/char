import { describe, expect, it } from "vitest";
import {
  diffProviderFacts,
  type LocalFact,
  type SnapshotFact,
} from "@/lib/billing/provider-reconcile";

const snap = (externalId: string, amountMicro: number, settled = true): SnapshotFact => ({
  provider: "stripe",
  externalId,
  amountMicro,
  settled,
});
const locals = (entries: Array<[string, LocalFact]>) => new Map(entries);

describe("diffProviderFacts", () => {
  it("agreeing sides produce zero drift", () => {
    const drifts = diffProviderFacts(
      "stripe",
      [snap("cs_1", 10_000_000)],
      locals([["cs_1", { status: "succeeded", amountMicro: 10_000_000 }]])
    );
    expect(drifts).toEqual([]);
  });

  it("flags a settled provider record we never credited", () => {
    expect(
      diffProviderFacts("stripe", [snap("cs_lost", 10_000_000)], locals([]))
    ).toEqual([
      { kind: "settled_uncredited", provider: "stripe", externalId: "cs_lost", amountMicro: 10_000_000 },
    ]);
    // A local row stuck in a NON-credited status is the same failure.
    expect(
      diffProviderFacts(
        "stripe",
        [snap("cs_stuck", 10_000_000)],
        locals([["cs_stuck", { status: "created", amountMicro: 10_000_000 }]])
      )
    ).toHaveLength(1);
  });

  it("flags an amount mismatch on a credited row", () => {
    expect(
      diffProviderFacts(
        "stripe",
        [snap("cs_1", 15_000_000)],
        locals([["cs_1", { status: "succeeded", amountMicro: 10_000_000 }]])
      )
    ).toEqual([
      {
        kind: "amount_mismatch",
        provider: "stripe",
        externalId: "cs_1",
        providerMicro: 15_000_000,
        localMicro: 10_000_000,
      },
    ]);
  });

  it("flags a credited local row the provider's records don't contain", () => {
    expect(
      diffProviderFacts("stripe", [], locals([["cs_ghost", { status: "succeeded", amountMicro: 5 }]]))
    ).toEqual([{ kind: "unknown_at_provider", provider: "stripe", providerRef: "cs_ghost" }]);
  });

  it("unsettled provider records and uncredited local rows are not drift", () => {
    const drifts = diffProviderFacts(
      "stripe",
      [snap("cs_pending", 10_000_000, false)],
      locals([
        ["cs_pending", { status: "created", amountMicro: 10_000_000 }],
        ["cs_abandoned", { status: "expired", amountMicro: 5_000_000 }],
      ])
    );
    expect(drifts).toEqual([]);
  });

  it("nowpayments statuses count as credited via 'finished'", () => {
    const drifts = diffProviderFacts(
      "nowpayments",
      [{ provider: "nowpayments", externalId: "pay:1", amountMicro: 16_000_000, settled: true }],
      locals([["pay:1", { status: "finished", amountMicro: 16_000_000 }]])
    );
    expect(drifts).toEqual([]);
  });
});
