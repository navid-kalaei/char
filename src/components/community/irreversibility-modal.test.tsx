// The gate lives in the sticky FOOTER (2026-09-19): with a tall preview the
// agree box and the inline error sat at the end of the scroll body, below the
// fold, and the muted CTA read as broken. Pinned: the checkbox and the error
// are descendants of the Modal's footer, not the scrollable body, and the CTA
// lights on the tick.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IrreversibilityModal } from "./irreversibility-modal";

function mount(onConfirm: () => Promise<void>) {
  render(
    <IrreversibilityModal
      open
      onClose={vi.fn()}
      title="Publish — permanently"
      preview={<div style={{ height: 2000 }}>a very tall preview</div>}
      consequences={[{ icon: "✕", text: "Can never be made private again." }]}
      agreeLabel="I understand publishing is permanent."
      confirmLabel="Publish"
      onConfirm={onConfirm}
    />,
  );
}

const footerOf = (el: HTMLElement) => el.closest("[data-modal-footer]");

describe("IrreversibilityModal — the gate is always on screen", () => {
  it("renders the agree checkbox in the footer and lights the CTA on tick", () => {
    mount(vi.fn().mockResolvedValue(undefined));
    const box = screen.getByRole("checkbox", { name: /I understand publishing is permanent/i });
    expect(footerOf(box)).not.toBeNull();
    const cta = screen.getByRole("button", { name: /^publish$/i });
    expect(cta).toBeDisabled();
    fireEvent.click(box);
    expect(cta).toBeEnabled();
  });

  it("shows a failed confirm's message in the footer, beside the button that failed", async () => {
    mount(vi.fn().mockRejectedValue(new Error("Verify your email address first.")));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /^publish$/i }));
    const alert = await waitFor(() => screen.getByRole("alert"));
    expect(alert).toHaveTextContent(/verify your email/i);
    expect(footerOf(alert)).not.toBeNull();
  });
});
