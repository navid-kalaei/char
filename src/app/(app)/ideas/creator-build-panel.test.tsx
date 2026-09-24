// The Build sheet's load-bearing behaviours (creator rework: page = f(URL)):
//
//   • The sheet is ALWAYS the workbench — no tabs, no Ready-card swap, no
//     ?sheet= handling. When the build lands the progress line flips to ✓s,
//     the sticky bar's Start chat enables, and "✓ view the finished cast" is
//     the way out (a CLICK, never a poll side-effect).
//   • Start chat gates on the build's status (ready = the whole card, portrait
//     included); while draft it is disabled and the editor link doesn't exist
//     (the character isn't born yet).
//   • ✎ commits on blur through the member's card PUT, carrying the FULL
//     cardInput plus baseCardId — a one-field payload would wipe unseen fields.
//   • ↻ rerolls ONE section (busy on it alone), swaps in the RETURNED detail,
//     and "restore previous" PUTs the stashed pre-reroll text back.
//   • A failed section retries through the FREE retry endpoint.
//   • The portrait button prices the tap from the server estimate, disables
//     while a batch is in flight, and tapping a candidate posts the avatar
//     switch — all member-scoped endpoints.
//
// The Voice/Identity/Lore blocks close the paths the first browser pass never
// exercised — most importantly the Voice editor's index→field mapping, where
// an off-by-one silently overwrites the WRONG greeting.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreatorBuildPanel } from "./creator-build-panel";
import { BILLING_BALANCE_API } from "@/lib/api-urls";
import { CREATOR_BUILD_HOLD_MICRO } from "@/lib/characters/creator-schema";
import { usdFromMicro } from "@/components/images/price";

const apiSend = vi.fn();
let responses: Record<string, { data?: unknown; error?: Error }> = {};
/** Per-key stable mutate spies, so a test can assert the populate-don't-refetch
 *  cache write (`mutate(detail, { revalidate: false })`) actually happened. */
const mutateSpies = new Map<string, ReturnType<typeof vi.fn>>();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

/** What the NEXT bare `mutate()` (a refetch) of a key returns — the server
 *  having moved on. Without this the cache never changes under the hook, and a
 *  test of "rebase onto the fresh card" / "restore the OLD text" passes on a
 *  hook that ignores both. */
let refetched: Record<string, unknown[]> = {};

vi.mock("@/lib/hooks/use-api-query", async () => {
  const { useReducer } = await import("react");
  return {
    useApiQuery: (key: string | null) => {
      const [, rerender] = useReducer((n: number) => n + 1, 0);
      const r = key ? responses[key] : undefined;
      let mutate = key ? mutateSpies.get(key) : undefined;
      if (!mutate) {
        mutate = vi.fn();
        if (key) mutateSpies.set(key, mutate);
      }
      // SWR's two shapes: mutate(data) populates; mutate() refetches.
      mutate.mockImplementation((data?: unknown) => {
        if (!key) return undefined;
        const next = data ?? refetched[key]?.shift();
        if (next === undefined) return undefined;
        responses[key] = { data: next };
        rerender();
        return next;
      });
      return { data: r?.data, error: r?.error, isLoading: false, mutate };
    },
  };
});

const IDEA = "idea-1";
const MEMBER = "mbr-maren";
/** The BORN character's ref — only present once the member is ready. */
const CHAR_REF = "chr-maren";
const LINEAGE = "lin-1";
const MEMBER_KEY = `/api/ideas/${IDEA}/cast/${MEMBER}`;
const IMAGES_KEY = `${MEMBER_KEY}/portraits`;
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
    memberRef: MEMBER,
    characterRef: CHAR_REF,
    lineageId: LINEAGE,
    cardId: "card-7",
    ideaRef: IDEA,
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
      bookRef: "lb-short-1",
      entries: [{ id: "e1", title: "Vess Point", keys: ["vess", "light"], content: "The light." }],
    },
    published: null,
    estimate: { portraitBatchMicro: BATCH_MICRO },
    ...overrides,
  };
}

/** A build still writing: pre-birth, so NO character refs cross the wire. */
function draftWire(overrides: Record<string, unknown> = {}) {
  return detailWire({ status: "draft", characterRef: null, lineageId: null, ...overrides });
}

