import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Drift guard (fragility rule 3): the free-first-image grant must size its
// assistant-task headroom with the SAME hold formula the executor takes
// (`managedReserveMicro`, cost-plus.ts). It quoted the bare `reserveMicro`
// for a month after the executor moved to the cost-plus ceiling, and every
// grant-only first turn queued instead of running live.
describe("studio free grant headroom", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/billing/promo/studio-free-grant.ts"), "utf8");

  it("quotes the executor's cost-plus hold, never the bare reserve", () => {
    expect(src).toMatch(/managedReserveMicro\(/);
    expect(src).not.toMatch(/\breserveMicro\(/);
    expect(src).not.toMatch(/from "@\/lib\/billing\/usage-pricing"/);
  });

  it("estimates the prompt at the measured p95, not the system prompt alone", () => {
    const est = /STUDIO_TURN_PROMPT_TOKENS_EST = ([\d_]+)/.exec(src)?.[1];
    expect(Number(est?.replaceAll("_", ""))).toBeGreaterThanOrEqual(3_400);
  });
});
