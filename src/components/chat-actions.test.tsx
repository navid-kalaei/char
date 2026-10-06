// The /chats row actions. Pinned here: below `sm` Archive / Delete fold into
// one ⋯ menu (M-8 sibling sweep — at 320 the two icons left the name 48px), and
// the menu's rows do exactly what the desktop icons do: Archive PATCHes, Delete
// asks first, and a failure is shown, never swallowed.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatActions } from "./chat-actions";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh, replace: vi.fn() }),
}));

const apiSend = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiSend: (...args: unknown[]) => apiSend(...args),
  ApiError: class ApiError extends Error {},
}));

afterEach(() => {
  vi.clearAllMocks();
});

function openMenu(archived = false) {
  render(<ChatActions chatRef="cht1" title="A chat" archived={archived} />);
  fireEvent.click(screen.getByRole("button", { name: "Chat actions" }));
}
const item = (name: string) => screen.getByRole("menuitem", { name });

describe("ChatActions ⋯ menu (phone)", () => {
  it("keeps the desktop icons alongside it, hidden by breakpoint, not removed", () => {
    render(<ChatActions chatRef="cht1" title="A chat" archived={false} />);
    expect(screen.getByRole("button", { name: "Chat actions" })).toHaveClass("sm:hidden");
    expect(screen.getByRole("button", { name: "Archive chat" })).toHaveClass("max-sm:hidden");
    expect(screen.getByRole("button", { name: "Delete chat" })).toHaveClass("max-sm:hidden");
  });

  it("Archive PATCHes the chat and refreshes the list", async () => {
    apiSend.mockResolvedValue({});
    openMenu();
    fireEvent.click(item("Archive"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(apiSend).toHaveBeenCalledWith("PATCH", expect.stringContaining("cht1"), { archived: true });
  });

  it("offers Restore on an archived chat", async () => {
    apiSend.mockResolvedValue({});
    openMenu(true);
    fireEvent.click(item("Restore"));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("PATCH", expect.stringContaining("cht1"), { archived: false }),
    );
  });

  it("a failed Archive is shown, and nothing refreshes", async () => {
    apiSend.mockRejectedValue(new Error("down"));
    openMenu();
    fireEvent.click(item("Archive"));
    expect(await screen.findByText("Network error")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("Delete asks first; Cancel deletes nothing", async () => {
    openMenu();
    fireEvent.click(item("Delete"));
    const dialog = await screen.findByRole("dialog", { name: "Delete A chat?" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(apiSend).not.toHaveBeenCalled();
  });
});
