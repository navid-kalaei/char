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
