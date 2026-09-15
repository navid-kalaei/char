import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GuestStrip } from "@/components/community/guest-strip";

// Overlay audit F7: the strip is a reason to sign in on the PAGE, and absent in
// the Discover sheet (and for anyone signed in).

describe("GuestStrip", () => {
  it("page, guest: the reason copy and a quiet sign-in link back to the page", () => {
    render(<GuestStrip signedIn={false} overlay={false} returnTo="/c/abc/name" />);
    expect(screen.getByText("Sign in to chat, react and comment.")).toBeInTheDocument();
    expect(screen.queryByText(/browsing as a guest/)).toBeNull();
    const link = screen.getByRole("link", { name: "Sign in" });
    expect(link).toHaveAttribute("href", "/login?next=%2Fc%2Fabc%2Fname");
  });

  it("overlay, guest: not rendered", () => {
    const { container } = render(<GuestStrip signedIn={false} overlay returnTo="/c/abc/name" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("page, signed in: not rendered", () => {
    const { container } = render(<GuestStrip signedIn overlay={false} returnTo="/c/abc/name" />);
    expect(container).toBeEmptyDOMElement();
  });
});
