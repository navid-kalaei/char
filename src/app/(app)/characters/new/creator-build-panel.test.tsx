// The Build sheet's load-bearing behaviours (Creator v2 §03/§04):
//
//   • The tab rule: 1 build = no strip · 2–4 = tabs · 5+ = the Cast link,
//     never scrolling tabs.
//   • Start chat gates on the build's status (ready = Voice landed) — a
//     still-rendering portrait must never disable it.
//   • ✎ commits on blur through the card PUT, carrying the FULL cardInput
//     plus baseCardId — a one-field payload would wipe unseen fields.
//   • ↻ rerolls ONE section (busy on it alone), and "restore previous" PUTs
//     the stashed pre-reroll text back.
//   • A failed section retries through the FREE retry endpoint.
//   • The portrait button prices the tap from the server estimate, disables
//     while a batch is in flight, and tapping a candidate posts the avatar
//     switch.
//
// The second block of cases below closes the paths the first browser pass
// never exercised — most importantly the Voice editor's index→field mapping,
// where an off-by-one silently overwrites the WRONG greeting.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreatorBuildPanel } from "./creator-build-panel";

const apiSend = vi.fn();
const replace = vi.fn();
let responses: Record<string, { data?: unknown; error?: Error }> = {};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: (url: string) => replace(url) }),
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

const REF = "chr-maren";
const LINEAGE = "lin-1";
const BUILD_KEY = `/api/creator/builds/${REF}`;
const IDEA_KEY = "/api/creator/ideas/idea-1";
const IMAGES_KEY = `/api/images?characterLineageId=${LINEAGE}`;
const BATCH_MICRO = 20_000;

type SectionState = "pending" | "running" | "done" | "failed";
const sec = (state: SectionState) => ({ state, at: 1 });
const allDone = () => ({
  identity: sec("done"),
  description: sec("done"),
  personality: sec("done"),
  story: sec("done"),
  lore: sec("done"),
  voice: sec("done"),
  portrait: sec("done"),
});

function detailWire(overrides: Record<string, unknown> = {}) {
  return {
    characterRef: REF,
    lineageId: LINEAGE,
    cardId: "card-7",
    ideaRef: "idea-1",
    ideaText: "a melancholy lighthouse keeper",
    status: "ready",
    sections: allDone(),
    look: "windswept dark hair, oilskin coat",
    loreRestorable: false,
    charge: "settled",
    portraitBatch: null,
    character: {
      name: "Maren Voss",
      age: "34",
      pronouns: "she/her",
      hook: "she thinks you're the storm that finally answered back",
      tags: ["melancholy"],
      description: "Keeper of the decommissioned Vess Point light.",
      personality: "Quiet in the way of someone who has run out of people to talk to.",
      scenario: "The Vess Point light was decommissioned four years ago.",
      firstMessage: "The radio crackles.",
      alternateGreetings: ["You again?"],
      messageExample: "<START>",
      avatarUrl: "/img/hash-1",
      avatarHash: "hash-1",
    },
    cardInput: {
      name: "Maren Voss",
      description: "Keeper of the decommissioned Vess Point light.",
      personality: "Quiet in the way of someone who has run out of people to talk to.",
      scenario: "The Vess Point light was decommissioned four years ago.",
      firstMessage: "The radio crackles.",
      alternateGreetings: ["You again?"],
      messageExample: "<START>",
      creatorNotes: 'Built from the idea: "a melancholy lighthouse keeper"',
      tags: ["melancholy"],
      identity: { age: "34", pronouns: "she/her", hook: "she thinks you're the storm" },
    },
    lore: {
      bookId: "book-1",
      entries: [{ id: "e1", title: "Vess Point", keys: ["vess", "light"], content: "The light." }],
    },
    estimate: { portraitBatchMicro: BATCH_MICRO },
    ...overrides,
  };
}

function castMember(ref: string, name: string, status: "draft" | "ready", sections = allDone()) {
  return {
    characterRef: ref,
    name,
    avatarHash: null,
    status,
    sections,
    suggestionId: null,
    createdAt: ref.length, // stable, distinct
  };
}

