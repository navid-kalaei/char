// The Cast grid (§05b) and the two pure primitives the SAME cell shares with
// /library, which renders it on the server.
//
// What is load-bearing here:
//   • Chat is the card's only strong action; the card BODY is the door to the
//     Build sheet. Get those backwards and the lazy 90% land in an editor.
//   • A card is chattable the moment Voice lands — the portrait finishes in the
//     background and must never gate the button.
//   • "＋ more suggestions" spends money through the same `dealIdea` path Spark
//     uses, and a 409 (a deal already in flight) is a SUCCESS: cards are coming.
//   • `buildIsWriting` separates "still being written" from an abandoned DRAFT —
//     `status: "draft"` alone cannot, and a wrong answer either spins forever or
//     tells the user a live build is dead.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreatorCast } from "./creator-cast";
import { ApiError } from "@/lib/api-client";
import { buildHasWorkPending, buildIsWriting } from "@/lib/characters/creator-schema";
import { BuildStageStrip, buildStageWord } from "@/components/creator/build-stage-strip";

const apiSend = vi.fn();
const push = vi.fn();
let responses: Record<string, { data?: unknown; error?: Error }> = {};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: (url: string) => push(url), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string | null) => {
    const r = key ? responses[key] : undefined;
    return { data: r?.data, error: r?.error, isLoading: false, mutate: vi.fn() };
  },
}));

const IDEA = "idea-1";
const IDEA_KEY = `/api/creator/ideas/${IDEA}`;

const sec = (state: "pending" | "running" | "done" | "failed") => ({ state, at: 1 });
const allDone = () => ({
  identity: sec("done"),
  description: sec("done"),
  personality: sec("done"),
  story: sec("done"),
  lore: sec("done"),
  voice: sec("done"),
  portrait: sec("done"),
});

function member(over: Record<string, unknown> = {}) {
  const base = {
    characterRef: "chr-maren",
    name: "Maren Voss",
    hook: "the storm that answered back",
    avatarHash: "hash-1" as string | null,
    status: "ready",
    sections: allDone(),
    charge: "settled",
    suggestionId: null,
    createdAt: 1,
    ...over,
  };
  // Derived, not a second literal — `listCast` emits the path iff there is a
  // hash, so a fixture that let the two drift apart would test a wire shape the
  // server cannot produce.
  return {
    ...base,
    avatarPath: base.avatarHash ? "/api/avatar/card-maren" : null,
    ...over,
  };
}

function wire(cast: Record<string, unknown>[]) {
  responses[IDEA_KEY] = {
    data: {
      idea: {
        ref: IDEA,
        text: "a melancholy lighthouse keeper who talks to storms",
        createdAt: 1,
        lastOpenedAt: 1,
        suggestionCounts: {},
        buildCounts: {},
        castCount: cast.length,
        castAvatars: [],
        dealing: false,
      },
      suggestions: [],
      cast,
      estimate: { cap: 6, priceMicro: 1_400, maxMicro: 8_400, buildPriceMicro: 34_000 },
    },
  };
  responses["/api/billing/balance"] = { data: { availableMicro: 5_000_000, availableUsd: 5 } };
}

beforeEach(() => {
  apiSend.mockReset();
  apiSend.mockResolvedValue({});
  push.mockReset();
  responses = {};
});

