import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatsView } from "./chats-view";
import type { ChatRow } from "./chat-list-row";

// The state TABS replaced two "show empty drafts / show archived" checkboxes that
// lived on a second row under the search box. These pin the new contract: a chat
// is in exactly one view, the counts say so, search narrows WITHIN a view, and
// the destructive bulk delete lives in the Drafts view behind a confirm.

const nav = vi.hoisted(() => ({
  refresh: vi.fn(),
  search: new URLSearchParams(),
  apiSend: vi.fn(() => Promise.resolve()),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: nav.refresh }),
  useSearchParams: () => nav.search,
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/api-client", () => ({ apiSend: nav.apiSend }));
// The row's ⋯ menu has its own suite; here it is just a slot.
vi.mock("@/components/chat-actions", () => ({ ChatActions: () => null }));

const NOW = 1_800_000_000_000;
const row = (chatRef: string, over: Partial<ChatRow> = {}): ChatRow => ({
  characterRef: `c-${chatRef}`,
  chatRef,
  characterName: `Char ${chatRef}`,
  characterAvatar: "",
  title: `Title ${chatRef}`,
  preview: `hello from ${chatRef}`,
  messageCount: 4,
  updatedAt: NOW,
  activityAt: NOW,
  activityLabel: "now",
  activityTitle: "Last active now",
  isActive: false,
  isEmpty: false,
  archived: false,
  published: null,
  ...over,
});

const ROWS: ChatRow[] = [
  row("conv1", { characterName: "Sander" }),
  row("conv2", { characterName: "Astrid" }),
  row("draft1", { isEmpty: true, messageCount: 0, preview: "" }),
  row("draft2", { isEmpty: true, messageCount: 0, preview: "" }),
  row("draft3", { isEmpty: true, messageCount: 0, preview: "", isActive: true }),
  row("arch1", { archived: true }),
];

const tab = (name: RegExp) => screen.getByRole("tab", { name });
// Radix tabs activate on mousedown, not click.
const pick = (name: RegExp) => fireEvent.mouseDown(tab(name), { button: 0, ctrlKey: false });
const titles = () => screen.queryAllByText(/^Title /).map((el) => el.textContent);

function mount() {
  return render(<ChatsView rows={ROWS} now={NOW} />);
}

beforeEach(() => {
  nav.search = new URLSearchParams();
  nav.refresh.mockClear();
  nav.apiSend.mockClear();
  window.history.replaceState(null, "", "/chats");
});
afterEach(cleanup);

describe("ChatsView tabs", () => {
  it("shows Conversations by default, with a count on every tab and no checkboxes", () => {
    mount();
    expect(tab(/^Conversations/)).toHaveAttribute("aria-selected", "true");
    expect(tab(/^Conversations/)).toHaveTextContent("2");
    expect(tab(/^Drafts/)).toHaveTextContent("3");
    expect(tab(/^Archived/)).toHaveTextContent("1");
    expect(titles()).toEqual(["Title conv1", "Title conv2"]);
    expect(screen.getByText("2 conversations")).toBeInTheDocument();
    // The regression this refactor exists for: no toggle row under the search box.
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("switches view, follows it in the summary, and writes ?view= (default omitted)", () => {
    mount();
    pick(/^Drafts/);
    expect(titles()).toEqual(["Title draft1", "Title draft2", "Title draft3"]);
    expect(screen.getByText("3 drafts")).toBeInTheDocument();
    expect(window.location.search).toBe("?view=drafts");
    pick(/^Archived/);
    expect(titles()).toEqual(["Title arch1"]);
    expect(window.location.search).toBe("?view=archived");
    pick(/^Conversations/);
    expect(window.location.search).toBe("");
  });

  it("opens on the view a link asks for, and falls back on garbage", () => {
    nav.search = new URLSearchParams("view=archived");
    mount();
    expect(tab(/^Archived/)).toHaveAttribute("aria-selected", "true");
    cleanup();
    nav.search = new URLSearchParams("view=nonsense");
    mount();
    expect(tab(/^Conversations/)).toHaveAttribute("aria-selected", "true");
  });

  it("searches WITHIN the view, reports N of M, and Clear filters restores it", () => {
    mount();
    // "hello" is in every non-draft preview; only the selected view may answer.
    fireEvent.change(screen.getByRole("searchbox", { name: "Search chats" }), {
      target: { value: "sander" },
    });
    expect(titles()).toEqual(["Title conv1"]);
    expect(screen.getByText(/1 of 2 conversations/)).toBeInTheDocument();
    // Tab counts are unfiltered — typing does not make drafts "disappear".
    expect(tab(/^Drafts/)).toHaveTextContent("3");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(titles()).toEqual(["Title conv1", "Title conv2"]);
    expect(screen.getByText("2 conversations")).toBeInTheDocument();
  });

  it("says what an empty search means, per tab", () => {
    mount();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search chats" }), {
      target: { value: "zzz" },
    });
    expect(screen.getByText("No chats match “zzz”.")).toBeInTheDocument();
  });
});

describe("ChatsView drafts bulk delete", () => {
  it("offers Clear only in the Drafts view, counting only what it will really delete", () => {
    mount();
    expect(screen.queryByRole("button", { name: /^Clear \d+ drafts?$/ })).toBeNull();
    pick(/^Drafts/);
    // draft3 is the character's ACTIVE chat — never deleted, so never promised.
    expect(screen.getByRole("button", { name: "Clear 2 drafts" })).toBeInTheDocument();
    expect(screen.getByText(/never wrote in/)).toBeInTheDocument();
  });

  it("keeps the explanation but drops the button when no draft is clearable", () => {
    // Every draft is its character's ACTIVE chat, which is never bulk-deleted.
    const onlyActive = ROWS.map((r) => (r.isEmpty ? { ...r, isActive: true } : r));
    render(<ChatsView rows={onlyActive} now={NOW} />);
    pick(/^Drafts/);
    expect(screen.getByText(/never wrote in/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Clear \d+ drafts?$/ })).toBeNull();
  });

  it("asks first: Cancel deletes nothing", () => {
    mount();
    pick(/^Drafts/);
    fireEvent.click(screen.getByRole("button", { name: "Clear 2 drafts" }));
    const dialog = screen.getByRole("dialog", { name: "Delete 2 empty drafts?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(nav.apiSend).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Confirm deletes exactly the clearable drafts, then refreshes", async () => {
    mount();
    pick(/^Drafts/);
    fireEvent.click(screen.getByRole("button", { name: "Clear 2 drafts" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Delete drafts" }),
    );
    await waitFor(() => expect(nav.refresh).toHaveBeenCalledTimes(1));
    const calls = nav.apiSend.mock.calls as unknown as [string, string][];
    expect(calls).toHaveLength(2);
    expect(calls.every(([method]) => method === "DELETE")).toBe(true);
    const targets = calls.map(([, url]) => url).join(" ");
    expect(targets).toContain("draft1");
    expect(targets).toContain("draft2");
    expect(targets).not.toContain("draft3");
  });
});

describe("ChatListRow", () => {
  // The row carries the /s vocabulary: the count of the sort you picked is
  // always visible, the public reception rides on published rows, and the
  // public link is reachable on every width (icon below `sm`, word above).
  it("always shows the message count, and marks it as the sort under Most messages", () => {
    nav.search = new URLSearchParams("sort=messages");
    render(<ChatsView rows={ROWS} now={NOW} />);
    const first = screen.getAllByRole("listitem")[0];
    if (!first) throw new Error("no rows");
    const count = within(first).getByText("4 messages");
    expect(count.parentElement?.className).toMatch(/text-foreground/);
    nav.search = new URLSearchParams();
  });

  it("drops the redundant EMPTY badge — the Drafts tab already says so", () => {
    nav.search = new URLSearchParams("view=drafts");
    render(<ChatsView rows={ROWS} now={NOW} />);
    expect(screen.queryByText(/^empty$/i)).not.toBeInTheDocument();
    nav.search = new URLSearchParams();
  });

  it("links a published row to its public story with its reception, zero-dropped", () => {
    render(
      <ChatsView
        rows={[
          row("pub", {
            published: { url: "/s/abc/x", anonymous: true, viewCount: 12, forkCount: 0, reactionCount: 3 },
          }),
        ]}
        now={NOW}
      />,
    );
    const item = screen.getByRole("listitem");
    expect(within(item).getByRole("link", { name: "View the public story" })).toHaveAttribute("href", "/s/abc/x");
    expect(within(item).getByText("12 views")).toBeInTheDocument();
    expect(within(item).getByText("3 reactions")).toBeInTheDocument();
    expect(within(item).queryByText("0 forks")).not.toBeInTheDocument();
    expect(within(item).getByText("anon")).toBeInTheDocument();
  });

  it("puts the full date in the time element's tooltip", () => {
    render(<ChatsView rows={[row("x")]} now={NOW} />);
    expect(screen.getByText("now").closest("time")).toHaveAttribute("title", "Last active now");
  });
});