function wire(detail: Record<string, unknown>, cast: ReturnType<typeof castMember>[] = []) {
  responses[BUILD_KEY] = { data: detail };
  responses[IDEA_KEY] = {
    data: {
      idea: {
        ref: "idea-1",
        text: "a melancholy lighthouse keeper",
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
  responses[IMAGES_KEY] = { data: { images: [] } };
  responses["/api/billing/balance"] = { data: { availableMicro: 5_000_000, availableUsd: 5 } };
}

function image(id: string, hash: string) {
  return {
    id,
    hash,
    url: `/img/${hash}`,
    modelId: "m",
    modelName: null,
    priceMicroPerImage: 10_000,
    prompt: "p",
    negative: null,
    explicit: false,
    characterLineageId: LINEAGE,
    characterLineageShortId: REF,
    personaId: null,
    createdAt: 1,
    published: null,
  };
}

beforeEach(() => {
  apiSend.mockReset();
  apiSend.mockResolvedValue({});
  replace.mockReset();
  responses = {};
});

describe("the tab rule", () => {
  it("shows no strip for a single build", () => {
    wire(detailWire(), [castMember(REF, "Maren Voss", "ready")]);
    render(<CreatorBuildPanel characterRef={REF} />);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  it("shows tabs at 2–4 with live chips, and switching replaces the URL", () => {
    wire(detailWire({ status: "draft", sections: { ...allDone(), story: sec("running") } }), [
      castMember(REF, "Maren Voss", "draft", { ...allDone(), story: sec("running") }),
      castMember("chr-ilya", "Ilya Petrov", "ready"),
    ]);
    render(<CreatorBuildPanel characterRef={REF} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    const active = tabs.find((t) => t.getAttribute("aria-selected") === "true");
    expect(active).toHaveTextContent("Maren Voss");
    expect(active).toHaveTextContent("⏳ story"); // the active chip reads the detail
    const sibling = tabs.find((t) => t.getAttribute("aria-selected") === "false");
    expect(sibling).toHaveTextContent("✓ ready");
    fireEvent.click(sibling as HTMLElement);
    expect(replace).toHaveBeenCalledWith("/characters/new?build=chr-ilya");
  });

  it("routes 5+ to the Cast link — never scrolling tabs", () => {
    wire(
      detailWire(),
      ["a", "b", "c", "d", "e"].map((s, i) => castMember(i === 0 ? REF : `chr-${s}`, s, "ready")),
    );
    render(<CreatorBuildPanel characterRef={REF} />);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /view all 5 in the cast/i })).toHaveAttribute(
      "href",
      "/characters/new?idea=idea-1&view=cast",
    );
  });
});

describe("Start chat gates on Voice, not the portrait", () => {
  it("is disabled while the build is a draft", () => {
    wire(detailWire({ status: "draft", sections: { ...allDone(), voice: sec("running") } }));
    render(<CreatorBuildPanel characterRef={REF} />);
    expect(screen.getByRole("button", { name: /start chat/i })).toBeDisabled();
  });

  it("enables on ready even while the portrait is still rendering", () => {
    wire(detailWire({ sections: { ...allDone(), portrait: sec("running") } }));
    render(<CreatorBuildPanel characterRef={REF} />);
    expect(screen.getByRole("button", { name: /start chat/i })).toBeEnabled();
  });
});

describe("✎ edit in place", () => {
  it("commits on blur with the FULL payload + baseCardId", async () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Description" }));
    const editor = screen.getByRole("textbox", { name: "Edit Description" });
    fireEvent.change(editor, { target: { value: "A sharper description." } });
    fireEvent.blur(editor);

    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    const [method, url, body] = apiSend.mock.calls[0] as [string, string, FormData];
    expect(method).toBe("PUT");
    expect(url).toBe(`/api/characters/${LINEAGE}`);
    expect(body.get("baseCardId")).toBe("card-7");
    const payload = JSON.parse(String(body.get("payload"))) as Record<string, unknown>;
    expect(payload.description).toBe("A sharper description.");
    // The rest of the card rides along — a one-field payload wipes the card.
    expect(payload.personality).toBe(
      "Quiet in the way of someone who has run out of people to talk to.",
    );
    expect(payload.creatorNotes).toContain("Built from the idea");
  });

  it("an unchanged draft commits nothing", async () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Personality" }));
    fireEvent.blur(screen.getByRole("textbox", { name: "Edit Personality" }));
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Edit Personality" })).not.toBeInTheDocument(),
    );
    expect(apiSend).not.toHaveBeenCalled();
  });
});

