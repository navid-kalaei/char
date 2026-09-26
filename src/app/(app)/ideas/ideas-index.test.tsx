// The ideas index (/ideas). Load-bearing: a row with no cast has no cast door
// (audit B10), and the "More" label is the ONE `DealMoreLabel` every deal
// button shares (audit §3.7) — three surfaces, one set of words, one estimate.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IdeasIndex } from "./ideas-index";
import { creatorIdeaCastUrl, creatorIdeaUrl } from "@/lib/app-urls";
import { usdRoughFromMicro } from "@/components/images/price";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const idea = (ref: string, castCount: number) => ({
  ref,
  text: `idea ${ref}`,
  createdAt: 1,
  lastOpenedAt: 1,
  suggestionCounts: {},
  readyCount: castCount,
  buildingCount: 0,
  stalledCount: 0,
  castCount,
  castAvatars: [],
  dealing: false,
});

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: () => ({
    data: {
      ideas: [idea("with", 2), idea("without", 0)],
      estimate: { cap: 4, priceMicro: 5_000, maxMicro: 20_000, buildPriceMicro: 49_500 },
    },
    error: undefined,
    mutate: vi.fn(),
  }),
}));

describe("the ideas index", () => {
  it("shows the Cast door only on an idea that HAS a cast (B10)", () => {
    render(<IdeasIndex userName="Nav" />);
    const rows = screen.getAllByRole("link", { name: /^idea / }).map((a) => a.closest("li") as HTMLElement);
    const [withCast, without] = rows;
    expect(within(withCast as HTMLElement).getByRole("link", { name: "Cast" })).toHaveAttribute(
      "href",
      creatorIdeaCastUrl("with"),
    );
    expect(within(without as HTMLElement).queryByRole("link", { name: "Cast" })).not.toBeInTheDocument();
    expect(within(without as HTMLElement).getByRole("link", { name: /no cast yet/i })).toHaveAttribute(
      "href",
      creatorIdeaUrl("without"),
    );
  });

  it("quotes the hand's estimate (price × cap) on every row", () => {
    render(<IdeasIndex userName="Nav" />);
    for (const b of screen.getAllByRole("button", { name: /4 more/ })) {
      expect(b).toHaveTextContent(usdRoughFromMicro(5_000 * 4));
    }
  });

  it("drift guard: every deal button renders the ONE DealMoreLabel — no hand-typed copy", () => {
    for (const file of ["ideas-index.tsx", "creator-suggestions.tsx", "creator-cast.tsx"]) {
      const src = readFileSync(join(process.cwd(), "src/app/(app)/ideas", file), "utf8");
      expect(src, file).toContain("<DealMoreLabel");
      expect(src, file).not.toMatch(/more · est\./);
      expect(src, file).not.toMatch(/free to (meet|look)/i);
    }
  });
});
