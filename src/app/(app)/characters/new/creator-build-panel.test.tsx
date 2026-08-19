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

let searchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: (url: string) => replace(url) }),
  useSearchParams: () => searchParams,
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
/** Resolved on the server page in the real app; the panel only forwards it to
 *  §05's Ready card (publish attribution + the {{user}} substitution). */
const VIEWER = { name: "You", handle: null, personaName: "Nav" };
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
      bookRef: "lb-short-1",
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
    hook: `${name} owes the storms a debt`,
    avatarHash: null,
    avatarPath: null,
    status,
    sections,
    charge: "settled" as const,
    suggestionId: null,
    createdAt: ref.length, // stable, distinct
  };
}

/**
 * Slice 6: a LANDED build rests on §05's Ready card; the Ready card carries no
 * workbench door anymore (post-build it only duplicated the editor), so these
 * workbench suites open the sheet the way a handover URL does: `?sheet=1`.
 */
function renderSheet() {
  searchParams = new URLSearchParams("sheet=1");
  const out = render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
  return {
    ...out,
    // A rerender keeps the component instance (and therefore the already-open
    // workbench), so this is the same call with the same guard.
    rerenderSheet: () => {
      out.rerender(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    },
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
  searchParams = new URLSearchParams();
});

describe("the tab rule", () => {
  it("shows no strip for a single build", () => {
    wire(detailWire(), [castMember(REF, "Maren Voss", "ready")]);
    renderSheet();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  it("shows tabs at 2–4 with live chips, and switching replaces the URL", () => {
    wire(detailWire({ status: "draft", sections: { ...allDone(), story: sec("running") } }), [
      castMember(REF, "Maren Voss", "draft", { ...allDone(), story: sec("running") }),
      castMember("chr-ilya", "Ilya Petrov", "ready"),
    ]);
    renderSheet();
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

  // The handover from tabs to §05b's cast strip is deliberate — one sibling,
  // one name, one screen. What made it read as "my other character disappeared"
  // is answered on the strip itself (see "the handover says what is still
  // coming" below), never by a second copy of the names up here.
  it("hands a mid-batch Ready over to the cast strip WITHOUT double-naming siblings", () => {
    wire(detailWire(), [
      castMember(REF, "Maren Voss", "ready"),
      castMember("chr-ilya", "Ilya Petrov", "draft", { ...allDone(), voice: sec("running") }),
    ]);
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />); // Ready, not the workbench
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getAllByText("Ilya Petrov")).toHaveLength(1);
  });

  it("routes 5+ to the Cast link — never scrolling tabs", () => {
    wire(
      detailWire(),
      ["a", "b", "c", "d", "e"].map((s, i) => castMember(i === 0 ? REF : `chr-${s}`, s, "ready")),
    );
    renderSheet();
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
    renderSheet();
    expect(screen.getByRole("button", { name: /start chat/i })).toBeDisabled();
  });

  it("enables on ready even while the portrait is still rendering", () => {
    wire(detailWire({ sections: { ...allDone(), portrait: sec("running") } }));
    renderSheet();
    expect(screen.getByRole("button", { name: /start chat/i })).toBeEnabled();
  });
});

describe("✎ edit in place", () => {
  it("commits on blur with the FULL payload + baseCardId", async () => {
    wire(detailWire());
    renderSheet();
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
    renderSheet();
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
    renderSheet();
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
    renderSheet();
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
    renderSheet();
    const button = screen.getByRole("button", { name: /2 more/i });
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent("$0.02"); // BATCH_MICRO, never a hardcoded figure
  });

  it("reads as state, not a dead control, while a batch renders", () => {
    wire(detailWire({ portraitBatch: { status: "queued", requested: 2, delivered: 0 } }));
    renderSheet();
    const button = screen.getByRole("button", { name: /rendering 2/i });
    expect(button).toBeDisabled();
  });

  // While the first portrait renders there IS no batch button (or studio
  // link) — a control that unlocks the instant the screen flips to Ready is
  // one the user never gets to click, so it doesn't exist until it's live.
  it("hides the batch controls until the included portrait lands", () => {
    wire(detailWire({ status: "draft", sections: { ...allDone(), portrait: sec("running") } }));
    renderSheet();
    expect(screen.queryByRole("button", { name: /2 more/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /tweak the look →/i })).not.toBeInTheDocument();
    expect(screen.getByText(/rendering — included/i)).toBeInTheDocument();
  });

  it("marks the chosen candidate and posts the avatar switch on tap", async () => {
    wire(detailWire());
    responses[IMAGES_KEY] = { data: { images: [image("img-1", "hash-1"), image("img-2", "hash-2")] } };
    renderSheet();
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
    renderSheet();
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
    renderSheet();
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
    renderSheet();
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
    const { rerenderSheet } = renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "Next greeting" }));
    fireEvent.click(screen.getByRole("button", { name: "Next greeting" }));
    fireEvent.click(screen.getByRole("button", { name: "Next greeting" }));
    expect(screen.getByTestId("swipe-counter")).toHaveTextContent("4 / 4");

    wire(detailWire({ character: { ...detailWire().character, alternateGreetings: ["a"] } }));
    rerenderSheet();
    expect(screen.getByTestId("swipe-counter")).toHaveTextContent("2 / 2");
  });
});