function renderSheet() {
  const out = render(<CreatorBuildPanel ideaRef={IDEA} memberRef={MEMBER} userName="Nav" />);
  return {
    ...out,
    rerenderSheet: () => {
      out.rerender(<CreatorBuildPanel ideaRef={IDEA} memberRef={MEMBER} userName="Nav" />);
    },
  };
}

function wire(detail: Record<string, unknown>) {
  responses[MEMBER_KEY] = { data: detail };
  responses[IMAGES_KEY] = { data: { images: [] } };
  responses[BILLING_BALANCE_API] = { data: { availableMicro: 5_000_000, availableUsd: 5 } };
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
    characterRef: CHAR_REF,
      createdAt: 1,
    published: null,
  };
}

beforeEach(() => {
  apiSend.mockReset();
  apiSend.mockResolvedValue({});
  responses = {};
  refetched = {};
  mutateSpies.clear();
});

describe("the sheet is ALWAYS the workbench — page = f(URL), never f(status)", () => {
  it("keeps the workbench on a READY build: stage chips + section cards, no Ready-card swap", () => {
    wire(detailWire());
    renderSheet();
    // The progress line is status chips, not tabs.
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByText("✓ written")).toBeInTheDocument();
    expect(screen.getByText("✓ Identity")).toBeInTheDocument();
    // The section cards are still here, editable — no finished-card layout.
    expect(screen.getByRole("button", { name: "Edit Description" })).toBeInTheDocument();
    // The Ready card (with its Publish corner) belongs to the CAST page.
    expect(screen.queryByRole("button", { name: /publish/i })).not.toBeInTheDocument();
  });

  it("enables Start chat on ready, with the cast link as the way out and the editor door open", () => {
    wire(detailWire());
    renderSheet();
    // A link wearing the button — no Link>Button nesting (audit §4).
    expect(screen.queryByRole("button", { name: /start chat/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /start chat/i })).toHaveAttribute(
      "href",
      `/chats/${CHAR_REF}`,
    );
    expect(screen.getByRole("link", { name: /see the cast/i })).toHaveAttribute(
      "href",
      `/ideas/${IDEA}/cast`,
    );
    // The full editor is a CHARACTER page — it exists once the character does.
    expect(screen.getByRole("link", { name: "open full editor" })).toHaveAttribute(
      "href",
      `/characters/${CHAR_REF}`,
    );
  });

  it("disables Start chat while draft, and offers no editor link on an unborn character", () => {
    wire(draftWire({ sections: { ...allDone(), voice: sec("running") } }));
    renderSheet();
    expect(screen.getByRole("button", { name: /start chat/i })).toBeDisabled();
    expect(screen.getByText(/enables when the whole card/i)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "open full editor" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /see the cast/i })).not.toBeInTheDocument();
  });

  it("ready means READY — a running portrait keeps the sheet draft-gated upstream, but a ready wire enables chat", () => {
    // `ready` flips when every text section is done and the portrait has
    // settled (done or failed). The sheet renders the WIRE's status, so a ready
    // detail with a late-running portrait section still enables the button.
    wire(detailWire({ sections: { ...allDone(), portrait: sec("running") } }));
    renderSheet();
    expect(screen.getByRole("link", { name: /start chat/i })).toHaveAttribute("href");
  });
});

