// Quality audit §11.14 — the admin users list renders each user twice (mobile
// cards + desktop table). These prove the two views now derive the SAME values
// from the SAME code: one token total, one banned badge, one online dot.

import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BannedStatus, OnlineDot, TokensCell, fmtTokens, tokensTotal } from "./admin-user-cells";

afterEach(cleanup);

describe("tokensTotal", () => {
  it("sums sent + received", () => {
    expect(tokensTotal({ tokensSent: 1200, tokensReceived: 900 })).toBe(2100);
    expect(tokensTotal({ tokensSent: 0, tokensReceived: 0 })).toBe(0);
  });
});

describe("fmtTokens", () => {
  it("compacts at the k/M thresholds", () => {
    expect(fmtTokens(999)).toBe("999");
    expect(fmtTokens(1234)).toBe("1.2k");
    expect(fmtTokens(12_345)).toBe("12k");
    expect(fmtTokens(1_200_000)).toBe("1.2M");
  });
});

describe("TokensCell", () => {
  it("renders the compact mobile form", () => {
    const { container } = render(<TokensCell sent={1234} received={900} />);
    expect(container.textContent).toBe("1.2k/900");
  });

  it("renders the desktop arrow form with an exact-count tooltip", () => {
    const { container } = render(<TokensCell sent={1234} received={900} withArrows />);
    expect(container.textContent).toBe("↑1.2k ↓900");
    expect(screen.getByTitle("1,234 sent · 900 received")).toBeTruthy();
  });

  it("shows an em dash for a zero total in BOTH forms (mobile and desktop agree)", () => {
    const mobile = render(<TokensCell sent={0} received={0} />);
    expect(mobile.container.textContent).toBe("—");
    cleanup();
    const desktop = render(<TokensCell sent={0} received={0} withArrows />);
    expect(desktop.container.textContent).toBe("—");
  });

  it("shows counts (not a dash) when only one side is non-zero", () => {
    const { container } = render(<TokensCell sent={0} received={42} />);
    expect(container.textContent).toBe("0/42");
  });
});

describe("OnlineDot", () => {
  it("pulses and is labelled when online", () => {
    const dot = render(<OnlineDot online />).container.firstElementChild;
    expect(dot?.getAttribute("aria-label")).toBe("Online now");
    expect(dot?.className).toContain("animate-pulse");
    // --online, not --success: this is human presence (the "members online"
    // token), not a success state.
    expect(dot?.className).toContain("bg-online");
  });

  it("is a transparent, unlabelled spacer when offline", () => {
    const dot = render(<OnlineDot online={false} />).container.firstElementChild;
    expect(dot?.getAttribute("aria-label")).toBeNull();
    expect(dot?.className).toContain("bg-transparent");
    expect(dot?.className).not.toContain("animate-pulse");
  });
});

describe("BannedStatus", () => {
  it("reads Banned in destructive colour when banned", () => {
    const { container } = render(<BannedStatus banned />);
    expect(container.textContent).toBe("Banned");
    expect(container.firstElementChild?.className).toContain("text-destructive");
  });

  it("reads Active for both false and null (never-banned users store null)", () => {
    for (const banned of [false, null] as const) {
      const { container } = render(<BannedStatus banned={banned} />);
      expect(container.textContent).toBe("Active");
      expect(container.firstElementChild?.className).toContain("text-success");
      cleanup();
    }
  });
});