describe("↻ reroll — one section only, old version restorable", () => {
  it("busies just the rerolled section, then restores the stash through the PUT path", async () => {
    wire(detailWire());
    let resolveReroll: (v: unknown) => void = () => {};
    apiSend.mockImplementation((method: string) =>
      method === "POST"
        ? new Promise((res) => {
            resolveReroll = res;
          })
        : Promise.resolve({}),
    );
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Reroll Personality" }));

    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      `/api/characters/${REF}/sections/personality/reroll`,
      undefined,
      expect.anything(),
      expect.anything(),
    );
    // Busy on THAT section only — exactly one card carries the writing label.
    const writing = screen.getAllByText(/· writing…/);
    expect(writing).toHaveLength(1);
    expect(writing[0]?.closest("[data-build-section]")).toHaveAttribute(
      "data-build-section",
      "personality",
    );
    resolveReroll({ ok: true, detail: detailWire() });
    await waitFor(() =>
      expect(screen.queryByText(/· writing…/)).not.toBeInTheDocument(),
    );

    // The pre-reroll version sits under the section's ⋯.
    fireEvent.click(screen.getByRole("button", { name: "More for Personality" }));
    fireEvent.click(screen.getByRole("button", { name: /restore previous/i }));
    await waitFor(() => {
      const put = (apiSend.mock.calls as [string, string, FormData?][]).find(([m]) => m === "PUT");
      expect(put).toBeTruthy();
      const payload = JSON.parse(String(put?.[2]?.get("payload"))) as Record<string, unknown>;
      expect(payload.personality).toBe(
        "Quiet in the way of someone who has run out of people to talk to.",
      );
    });
  });
});

describe("a failed section retries free, inline", () => {
  it("shows the inline failure and posts the free retry", async () => {
    wire(detailWire({ status: "draft", sections: { ...allDone(), story: sec("failed") } }));
    render(<CreatorBuildPanel characterRef={REF} />);
    const alert = screen.getByText(/couldn.t write this/i).closest("p") as HTMLElement;
    fireEvent.click(within(alert).getByRole("button", { name: /retry/i }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        `/api/characters/${REF}/sections/story/retry`,
        undefined,
        undefined,
        expect.anything(),
      ),
    );
  });
});

describe("the portrait rail", () => {
  it("arms the priced tap from the server estimate", () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} />);
    const button = screen.getByRole("button", { name: /2 more/i });
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent("$0.02"); // BATCH_MICRO, never a hardcoded figure
  });

  it("reads as state, not a dead control, while a batch renders", () => {
    wire(detailWire({ portraitBatch: { status: "queued", requested: 2, delivered: 0 } }));
    render(<CreatorBuildPanel characterRef={REF} />);
    const button = screen.getByRole("button", { name: /rendering 2/i });
    expect(button).toBeDisabled();
  });

  it("stays disarmed until the included portrait lands", () => {
    wire(detailWire({ status: "draft", sections: { ...allDone(), portrait: sec("running") } }));
    render(<CreatorBuildPanel characterRef={REF} />);
    expect(screen.getByRole("button", { name: /2 more/i })).toBeDisabled();
    expect(screen.getByText(/rendering — included/i)).toBeInTheDocument();
  });

  it("marks the chosen candidate and posts the avatar switch on tap", async () => {
    wire(detailWire());
    responses[IMAGES_KEY] = { data: { images: [image("img-1", "hash-1"), image("img-2", "hash-2")] } };
    render(<CreatorBuildPanel characterRef={REF} />);
    expect(screen.getByRole("button", { name: "Current avatar" })).toHaveTextContent("✓ avatar");
    fireEvent.click(screen.getAllByRole("button", { name: "Make this the avatar" })[0] as HTMLElement);
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        "/api/images/img-2/avatar",
        { characterLineageId: LINEAGE },
        undefined,
        expect.anything(),
      ),
    );
  });
});