describe("the cast cell", () => {
  it("sends a FINISHED character's whole card into chat, body included", () => {
    wire([member()]);
    render(<CreatorCast ideaRef={IDEA} />);
    expect(screen.getByRole("link", { name: "Chat →" })).toHaveAttribute("href", "/chat/chr-maren");
    // The body agrees with the button. It used to open the Build sheet, which on
    // §05's Ready strip merely swapped which finished character was the hero —
    // a tap whose only visible effect was a shuffle reads as "nothing happened".
    expect(screen.getByRole("link", { name: /Chat with Maren Voss/i })).toHaveAttribute(
      "href",
      "/chat/chr-maren",
    );
    expect(screen.queryByRole("link", { name: /build sheet/i })).not.toBeInTheDocument();
    expect(screen.getByText("the storm that answered back")).toBeInTheDocument();
  });

  // /img/<hash> is the GENERATED-IMAGE gate: it only serves hashes that still
  // have a live `generated_image` row, so uploaded, imported and since-deleted
  // avatars 404'd into a broken thumbnail here while every other surface showed
  // them fine (750 of 759 avatars in the dev DB have no such row).
  it("fetches the portrait from the AVATAR route, not the generated-image one", () => {
    wire([member()]);
    const { container } = render(<CreatorCast ideaRef={IDEA} />);
    const img = container.querySelector("img");
    expect(img).toHaveAttribute("src", "/api/avatar/card-maren");
  });

  it("falls back to the placeholder when there is no avatar path", () => {
    wire([member({ avatarHash: null, avatarPath: null })]);
    const { container } = render(<CreatorCast ideaRef={IDEA} />);
    expect(container.querySelector("img")).toBeNull();
  });

  it("is chattable the moment Voice lands, portrait or no portrait", () => {
    wire([member({ avatarHash: null, sections: { ...allDone(), portrait: sec("running") } })]);
    render(<CreatorCast ideaRef={IDEA} />);
    expect(screen.getByRole("link", { name: "Chat →" })).toBeInTheDocument();
    expect(screen.getByText("⏳ portrait…")).toBeInTheDocument();
  });

  it("says a portrait FAILED instead of promising one that is never coming", () => {
    wire([member({ avatarHash: null, sections: { ...allDone(), portrait: sec("failed") } })]);
    render(<CreatorCast ideaRef={IDEA} />);
    expect(screen.getByText("! portrait")).toBeInTheDocument();
    expect(screen.queryByText("⏳ portrait…")).not.toBeInTheDocument();
    // A missing portrait still never gates chat.
    expect(screen.getByRole("link", { name: "Chat →" })).toBeInTheDocument();
  });

  it("shows a still-building character as state, never as a dead Chat button", () => {
    wire([
      member({
        characterRef: "chr-edda",
        name: "Old Edda",
        status: "draft",
        charge: "held",
        avatarHash: null,
        sections: { ...allDone(), story: sec("running"), lore: sec("pending"), voice: sec("pending") },
      }),
    ]);
    render(<CreatorCast ideaRef={IDEA} />);
    expect(screen.queryByRole("link", { name: "Chat →" })).not.toBeInTheDocument();
    expect(screen.getByText("still building…")).toBeInTheDocument();
    expect(screen.getByText("⏳ story…")).toBeInTheDocument();
    expect(screen.getByText(/writing their story/)).toBeInTheDocument();
    // The body still opens the sheet — that is where the build is watched.
    expect(screen.getByRole("link", { name: /Open Old Edda.s build sheet/i })).toBeInTheDocument();
  });

  it("calls an ABANDONED draft a draft, not a build that never finishes", () => {
    wire([
      member({
        characterRef: "chr-abandoned",
        name: "Halfway",
        status: "draft",
        charge: "settled",
        avatarHash: null,
        sections: { identity: sec("done"), description: sec("done") },
      }),
    ]);
    render(<CreatorCast ideaRef={IDEA} />);
    expect(screen.getByText("draft — open to finish")).toBeInTheDocument();
    expect(screen.queryByText("still building…")).not.toBeInTheDocument();
  });
});

