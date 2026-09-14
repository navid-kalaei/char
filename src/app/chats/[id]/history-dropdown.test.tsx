// The split history chip (audit H2): the title opens history and never creates;
// the glued `+` starts a new chat through the SAME newChat path the dropdown row
// uses, can't double-fire while one is in flight, and a failed start stays put
// rather than navigating somewhere half-made.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryDropdown, type SiblingChatRef } from "./history-dropdown";
import { chatUrl } from "@/lib/app-urls";
import { characterChatsApi } from "@/lib/api-urls";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const apiSend = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiSend: (...args: unknown[]) => apiSend(...args),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const chats: SiblingChatRef[] = [
  { id: "u1", shortId: "cht1", title: "The lighthouse", updatedAt: 2, isActive: true, isEmpty: false },
  { id: "u2", shortId: "cht2", title: "Older one", updatedAt: 1, isActive: false, isEmpty: false },
];

function renderChip(variant: "chip" | "scrim" = "chip") {
  render(<HistoryDropdown characterRef="chr1" chats={chats} variant={variant} />);
}

const plus = () => screen.getByRole("button", { name: "New chat" });

describe("the split history chip", () => {
  it.each(["chip", "scrim"] as const)("renders title + a `+` new-chat button (%s)", (variant) => {
    renderChip(variant);
    expect(screen.getByTestId("history-dropdown-trigger").textContent).toContain("The lighthouse");
    expect(plus()).toBeTruthy();
  });

  it("the title opens history and never creates a chat", () => {
    renderChip();
    fireEvent.click(screen.getByTestId("history-dropdown-trigger"));
    expect(screen.getByText("Older one")).toBeTruthy();
    // The dropdown keeps its own "+ New chat" row as the secondary door.
    expect(screen.getByRole("button", { name: "+ New chat" })).toBeTruthy();
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("`+` starts a new chat via the new-chat API and navigates to it", async () => {
    apiSend.mockResolvedValue({ chat: { id: "newref" } });
    renderChip();
    fireEvent.click(plus());
    await waitFor(() => expect(push).toHaveBeenCalledWith(chatUrl("chr1", "newref")));
    expect(apiSend).toHaveBeenCalledTimes(1);
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      characterChatsApi("chr1"),
      { action: "new" },
      expect.anything(),
    );
  });

  it("the dropdown row and `+` share one path", async () => {
    apiSend.mockResolvedValue({ chat: { id: "rowref" } });
    renderChip();
    fireEvent.click(screen.getByTestId("history-dropdown-trigger"));
    fireEvent.click(screen.getByRole("button", { name: "+ New chat" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(chatUrl("chr1", "rowref")));
  });

  it("`+` is disabled while a start is in flight — no double create", async () => {
    apiSend.mockReturnValue(new Promise(() => {}));
    renderChip();
    fireEvent.click(plus());
    await waitFor(() => expect((plus() as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(plus());
    expect(apiSend).toHaveBeenCalledTimes(1);
  });

  it("a failed start does not navigate and re-enables `+`", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    apiSend.mockRejectedValue(new Error("nope"));
    renderChip("scrim");
    fireEvent.click(plus());
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(push).not.toHaveBeenCalled();
    expect((plus() as HTMLButtonElement).disabled).toBe(false);
  });
});
