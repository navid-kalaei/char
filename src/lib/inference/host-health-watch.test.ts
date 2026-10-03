import { describe, expect, it } from "vitest";
import {
  CONTENT_FILTER_RATE_FLOOR,
  EMPTY_RATE_FLOOR,
  findHostOutliers,
  HOST_METRICS,
  isOutlier,
  MAD_MULT,
  MIN_SAMPLES,
  releaseCommand,
  DURATION_RATIO_FLOOR,
  TTFT_RATIO_FLOOR,
  type HostHealthRow,
} from "@/lib/inference/host-health-watch";

// The pure core of the nightly sweep: every detection rule is a case with no
// DB. The SQL half and the guardrails run for real in scripts/host-health-tests.ts.

const row = (host: string, over: Partial<HostHealthRow> = {}): HostHealthRow => ({
  model: "char-x",
  backendModel: "vendor/x",
  host,
  n: 100,
  emptyRate: 0.01,
  lengthRate: 0.02,
  contentFilterRate: 0,
  retryRate: 0.01,
  ttftP90Ms: 900,
  durationP90Ms: 8_000,
  ...over,
});

describe("findHostOutliers", () => {
  it("is quiet when every host looks alike", () => {
    expect(findHostOutliers([row("a"), row("b"), row("c")])).toEqual([]);
  });

  it("flags the one host whose empty rate is both an outlier AND past the floor", () => {
    const out = findHostOutliers([row("a"), row("b"), row("c"), row("bad", { emptyRate: 0.3 })]);
    expect(out).toHaveLength(1);
    expect(out[0]?.host).toBe("bad");
    expect(out[0]?.reasons.map((r) => r.metric)).toEqual(["emptyRate"]);
    expect(out[0]?.reasons[0]?.value).toBe(0.3);
  });

  it("does NOT flag a host that is worse than its peers but still under the absolute floor", () => {
    // 4% empties among 0% peers is an outlier by MAD, but under EMPTY_RATE_FLOOR.
    const out = findHostOutliers([row("a", { emptyRate: 0 }), row("b", { emptyRate: 0 }), row("c", { emptyRate: EMPTY_RATE_FLOOR - 0.01 })]);
    expect(out).toEqual([]);
  });

  it("does NOT flag when every host is bad — a 2-point gap over identical peers is not an outlier", () => {
    // Identical peers give a MAD of 0, which would make ANY difference infinite in
    // MAD terms; the minimum-gap rule (the metric's floor) is what keeps this quiet.
    const out = findHostOutliers([row("a", { emptyRate: 0.4 }), row("b", { emptyRate: 0.4 }), row("c", { emptyRate: 0.42 })]);
    expect(out).toEqual([]);
    expect(isOutlier("emptyRate", 0.42, [0.4, 0.4])).toBe(false);
    expect(isOutlier("emptyRate", 0.46, [0.4, 0.4])).toBe(true);
  });

  it("ignores hosts under MIN_SAMPLES — insufficient data is never acted on", () => {
    const out = findHostOutliers([row("a"), row("b"), row("bad", { emptyRate: 0.9, n: MIN_SAMPLES - 1 })]);
    expect(out).toEqual([]);
    expect(findHostOutliers([row("a"), row("b"), row("bad", { emptyRate: 0.9, n: MIN_SAMPLES })])).toHaveLength(1);
  });

  it("a single host has no peers and is never flagged", () => {
    expect(findHostOutliers([row("only", { emptyRate: 0.9 })])).toEqual([]);
  });

  it("judges TTFT by the ratio to the peers' median, not a fixed number", () => {
    const fast = [row("a", { ttftP90Ms: 500 }), row("b", { ttftP90Ms: 550 }), row("c", { ttftP90Ms: 520 })];
    expect(findHostOutliers([...fast, row("slow", { ttftP90Ms: 520 * TTFT_RATIO_FLOOR + 1 })]).map((o) => o.host)).toEqual(["slow"]);
    expect(findHostOutliers([...fast, row("meh", { ttftP90Ms: 800 })])).toEqual([]);
  });

  it("judges wall-clock duration by the ratio to the peers' median — the slow-host case TTFT and the rates cannot see", () => {
    // 2026-10-01: glm-5.2 on Together ran every creator-build stage at a 55 s
    // p90 against Friendli's 9 s and read as healthy on every other metric —
    // a timed-out call writes no row, non-stream calls have no TTFT, and the
    // retry mark lands on the fallback host's row.
    const fast = [row("a", { durationP90Ms: 8_000 }), row("b", { durationP90Ms: 9_000 }), row("c", { durationP90Ms: 8_500 })];
    expect(findHostOutliers([...fast, row("slow", { durationP90Ms: 8_500 * DURATION_RATIO_FLOOR + 1 })]).map((o) => o.host)).toEqual(["slow"]);
    expect(findHostOutliers([...fast, row("meh", { durationP90Ms: 8_500 * DURATION_RATIO_FLOOR - 1 })])).toEqual([]);
    // A host with no duration rows (older data) is simply not judged on it.
    expect(findHostOutliers([...fast, row("unknown", { durationP90Ms: null })])).toEqual([]);
  });

  it("groups by (model, backend): a host is only compared with peers on the same model", () => {
    const out = findHostOutliers([
      row("a"),
      row("b"),
      row("bad", { emptyRate: 0.3 }),
      row("bad", { model: "char-y", backendModel: "vendor/y", emptyRate: 0.3 }), // no peers on char-y
    ]);
    expect(out.map((o) => `${o.model}/${o.host}`)).toEqual(["char-x/bad"]);
  });

  it("collects every failing metric on one host into one outlier, worst-first", () => {
    const out = findHostOutliers([
      row("a"),
      row("b"),
      row("c"),
      row("bad", { emptyRate: 0.3, contentFilterRate: CONTENT_FILTER_RATE_FLOOR + 0.05 }),
      row("meh", { emptyRate: 0.2 }),
    ]);
    expect(out.map((o) => o.host)).toEqual(["bad", "meh"]);
    expect(out[0]?.reasons.map((r) => r.metric).sort()).toEqual(["contentFilterRate", "emptyRate"]);
  });

  it("the MAD threshold is what it says (leave-one-out: the judged host is not its own baseline)", () => {
    // peers at 0.10 / 0.12 / 0.14 → median 0.12, MAD 0.02 → threshold 0.18 (+floor 0.05 and gap ≥ 0.05 met)
    const peers = [row("a", { emptyRate: 0.1 }), row("b", { emptyRate: 0.12 }), row("c", { emptyRate: 0.14 })];
    expect(findHostOutliers([...peers, row("x", { emptyRate: 0.12 + MAD_MULT * 0.02 })])).toEqual([]); // AT threshold — not over
    expect(findHostOutliers([...peers, row("x", { emptyRate: 0.12 + MAD_MULT * 0.02 + 0.001 })])).toHaveLength(1);
  });

  it("every metric the SQL produces is judged", () => {
    expect([...HOST_METRICS].sort()).toEqual(["contentFilterRate", "durationP90Ms", "emptyRate", "lengthRate", "retryRate", "ttftP90Ms"]);
  });
});

describe("releaseCommand", () => {
  it("names the CLI a human runs to revert", () => {
    expect(releaseCommand("abc")).toBe("npm run host:quarantine -- --release abc");
  });
});