describe("✎ edit in place", () => {
  it("commits on blur with the FULL payload + baseCardId to the member's card PUT", async () => {
    wire(detailWire());
    renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "Edit Description" }));
    const editor = screen.getByRole("textbox", { name: "Edit Description" });
    fireEvent.change(editor, { target: { value: "A sharper description." } });
    fireEvent.blur(editor);

    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    const [method, url, body] = apiSend.mock.calls[0] as [string, string, FormData];
    expect(method).toBe("PUT");
    expect(url).toBe(`${MEMBER_KEY}/card`);
    expect(body.get("baseCardId")).toBe("card-7");
    const payload = JSON.parse(String(body.get("payload"))) as Record<string, unknown>;
    expect(payload.description).toBe("A sharper description.");
    // The rest of the card rides along — a one-field payload wipes the card.
    expect(payload.personality).toBe(
      "Quiet in the way of someone who has run out of people to talk to.",
    );
    expect(payload.creatorNotes).toContain("Built from the idea");
  });

  it("DISPLAYS prose templated, but edits the stored text — {{user}} is never rewritten (audit B8)", async () => {
    const base = detailWire();
    wire(
      detailWire({
        character: { ...base.character, personality: "He warms slowly toward {{user}}." },
      }),
    );
    renderSheet();
    expect(screen.getByText("He warms slowly toward Nav.")).toBeInTheDocument();
    expect(screen.queryByText(/\{\{user\}\}/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit Personality" }));
    const editor = screen.getByRole("textbox", { name: "Edit Personality" });
    expect(editor).toHaveValue("He warms slowly toward {{user}}.");
    // …and what is SAVED is the raw text: display templating never leaks into
    // the card (that would burn one player's name into the character).
    fireEvent.change(editor, { target: { value: "He warms quickly toward {{user}}." } });
    fireEvent.blur(editor);
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    const body = (apiSend.mock.calls[0] as [string, string, FormData])[2];
    expect(JSON.parse(String(body.get("payload")))).toMatchObject({
      personality: "He warms quickly toward {{user}}.",
    });
  });

  it("the Voice card too: templated on display, raw in the editor and in the save", async () => {
    const base = detailWire();
    wire(
      detailWire({
        character: { ...base.character, firstMessage: "Oh — {{user}}. You came back.", messageExample: "<START>\n{{user}}: hi" },
        cardInput: { ...base.cardInput, firstMessage: "Oh — {{user}}. You came back.", messageExample: "<START>\n{{user}}: hi" },
      }),
    );
    renderSheet();
    expect(screen.getByText("Oh — Nav. You came back.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Edit Voice/ }));
    const editor = screen.getByRole("textbox", { name: "Edit first message" });
    expect(editor).toHaveValue("Oh — {{user}}. You came back.");
    fireEvent.change(editor, { target: { value: "Ah, {{user}}." } });
    fireEvent.blur(editor);
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    const body = (apiSend.mock.calls[0] as [string, string, FormData])[2];
    expect(JSON.parse(String(body.get("payload")))).toMatchObject({
      firstMessage: "Ah, {{user}}.",
      messageExample: "<START>\n{{user}}: hi",
    });
  });

  it("Esc cancels and hands focus back to ✎ — never to <body>", async () => {
    wire(detailWire());
    renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "Edit Personality" }));
    const editor = screen.getByRole("textbox", { name: "Edit Personality" });
    editor.focus();
    fireEvent.keyDown(editor, { key: "Escape" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit Personality" })).toHaveFocus());
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("says an unreadable build is unreadable — not 'writing', not 'draft'", () => {
    wire(draftWire({ sections: { ...allDone(), story: { state: "pending" }, unreadable: true } }));
    renderSheet();
    expect(screen.getByText(/couldn’t read this build/i)).toBeInTheDocument();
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
  it("busies just the rerolled section, swaps in the returned detail, then restores the stash through the PUT path", async () => {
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
      `${MEMBER_KEY}/sections/personality/reroll`,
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
    const base = detailWire();
    const swapped = detailWire({
      cardId: "card-8",
      character: { ...base.character, personality: "Loud now." },
      cardInput: { ...base.cardInput, personality: "Loud now." },
    });
    resolveReroll({ ok: true, detail: swapped });
    await waitFor(() =>
      expect(screen.queryByText(/· writing…/)).not.toBeInTheDocument(),
    );
    // Populate, don't refetch: the fresh detail is written INTO the cache, so
    // a poll dispatched before the reroll can't repaint the old section.
    expect(mutateSpies.get(MEMBER_KEY)).toHaveBeenCalledWith(swapped, { revalidate: false });

    // The pre-reroll version sits under the section's ⋯.
    // Radix menu: opens on keyDown in jsdom, items are menuitems.
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Personality" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /restore previous/i }));
    await waitFor(() => {
      const put = (apiSend.mock.calls as [string, string, FormData?][]).find(([m]) => m === "PUT");
      expect(put).toBeTruthy();
      expect(put?.[1]).toBe(`${MEMBER_KEY}/card`);
      const payload = JSON.parse(String(put?.[2]?.get("payload"))) as Record<string, unknown>;
      // The OLD text, PUT over the card that now says "Loud now." — on the
      // fresh base. A hook that ignored the stash would send "Loud now.".
      expect(payload.personality).toBe(
        "Quiet in the way of someone who has run out of people to talk to.",
      );
      expect(put?.[2]?.get("baseCardId")).toBe("card-8");
    });
  });

  it("a REFUSED reroll leaves the stash alone — restore still brings back the version before the last GOOD reroll", async () => {
    const { ApiError } = await import("@/lib/api-client");
    const base = detailWire();
    wire(base);
    const rerolled = detailWire({
      character: { ...base.character, personality: "Loud now." },
      cardInput: { ...base.cardInput, personality: "Loud now." },
    });
    apiSend
      .mockResolvedValueOnce({ ok: true, detail: rerolled })
      .mockRejectedValueOnce(new ApiError(409, "Still writing.", "build_busy"))
      .mockResolvedValue({});
    renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "Reroll Personality" }));
    expect(await screen.findByText("Loud now.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reroll Personality" }));
    expect(await screen.findByText("Still writing.")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("button", { name: "More for Personality" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /restore previous/i }));
    await waitFor(() => {
      const put = (apiSend.mock.calls as [string, string, FormData?][]).find(([m]) => m === "PUT");
      const payload = JSON.parse(String(put?.[2]?.get("payload"))) as Record<string, unknown>;
      expect(payload.personality).toBe(base.cardInput.personality);
    });
  });

  it("a refused FIRST reroll offers nothing to restore", async () => {
    const { ApiError } = await import("@/lib/api-client");
    wire(detailWire());
    apiSend.mockRejectedValueOnce(new ApiError(409, "Still writing.", "build_busy"));
    renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "Reroll Personality" }));
    expect(await screen.findByText("Still writing.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More for Personality" })).not.toBeInTheDocument();
    // …and the refusal can be put away.
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Still writing.")).not.toBeInTheDocument();
  });
});