describe("Identity ✎ commits once, for the whole block", () => {
  it("sends name, tags and the identity trio together", async () => {
    wire(detailWire());
    renderSheet();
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
    renderSheet();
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
    renderSheet();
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
    renderSheet();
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
    renderSheet();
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
    renderSheet();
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
    renderSheet();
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
    renderSheet();
    expect(screen.queryByRole("button", { name: "Edit Description" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reroll Description" })).not.toBeInTheDocument();
  });
});

describe("long prose clamps behind an expander", () => {
  it("counts the characters and toggles", () => {
    const long = "x".repeat(1_900);
    wire(detailWire({ character: { ...detailWire().character, description: long } }));
    renderSheet();
    const expander = screen.getByRole("button", { name: "read all · 1,900 chars" });
    fireEvent.click(expander);
    expect(screen.getByRole("button", { name: "collapse" })).toBeInTheDocument();
  });
});

// ── Slice 6: READY (§05) — Build's end state on the same screen ──────────────

describe("Ready — chat is the finish line", () => {
  it("rests on the Ready card once the build lands, with NO Create button", () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    // The priced batch tap lives ON the card — generating more portraits must
    // never require finding the workbench first.
    expect(screen.getByRole("button", { name: /2 more/i })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Maren Voss" })).toBeInTheDocument();
    expect(
      screen.getByText("she thinks you're the storm that finally answered back"),
    ).toBeInTheDocument();
    // The first message, in the chat room's own treatment.
    expect(screen.getByText("The radio crackles.")).toBeInTheDocument();
    // The character has existed since Build start — nothing is ever submitted.
    expect(screen.queryByRole("button", { name: /^create/i })).not.toBeInTheDocument();
    // The workbench is gone until asked for.
    expect(screen.queryByRole("button", { name: "Edit Description" })).not.toBeInTheDocument();
  });

  it("carries exactly one strong action, into a fresh chat", () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    const chat = screen.getAllByRole("link", { name: /start chat/i });
    expect(chat).toHaveLength(1);
    expect(chat[0]).toHaveAttribute("href", `/chat/${REF}`);
  });

  it("opens its side doors on the surfaces that already exist", () => {
    wire(detailWire());
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByRole("link", { name: "Edit character" })).toHaveAttribute(
      "href",
      `/characters/${REF}/edit`,
    );
    // One lore entry in the fixture — the count is the door's own label.
    expect(screen.getByRole("link", { name: "Lore · 1" })).toHaveAttribute(
      "href",
      `/characters/${REF}/lore`,
    );
  });

  it("never offers a FIRST publish on a character that is already live", () => {
    wire(detailWire());
    const { unmount } = render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByRole("button", { name: "Publish…" })).toBeInTheDocument();
    unmount();

    wire(
      detailWire({
        published: { url: "/c/abc", nextSeq: 3, allowImageGeneration: true },
      }),
    );
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByRole("button", { name: "Publish update…" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /view public page/i })).toHaveAttribute(
      "href",
      "/c/abc",
    );
  });

  // The Ready card carries no workbench door (one edit door: the editor, whose
  // fields have their own ✦ wands) — but a `?sheet=1` handover URL still opens
  // the workbench on a landed build, and it closes back to the card.
  it("opens the workbench from a ?sheet=1 handover URL, and lets it close again", () => {
    wire(detailWire());
    searchParams = new URLSearchParams("sheet=1");
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByRole("button", { name: "Edit Description" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /back to Maren Voss/i }));
    expect(screen.queryByRole("button", { name: "Edit Description" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Edit character" })).toBeInTheDocument();
  });

  // The owner's ruling on the stack: every landed cast member gets the SAME
  // full card as the first — no hero/thumbnail split.
  it("gives every landed sibling the same full card, stacked", () => {
    wire(detailWire(), [
      castMember(REF, "Maren Voss", "ready"),
      castMember("chr-ilya", "Ilya Petrov", "ready"),
    ]);
    responses["/api/creator/builds/chr-ilya"] = {
      data: detailWire({
        characterRef: "chr-ilya",
        character: { ...detailWire().character, name: "Ilya Petrov" },
      }),
    };
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByRole("heading", { name: "Maren Voss" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Ilya Petrov" })).toBeInTheDocument();
    // Two full cards ⇒ two strong actions, each into its own chat.
    const chats = screen.getAllByRole("link", { name: /start chat/i });
    expect(chats).toHaveLength(2);
    expect(chats[1]).toHaveAttribute("href", "/chat/chr-ilya");
    expect(screen.queryByText(/still building/i)).not.toBeInTheDocument();
  });

  // The workbench door is gone from the card, but a FAILED portrait's retry is
  // still the way forward — and on a sibling it must hand over to THAT build's
  // workbench, not the active one's.
  it("a sibling's portrait retry navigates to ITS workbench (the ?sheet=1 handover)", () => {
    wire(detailWire(), [
      castMember(REF, "Maren Voss", "ready"),
      castMember("chr-ilya", "Ilya Petrov", "ready"),
    ]);
    responses["/api/creator/builds/chr-ilya"] = {
      data: detailWire({
        characterRef: "chr-ilya",
        sections: { ...allDone(), portrait: sec("failed") },
        character: { ...detailWire().character, name: "Ilya Petrov", avatarUrl: null },
      }),
    };
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    fireEvent.click(screen.getByRole("button", { name: /try the portrait again/i }));
    expect(replace).toHaveBeenCalledWith("/characters/new?build=chr-ilya&sheet=1");
  });

  it("keeps a still-building sibling visible, promising its card", () => {
    wire(detailWire(), [
      castMember(REF, "Maren Voss", "ready"),
      castMember("chr-ilya", "Ilya Petrov", "draft", { ...allDone(), story: sec("running") }),
    ]);
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByText(/still building · 1/i)).toBeInTheDocument();
    // The sibling is present as its own cell — chatting with one character
    // never hides the rest.
    expect(screen.getByText("Ilya Petrov")).toBeInTheDocument();
    expect(screen.getByText("still building…")).toBeInTheDocument();
  });

  it("says the portrait is still coming rather than showing a broken frame", () => {
    wire(
      detailWire({
        sections: { ...allDone(), portrait: sec("running") },
        character: { ...detailWire().character, avatarUrl: null, avatarHash: null },
      }),
    );
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByText(/rendering — included/i)).toBeInTheDocument();
    // …and it still does not block chat.
    expect(screen.getByRole("link", { name: /start chat/i })).toHaveAttribute(
      "href",
      `/chat/${REF}`,
    );
  });

  // Fragility 7/13: a FAILED render used to fall through to "no portrait yet" —
  // the empty state — so a screen refusal read as "still coming" and the user
  // waited for an image that was never going to arrive.
  it("says a REFUSED render failed, and makes the way forward the loud control", () => {
    wire(
      detailWire({
        sections: { ...allDone(), portrait: { state: "failed", error: "screen_refused", at: 1 } },
        character: { ...detailWire().character, avatarUrl: null, avatarHash: null },
      }),
    );
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByRole("status")).toHaveTextContent(/didn.t come out usable/i);
    // Platform-failure framing, never a violation, and never a second charge.
    expect(screen.getByRole("status")).toHaveTextContent(/nothing extra was charged/i);
    expect(screen.queryByText(/no portrait yet/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/rendering — included/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /try the portrait again/i })).toBeInTheDocument();
  });

  it("still names a non-screen render failure as a failure", () => {
    wire(
      detailWire({
        sections: { ...allDone(), portrait: { state: "failed", error: "model_unavailable", at: 1 } },
        character: { ...detailWire().character, avatarUrl: null, avatarHash: null },
      }),
    );
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByRole("status")).toHaveTextContent(/portrait didn.t render/i);
    expect(screen.queryByText(/no portrait yet/i)).not.toBeInTheDocument();
  });
});

describe("the first message is shown the way chat shows it", () => {
  it("substitutes {{user}} with the active persona, like the chat room", () => {
    wire(
      detailWire({
        character: {
          ...detailWire().character,
          firstMessage: 'The lamp room smells of salt. "Third visit this week, {{user}}."',
        },
      }),
    );
    render(<CreatorBuildPanel characterRef={REF} viewer={VIEWER} />);
    expect(screen.getByText(/Third visit this week, Nav\./)).toBeInTheDocument();
    expect(screen.queryByText(/\{\{user\}\}/)).not.toBeInTheDocument();
  });
});