describe("the refunded build says so", () => {
  it("shows the not-charged line only when the charge was released", () => {
    wire(detailWire({ status: "draft", charge: "refunded", sections: { ...allDone(), story: sec("failed") } }));
    render(<CreatorBuildPanel characterRef={REF} />);
    expect(screen.getByText(/you were not charged/i)).toBeInTheDocument();
  });
});

// ── the paths the first browser pass left unexercised ────────────────────────

/** The full card payload of the Nth PUT (the ✎ commit path). */
function putPayload(nth = 0): Record<string, unknown> {
  const puts = (apiSend.mock.calls as [string, string, FormData?][]).filter(([m]) => m === "PUT");
  const fd = puts[nth]?.[2];
  return JSON.parse(String(fd?.get("payload"))) as Record<string, unknown>;
}

describe("Voice ✎ writes the greeting you are LOOKING at", () => {
  it("index 0 edits the first message and leaves the alternates alone", async () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: /^Edit Voice/ }));
    const editor = screen.getByRole("textbox", { name: "Edit first message" });
    fireEvent.change(editor, { target: { value: "A NEW OPENER." } });
    fireEvent.focusOut(editor);

    await waitFor(() => expect(putPayload().firstMessage).toBe("A NEW OPENER."));
    expect(putPayload().alternateGreetings).toEqual(["You again?"]);
  });

  it("index 1 edits alternateGreetings[0] and leaves the first message alone", async () => {
    // Two alternates, so a mapping that is off by one lands on the wrong row
    // instead of harmlessly out of range.
    wire(
      detailWire({
        character: { ...detailWire().character, alternateGreetings: ["ALT ONE", "ALT TWO"] },
        cardInput: { ...detailWire().cardInput, alternateGreetings: ["ALT ONE", "ALT TWO"] },
      }),
    );
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Next greeting" }));
    fireEvent.click(screen.getByRole("button", { name: /^Edit Voice/ }));
    const editor = screen.getByRole("textbox", { name: "Edit greeting 2" });
    expect(editor).toHaveValue("ALT ONE"); // the one on screen, not the first message
    fireEvent.change(editor, { target: { value: "ALT ONE, EDITED" } });
    fireEvent.focusOut(editor);

    await waitFor(() =>
      expect(putPayload().alternateGreetings).toEqual(["ALT ONE, EDITED", "ALT TWO"]),
    );
    expect(putPayload().firstMessage).toBe("The radio crackles.");
  });

  it("clamps the pager when a reroll shrinks the greeting list", () => {
    wire(
      detailWire({
        character: { ...detailWire().character, alternateGreetings: ["a", "b", "c"] },
      }),
    );
    const { rerender } = render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Next greeting" }));
    fireEvent.click(screen.getByRole("button", { name: "Next greeting" }));
    fireEvent.click(screen.getByRole("button", { name: "Next greeting" }));
    expect(screen.getByTestId("swipe-counter")).toHaveTextContent("4 / 4");

    wire(detailWire({ character: { ...detailWire().character, alternateGreetings: ["a"] } }));
    rerender(<CreatorBuildPanel characterRef={REF} />);
    expect(screen.getByTestId("swipe-counter")).toHaveTextContent("2 / 2");
  });
});

describe("Identity ✎ commits once, for the whole block", () => {
  it("sends name, tags and the identity trio together", async () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Identity" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Maren Vossen" },
    });
    fireEvent.focusOut(screen.getByRole("textbox", { name: "Name" }));

    await waitFor(() => expect(putPayload().name).toBe("Maren Vossen"));
    expect(putPayload().identity).toMatchObject({ age: "34", pronouns: "she/her" });
    expect(putPayload().tags).toEqual(["melancholy"]);
  });

  it("does NOT commit while focus moves between fields inside the block", () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Identity" }));
    const name = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Maren Vossen" } });
    // Tab from Name to Age: relatedTarget is still inside the block.
    fireEvent.focusOut(name, { relatedTarget: screen.getByRole("textbox", { name: "Age" }) });
    expect(apiSend).not.toHaveBeenCalled();
  });
});

