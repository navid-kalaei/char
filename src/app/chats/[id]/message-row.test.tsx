// Audit T1/T2: a reply row's actions split into labelled primaries plus a ⋯
// overflow on desktop, the long-press sheet keeps every action in that same
// order, and a single-version pager shows only its › (no "1 / 1").

import * as React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Message } from "@/lib/chat/chat-message";
import { MessageRow } from "./message-row";

const pointer = vi.hoisted(() => ({ coarse: false }));
vi.mock("@/lib/hooks/use-coarse-pointer", () => ({ useCoarsePointer: () => pointer.coarse }));
// A double-click stands in for the long press; the timer is the hook's own concern.
vi.mock("@/lib/hooks/use-long-press", () => ({
  useLongPress: (cb: () => void, enabled: boolean) => (enabled ? { onDoubleClick: cb } : {}),
}));

const reply: Message = { role: "character", content: "The lamp turns." };

function renderReply(over: Partial<React.ComponentProps<typeof MessageRow>> = {}) {
  const props: React.ComponentProps<typeof MessageRow> = {
    message: reply,
    avatarPath: "/a.png",
    characterName: "Sander Yeo",
    editing: false,
    editDraft: "",
    onEditDraftChange: vi.fn(),
    onBeginEdit: vi.fn(),
    onSaveEdit: vi.fn(),
    onCancelEdit: vi.fn(),
    onDeleteFrom: vi.fn(),
    onRegenerate: vi.fn(),
    onContinue: vi.fn(),
    onVisualize: vi.fn(),
    onToggleHidden: vi.fn(),
    onRemember: vi.fn(),
    disabled: false,
    ...over,
  };
  render(<MessageRow {...props} />);
  return props;
}

const names = (els: HTMLElement[]) =>
  els.map((b) => b.textContent?.trim() || b.getAttribute("aria-label"));

describe("reply row actions (audit T1)", () => {
  it("the hover bar carries the primaries; ⋯ holds edit, remember, hide, delete in order", async () => {
    const p = renderReply();
    const bar = screen.getByTestId("hover-action-bar");
    expect(names(within(bar).getAllByRole("button"))).toEqual(["regenerate", "continue", "image", "More actions"]);

    fireEvent.click(within(bar).getByRole("button", { name: "More actions" }));
    const menu = await screen.findByRole("menu");
    expect(names(within(menu).getAllByRole("menuitem"))).toEqual([
      "Edit",
      "Remember",
      "Hide from story",
      "Delete from here",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Delete from here" }));
    // Runs once the menu has closed and handed focus back to ⋯ (M-4), so the
    // confirm it opens keeps focus.
    await waitFor(() => expect(p.onDeleteFrom).toHaveBeenCalledOnce());
  });

  it("an older reply (no primaries) shows only the ⋯", () => {
    renderReply({ onRegenerate: undefined, onContinue: undefined, onVisualize: undefined });
    expect(names(within(screen.getByTestId("hover-action-bar")).getAllByRole("button"))).toEqual(["More actions"]);
  });

  it("the long-press sheet keeps every action, primaries first then the overflow's order", () => {
    pointer.coarse = true;
    try {
      renderReply();
      fireEvent.doubleClick(screen.getByText("The lamp turns."));
      const sheet = screen.getByRole("dialog", { name: "Message actions" });
      expect(names(within(sheet).getAllByRole("button"))).toEqual([
        "Regenerate reply",
        "Continue reply",
        "Make an image of this scene",
        "Edit message",
        "Remember this",
        "Hide from story",
        "Delete from here",
      ]);
    } finally {
      pointer.coarse = false;
    }
  });
});

describe("reply avatar tier", () => {
  it("the 24 px reply avatar asks for the 160 px derivative of the master path it was given", () => {
    renderReply({ avatarPath: "/api/avatars/card-1" });
    const img = screen.getByTestId("row-avatar").querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("/api/avatars/card-1?s=160");
  });
});

describe("swipe pill (audit T2)", () => {
  it("one version: no counter, no ‹ — only the › that generates", () => {
    const onNext = vi.fn();
    renderReply({ swipe: { idx: 0, count: 1, onPrev: vi.fn(), onNext } });
    const pill = screen.getByTestId("swipe-controls");
    expect(within(pill).queryByTestId("swipe-counter")).toBeNull();
    const buttons = within(pill).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    fireEvent.click(within(pill).getByRole("button", { name: /past the newest generates/ }));
    expect(onNext).toHaveBeenCalledOnce();
  });

  it("two versions: the counter and both arrows", () => {
    renderReply({ swipe: { idx: 1, count: 2, onPrev: vi.fn(), onNext: vi.fn() } });
    const pill = screen.getByTestId("swipe-controls");
    expect(within(pill).getByTestId("swipe-counter")).toHaveTextContent("2 / 2");
    expect(within(pill).getAllByRole("button")).toHaveLength(2);
  });
});
