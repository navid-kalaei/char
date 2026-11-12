import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatsView } from "./chats-view";
import type { ChatListPage, ChatRow } from "@/lib/chat/chat-list-row";
import type { ChatView } from "@/lib/chat/chat-list-arrange";
import { matchesAllTerms, searchTerms } from "@/lib/search-terms";

// The list is paged on the SERVER (mobile M-24): the page renders page 0 and
// every view switch, search, sort and "Show more" asks `GET /api/chats`. These
// pin the client contract against a tiny in-test server: a chat is in exactly
// one view, the counts say so, search narrows WITHIN a view and reports N of M,
// a failed page is its own state, and the destructive bulk delete lives in the
// Drafts view behind a confirm and deletes on the server, never page by page.

const nav = vi.hoisted(() => ({
  refresh: vi.fn(),
  apiSend: vi.fn(() => Promise.resolve()),
  apiGet: vi.fn((url: string) => Promise.resolve(serve(url))),
  // Set by a test to make the fake server fail.
  failWith: null as Error | null,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: nav.refresh }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/api-client", () => ({ apiSend: nav.apiSend, apiGet: nav.apiGet }));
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
  private: false,
  published: null,
  ...over,
});

let ROWS: ChatRow[] = [];

const viewOf = (r: ChatRow): ChatView => (r.archived ? "archived" : r.isEmpty ? "drafts" : "conversations");

/** The fake `GET /api/chats`: the SQL rules over the fixture rows. */
function serve(url: string): ChatListPage {
  if (nav.failWith) throw nav.failWith;
  const p = new URL(url, "http://x").searchParams;
  const view = (p.get("view") ?? "conversations") as ChatView;
  const terms = searchTerms(p.get("q"));
  const offset = Number(p.get("offset") ?? 0);
  const items = ROWS.filter((r) => viewOf(r) === view).filter((r) =>
    matchesAllTerms(`${r.characterName} ${r.title} ${r.preview}`.toLowerCase(), terms),
  );
  return {
    items: items.slice(offset, offset + 48),
    total: items.length,
    counts: {
      conversations: ROWS.filter((r) => viewOf(r) === "conversations").length,
      drafts: ROWS.filter((r) => viewOf(r) === "drafts").length,
      archived: ROWS.filter((r) => viewOf(r) === "archived").length,
    },
    clearableDrafts: ROWS.filter((r) => viewOf(r) === "drafts" && !r.isActive).length,
  };
}

const FIXTURE: ChatRow[] = [
  row("conv1", { characterName: "Sander" }),
  row("conv2", { characterName: "Astrid" }),
  row("draft1", { isEmpty: true, messageCount: 0, preview: "" }),
  row("draft2", { isEmpty: true, messageCount: 0, preview: "" }),
  row("draft3", { isEmpty: true, messageCount: 0, preview: "", isActive: true }),
  row("arch1", { archived: true }),
];

const tab = (name: RegExp) => screen.getByRole("tab", { name });
const pick = (name: RegExp) => fireEvent.click(tab(name));
const titles = () => screen.queryAllByText(/^Title /).map((el) => el.textContent);

// SWR caches by key across tests; a fresh stamp per mount keeps them apart.
let stamp = 0;
function mount(rows = FIXTURE, initial: { view?: ChatView; sort?: "recent" | "messages" } = {}) {
  ROWS = rows;
  const view = initial.view ?? "conversations";
  const first = serve(`/api/chats?view=${view}`);
  return render(
    <ChatsView first={first} initial={{ view, sort: initial.sort ?? "recent", time: "any" }} stamp={++stamp} />,
  );
}

beforeEach(() => {
  nav.refresh.mockClear();
  nav.apiSend.mockClear();
  nav.apiGet.mockClear();
  nav.failWith = null;
  window.history.replaceState(null, "", "/chats");
});
afterEach(cleanup);

describe("ChatsView tabs", () => {
  it("shows Conversations by default from the server's page, with a count on every tab", () => {
    mount();
    expect(tab(/^Conversations/)).toHaveAttribute("aria-selected", "true");
    expect(tab(/^Conversations/)).toHaveTextContent("2");
    expect(tab(/^Drafts/)).toHaveTextContent("3");
    expect(tab(/^Archived/)).toHaveTextContent("1");
    expect(titles()).toEqual(["Title conv1", "Title conv2"]);
    expect(screen.getByText("2 conversations")).toBeInTheDocument();
    // Page 0 came from the server render: no client fetch for it.
    expect(nav.apiGet).not.toHaveBeenCalled();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("switches view by asking the server, follows it in the summary, and writes ?view= (default omitted)", async () => {
    mount();
    pick(/^Drafts/);
    await waitFor(() => expect(titles()).toEqual(["Title draft1", "Title draft2", "Title draft3"]));
    expect(screen.getByText("3 drafts")).toBeInTheDocument();
    expect(window.location.search).toBe("?view=drafts");
    expect(nav.apiGet.mock.calls.at(-1)?.[0]).toContain("view=drafts");
    pick(/^Archived/);
    await waitFor(() => expect(titles()).toEqual(["Title arch1"]));
    expect(window.location.search).toBe("?view=archived");
    pick(/^Conversations/);
    expect(window.location.search).toBe("");
  });

  it("opens on the view the page rendered", () => {
    mount(FIXTURE, { view: "archived" });
    expect(tab(/^Archived/)).toHaveAttribute("aria-selected", "true");
    expect(titles()).toEqual(["Title arch1"]);
  });

  it("searches WITHIN the view on the server, reports N of M, and Clear filters restores it", async () => {
    mount();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search chats" }), {
      target: { value: "sander" },
    });
    await waitFor(() => expect(titles()).toEqual(["Title conv1"]));
    expect(screen.getByText(/1 of 2 conversations/)).toBeInTheDocument();
    expect(nav.apiGet.mock.calls.at(-1)?.[0]).toContain("q=sander");
    // Tab counts are unfiltered — typing does not make drafts "disappear".
    expect(tab(/^Drafts/)).toHaveTextContent("3");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(titles()).toEqual(["Title conv1", "Title conv2"]));
    expect(screen.getByText("2 conversations")).toBeInTheDocument();
  });

  it("a sort change while a search is active keeps the search and restarts at page 0", async () => {
    mount();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search chats" }), {
      target: { value: "sander" },
    });
    await waitFor(() => expect(titles()).toEqual(["Title conv1"]));
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), { target: { value: "messages" } });
    await waitFor(() => expect(nav.apiGet.mock.calls.at(-1)?.[0]).toContain("sort=messages"));
    const url = nav.apiGet.mock.calls.at(-1)?.[0] ?? "";
    expect(url).toContain("q=sander");
    expect(url).toContain("offset=0");
    expect(window.location.search).toBe("?sort=messages");
  });

  it("says what an empty search means, per tab", async () => {
    mount();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search chats" }), {
      target: { value: "zzz" },
    });
    await waitFor(() => expect(screen.getByText("No chats match “zzz”.")).toBeInTheDocument());
  });

  it("a failed page is its own state — never the empty one — and the button retries", async () => {
    mount();
    nav.failWith = new Error("offline");
    pick(/^Archived/);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Couldn’t load your chats/));
    expect(screen.queryByText(/Nothing archived/)).toBeNull();
    expect(screen.queryByText(/No conversations yet/)).toBeNull();
    // One retry, not two: the "Show more" foot stays off under a failed page.
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    nav.failWith = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(titles()).toEqual(["Title arch1"]));
  });
});

