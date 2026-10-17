import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACHIEVEMENT_COUNT,
  ACHIEVEMENT_TOAST_MS,
  celebrate,
  PHONE_TIER_QUERY,
  resetCelebrations,
  STREAK_COUNT,
  WELCOME_PER_CANNON,
  WELCOME_PER_CANNON_PHONE,
  WELCOME_STREAM_MS,
  WELCOME_STREAM_MS_PHONE,
  WELCOME_TOAST_MS,
} from "./celebrate";

const shoot = Object.assign(
  vi.fn((_opts: { particleCount?: number }) => Promise.resolve(null)),
  { reset: () => undefined },
);
const create = vi.fn(() => shoot);
vi.mock("canvas-confetti", () => ({ default: { create } }));

// ── Drift guard: the celebration numbers + the ONE door to canvas-confetti ───
// The numbers are the owner-approved look (reference demo, celebrations doc);
// a change here is a product decision, not a tweak.

describe("celebration presets", () => {
  it("keeps the approved particle counts and timings", () => {
    expect(WELCOME_PER_CANNON).toBe(90);
    expect(WELCOME_STREAM_MS).toBe(900);
    // decision 2 (2026-10-15): the phone tier is two thirds of the demo, by viewport, never by sniffing.
    expect(WELCOME_PER_CANNON_PHONE).toBe(60);
    expect(WELCOME_STREAM_MS_PHONE).toBe(600);
    expect(PHONE_TIER_QUERY).toBe("(max-width: 639px)"); // Tailwind's default `sm`
    expect(ACHIEVEMENT_COUNT).toBe(55);
    expect(STREAK_COUNT).toBe(45);
    expect(WELCOME_TOAST_MS).toBe(9_000); // decision 1 (2026-10-15): the card lost its body line
    expect(ACHIEVEMENT_TOAST_MS).toBe(3200);
  });
});

/** jsdom has no matchMedia: answer the phone-tier query as told, reduced motion as off. */
function stubMatchMedia(phone: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === PHONE_TIER_QUERY && phone }) as MediaQueryList);
}
/** The cannons are the first two shots; the stream frames follow until their deadline. */
async function welcomeCannons(): Promise<(number | undefined)[]> {
  shoot.mockClear();
  celebrate("welcome");
  await vi.waitFor(() => expect(shoot.mock.calls.length).toBeGreaterThanOrEqual(2));
  resetCelebrations();
  return shoot.mock.calls.slice(0, 2).map(([opts]) => opts.particleCount);
}

describe("the welcome picks its tier by viewport", () => {
  afterEach(() => {
    resetCelebrations();
    vi.unstubAllGlobals();
  });

  it("fires the demo numbers from `sm` up", async () => {
    stubMatchMedia(false);
    expect(await welcomeCannons()).toEqual([WELCOME_PER_CANNON, WELCOME_PER_CANNON]);
  });

  it("fires the phone pair below `sm`", async () => {
    stubMatchMedia(true);
    expect(await welcomeCannons()).toEqual([WELCOME_PER_CANNON_PHONE, WELCOME_PER_CANNON_PHONE]);
  });
});

// Regression: ISSUE-001 — the welcome's paper waited for the chunk to download AFTER the card showed
// Found by /qa on 2026-10-16 (Session 8): 1.3–2.6 s behind the card on a cold dev server
describe("preloadCelebrations", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    create.mockClear();
  });

  it("downloads the library before the celebration fires, once", async () => {
    vi.resetModules();
    stubMatchMedia(false);
    const fresh = await import("./celebrate");
    fresh.preloadCelebrations();
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    fresh.preloadCelebrations();
    fresh.celebrate("achievement");
    await vi.waitFor(() => expect(shoot).toHaveBeenCalled());
    expect(create).toHaveBeenCalledTimes(1);
    fresh.resetCelebrations();
  });

  it("downloads nothing for a viewer who asked for less motion", async () => {
    vi.resetModules();
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }) as MediaQueryList);
    const fresh = await import("./celebrate");
    const before = create.mock.calls.length;
    fresh.preloadCelebrations();
    await new Promise((r) => setTimeout(r, 20));
    expect(create.mock.calls.length).toBe(before);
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
