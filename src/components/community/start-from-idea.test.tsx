// "Start from this idea" on a public character page: a guest is sent to sign
// in and back; a signed-in viewer's tap stashes the RAW sentence for Spark and
// opens it — no request, no row written until they press there; a refused
// stash still opens the door.

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { START_FROM_IDEA_KEY } from "@/lib/start-from-idea";
import { StartFromIdea } from "./start-from-idea";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const TEXT = "a taciturn tidal-marsh ranger who bands {{user}}'s birds";

afterEach(() => {
  push.mockReset();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("StartFromIdea", () => {
  it("guest: a sign-in link that returns to the character page", () => {
    render(<StartFromIdea text={TEXT} signedIn={false} returnTo="/c/abc123/delph" />);
    expect(screen.getByRole("link", { name: /Sign in to start from this idea/ })).toHaveAttribute(
      "href",
      "/login?next=%2Fc%2Fabc123%2Fdelph",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("signed in: stashes the RAW sentence and opens Spark — nothing posted", () => {
    render(<StartFromIdea text={TEXT} signedIn returnTo="/c/abc123/delph" />);
    fireEvent.click(screen.getByRole("button", { name: /Start from this idea/ }));
    // {{user}} intact: the copy keeps the macro the creator pipeline resolves.
    expect(sessionStorage.getItem(START_FROM_IDEA_KEY)).toBe(TEXT);
    expect(push).toHaveBeenCalledWith("/ideas/new");
  });

  it("storage refused: the door still opens, just blank", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<StartFromIdea text={TEXT} signedIn returnTo="/c/abc123/delph" />);
    fireEvent.click(screen.getByRole("button", { name: /Start from this idea/ }));
    expect(push).toHaveBeenCalledWith("/ideas/new");
  });
});
