import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  ACHIEVEMENT_COUNT,
  ACHIEVEMENT_TOAST_MS,
  STREAK_COUNT,
  WELCOME_PER_CANNON,
  WELCOME_STREAM_MS,
  WELCOME_TOAST_MS,
} from "./celebrate";
import {
  CelebrationToastHost,
  dismissCelebrationToast,
  pauseCelebrationToast,
  resumeCelebrationToast,
  showCelebrationToast,
} from "./celebration-toast";

// ── Drift guard: the celebration numbers + the ONE door to canvas-confetti ───
// The numbers are the owner-approved look (reference demo, celebrations doc);
// a change here is a product decision, not a tweak.

describe("celebration presets", () => {
  it("keeps the approved particle counts and timings", () => {
    expect(WELCOME_PER_CANNON).toBe(90);
    expect(WELCOME_STREAM_MS).toBe(900);
    expect(ACHIEVEMENT_COUNT).toBe(55);
    expect(STREAK_COUNT).toBe(45);
    expect(WELCOME_TOAST_MS).toBe(12_000);
    expect(ACHIEVEMENT_TOAST_MS).toBe(3200);
  });
});

const SRC = join(__dirname, "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full.slice(SRC.length + 1));
  }
  return out;
}

describe("canvas-confetti has one door", () => {
  it("only components/celebrations/celebrate.ts imports it", () => {
    const importers = walk(SRC).filter((file) =>
      /from\s+["']canvas-confetti["']|import\(\s*["']canvas-confetti["']\s*\)|require\(\s*["']canvas-confetti["']/.test(
        readFileSync(join(SRC, file), "utf8"),
      ),
    );
    expect(importers).toEqual(["components/celebrations/celebrate.ts"]);
  });
});

describe("celebration toast queue", () => {
  it("shows the head for its own ms, then the next; tap-dismiss advances", () => {
    vi.useFakeTimers();
    render(createElement(CelebrationToastHost));
    act(() => {
      showCelebrationToast({ title: "first", ms: 1000 });
      showCelebrationToast({ title: "second", ms: 2000 });
    });
    expect(screen.getByRole("status").textContent).toContain("first");
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("status").textContent).toContain("second");
    act(() => vi.advanceTimersByTime(1999));
    expect(screen.getByRole("status").textContent).toContain("second");
    act(() => dismissCelebrationToast());
    expect(screen.getByRole("status").textContent).toBe("");
    vi.useRealTimers();
  });

  it("a linked toast is a card with a close button, and hover/focus holds it", () => {
    vi.useFakeTimers();
    render(createElement(CelebrationToastHost));
    act(() => showCelebrationToast({ title: "hi", ms: 1000, links: [{ href: "/", label: "Discover characters" }] }));
    expect(screen.getByRole("link", { name: "Discover characters" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    act(() => pauseCelebrationToast());
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("status").textContent).toContain("hi");
    act(() => resumeCelebrationToast());
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("status").textContent).toBe("");
    vi.useRealTimers();
  });

  // Regression (celebrations Session 3, 2026-10-14): at z-dialog the Discord
  // ask / Remix dialog backdrop hid the toast while the paper painted on top.
  it("sits on the paper's rung, above every dialog", () => {
    const { container } = render(createElement(CelebrationToastHost));
    expect(container.querySelector('[role="status"]')?.className).toMatch(/\bz-consent\b/);
  });
});
