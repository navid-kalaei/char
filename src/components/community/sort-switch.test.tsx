import { cleanup, render, screen, within } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMENT_SORTS, PUBLISHED_CHAT_SORTS, PUBLISHED_CHAT_SORT_LABELS } from "@/lib/community/types";
import { Comments } from "./comments";
import { SortSwitch } from "./sort-switch";

// ── Sort links REPLACE (discover-character-overlay-audit F8) ─────────────────
//
// A pushed sort stacked a history entry, so the Discover sheet's Escape
// (`router.back()`) returned to the unsorted sheet instead of the grid. The
// character sheet's Public chats + Message highlights switches are SortSwitch;
// Comments draws its own. `replace` is a next/link prop, not a DOM attribute,
// so the mock surfaces it.

vi.mock("next/link", () => ({
  default: ({
    href,
    replace,
    scroll,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { replace?: boolean; scroll?: boolean }) => (
    <a href={href} data-replace={String(!!replace)} data-scroll={String(scroll)} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/community/comments", () => ({
  COMMENT_ROOT_LIMIT: 100,
  listComments: () => Promise.resolve({ threads: [], total: 0, truncated: false }),
}));
vi.mock("@/components/community/comment-forms", () => ({
  CommentComposer: () => null,
  CommentDelete: () => null,
  CommentReply: () => null,
}));

afterEach(cleanup);

function expectReplaceLinks(group: HTMLElement, count: number, anchor: string) {
  const links = within(group).getAllByRole("link");
  expect(links).toHaveLength(count);
  for (const a of links) {
    expect(a).toHaveAttribute("data-replace", "true");
    expect(a).toHaveAttribute("data-scroll", "false");
    expect(a.getAttribute("href")).toMatch(new RegExp(`#${anchor}$`));
  }
}

describe("sort switches render replace links", () => {
  it("SortSwitch (Public chats / Message highlights)", () => {
    render(
      <SortSwitch
        ariaLabel="Sort stories"
        options={PUBLISHED_CHAT_SORTS}
        labels={PUBLISHED_CHAT_SORT_LABELS}
        current="top"
        hrefFor={(s) => `/c/abc/astrid${s === "top" ? "" : `?stories=${s}`}#stories`}
      />,
    );
    expectReplaceLinks(screen.getByRole("group", { name: "Sort stories" }), PUBLISHED_CHAT_SORTS.length, "stories");
  });

  it("Comments", async () => {
    render(
      await Comments({
        targetKind: "character",
        targetId: "abc",
        sort: "top",
        viewerId: null,
        basePath: "/c/abc/astrid",
      }),
    );
    const group = screen.getByRole("group", { name: "Sort comments" });
    expectReplaceLinks(group, COMMENT_SORTS.length, "comments");
    expect(within(group).getByText("New")).toHaveAttribute("href", "/c/abc/astrid?comments=new#comments");
  });
});
