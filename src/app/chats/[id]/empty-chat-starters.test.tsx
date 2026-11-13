// The empty chat's quiet "Private" door: absent unless offered, never converts
// the chat on screen (it starts a NEW one), and a refusal stays next to it.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyChatStarters } from "./empty-chat-starters";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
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
  cleanup();
  vi.clearAllMocks();
});

const base = { greetingCount: 0, greetingIdx: 0, onPickGreeting: vi.fn(), disabled: false };

describe("EmptyChatStarters private option", () => {
  it("renders nothing with no greetings and no private option", () => {
    const { container } = render(<EmptyChatStarters {...base} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("offers Private with the memory line and a Why link", () => {
    render(<EmptyChatStarters {...base} privateStart={{ characterRef: "chr1" }} />);
    expect(screen.getByRole("button", { name: "Private" })).toBeInTheDocument();
    expect(screen.getByText(/No long-term memory\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Why?" })).toHaveAttribute("href", "/privacy#memory");
  });

  it("starts a NEW private chat through the private start sequence", async () => {
    render(<EmptyChatStarters {...base} privateStart={{ characterRef: "chr1" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Private" }));
    await waitFor(() => expect(privateStart.start).toHaveBeenCalledWith({ characterRef: "chr1" }, expect.any(Function)));
    // Never the plain create (that would make a keyless private chat).
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("a refusal shows inline and the button stays as the retry", async () => {
    privateStart.start.mockImplementationOnce(async (_a, onError) => onError("Private chats aren’t available yet."));
    render(<EmptyChatStarters {...base} privateStart={{ characterRef: "chr1" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Private" }));
    expect((await screen.findByRole("alert")).textContent).toContain("aren’t available yet");
    expect(push).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Private" })).not.toBeDisabled());
  });

  it("keeps the opening picker alongside it", () => {
    render(
      <EmptyChatStarters {...base} greetingCount={2} privateStart={{ characterRef: "chr1" }} />,
    );
    expect(screen.getByRole("group", { name: "Choose an opening" })).toBeInTheDocument();
    expect(screen.getByTestId("private-start")).toBeInTheDocument();
  });
});
