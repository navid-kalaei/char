// The paid-character price rules, and the drift guard (CLAUDE.md hygiene rule
// 3): the ladder is declared ONCE, in character-pricing.ts. A bare copy of a
// rung anywhere else in src/ (UI copy included — "$4.99" must be formatted from
// the ladder) fails here.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_SALE_MS,
  SALE_REFERENCE_WINDOW_MS,
  UNLOCK_PRICE_POINTS_MICRO,
  effectivePrice,
  formatPriceUsd,
  isUnlockPricePoint,
  saleStartRefusal,
  type SaleInput,
} from "@/lib/community/character-pricing";

const HOME = "src/lib/community/character-pricing.ts";
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

describe("effectivePrice", () => {
  it("is null for a free character", () => {
    expect(effectivePrice({ priceMicro: null, salePriceMicro: null, saleEndsAt: null }, NOW)).toBeNull();
  });

  it("is the list price with no sale", () => {
    expect(effectivePrice({ priceMicro: 4_990_000, salePriceMicro: null, saleEndsAt: null }, NOW)).toEqual({
      priceMicro: 4_990_000,
      listPriceMicro: 4_990_000,
      saleEndsAt: null,
    });
  });

  it("is the sale price while the sale runs, the list price the instant it ends", () => {
    const row = { priceMicro: 4_990_000, salePriceMicro: 2_990_000, saleEndsAt: NOW + DAY };
    expect(effectivePrice(row, NOW)).toEqual({ priceMicro: 2_990_000, listPriceMicro: 4_990_000, saleEndsAt: NOW + DAY });
    expect(effectivePrice(row, NOW + DAY)?.priceMicro).toBe(4_990_000);
    expect(effectivePrice(row, NOW + DAY)?.saleEndsAt).toBeNull();
  });
});

describe("saleStartRefusal", () => {
  const settled = { listPriceMicro: 4_990_000, pricedAt: NOW - SALE_REFERENCE_WINDOW_MS, lastSaleEndsAt: null, now: NOW };
  const sale: SaleInput = { priceMicro: 2_990_000, endsAt: NOW + 7 * DAY };

  it("allows a real reduction of a settled price", () => {
    expect(saleStartRefusal({ ...settled, sale })).toBeNull();
  });

  it("refuses a sale on a free character, or one that is not lower", () => {
    expect(saleStartRefusal({ ...settled, listPriceMicro: null, sale })).toBe("sale_needs_price");
    expect(saleStartRefusal({ ...settled, sale: { ...sale, priceMicro: 4_990_000 } })).toBe("sale_not_lower");
  });

  it("refuses an end in the past or too far out", () => {
    expect(saleStartRefusal({ ...settled, sale: { ...sale, endsAt: NOW } })).toBe("sale_end_invalid");
    expect(saleStartRefusal({ ...settled, sale: { ...sale, endsAt: NOW + MAX_SALE_MS + 1 } })).toBe("sale_end_invalid");
  });

  it("refuses inside the reference window of a price change or a previous sale", () => {
    expect(saleStartRefusal({ ...settled, pricedAt: NOW - SALE_REFERENCE_WINDOW_MS + 1, sale })).toBe("sale_too_soon");
    expect(saleStartRefusal({ ...settled, lastSaleEndsAt: NOW - DAY, sale })).toBe("sale_too_soon");
    expect(saleStartRefusal({ ...settled, lastSaleEndsAt: NOW - SALE_REFERENCE_WINDOW_MS, sale })).toBeNull();
  });
});

describe("the ladder", () => {
  it("holds the decided rungs, ascending", () => {
    expect([...UNLOCK_PRICE_POINTS_MICRO]).toEqual([1_990_000, 2_990_000, 4_990_000, 9_990_000]);
    expect(isUnlockPricePoint(4_990_000)).toBe(true);
    expect(isUnlockPricePoint(3_000_000)).toBe(false);
    expect(formatPriceUsd(4_990_000)).toBe("$4.99");
  });

  it("is not re-typed anywhere else in src/", () => {
    // µUSD forms only: "$4.99" as prose is too common a figure to ban, and the
    // UI can only print a price it formatted from a number anyway.
    const forbidden = UNLOCK_PRICE_POINTS_MICRO.map((n) => {
      const s = String(n);
      return new RegExp(`\\b${s.slice(0, 1)}_?${s.slice(1, 4)}_?${s.slice(4)}\\b`);
    });
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && p !== HOME) {
          const text = readFileSync(p, "utf8");
          for (const re of forbidden) if (re.test(text)) hits.push(`${p}: ${re}`);
        }
      }
    };
    walk("src");
    expect(hits).toEqual([]);
  });
});
