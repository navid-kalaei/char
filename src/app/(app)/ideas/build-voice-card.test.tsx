// VT-103: the Voice card clamps a long greeting like every other prose card,
// and its ◂ n/N ▸ pager LEADS the greeting, so paging between greetings of
// different lengths never moves it out from under the thumb.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BuildVoiceCard } from "./build-voice-card";

const LONG = "The coast moved. ".repeat(60).trim(); // > CLAMP_CHARS

function renderCard() {
  render(
    <BuildVoiceCard
      state="done"
      firstMessage={LONG}
      alternateGreetings={["Hold the end."]}
      messageExample=""
      template={{ char: "Marisol", user: "you" }}
      canEdit={false}
      charge={null}
      busy={false}
      hasStash={false}
      onCommit={vi.fn()}
      onReroll={vi.fn()}
      onRetry={vi.fn()}
      onRestore={vi.fn()}
    />,
  );
}

describe("the Voice card", () => {
  it("clamps a long greeting behind read all, and resets the clamp per greeting", () => {
    renderCard();
    const prose = screen.getByText(/^The coast moved\./);
    expect(prose).toHaveClass("line-clamp-6");
    fireEvent.click(screen.getByRole("button", { name: `read all · ${LONG.length.toLocaleString("en-US")} chars` }));
    expect(screen.getByText(/^The coast moved\./)).not.toHaveClass("line-clamp-6");
    // A short alternate has no expander at all.
    fireEvent.click(screen.getByRole("button", { name: "Next greeting" }));
    expect(screen.getByText("Hold the end.")).not.toHaveClass("line-clamp-6");
    expect(screen.queryByRole("button", { name: /read all/ })).not.toBeInTheDocument();
  });

  it("puts the pager before the greeting", () => {
    renderCard();
    const pager = screen.getByRole("button", { name: "Next greeting" });
    const prose = screen.getByText(/^The coast moved\./);
    expect(pager.compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
