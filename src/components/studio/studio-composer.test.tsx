// The studio composer: input + send ONLY. The load-bearing assertions are the
// money-UX invariants — zero balance NEVER disables typing, the send button
// morphs to ✦ Top up but still submits, and a failed send keeps the draft.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StudioComposer } from "./studio-composer";

const onSend = vi.fn<() => Promise<{ ok: boolean; message?: string }>>(async () => ({ ok: true }));
const onTopUp = vi.fn();

// jsdom has no matchMedia; the composer reads it via useCoarsePointer for the
// Enter-to-send branch. Fine pointer = the desktop behavior under test.
vi.stubGlobal(
  "matchMedia",
  (query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }),
);

function composer(over: Partial<React.ComponentProps<typeof StudioComposer>> = {}) {
  return render(
    <StudioComposer
      onSend={onSend}
      sending={false}
      chips={[]}
      defaultChips={[]}
      aiChips
      zeroBalance={false}
      onTopUp={onTopUp}
      {...over}
    />,
  );
}

beforeEach(() => {
  onSend.mockClear();
  onTopUp.mockClear();
});

describe("StudioComposer", () => {
  it("Enter sends; Shift+Enter does not", () => {
    composer();
    const field = screen.getByLabelText(/describe the image/i);
    fireEvent.change(field, { target: { value: "a portrait" } });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("a portrait");
  });

  it("an empty draft never sends", () => {
    composer();
    fireEvent.keyDown(screen.getByLabelText(/describe the image/i), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /send message/i })).toBeDisabled();
  });

  it("zero balance: the field stays LIVE and send morphs to ✦ Top up", () => {
    composer({ zeroBalance: true });
    const field = screen.getByLabelText(/describe the image/i);
    expect(field).toBeEnabled();
    expect(screen.queryByRole("button", { name: /send message/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /top up/i })).toBeEnabled();
  });

  it("zero balance: sending still SUBMITS (queues) and then opens the sheet", async () => {
    composer({ zeroBalance: true });
    const field = screen.getByLabelText(/describe the image/i);
    fireEvent.change(field, { target: { value: "queue this" } });
    fireEvent.click(screen.getByRole("button", { name: /top up/i }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("queue this"));
    await waitFor(() => expect(onTopUp).toHaveBeenCalled());
  });

  it("zero balance with an EMPTY draft: the button just opens the sheet", () => {
    composer({ zeroBalance: true });
    fireEvent.click(screen.getByRole("button", { name: /top up/i }));
    expect(onSend).not.toHaveBeenCalled();
    expect(onTopUp).toHaveBeenCalled();
  });

  it("a failed send keeps the draft and shows the error inline", async () => {
    onSend.mockResolvedValueOnce({ ok: false, message: "Couldn't reach the studio" });
    composer();
    const field = screen.getByLabelText(/describe the image/i);
    fireEvent.change(field, { target: { value: "keep me" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/couldn't reach/i));
    expect(field).toHaveValue("keep me");
  });

  it("assistant chips render ✨-marked; tapping seeds the field (not a send)", () => {
    composer({ chips: ["Change the lighting"] });
    fireEvent.click(screen.getByRole("button", { name: /change the lighting/i }));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/describe the image/i)).toHaveValue("Change the lighting");
  });

  it("at most 2 chips render, and a successful send resamples the pair", async () => {
    composer({ defaultChips: ["seed one", "seed two", "seed three"] });
    expect(screen.getByRole("button", { name: "seed one" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "seed two" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "seed three" })).not.toBeInTheDocument();

    const field = screen.getByLabelText(/describe the image/i);
    fireEvent.change(field, { target: { value: "a portrait" } });
    fireEvent.keyDown(field, { key: "Enter" });
    // The seeds aren't in the weighted list, so a resample always evicts them.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "seed one" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("button", { name: "seed two" })).not.toBeInTheDocument();
  });
});
