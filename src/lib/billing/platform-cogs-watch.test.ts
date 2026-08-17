import { describe, expect, it } from "vitest";
import {
  cogsSpike,
  LEDGER_COVERED_TASKS,
  PLATFORM_ONLY_TASKS,
  USER_METERED_TASKS,
  type CogsBucket,
} from "@/lib/billing/platform-cogs-watch";
import { MIN_ALERT_VOLUME_MICRO } from "@/lib/billing/margin-policy";
import { LLM_TASKS } from "@/lib/prompts/tasks";

// Threshold logic only — the two-legged aggregation SQL is EXECUTED against real
// Postgres in scripts/billing-realized-margin-tests.ts (fragility rule 15).

const $ = (dollars: number): number => Math.round(dollars * 1_000_000);

/** `today` plus a run of equal history days, as the query would return them. */
const buckets = (today: number, history: number[]): CogsBucket[] => [
  { bucket: 0, micro: today },
  ...history.map((micro, i) => ({ bucket: i + 1, micro })),
];
const flat = (micro: number, days = 8): number[] => Array.from({ length: days }, () => micro);

describe("task money-classification (the disjointness guard)", () => {
  it("every LLM task is classified exactly once", () => {
    // A task missing here would silently fall into the wrong COGS leg — the
    // exact double-count this classification exists to fix (creator deal/build
    // rows counted in BOTH the usage and ledger legs until 2026-08-16). Adding
    // a task to TASK_DEFS must fail this test until its money story is decided.
    const classified = [...LEDGER_COVERED_TASKS, ...PLATFORM_ONLY_TASKS, ...USER_METERED_TASKS];
    expect(classified.sort()).toEqual([...LLM_TASKS].sort());
    expect(new Set(classified).size).toBe(classified.length);
  });
});

describe("platform-COGS spike (P8)", () => {
  it("fires when the last 24h clears the multiple of the trailing median", () => {
    expect(cogsSpike(buckets($(31), flat($(10))), 3)).toMatchObject({
      todayMicro: $(31),
      medianMicro: $(10),
      multiple: 3.1,
    });
  });

  it("stays quiet at exactly the threshold — strict `>`, like every other floor here", () => {
    expect(cogsSpike(buckets($(30), flat($(10))), 3)).toBeNull();
  });

  it("stays quiet on an ordinary day", () => {
    expect(cogsSpike(buckets($(11), flat($(10))), 3)).toBeNull();
  });

  it("honours a tightened threshold", () => {
    expect(cogsSpike(buckets($(16), flat($(10))), 3)).toBeNull();
    expect(cogsSpike(buckets($(16), flat($(10))), 1.5)).not.toBeNull();
  });

  it("uses the MEDIAN, so one prior spike can't hide the next one", () => {
    // A single $500 day among $10 days: the mean is ~$71 and would swallow a
    // $40 spike whole; the median stays $10 and reports it.
    const history = [$(500), ...flat($(10), 7)];
    expect(cogsSpike(buckets($(40), history), 3)).not.toBeNull();
  });

  it("says nothing before there is enough history to have a normal", () => {
    expect(cogsSpike(buckets($(100), flat($(1), 3)), 3)).toBeNull();
  });

  it("says nothing when baseline spend is trivial — 3× of 30¢ is not an incident", () => {
    expect(cogsSpike(buckets($(50), flat(MIN_ALERT_VOLUME_MICRO - 1)), 3)).toBeNull();
    // The same relative jump on real volume DOES fire.
    expect(cogsSpike(buckets($(50), flat($(10))), 3)).not.toBeNull();
  });

  it("treats a missing today-bucket as zero spend, not as a spike", () => {
    expect(cogsSpike(flat($(10)).map((micro, i) => ({ bucket: i + 1, micro })), 3)).toBeNull();
  });

  it("averages the two middle buckets on an even-length history", () => {
    // 6 history buckets: [10,10,10,20,20,20] → median $15, so $46 clears 3×.
    const history = [$(10), $(10), $(10), $(20), $(20), $(20)];
    expect(cogsSpike(buckets($(46), history), 3)).toMatchObject({ medianMicro: $(15) });
    expect(cogsSpike(buckets($(44), history), 3)).toBeNull();
  });
});
