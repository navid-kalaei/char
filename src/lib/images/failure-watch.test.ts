// The per-provider breaker's pure core (novita-outage-2026-08-28.md §6.1):
// every threshold/window case is a unit test with no DB, the memory-maintenance
// EXTRACTION_FAILURE_BREAKER pattern. The booted-server half — the gate holding
// BEFORE the reserve — lives in scripts/image-tests.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/index", () => ({ db: {} }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn(), postDiscordBilling: vi.fn() }));

import { __resetFailureWatchForTest, breakerOpen, noteProviderRender, providerUnavailable } from "@/lib/images/failure-watch";
import { reportError } from "@/lib/report-error";

// Defaults: threshold 3, open window 5 min (env-overridable via numEnv).
const OPEN_MS = 5 * 60_000;

beforeEach(() => __resetFailureWatchForTest());
afterEach(() => vi.clearAllMocks());

describe("breakerOpen (pure)", () => {
  it("is closed while never tripped, and when the threshold is 0 (breaker off)", () => {
    expect(breakerOpen({ failures: 99, openedAt: null }, 1_000, 3, OPEN_MS)).toBe(false);
    expect(breakerOpen({ failures: 99, openedAt: 500 }, 1_000, 0, OPEN_MS)).toBe(false);
  });

  it("is open inside the window and closed once it lapses", () => {
    const s = { failures: 3, openedAt: 1_000 };
    expect(breakerOpen(s, 1_000 + OPEN_MS - 1, 3, OPEN_MS)).toBe(true);
    expect(breakerOpen(s, 1_000 + OPEN_MS, 3, OPEN_MS)).toBe(false);
  });
});

describe("noteProviderRender / providerUnavailable", () => {
  it("trips after N consecutive failures, alerts once, and refuses renders for the window", () => {
    const t = 10_000;
    noteProviderRender("runpod", "failed", t);
    noteProviderRender("runpod", "failed", t + 1);
    expect(providerUnavailable("runpod", t + 2)).toBe(false);
    noteProviderRender("runpod", "failed", t + 2);
    expect(providerUnavailable("runpod", t + 3)).toBe(true);
    expect(providerUnavailable("runpod", t + 2 + OPEN_MS - 1)).toBe(true);
    expect(providerUnavailable("runpod", t + 2 + OPEN_MS)).toBe(false);
    expect(reportError).toHaveBeenCalledTimes(1);
    // More failures while open don't re-alert.
    noteProviderRender("runpod", "failed", t + 10);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("a success resets the streak — failures must be CONSECUTIVE", () => {
    noteProviderRender("runpod", "failed", 1);
    noteProviderRender("runpod", "failed", 2);
    noteProviderRender("runpod", "ok", 3);
    noteProviderRender("runpod", "failed", 4);
    noteProviderRender("runpod", "failed", 5);
    expect(providerUnavailable("runpod", 6)).toBe(false);
  });

  it("half-open: after the window lapses it takes N FRESH failures to re-trip", () => {
    for (let i = 0; i < 3; i++) noteProviderRender("runpod", "failed", 100 + i);
    const later = 100 + OPEN_MS + 1_000;
    expect(providerUnavailable("runpod", later)).toBe(false);
    noteProviderRender("runpod", "failed", later);
    expect(providerUnavailable("runpod", later + 1)).toBe(false);
    noteProviderRender("runpod", "failed", later + 1);
    noteProviderRender("runpod", "failed", later + 2);
    expect(providerUnavailable("runpod", later + 3)).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it("providers are independent — novita's streak never opens runpod", () => {
    for (let i = 0; i < 5; i++) noteProviderRender("novita", "failed", i);
    expect(providerUnavailable("novita", 10)).toBe(true);
    expect(providerUnavailable("runpod", 10)).toBe(false);
  });
});