describe("Lore rows are removable and editable in place", () => {
  it("✕ deletes the real lorebook entry", async () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove lore entry Vess Point" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "DELETE",
        "/api/lorebooks/book-1/entries/e1",
        undefined,
        undefined,
        expect.anything(),
      ),
    );
  });

  it("✎ commits the row with its trigger keys split on commas", async () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit lore entry Vess Point" }));
    const keys = screen.getByRole("textbox", { name: /Trigger keys/ });
    expect(keys).toHaveValue("vess, light"); // joined for display
    fireEvent.change(keys, { target: { value: "vess,  light , lamp" } });
    fireEvent.focusOut(keys);

    await waitFor(() => {
      const put = (apiSend.mock.calls as [string, string, unknown][]).find(
        ([m, url]) => m === "PUT" && url.includes("/entries/"),
      );
      expect(put?.[2]).toEqual({
        title: "Vess Point",
        keys: ["vess", "light", "lamp"],
        content: "The light.",
      });
    });
  });
});

describe("a refused tap always says something", () => {
  it("surfaces the server's reason when a reroll is refused mid-build", async () => {
    const { ApiError } = await import("@/lib/api-client");
    wire(detailWire());
    apiSend.mockRejectedValue(
      new ApiError(409, "The build is still writing — reroll after it lands.", "build_busy"),
    );
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Reroll Personality" }));
    // Swallowing this 409 is what made the button look dead in the browser.
    expect(await screen.findByText(/still writing/i)).toBeInTheDocument();
  });
});

describe("an edit conflict never loses what you typed", () => {
  it("rebases onto the fresh card and retries once, silently", async () => {
    const { ApiError } = await import("@/lib/api-client");
    wire(detailWire());
    apiSend
      .mockRejectedValueOnce(new ApiError(409, "Changed elsewhere.", "edit_conflict"))
      .mockResolvedValueOnce({});
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Description" }));
    const editor = screen.getByRole("textbox", { name: "Edit Description" });
    fireEvent.change(editor, { target: { value: "Second try wins." } });
    fireEvent.blur(editor);

    await waitFor(() =>
      expect((apiSend.mock.calls as unknown[][]).filter((c) => c[0] === "PUT")).toHaveLength(2),
    );
    // Editor closed = the retry landed; nothing was lost and nothing was asked.
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Edit Description" })).not.toBeInTheDocument(),
    );
  });

  it("keeps the draft and offers an explicit save when the retry also conflicts", async () => {
    const { ApiError } = await import("@/lib/api-client");
    wire(detailWire());
    apiSend.mockRejectedValue(new ApiError(409, "Changed elsewhere.", "edit_conflict"));
    render(<CreatorBuildPanel characterRef={REF} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Description" }));
    const editor = screen.getByRole("textbox", { name: "Edit Description" });
    fireEvent.change(editor, { target: { value: "Please do not lose me." } });
    fireEvent.blur(editor);

    expect(await screen.findByText(/changed elsewhere/i)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Edit Description" })).toHaveValue(
      "Please do not lose me.",
    );
    expect(screen.getByRole("button", { name: "save" })).toBeInTheDocument();
  });
});

describe("the pipeline owns the card while it writes", () => {
  it("offers no ✎ or ↻ on a landed section while another is still writing", () => {
    wire(detailWire({ status: "draft", sections: { ...allDone(), voice: sec("running") } }));
    render(<CreatorBuildPanel characterRef={REF} />);
    expect(screen.queryByRole("button", { name: "Edit Description" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reroll Description" })).not.toBeInTheDocument();
  });
});

describe("long prose clamps behind an expander", () => {
  it("counts the characters and toggles", () => {
    const long = "x".repeat(1_900);
    wire(detailWire({ character: { ...detailWire().character, description: long } }));
    render(<CreatorBuildPanel characterRef={REF} />);
    const expander = screen.getByRole("button", { name: "read all · 1,900 chars" });
    fireEvent.click(expander);
    expect(screen.getByRole("button", { name: "collapse" })).toBeInTheDocument();
  });
});
