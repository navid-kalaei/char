// The studio thread's state grammar: pending→resolved tiles, the three
// error/moderation shapes as assistant messages with chips, the TWO-STRIKE
// chip swap, the one-time dashed aside, and queued ghost tiles + top-up CTA.

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StudioThread } from "./studio-thread";
import type { StudioTurnWire } from "@/lib/studio/studio-schema";

/** A studio wire image with its three tiers (`imageTierUrls` shape). */
const wireImage = (id: string, url: string) => ({ id, url, tileUrl: `${url}?tile=1`, viewUrl: `${url}?view=1` });

const onSelectImage = vi.fn();
const onRetryImages = vi.fn();
const onResend = vi.fn();
const onChip = vi.fn();
const onTopUp = vi.fn();
const onReference = vi.fn();

function turn(over: Partial<StudioTurnWire> = {}): StudioTurnWire {
  return {
    id: over.id ?? "t1",
    seq: over.seq ?? 1,
    userText: "make one",
    status: "ready",
    assistant: { reply: "Making it now.", chips: [], decline: null, lowBalanceAside: false },
    imagesRequested: 2,
    images: [],
    failures: [],
    reference: null,
    filling: false,
    createdAt: 0,
    ...over,
  };
}

function thread(turns: StudioTurnWire[], pendingByTurn: Record<string, number> = {}) {
  return render(
    <StudioThread
      characterName="Mirelle"
      descriptionSnippet="an alchemist"
      openerText={null}
      freeFirstImage={false}
      turns={turns}
      sendingText={null}
      pendingByTurn={pendingByTurn}
      onSelectImage={onSelectImage}
      onRetryImages={onRetryImages}
      onResend={onResend}
      onChip={onChip}
      onTopUp={onTopUp}
      onReference={onReference}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("StudioThread", () => {
  it("first run: the lore opener + portrait CTA chip seed the composer", () => {
    thread([]);
    fireEvent.click(screen.getByRole("button", { name: /make a portrait/i }));
    expect(onChip).toHaveBeenCalledWith(expect.stringContaining("Mirelle"));
  });

  it("pending tiles spin per in-flight image; a delivered thumb selects on tap", () => {
    const t = turn({ images: [wireImage("img-1", "/img/x")] });
    thread([t], { t1: 1 });
    expect(screen.getAllByRole("status", { name: /generating image/i })).toHaveLength(1);
    // The thread grid cell renders the tile tier.
    expect(screen.getByRole("button", { name: /open image/i }).querySelector("img")).toHaveAttribute("src", "/img/x?tile=1");
    fireEvent.click(screen.getByRole("button", { name: /open image/i }));
    expect(onSelectImage).toHaveBeenCalledWith("img-1");
  });

  it("a platform failure reads 'nothing was charged' with a Retry chip", () => {
    const t = turn({ failures: [{ code: "generation_failed", at: 1 }] });
    thread([t]);
    expect(screen.getByText(/nothing was charged/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(onRetryImages).toHaveBeenCalledWith("t1");
  });

  it("a post-gen refusal presents as a PLATFORM failure, never a violation", () => {
    const t = turn({ failures: [{ code: "screen_refused", at: 1 }] });
    thread([t]);
    expect(screen.getByText(/didn't come out usable — nothing was charged/i)).toBeInTheDocument();
  });

  it("a first decline offers ✨ Rephrase & retry", () => {
    const t = turn({
      status: "declined",
      assistant: { reply: "I can't make it that graphic.", chips: [], decline: "content", lowBalanceAside: false },
    });
    thread([t]);
    fireEvent.click(screen.getByRole("button", { name: /rephrase & retry/i }));
    expect(onChip).toHaveBeenCalledWith("make one");
  });

  it("TWO consecutive declines swap the retry chip for the 2 safe directions", () => {
    const declined = (id: string, chips: string[]): StudioTurnWire =>
      turn({
        id,
        status: "declined",
        assistant: { reply: "Still can't.", chips, decline: "content", lowBalanceAside: false },
      });
    thread([declined("t1", []), declined("t2", ["A calmer scene", "A different outfit"])]);
    expect(screen.queryByRole("button", { name: /rephrase & retry/i })).toBeInTheDocument();
    // The SECOND declined turn (strike 2) offers only the safe directions.
    fireEvent.click(screen.getByRole("button", { name: /a calmer scene/i }));
    expect(onChip).toHaveBeenCalledWith("A calmer scene");
  });

  it("a queued turn renders ghost tiles + the assistant's top-up CTA", () => {
    const t = turn({ status: "queued", assistant: null });
    thread([t]);
    expect(screen.getByText(/balance ran out/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /top up & generate/i }));
    expect(onTopUp).toHaveBeenCalled();
  });

  it("a failed (assistant) turn offers Retry that re-sends the text", () => {
    const t = turn({ status: "failed", assistant: null, failures: [{ code: "assistant_failed", at: 1 }] });
    thread([t]);
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(onResend).toHaveBeenCalledWith("make one", null);
  });

  it("a payment_timeout failure says the top-up never arrived", () => {
    const t = turn({ status: "failed", assistant: null, failures: [{ code: "payment_timeout", at: 1 }] });
    thread([t]);
    expect(screen.getByText(/top-up never arrived/i)).toBeInTheDocument();
  });

  it("the dashed low-balance aside renders exactly once, with no numbers", () => {
    const t = turn({
      assistant: { reply: "Done!", chips: [], decline: null, lowBalanceAside: true },
      images: [wireImage("i", "/img/x")],
      imagesRequested: 1,
    });
    thread([t]);
    const asides = screen.getAllByText(/about 2 more images on this balance/i);
    expect(asides).toHaveLength(1);
  });

  it("a turn's reference renders inline in the user bubble", () => {
    const t = turn({ reference: wireImage("ref-1", "/img/ref") });
    thread([t]);
    const badge = screen.getByAltText(/reference image/i);
    expect(badge).toHaveAttribute("src", "/img/ref?tile=1");
  });

  it("↪ on a delivered thumb picks it as the reference (id + url)", () => {
    const t = turn({ images: [wireImage("img-1", "/img/x")] });
    thread([t]);
    fireEvent.click(screen.getByRole("button", { name: /more like this/i }));
    expect(onReference).toHaveBeenCalledWith(wireImage("img-1", "/img/x"));
    expect(onSelectImage).not.toHaveBeenCalled();
  });

  // Audit ST-F2/F3: a delivered-short turn with nothing in flight ALWAYS has a
  // way forward, and server-side work never reads as "didn't finish".
  it("a ready turn with zero images, no failures and nothing pending offers Retry", () => {
    thread([turn()]);
    expect(screen.getByText(/didn't finish/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(onRetryImages).toHaveBeenCalledWith("t1");
  });

  it("…but not while images are in flight locally", () => {
    thread([turn()], { t1: 2 });
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    expect(screen.getAllByRole("status", { name: /generating image/i })).toHaveLength(2);
  });

  it("…nor while the server is filling it (spinner tiles instead)", () => {
    thread([turn({ filling: true })]);
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    expect(screen.getAllByRole("status", { name: /generating image/i })).toHaveLength(2);
  });

  it("a mid-loop balance failure says so and offers Top up + Retry", () => {
    const t = turn({ images: [wireImage("i1", "/img/1")], failures: [{ code: "insufficient_balance", at: 1 }] });
    thread([t]);
    expect(screen.getByText(/balance ran out before/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /top up/i }));
    expect(onTopUp).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(onRetryImages).toHaveBeenCalledWith("t1");
  });

  it("Retry on a failed reference turn re-sends WITH the reference", () => {
    const t = turn({
      status: "failed",
      assistant: null,
      failures: [{ code: "assistant_failed", at: 1 }],
      reference: wireImage("ref-1", "/img/ref"),
    });
    thread([t]);
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(onResend).toHaveBeenCalledWith("make one", wireImage("ref-1", "/img/ref"));
  });
});
