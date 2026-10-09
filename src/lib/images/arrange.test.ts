// My images' URL params (lib/images/arrange.ts). The sorts and filters
// themselves run in SQL now (mobile M-24); `npm run test:list-paging` covers
// them against a real database.

import { describe, it, expect } from "vitest";
import { parseImageSort, parsePublishedFilter } from "@/lib/images/arrange";

describe("URL params", () => {
  it("accepts the known values and falls back for everything else", () => {
    expect(parseImageSort("oldest")).toBe("oldest");
    expect(parseImageSort("az")).toBe("az");
    expect(parsePublishedFilter("published")).toBe("published");
    // A hand-typed or stale param must not render an unexplainable empty grid.
    for (const junk of [null, undefined, "", "chatted", "AZ", "__proto__"]) {
      expect(parseImageSort(junk)).toBe("newest");
      expect(parsePublishedFilter(junk)).toBe("all");
    }
  });
});
