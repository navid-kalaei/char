import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AppThemeShell } from "./app-theme-shell";

// Next's soft-navigation scroll-to-top (layout-router's scroll handler) starts
// from the new page segment's FIRST DOM node and skips nodes whose rect is all
// zeros. On every public page that node is this shell; if its display:contents
// wrapper leads, nothing scrolls and the page opens at the previous page's
// scrollY. The anchor must stay first and must be a real (non-contents) box.
describe("AppThemeShell scroll anchor", () => {
  it("renders an empty real box before the display:contents theme wrapper", () => {
    const { container } = render(
      <AppThemeShell initialThemeClass="" isAdmin={false}>
        <main>page</main>
      </AppThemeShell>,
    );
    const first = container.firstElementChild;
    if (!(first instanceof HTMLElement)) throw new Error("shell rendered no element");
    expect(first.hasAttribute("data-scroll-anchor")).toBe(true);
    expect(first.style.display).toBe("");
    expect(first.childElementCount).toBe(0);

    const wrapper = first.nextElementSibling;
    if (!(wrapper instanceof HTMLElement)) throw new Error("no theme wrapper after the anchor");
    expect(wrapper.style.display).toBe("contents");
    expect(wrapper.querySelector("main")?.textContent).toBe("page");
  });
});
