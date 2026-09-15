// Pins audit B1/B2: at most ONE strip above the transcript, the rest folded
// behind a chip that expands them — never dropped (the fork link is the only
// way back to the story).

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NoticeStack, NoticeStrip, type Notice } from "./notice-stack";

const strip = (key: string, text: string): Notice => ({
  key,
  render: (more) => (
    <NoticeStrip icon={null} actions={more}>
      {text}
    </NoticeStrip>
  ),
});

describe("NoticeStack", () => {
  it("renders nothing with no notices", () => {
    const { container } = render(<NoticeStack notices={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("a lone strip gets no chip", () => {
    render(<NoticeStack notices={[strip("version", "You’re on v6 — v7 is available.")]} />);
    expect(screen.getByText("You’re on v6 — v7 is available.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows only the first strip and folds the rest behind one chip", () => {
    render(
      <NoticeStack
        notices={[strip("version", "Version"), strip("fork", "Forked from Story"), strip("summary", "Story so far")]}
      />,
    );
    expect(screen.getByText("Version")).toBeInTheDocument();
    expect(screen.queryByText("Forked from Story")).not.toBeInTheDocument();
    expect(screen.queryByText("Story so far")).not.toBeInTheDocument();
    const chip = screen.getByRole("button", { name: "2 more notices" });
    expect(chip).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(chip);
    expect(screen.getByText("Forked from Story")).toBeInTheDocument();
    expect(screen.getByText("Story so far")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide 2 more notices" })).toHaveAttribute("aria-expanded", "true");
    // Still one chip: the folded strips don't grow their own.
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("dismissing the lead strip folds the rest again", () => {
    const { rerender } = render(
      <NoticeStack notices={[strip("version", "Version"), strip("fork", "Fork"), strip("summary", "Summary")]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "2 more notices" }));
    expect(screen.getByText("Summary")).toBeInTheDocument();

    rerender(<NoticeStack notices={[strip("fork", "Fork"), strip("summary", "Summary")]} />);
    expect(screen.queryByText("Summary")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1 more notice" })).toHaveAttribute("aria-expanded", "false");
  });

  it("singular label for one folded strip", () => {
    render(<NoticeStack notices={[strip("version", "Version"), strip("fork", "Fork")]} />);
    expect(screen.getByRole("button", { name: "1 more notice" })).toBeInTheDocument();
  });
});
