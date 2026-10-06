import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

// Overlay audit L26: the portal root is labelled BY its <h2>, never an
// aria-label copy — a title can carry user content ("Delete <character>"),
// and session replay masks text but records attributes.
describe("ConfirmDialog labelling", () => {
  it("names the dialog from its heading without copying the title into an attribute", () => {
    render(
      <ConfirmDialog open title="Delete Gianna Moretti?" onConfirm={() => {}} onCancel={() => {}} />,
    );
    const dialog = screen.getByRole("dialog", { name: "Delete Gianna Moretti?" });
    expect(dialog).not.toHaveAttribute("aria-label");
    const heading = screen.getByRole("heading", { name: "Delete Gianna Moretti?" });
    expect(dialog).toHaveAttribute("aria-labelledby", heading.id);
  });
});

// A failed action leaves the dialog open with its reason. `busy` had disabled
// the confirm button, which drops focus to <body>; the button is the retry, so
// focus goes back to it.
describe("ConfirmDialog after a failed busy action", () => {
  it("puts focus back on the confirm button when busy ends with the dialog still open", () => {
    const props = { open: true, title: "Delete this image?", confirmLabel: "Delete image", onConfirm: () => {}, onCancel: () => {} };
    const { rerender } = render(<ConfirmDialog {...props} busy />);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    rerender(<ConfirmDialog {...props} busy={false} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete image" }));
  });

  it("leaves focus alone when nothing was busy", () => {
    render(<ConfirmDialog open title="Discard your changes?" onConfirm={() => {}} onCancel={() => {}} />);
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Confirm" }));
  });
});
