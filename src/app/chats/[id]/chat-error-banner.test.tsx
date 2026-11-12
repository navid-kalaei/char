import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChatErrorBanner } from "./chat-error-banner";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

describe("ChatErrorBanner, model_unavailable_private", () => {
  const error = {
    message: "This model can’t be used in a private chat.",
    code: "model_unavailable_private",
  };

  it("shows the server's message and opens the model picker — no Connection or Discord detour", () => {
    const onChooseModel = vi.fn();
    render(<ChatErrorBanner error={error} onChooseModel={onChooseModel} />);
    expect(screen.getByText(error.message)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Choose a different model" }));
    expect(onChooseModel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("link", { name: /Connection settings/ })).toBeNull();
  });
});
