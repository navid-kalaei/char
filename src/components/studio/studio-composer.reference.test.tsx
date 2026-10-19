// The ↪ Reference chip: ONE chip (single nullable slot — a new pick REPLACES,
// never stacks), ✕ clears it, and the placeholder asks "What should change?"
// while the aria-label stays "Describe the image" (every composer test keys on
// it, and the field's purpose hasn't changed).

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StudioComposer } from "./studio-composer";

/** A studio wire image with its three tiers (`imageTierUrls` shape). */
const wireImage = (id: string, url: string) => ({ id, url, tileUrl: `${url}?tile=1`, viewUrl: `${url}?view=1` });

const onSend = vi.fn<() => Promise<{ ok: boolean; message?: string }>>(async () => ({ ok: true }));
const onTopUp = vi.fn();
const onClearReference = vi.fn();

// jsdom has no matchMedia (useCoarsePointer); fine pointer.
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
      onClearReference={onClearReference}
      {...over}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe("StudioComposer reference chip", () => {
  it("no reference: no chip, default placeholder", () => {
    composer();
    expect(screen.queryByRole("button", { name: /remove reference/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/describe the image/i)).toHaveAttribute(
      "placeholder",
      "Describe the image…",
    );
  });

  it("with a reference: ONE chip, and the placeholder invites a change or a bare send", () => {
    composer({ reference: wireImage("img-1", "/img/aaa") });
    expect(screen.getAllByRole("button", { name: /remove reference/i })).toHaveLength(1);
    const field = screen.getByLabelText(/describe the image/i);
    expect(field).toHaveAttribute("placeholder", "What should change? Or just send");
  });

  it("reference + empty draft: the (unchanged) send button enables and sends the canonical text", () => {
    composer({ reference: wireImage("img-1", "/img/aaa") });
    const send = screen.getByRole("button", { name: /another take/i });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    expect(onSend).toHaveBeenCalledWith("Another take");
  });

  it("…but Enter on the empty field never fires a paid take (button-only)", () => {
    composer({ reference: wireImage("img-1", "/img/aaa") });
    fireEvent.keyDown(screen.getByLabelText(/describe the image/i), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("no reference: empty draft keeps Send disabled — no Another take path", () => {
    composer();
    expect(screen.queryByRole("button", { name: /another take/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /send message/i })).toBeDisabled();
  });

  it("a new reference REPLACES the chip — swap, never stack", () => {
    const { rerender } = composer({ reference: wireImage("img-1", "/img/aaa") });
    rerender(
      <StudioComposer
        onSend={onSend}
        sending={false}
        chips={[]}
        defaultChips={[]}
        aiChips
        zeroBalance={false}
        onTopUp={onTopUp}
        onClearReference={onClearReference}
        reference={wireImage("img-2", "/img/bbb")}
      />,
    );
    expect(screen.getAllByRole("button", { name: /remove reference/i })).toHaveLength(1);
    // The 32 px chip renders the tile tier.
    expect(document.querySelector('img[src="/img/bbb?tile=1"]')).toBeInTheDocument();
    expect(document.querySelector('img[src="/img/aaa?tile=1"]')).not.toBeInTheDocument();
  });

  it("✕ clears the reference", () => {
    composer({ reference: wireImage("img-1", "/img/aaa") });
    fireEvent.click(screen.getByRole("button", { name: /remove reference/i }));
    expect(onClearReference).toHaveBeenCalledTimes(1);
  });
});
