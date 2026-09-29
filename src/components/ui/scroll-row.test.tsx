// ScrollRow's fade follows the hidden edge (visual triage S4).
// `npx vitest run src/components/ui/scroll-row.test.tsx`

import { describe, it, expect, beforeAll } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ScrollRow } from "./scroll-row";

beforeAll(() => {
  // jsdom has no ResizeObserver; the row only needs it to exist.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

function sized(el: HTMLElement, scrollWidth: number, clientWidth: number) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
}

describe("ScrollRow", () => {
  it("fades only the edge that still hides items", () => {
    render(
      <ScrollRow as="nav" aria-label="Tabs">
        <a href="/a">A</a>
      </ScrollRow>,
    );
    const row = screen.getByRole("navigation", { name: "Tabs" });
    sized(row, 700, 360);

    row.scrollLeft = 0;
    fireEvent.scroll(row);
    expect(row.className).toContain("edge-fade-end");

    row.scrollLeft = 100;
    fireEvent.scroll(row);
    expect(row.className).toContain("edge-fade-both");

    row.scrollLeft = 340;
    fireEvent.scroll(row);
    expect(row.className).toContain("edge-fade-start");

    sized(row, 360, 360);
    row.scrollLeft = 0;
    fireEvent.scroll(row);
    expect(row.className).not.toContain("edge-fade");
  });
});