describe("＋ more suggestions on this idea", () => {
  it("deals and lands on Suggestions, where picking is priced", async () => {
    wire([member()]);
    render(<CreatorCast ideaRef={IDEA} />);
    expect(screen.getByText("free to look")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /more suggestions on this idea/i }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/characters/new?idea=${IDEA}`));
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      `${IDEA_KEY}/deal`,
      undefined,
      expect.anything(),
      expect.anything(),
    );
  });

  it("treats a deal already in flight (409) as cards on their way", async () => {
    wire([member()]);
    apiSend.mockRejectedValue(new ApiError(409, "A deal is already running.", undefined));
    render(<CreatorCast ideaRef={IDEA} />);
    fireEvent.click(screen.getByRole("button", { name: /more suggestions on this idea/i }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/characters/new?idea=${IDEA}`));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("refuses in place when the wallet cannot cover one suggestion", async () => {
    wire([member()]);
    apiSend.mockRejectedValue(
      new ApiError(402, "Insufficient balance", undefined, { requiredMicro: 1_400 }),
    );
    render(<CreatorCast ideaRef={IDEA} />);
    fireEvent.click(screen.getByRole("button", { name: /more suggestions on this idea/i }));
    await waitFor(() => expect(screen.getByText(/1 suggestion needs/i)).toBeInTheDocument());
    // The cast it refused to grow is still on screen (fragility rules 7 + 13).
    expect(screen.getByText("Maren Voss")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("buildIsWriting — the ONE predicate three surfaces share", () => {
  it("is true while a section runs, or has not started on a live pass", () => {
    expect(buildIsWriting({ story: sec("running") }, "held")).toBe(true);
    expect(buildIsWriting({ identity: sec("done") }, null)).toBe(true);
    expect(buildIsWriting({ ...allDone(), voice: sec("pending") }, "settled")).toBe(true);
  });

  it("is false for a landed build and for an abandoned one", () => {
    expect(buildIsWriting(allDone(), "settled")).toBe(false);
    // Settled + nothing running + sections that never started = abandoned.
    expect(buildIsWriting({ identity: sec("done") }, "settled")).toBe(false);
    expect(buildIsWriting({}, "refunded")).toBe(false);
  });

  it("ignores the portrait, which never blocks anything", () => {
    expect(buildIsWriting({ ...allDone(), portrait: sec("running") }, "settled")).toBe(false);
  });

  it("calls a STALLED build (a section failed, nothing moving) a draft, not writing", () => {
    // The pass ended on identity; downstream stays `pending` until a human
    // retries — "still building… forever" was the lie this fixes.
    expect(
      buildIsWriting(
        { identity: sec("failed"), description: sec("pending"), voice: sec("pending") },
        "held",
      ),
    ).toBe(false);
    // But a failure BESIDE live work (the lore ∥ voice leg) is still writing.
    expect(buildIsWriting({ lore: sec("failed"), voice: sec("running") }, "held")).toBe(true);
  });
});

describe("buildHasWorkPending — the WATCHER's question", () => {
  it("differs from buildIsWriting by exactly the portrait", () => {
    const rendering = { ...allDone(), portrait: sec("running") };
    // This gap is the bug it exists to close: a build flips `ready` when Voice
    // lands and renders afterwards, so anything that stopped watching on
    // `status === "draft"` froze the cell without its avatar.
    expect(buildIsWriting(rendering, "settled")).toBe(false);
    expect(buildHasWorkPending(rendering, "settled")).toBe(true);
    expect(buildHasWorkPending({ ...allDone(), portrait: sec("pending") }, "settled")).toBe(true);
  });

  it("agrees with buildIsWriting on everything else", () => {
    expect(buildHasWorkPending({ story: sec("running") }, "held")).toBe(true);
    expect(buildHasWorkPending(allDone(), "settled")).toBe(false);
    // A failed portrait is FINISHED work, not pending — watching it forever is
    // exactly the freeze this replaced.
    expect(buildHasWorkPending({ ...allDone(), portrait: sec("failed") }, "settled")).toBe(false);
    expect(buildHasWorkPending({ identity: sec("done") }, "settled")).toBe(false);
  });

  it("stops watching a stalled build — its pending portrait can't start either", () => {
    expect(
      buildHasWorkPending(
        { identity: sec("failed"), description: sec("pending"), portrait: sec("pending") },
        "held",
      ),
    ).toBe(false);
    // A portrait already rendering still finishes, stalled text or not.
    expect(
      buildHasWorkPending({ story: sec("failed"), portrait: sec("running") }, "settled"),
    ).toBe(true);
  });
});

describe("the ✓✓⏳·· strip", () => {
  it("counts landed, writing and still-to-come across the six text stages", () => {
    const { container } = render(
      <BuildStageStrip
        sections={{
          identity: sec("done"),
          description: sec("done"),
          personality: sec("running"),
        }}
      />,
    );
    expect(container.textContent).toContain("✓✓");
    expect(container.textContent).toContain("⏳");
    expect(container.textContent).toContain("···"); // story, lore, voice
    expect(container.textContent).toContain("writing their personality");
  });

  it("names the next queued stage when nothing is running yet", () => {
    expect(buildStageWord({ identity: sec("done") })).toBe("description");
    expect(buildStageWord({ story: sec("running"), identity: sec("done") })).toBe("story");
    expect(buildStageWord(allDone())).toBeNull();
  });
});
