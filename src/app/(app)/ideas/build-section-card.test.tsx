// The section chrome's ⋯ "restore previous" menu (audit §4): the shared Radix
// ui/dropdown-menu, not a hand-rolled popover. Radix opens on keyDown/pointerdown
// (jsdom doesn't synthesize those from click), and its close-focus-return runs
// on a timer — hence keyDown + waitFor.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SectionChrome } from "./build-section-card";

function renderChrome() {
  const onRestore = vi.fn();
  render(
    <SectionChrome
      title="Personality"
      phase="done"
      busy={false}
      canEdit
      hasRestore
      onReroll={vi.fn()}
      onRestore={onRestore}
    />,
  );
  const trigger = screen.getByRole("button", { name: "More for Personality" });
  return { onRestore, trigger };
}

describe("the restore-previous menu", () => {
  it("opens on keyDown and restores the previous version", async () => {
    const { onRestore, trigger } = renderChrome();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    // Portalled out of the card — it must carry its own replay mask.
    expect(menu).toHaveClass("ph-no-capture");
    fireEvent.click(screen.getByRole("menuitem", { name: /restore previous/i }));
    expect(onRestore).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("closes on Escape without restoring, and returns focus to the trigger", async () => {
    const { onRestore, trigger } = renderChrome();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(onRestore).not.toHaveBeenCalled();
  });
});