describe("a failed section retries free, inline", () => {
  it("shows the inline failure and posts the free retry", async () => {
    wire(draftWire({ sections: { ...allDone(), story: sec("failed") } }));
    renderSheet();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Story couldn’t be written.");
    expect(alert).toHaveTextContent("Retry is free — the build price covers it.");
    fireEvent.click(within(alert).getByRole("button", { name: /retry/i }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        `${MEMBER_KEY}/sections/story/retry`,
        undefined,
        undefined,
        expect.anything(),
      ),
    );
  });
});

describe("the portrait rail", () => {
  it("arms the priced tap from the server estimate, and the tap posts the member's batch", async () => {
    wire(detailWire());
    renderSheet();
    const button = screen.getByRole("button", { name: /2 more/i });
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent("$0.02"); // BATCH_MICRO, never a hardcoded figure
    fireEvent.click(button);
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        `${MEMBER_KEY}/portrait`,
        undefined,
        undefined,
        expect.anything(),
      ),
    );
  });

  // C-M6: a SHORT batch (paid for 2, one failed) used to re-arm as if nothing
  // happened; the failed one was refunded by construction but nobody said so.
  it("says a done batch delivered short instead of silently re-arming", () => {
    wire(
      detailWire({
        portraitBatch: { status: "done", requested: 2, delivered: 1, failure: "generation_failed" },
      }),
    );
    responses[IMAGES_KEY] = { data: { images: [image("img-1", "hash-1"), image("img-2", "hash-2")] } };
    renderSheet();
    expect(screen.getByRole("status")).toHaveTextContent(/1 of 2 rendered/);
    // Still re-armed — the notice is information, not a lock.
    expect(screen.getByRole("button", { name: /2 more/i })).toBeEnabled();
  });

  // 2026-09-10: a batch where BOTH candidates failed settles `failed`, and the
  // notice was gated on `done` — so the tap visibly did nothing, gave no reason
  // and never said the money came back. The real one was a cold-start timeout.
  it("says a fully failed batch failed, instead of rendering nothing", () => {
    wire(
      detailWire({
        portraitBatch: { status: "failed", requested: 2, delivered: 0, failure: "generation_failed" },
      }),
    );
    responses[IMAGES_KEY] = { data: { images: [image("img-1", "hash-1")] } };
    renderSheet();
    expect(screen.getByRole("status")).toHaveTextContent(/Nothing rendered/);
    expect(screen.getByRole("status")).toHaveTextContent(/weren’t charged/);
    expect(screen.getByRole("button", { name: /2 more/i })).toBeEnabled();
  });

  // C-M3 (rule 13): a failed portraits load is its OWN state — never the
  // pre-render "rendering — included" one, which invites a wait that ends nowhere.
  it("shows a failed portraits load as such, not as still rendering", () => {
    wire(detailWire());
    responses[IMAGES_KEY] = { error: new Error("500") };
    renderSheet();
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn’t load the portraits/);
    expect(screen.queryByText("Painting the portrait…")).not.toBeInTheDocument();
  });

  it("reads as state, not a dead control, while a batch renders", () => {
    wire(detailWire({ portraitBatch: { status: "queued", requested: 2, delivered: 0 } }));
    renderSheet();
    const button = screen.getByRole("button", { name: /rendering 2/i });
    expect(button).toBeDisabled();
  });

  // While the first portrait renders there IS no batch button (or studio
  // link) — a control that unlocks the instant the build lands is one the
  // user never gets to click, so it doesn't exist until it's live.
  it("hides the batch controls until the included portrait lands", () => {
    wire(draftWire({ sections: { ...allDone(), portrait: sec("running") } }));
    renderSheet();
    expect(screen.queryByRole("button", { name: /2 more/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /tweak the look →/i })).not.toBeInTheDocument();
    expect(screen.getByText("Painting the portrait…")).toBeInTheDocument();
  });

  it("a born character repainting its portrait reads as painting, not ✓ written", () => {
    wire(detailWire({ sections: { ...allDone(), portrait: sec("running") } }));
    renderSheet();
    expect(screen.getByText("written · painting the portrait")).toBeInTheDocument();
    expect(screen.queryByText("✓ written")).not.toBeInTheDocument();
  });

  it("strips an inline <START> separator from the sample dialogue", () => {
    const d = detailWire();
    wire({ ...d, character: { ...d.character, messageExample: "<START>{{user}}: Hello.\n<START>\n{{char}}: Go away." } });
    renderSheet();
    expect(screen.queryByText(/<START>/)).not.toBeInTheDocument();
    expect(screen.getByText(/Maren Voss: Go away\./)).toBeInTheDocument();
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
        `${MEMBER_KEY}/avatar`,
        { imageId: "img-2" },
        undefined,
        expect.anything(),
      ),
    );
  });
});

