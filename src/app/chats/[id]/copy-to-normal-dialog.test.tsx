import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatUrl } from "@/lib/app-urls";
import { CopyToNormalDialog } from "./copy-to-normal-dialog";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const unlocked = vi.hoisted(() => ({ ok: true, ask: vi.fn() }));
vi.mock("./ensure-unlocked", () => ({
  useEnsureUnlocked: () => ({
    run: async (action: () => void) => (unlocked.ok ? action() : unlocked.ask()),
    dialog: null,
  }),
}));

const hook = vi.hoisted(() => ({ value: {} }));
vi.mock("@/lib/private-chat/use-copy-out", () => ({ useCopyToNormal: () => hook.value }));

const start = vi.fn();
const onClose = vi.fn();
const set = (state: string, error: string | null = null, unreadable: number | null = null) => {
  hook.value = { state, error, unreadable, start };
};
const mount = () => render(<CopyToNormalDialog open chatRef="p1" characterRef="ch1" onClose={onClose} />);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  unlocked.ok = true;
});

describe("CopyToNormalDialog", () => {
  it("says what the copy is, and Copy navigates to it", async () => {
    set("idle");
    start.mockResolvedValue({ ok: true, chatRef: "n1" });
    mount();
    expect(screen.getByText("Copy to a normal chat?")).toBeInTheDocument();
    expect(screen.getByText(/normal, unencrypted copy of this chat on our servers/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(chatUrl("ch1", "n1")));
  });

  it("locked: asks to unlock instead of copying", async () => {
    set("idle");
    unlocked.ok = false;
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(unlocked.ask).toHaveBeenCalled());
    expect(start).not.toHaveBeenCalled();
  });

  it("working is busy: cannot be dismissed", () => {
    set("working");
    mount();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("failed stays open with the reason and Copy as the retry", async () => {
    set("failed", "Couldn’t copy right now.");
    start.mockResolvedValue({ ok: false });
    mount();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t copy right now.");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(push).not.toHaveBeenCalled();
  });

  it("unreadable messages: the count (singular/plural) and Copy the rest → start({ skipUnreadable })", async () => {
    set("failed", "refused", 3);
    start.mockResolvedValue({ ok: true, chatRef: "n2" });
    const { unmount } = mount();
    expect(screen.getByText("3 messages in this chat couldn’t be decrypted and would be left out.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy the rest" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ skipUnreadable: true }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(chatUrl("ch1", "n2")));
    unmount();
    set("failed", "refused", 1);
    mount();
    expect(screen.getByText(/^1 message in this chat/)).toBeInTheDocument();
  });

  it("no unreadable count: no Copy the rest", () => {
    set("idle");
    mount();
    expect(screen.queryByRole("button", { name: "Copy the rest" })).toBeNull();
  });
});
