// The picker opened from a private chat: a managed model with no zero-retention
// provider is listed, says why, and cannot be switched to (click OR Enter).
// Outside a private chat the same model is an ordinary row.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelPickerDialog } from "./model-picker-dialog";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const apiSend = vi.fn();
const apiGet = vi.fn();
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiSend: (...args: unknown[]) => apiSend(...args),
  apiGet: (...args: unknown[]) => apiGet(...args),
}));

vi.mock("@/lib/hooks/use-model-sources", () => ({
  useModelSources: () => ({
    anyLoading: false,
    bySource: {
      char: {
        loading: false,
        error: false,
        models: [
          { id: "zr", name: "Zero Retention", privateEligibility: "eligible" },
          { id: "keeps", name: "Keeps Logs", privateEligibility: "ineligible" },
          { id: "failed", name: "Unchecked", privateEligibility: "unknown" },
        ],
      },
    },
  }),
}));

// jsdom has no layout; the highlighted row scrolls itself into view.
beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPicker(privateChat: boolean) {
  render(
    <ModelPickerDialog
      open
      onClose={vi.fn()}
      profiles={[]}
      activeProfileId="default"
      activeSource="char"
      activeModel="zr"
      initialFavorites={[]}
      initialRecents={[]}
      onApplied={vi.fn()}
      privateChat={privateChat}
    />,
  );
}

const REASON = "No zero-retention provider — unavailable in private chats";

describe("ModelPickerDialog in a private chat", () => {
  it("shows the ineligible model with its reason, and clicking it switches nothing", () => {
    renderPicker(true);
    expect(screen.getByText(REASON)).toBeInTheDocument();
    const row = screen.getByText("Keeps Logs").closest("button");
    expect(row).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(row as HTMLElement);
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("Enter on the highlighted ineligible row switches nothing either", () => {
    renderPicker(true);
    // Highlight the second row (the ineligible one) with the arrow key, then Enter.
    const search = screen.getByRole("textbox", { name: "Search all models" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("an eligible model is still selectable", () => {
    apiSend.mockResolvedValue({ source: "char", sourceLabel: "Char", model: "zr", activeProfileId: "default" });
    renderPicker(true);
    fireEvent.click((screen.getByText("Zero Retention").closest("button")) as HTMLElement);
    expect(apiSend).toHaveBeenCalledTimes(1);
  });

  it("outside a private chat the same model is an ordinary row", () => {
    apiSend.mockResolvedValue({ source: "char", sourceLabel: "Char", model: "keeps", activeProfileId: "default" });
    renderPicker(false);
    expect(screen.queryByText(REASON)).toBeNull();
    fireEvent.click((screen.getByText("Keeps Logs").closest("button")) as HTMLElement);
    expect(apiSend).toHaveBeenCalledTimes(1);
  });

  it("a failed eligibility check is not 'unavailable': it says so, can't be picked, and Retry re-fetches the list", async () => {
    apiGet.mockResolvedValue({
      models: [{ id: "failed", name: "Unchecked", privateEligibility: "eligible" }],
    });
    renderPicker(true);
    const msg = "Couldn’t check zero-retention providers — try again";
    expect(screen.getByText(msg)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Unchecked").closest("button") as HTMLElement);
    expect(apiSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText(msg)).toBeNull());
    expect(apiGet).toHaveBeenCalledTimes(1);
  });
});