describe("the refunded build says so", () => {
  it("shows the not-charged line only when the charge was released", () => {
    wire(draftWire({ charge: "refunded", sections: { ...allDone(), story: sec("failed") } }));
    renderSheet();
    expect(screen.getByText(/you were not charged/i)).toBeInTheDocument();
    // The banner and the section's block say the SAME derived cost (B6) —
    // a refunded build's retry re-holds; nothing on the sheet calls it free.
    const cost = `Retry holds up to ${usdFromMicro(CREATOR_BUILD_HOLD_MICRO)} again and charges what the build costs.`;
    expect(screen.getByRole("status")).toHaveTextContent(cost);
    expect(screen.getByRole("alert")).toHaveTextContent(cost);
    expect(screen.queryByText(/is free/)).not.toBeInTheDocument();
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
        "/api/lorebooks/lb-short-1/entries/e1",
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
    // A wait, not a failure: no "generation failed" title, no second retry.
    expect(screen.queryByText(/generation failed/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /try again/i })).not.toBeInTheDocument();
  });
});

describe("an edit conflict never loses what you typed", () => {
  it("rebases onto the fresh card and retries once, silently", async () => {
    const { ApiError } = await import("@/lib/api-client");
    const base = detailWire();
    wire(base);
    // The conflict's refetch: someone else moved the card (new id, new tags).
    refetched[MEMBER_KEY] = [
      detailWire({ cardId: "card-8", cardInput: { ...base.cardInput, tags: ["moved"] } }),
    ];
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
    const puts = (apiSend.mock.calls as [string, string, FormData][]).filter((c) => c[0] === "PUT");
    expect(puts[0]?.[2].get("baseCardId")).toBe("card-7");
    // The retry is REBASED: the fresh card's id and its other fields, my text.
    expect(puts[1]?.[2].get("baseCardId")).toBe("card-8");
    const rebased = JSON.parse(String(puts[1]?.[2].get("payload"))) as Record<string, unknown>;
    expect(rebased.tags).toEqual(["moved"]);
    expect(rebased.description).toBe("Second try wins.");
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
    wire(draftWire({ sections: { ...allDone(), voice: sec("running") } }));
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
