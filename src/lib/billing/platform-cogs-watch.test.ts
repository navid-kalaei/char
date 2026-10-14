import { describe, expect, it } from "vitest";
import { PLATFORM_COGS_DAILY_CAP_MICRO } from "@/lib/billing/margin-policy";
import { cogsOverCap, LEDGER_COVERED_TASKS } from "@/lib/billing/platform-cogs-watch";
import { TASK_DEFS } from "@/lib/prompts/tasks";

// Classification completeness is now a COMPILE-TIME property: `cogsClass` is a
// required TaskDef field, so an unclassified task fails `npm run typecheck`
// before any test runs. What remains testable here is the derivation and the
// cap threshold itself.

describe("ledger-covered task derivation", () => {
  it("derives exactly the cogsClass:'ledger' tasks from TASK_DEFS", () => {
    const expected = Object.entries(TASK_DEFS)
      .filter(([, def]) => def.cogsClass === "ledger")
      .map(([task]) => task)
      .sort();
    expect([...LEDGER_COVERED_TASKS].sort()).toEqual(expected);
  });

  it("keeps the creator flat-settle family ledger-covered (the 2026-08-16 double-count)", () => {
    // These are platform-called but settle their summed COGS into the ledger —
    // counting their usage rows too was the double-count the alarm shipped with.
    for (const t of ["creator_suggestion", "creator_build_identity"]) {
      expect(LEDGER_COVERED_TASKS).toContain(t);
    }
    // The IMAGE screen joined them on 2026-10-14 (billing audit F2): it is
    // priced into the image and its cost lands in the image debit's COGS.
    expect(LEDGER_COVERED_TASKS).toContain("image_screen");
    // The free-action screens stay platform-only: usage_event is their ONLY
    // accounting, so they must NOT be excluded from the usage leg.
    expect(LEDGER_COVERED_TASKS).not.toContain("publish_screen");
    expect(LEDGER_COVERED_TASKS).not.toContain("card_screen");
  });
});

describe("cogsOverCap", () => {
  it("alerts strictly above the cap, not at it", () => {
    expect(cogsOverCap(PLATFORM_COGS_DAILY_CAP_MICRO)).toBe(false);
    expect(cogsOverCap(PLATFORM_COGS_DAILY_CAP_MICRO + 1)).toBe(true);
  });

  it("stays quiet on an ordinary day", () => {
    expect(cogsOverCap(0)).toBe(false);
    expect(cogsOverCap(500_000)).toBe(false); // $0.50 — a normal day today
  });
});
