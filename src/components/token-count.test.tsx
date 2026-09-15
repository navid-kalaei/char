// The context readout (audit H3): prompt vs window in the composer hint line, a
// failed fetch that is NEVER rendered as a count (rule 13), and the one-line
// condensed notice — which must be reachable (the old per-chat flag defaulted to
// "seen", so the note it guarded could never show) and stay dismissed.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ContextCondensedNotice,
  ContextPopover,
  ContextReadout,
  formatContextReadout,
  useContextTokens,
} from "./token-count";

const reading = {
  total: 1400,
  remaining: 6000,
  budgetLimit: 8000,
  modelContextLimit: null,
  reservedReply: 512,
  exact: false,
  tokenizer: "heuristic",
  model: "m",
  includedHistory: 3,
  condensed: false,
};

function Harness({ chatRef = "cht1" }: { chatRef?: string }) {
  const ctx = useContextTokens({
    characterRef: "chr1",
    chatRef,
    draft: "",
    messageCount: 4,
    paused: false,
    open: false,
  });
  return (
    <>
      <ContextReadout ctx={ctx} open={false} onClick={() => {}} />
      {ctx.condensedUnseen ? (
        <ContextCondensedNotice onDetails={() => {}} onDismiss={ctx.acknowledgeCondensed} />
      ) : null}
    </>
  );
}

function mockFetch(impl: () => Promise<unknown>) {
  vi.stubGlobal("fetch", vi.fn(impl));
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("formatContextReadout", () => {
  it("abbreviates prompt / window, ≈ only when heuristic", () => {
    expect(formatContextReadout(reading)).toBe("≈1.4k / 8k");
    expect(formatContextReadout({ ...reading, exact: true, modelContextLimit: 128000 })).toBe(
      "1.4k / 128k",
    );
  });
});

describe("ContextReadout", () => {
  it("shows the reading once it lands", async () => {
    mockFetch(async () => ({ ok: true, json: async () => reading }));
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("context-readout").textContent).toBe("≈1.4k / 8k"));
  });

  it("says Counting… before the first response", () => {
    mockFetch(() => new Promise(() => {}));
    render(<Harness />);
    expect(screen.getByTestId("context-readout").textContent).toBe("Counting…");
  });

  it.each([
    ["a network failure", () => Promise.reject(new Error("offline"))],
    ["a non-OK response", async () => ({ ok: false, json: async () => ({}) })],
  ])("renders %s as unavailable — never as a number", async (_label, impl) => {
    mockFetch(impl);
    render(<Harness />);
    await waitFor(() =>
      expect(screen.getByTestId("context-readout").textContent).toBe("Context unavailable"),
    );
    expect(screen.getByTestId("context-readout").textContent).not.toMatch(/\d/);
  });
});

describe("ContextPopover failed state (audit A1)", () => {
  function PopoverHarness() {
    const ctx = useContextTokens({
      characterRef: "chr1",
      chatRef: "cht1",
      draft: "",
      messageCount: 4,
      paused: true,
      open: true,
    });
    return <ContextPopover ctx={ctx} open onClose={() => {}} />;
  }

  it("renders a failure with Retry, and Retry fetches again and shows the reading", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, json: async () => reading });
    vi.stubGlobal("fetch", fetchMock);
    render(<PopoverHarness />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn’t load the context breakdown.");

    fireEvent.click(screen.getByTestId("context-retry"));
    await waitFor(() => expect(screen.getByText("Reply reserve")).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a malformed reading is a failure, never a half-rendered count", async () => {
    mockFetch(async () => ({ ok: true, json: async () => ({ total: "lots" }) }));
    render(<PopoverHarness />);
    expect(await screen.findByTestId("context-retry")).toBeInTheDocument();
  });
});

describe("the condensed notice", () => {
  it("shows once the chat is condensed, and stays dismissed after ✕", async () => {
    mockFetch(async () => ({ ok: true, json: async () => ({ ...reading, condensed: true }) }));
    const { unmount } = render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("context-condensed-notice")).toBeTruthy());

    act(() => fireEvent.click(screen.getByRole("button", { name: "Dismiss" })));
    expect(screen.queryByTestId("context-condensed-notice")).toBeNull();

    // A remount (reload) of the same chat remembers the acknowledgement.
    unmount();
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("context-readout").textContent).toBe("≈1.4k / 8k"));
    expect(screen.queryByTestId("context-condensed-notice")).toBeNull();
  });

  it("does not show when the chat is not condensed", async () => {
    mockFetch(async () => ({ ok: true, json: async () => reading }));
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId("context-readout").textContent).toBe("≈1.4k / 8k"));
    expect(screen.queryByTestId("context-condensed-notice")).toBeNull();
  });
});
