// The screen's share of the image price is DERIVED (catalog price of the active
// image_screen pin × the measured token shape), never typed — these pin the
// derivation, the off switch, and the fail-soft on an unresolvable pin.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { quoteFromTokensPriceMicro } from "@/lib/billing/usage-pricing";
import { TASK_DEFS } from "@/lib/prompts/tasks";

const screenEnabled = vi.fn<() => boolean>(() => true);
const getActivePrompt = vi.fn();
const resolveCatalogModel = vi.fn();
const reportError = vi.fn();

vi.mock("@/lib/moderation-config", () => ({ imageScreenEnabled: () => screenEnabled() }));
vi.mock("@/lib/prompts/prompt-store", () => ({ getActivePrompt: (...a: unknown[]) => getActivePrompt(...a) }));
vi.mock("@/lib/billing/char-catalog", () => ({ resolveCatalogModel: (...a: unknown[]) => resolveCatalogModel(...a) }));
vi.mock("@/lib/report-error", () => ({ reportError: (...a: unknown[]) => reportError(...a) }));

const PRICE = { inputPerMillion: 2.4, outputPerMillion: 3 };

async function load() {
  const mod = await import("@/lib/images/screen-price");
  mod.resetImageScreenPriceCache();
  return mod;
}

describe("imageScreenPriceMicro", () => {
  beforeEach(() => {
    screenEnabled.mockReturnValue(true);
    getActivePrompt.mockResolvedValue({ model: "char-screen" });
    resolveCatalogModel.mockResolvedValue({ id: "char-screen", price: PRICE });
  });
  afterEach(() => vi.clearAllMocks());

  it("is 0 when the screen is off — no call, no cost, the catalog price is the price", async () => {
    screenEnabled.mockReturnValue(false);
    const { imageScreenPriceMicro } = await load();
    expect(await imageScreenPriceMicro()).toBe(0);
    expect(resolveCatalogModel).not.toHaveBeenCalled();
  });

  it("is the ACTIVE pin's branded price at the measured token shape", async () => {
    const { imageScreenPriceMicro, IMAGE_SCREEN_PROMPT_TOKENS_EST } = await load();
    const want = quoteFromTokensPriceMicro(PRICE, IMAGE_SCREEN_PROMPT_TOKENS_EST, TASK_DEFS.image_screen.outputTokenCap).costMicro;
    expect(await imageScreenPriceMicro()).toBe(want);
    expect(want).toBeGreaterThan(0);
    expect(resolveCatalogModel).toHaveBeenCalledWith("char-screen");
  });

  it("follows a repin — the admin's pin, not the code seed", async () => {
    getActivePrompt.mockResolvedValue({ model: "char-screen-v2" });
    resolveCatalogModel.mockResolvedValue({ id: "char-screen-v2", price: { inputPerMillion: 4.8, outputPerMillion: 6 } });
    const { imageScreenPriceMicro, IMAGE_SCREEN_PROMPT_TOKENS_EST } = await load();
    const want = quoteFromTokensPriceMicro(
      { inputPerMillion: 4.8, outputPerMillion: 6 },
      IMAGE_SCREEN_PROMPT_TOKENS_EST,
      TASK_DEFS.image_screen.outputTokenCap,
    ).costMicro;
    expect(await imageScreenPriceMicro()).toBe(want);
    expect(resolveCatalogModel).toHaveBeenCalledWith("char-screen-v2");
  });

  it("falls back to the code seed when no prompt row is active", async () => {
    getActivePrompt.mockRejectedValue(new Error("no active row"));
    const { imageScreenPriceMicro } = await load();
    await imageScreenPriceMicro();
    expect(resolveCatalogModel).toHaveBeenCalledWith(TASK_DEFS.image_screen.model);
  });

  it("is 0 AND reports when the screen is on but its model is not in the catalog", async () => {
    resolveCatalogModel.mockResolvedValue(null);
    const { imageScreenPriceMicro } = await load();
    expect(await imageScreenPriceMicro()).toBe(0);
    expect(reportError).toHaveBeenCalledWith("images.screen-price/unresolved", expect.any(Error), { pin: "char-screen" });
  });

  it("memoises within the TTL (one catalog read per load burst)", async () => {
    const { imageScreenPriceMicro } = await load();
    await imageScreenPriceMicro();
    await imageScreenPriceMicro();
    expect(resolveCatalogModel).toHaveBeenCalledTimes(1);
  });
});

describe("drift guard", () => {
  it("the token estimate is declared ONCE, in screen-price.ts", () => {
    const src = readFileSync(resolve(process.cwd(), "src/lib/images/screen-price.ts"), "utf8");
    expect(src.match(/IMAGE_SCREEN_PROMPT_TOKENS_EST = 3_500/g)?.length).toBe(1);
  });
});