describe("ChatsView drafts bulk delete", () => {
  it("offers Clear only in the Drafts view, counting what the SERVER will really delete", async () => {
    mount();
    expect(screen.queryByRole("button", { name: /^Clear \d+ drafts?$/ })).toBeNull();
    pick(/^Drafts/);
    // draft3 is the character's ACTIVE chat — never deleted, so never promised.
    await waitFor(() => expect(screen.getByRole("button", { name: "Clear 2 drafts" })).toBeInTheDocument());
    expect(screen.getByText(/never wrote in/)).toBeInTheDocument();
  });

  it("keeps the explanation but drops the button when no draft is clearable", async () => {
    // Every draft is its character's ACTIVE chat, which is never bulk-deleted.
    const onlyActive = FIXTURE.map((r) => (r.isEmpty ? { ...r, isActive: true } : r));
    mount(onlyActive, { view: "drafts" });
    expect(screen.getByText(/never wrote in/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Clear \d+ drafts?$/ })).toBeNull();
  });

  it("asks first: Cancel deletes nothing", () => {
    mount(FIXTURE, { view: "drafts" });
    fireEvent.click(screen.getByRole("button", { name: "Clear 2 drafts" }));
    const dialog = screen.getByRole("dialog", { name: "Delete 2 empty drafts?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(nav.apiSend).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Confirm deletes on the server in ONE call (the whole history, not the page), then refreshes", async () => {
    mount(FIXTURE, { view: "drafts" });
    fireEvent.click(screen.getByRole("button", { name: "Clear 2 drafts" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete drafts" }));
    await waitFor(() => expect(nav.refresh).toHaveBeenCalledTimes(1));
    const calls = nav.apiSend.mock.calls as unknown as [string, string][];
    expect(calls).toEqual([["DELETE", "/api/chats/drafts"]]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a failed delete keeps the confirm open with the reason — it is the retry", async () => {
    nav.apiSend.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    mount(FIXTURE, { view: "drafts" });
    fireEvent.click(screen.getByRole("button", { name: "Clear 2 drafts" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete drafts" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Couldn’t delete the drafts/));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(nav.refresh).not.toHaveBeenCalled();
  });
});

describe("ChatListRow", () => {
  // The row carries the /s vocabulary: the count of the sort you picked is
  // always visible, the public reception rides on published rows, and the
  // public link is reachable on every width (icon below `sm`, word above).
  it("always shows the message count, and marks it as the sort under Most messages", () => {
    mount(FIXTURE, { sort: "messages" });
    const first = screen.getAllByRole("listitem")[0];
    if (!first) throw new Error("no rows");
    const count = within(first).getByText("4 messages");
    expect(count.parentElement?.className).toMatch(/text-foreground/);
  });

  it("drops the redundant EMPTY badge — the Drafts tab already says so", () => {
    mount(FIXTURE, { view: "drafts" });
    expect(screen.queryByText(/^empty$/i)).not.toBeInTheDocument();
  });

  it("links a published row to its public story with its reception, zero-dropped", () => {
    mount([
      row("pub", {
        published: { url: "/s/abc/x", anonymous: true, viewCount: 12, forkCount: 0, reactionCount: 3 },
      }),
    ]);
    const item = screen.getByRole("listitem");
    expect(within(item).getByRole("link", { name: "View the public story" })).toHaveAttribute("href", "/s/abc/x");
    expect(within(item).getByText("12 views")).toBeInTheDocument();
    expect(within(item).getByText("3 reactions")).toBeInTheDocument();
    expect(within(item).queryByText("0 forks")).not.toBeInTheDocument();
    expect(within(item).getByText("anon")).toBeInTheDocument();
  });

  it("puts the full date in the time element's tooltip", () => {
    mount([row("x")]);
    expect(screen.getByText("now").closest("time")).toHaveAttribute("title", "Last active now");
  });
});
