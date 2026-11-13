// The split history chip (audit H2): the title opens history and never creates;
// the glued `+` starts a new chat through the SAME newChat path the dropdown row
// uses, can't double-fire while one is in flight, and a failed start stays put
// rather than navigating somewhere half-made — and says so in a row inside the
// dropdown, never alert() (audit A5).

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
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiSend: (...args: unknown[]) => apiSend(...args),
}));

// The private start sequence (setup / unlock / key / opener) is
// `usePrivateStart`'s, tested in private-start.test.tsx; here only the door.
const privateStart = vi.hoisted(() => ({
  start: vi.fn(async (_args: { characterRef: string; cardId?: string }, _onError: (m: string) => void) => {}),
}));
vi.mock("./private-start", () => ({
  usePrivateStart: () => ({ start: privateStart.start, dialog: null }),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const chats: SiblingChatRef[] = [
  { id: "u1", shortId: "cht1", title: "The lighthouse", updatedAt: 2, isActive: true, isEmpty: false, preview: "You: see you at dusk", private: false },
  { id: "u2", shortId: "cht2", title: "Older one", updatedAt: 1, isActive: false, isEmpty: false, preview: "", private: false },
];

function renderChip(variant: "chip" | "scrim" = "chip", privateChatsEnabled = false, list = chats) {
  render(
    <HistoryDropdown
      characterRef="chr1"
      chats={list}
      variant={variant}
      privateChatsEnabled={privateChatsEnabled}
    />,
  );
}

const openHistory = () =>
  fireEvent.click(screen.getByTestId("history-dropdown-trigger"));

// By test id: an open modal menu aria-hides everything outside it.
const plus = () => screen.getByTestId("history-new-chat");

describe("the split history chip", () => {
  it.each(["chip", "scrim"] as const)("renders title + a `+` new-chat button (%s)", (variant) => {
    renderChip(variant);
    expect(screen.getByTestId("history-dropdown-trigger").textContent).toContain("The lighthouse");
    expect(plus()).toBeTruthy();
  });

  it("the title opens history and never creates a chat", () => {
    renderChip();
    openHistory();
    expect(screen.getByText("Older one")).toBeTruthy();
    // The dropdown keeps its own "New chat" row as the secondary door.
    expect(screen.getByRole("menuitem", { name: "New chat" })).toBeTruthy();
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("rows carry the server's one-line preview (B4), and none when it is empty", () => {
    renderChip();
    openHistory();
    const previews = screen.getAllByTestId("history-row-preview");
    expect(previews.map((p) => p.textContent)).toEqual(["You: see you at dusk"]);
    // ph-no-capture: the content portals to <body>, out of the room's block.
    expect(screen.getByRole("menu")).toHaveClass("ph-no-capture");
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
    openHistory();
    fireEvent.click(screen.getByRole("menuitem", { name: "New chat" }));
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

  it("a failed `+` opens the dropdown on an inline error, no alert, no navigation", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    apiSend.mockRejectedValue(new Error("nope"));
    renderChip("scrim");
    fireEvent.click(plus());
    const row = await screen.findByRole("alert");
    expect(row).toHaveTextContent("Couldn’t start a new chat");
    expect(screen.getByRole("menu")).toContainElement(row);
    expect(alert).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect((plus() as HTMLButtonElement).disabled).toBe(false);
  });

  it("a failed dropdown row keeps the dropdown open on the error; a retry clears it", async () => {
    apiSend.mockRejectedValueOnce(new Error("nope")).mockResolvedValueOnce({ chat: { id: "r2" } });
    renderChip();
    openHistory();
    fireEvent.click(screen.getByRole("menuitem", { name: "New chat" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "New chat" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(chatUrl("chr1", "r2")));
  });
});

describe("new private chat", () => {
  it("is hidden entirely when private chats are switched off", () => {
    renderChip("chip", false);
    openHistory();
    expect(screen.queryByTestId("history-new-private-chat")).toBeNull();
    expect(screen.queryByRole("link", { name: "Why?" })).toBeNull();
  });

  it("offers a lock row with the memory line, and starts a private chat through the private sequence", async () => {
    renderChip("chip", true);
    openHistory();
    expect(screen.getByRole("link", { name: "Why?" })).toHaveAttribute("href", "/privacy#memory");
    fireEvent.click(screen.getByTestId("history-new-private-chat"));
    await waitFor(() => expect(privateStart.start).toHaveBeenCalledWith({ characterRef: "chr1" }, expect.any(Function)));
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("a refused start reopens the menu and says why next to the control", async () => {
    privateStart.start.mockImplementationOnce(async (_a, onError) => onError("Private chats aren’t available yet."));
    renderChip("chip", true);
    openHistory();
    fireEvent.click(screen.getByTestId("history-new-private-chat"));
    expect((await screen.findByRole("alert")).textContent).toContain("aren’t available yet");
    expect(push).not.toHaveBeenCalled();
    // The row is still there: it is the retry.
    expect(screen.getByTestId("history-new-private-chat")).toBeTruthy();
  });

  it("a private sibling wears a lock and a preview-less row", () => {
    renderChip("chip", false, [
      ...chats,
      { id: "u3", shortId: "cht3", title: "Private chat", updatedAt: 0, isActive: false, isEmpty: false, preview: "", private: true },
    ]);
    openHistory();
    expect(screen.getAllByLabelText("Private chat")).toHaveLength(1);
  });
});
