// The studio's STATE MACHINE (Prompt 8 §01/§02), proven against the real DOM.
//
// Every state the wireframe draws gets an assertion here, because each one is a
// promise to the user that a refactor could quietly break:
//   • insufficient balance → disabled, never HIDDEN, price still legible
//   • failed               → "you were not charged", inputs untouched, one-tap retry
//   • safety-refused       → calm, no lecture, prompt KEPT
//   • explicit-flagged     → no badge (owner call) and nothing gated
//   • result               → Generate another / Set as avatar / Discard,
//                            and NO Publish (that ships in slice 5c)
//   • roster failure       → "couldn't load", never "not available" (rule 13)
//
// The wand is mocked: its own behaviour is covered where it lives, and the studio
// only cares that the trigger renders and the outcome is recorded at commit.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-client";
import { ImageStudio, type StudioSubject } from "./image-studio";

const apiSend = vi.fn();
const recordOutcome = vi.fn();
let balance: { availableMicro?: number; availableUsd?: number } | undefined = {
  availableMicro: 5_000_000,
  availableUsd: 5,
};

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

// Key-aware: the studio now asks for the subject's image LIBRARY as well as the
// balance (the result view is a window onto the library).
let libraryImages: unknown[] = [];
vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string | null) =>
    key?.startsWith("/api/images")
      ? { data: { images: libraryImages }, error: undefined, isLoading: false, mutate: vi.fn() }
      : { data: balance, error: undefined, isLoading: false, mutate: vi.fn() },
}));

// The wand stands in for the derivation task: its trigger writes a suggestion into
// the field exactly as `fillOnResult` does, so the studio's Suggested-vs-Edited
// distinction can be exercised without a network round-trip. The received props
// are captured so the 402 hand-off (`onInsufficient`, open question 29) can be
// fired from a test.
const SUGGESTED = "score-free booru tags, red hair";
let wandProps: { onAccept: (t: string) => void; onInsufficient?: () => void } | undefined;
vi.mock("@/components/generate-wand", () => ({
  useGenerateWand: (props: { onAccept: (t: string) => void; onInsufficient?: () => void }) => {
    wandProps = props;
    return {
      trigger: (
        <button type="button" onClick={() => props.onAccept(SUGGESTED)}>
          Suggest a prompt
        </button>
      ),
      panel: null,
      recordOutcome,
    };
  },
}));

const MODEL = {
  id: "realistic",
  name: "Realistic",
  hintTag: "photorealistic",
  priceMicroPerImage: 20_000, // $0.02
  explicitCapable: true,
  promptFormat: "booru" as const,
};

const SUBJECT: StudioSubject = {
  kind: "character",
  lineageId: "lin-1",
  name: "Mirelle",
  description: "a tall alchemist",
  personality: "wry",
  tags: "fantasy",
};

const IMAGE = { id: "img-1", hash: "a".repeat(64), url: `/img/${"a".repeat(64)}` };

function setup(over: Partial<React.ComponentProps<typeof ImageStudio>> = {}) {
  return render(
    <ImageStudio subject={SUBJECT} models={[MODEL]} initialPrompt="red hair, freckles" {...over} />,
  );
}

/** Press the priced Generate button. */
function generate() {
  fireEvent.click(screen.getByRole("button", { name: /^generate —/i }));
}

/** A library row as GET /api/images serves it, newest first in the list. */
function libraryImage(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    hash: "b".repeat(64),
    url: `/img/${id}`,
    modelId: "realistic",
    modelName: "Realistic",
    priceMicroPerImage: 20_000,
    prompt: `prompt of ${id}`,
    negative: null,
    explicit: false,
    characterLineageId: "lin-1",
    personaId: null,
    createdAt: 1_700_000_000,
    publishedId: null,
    ...over,
  };
}

beforeEach(() => {
  apiSend.mockReset();
  recordOutcome.mockReset();
  window.localStorage.clear();
  balance = { availableMicro: 5_000_000, availableUsd: 5 };
  libraryImages = [];
});

describe("ImageStudio — the priced generate action", () => {
  it("puts the price ON the button and names what the money buys", () => {
    setup();
    expect(screen.getByRole("button", { name: /generate — \$0\.02/i })).toBeEnabled();
    expect(screen.getByText(/1 image · saved privately/i)).toBeInTheDocument();
  });

  it("shows the model by display name + hint + price, and nothing that routes", () => {
    const { container } = setup();
    expect(screen.getByText("Realistic")).toBeInTheDocument();
    expect(screen.getByText("photorealistic")).toBeInTheDocument();
    // The roster type can't carry a checkpoint, but assert the rendered output
    // too — this is the seam a future "helpful" debug field would break.
    expect(container.textContent).not.toMatch(/safetensors|novita|sampler/i);
  });

  it("records the run-log outcome as 'accepted' when the suggestion is used as-is", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ initialPrompt: undefined });
    fireEvent.click(screen.getByRole("button", { name: /suggest a prompt/i }));
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue(SUGGESTED);
    expect(screen.getByText(/suggested from the character/i)).toBeInTheDocument();
    generate();
    await waitFor(() => expect(recordOutcome).toHaveBeenCalledWith("accepted", SUGGESTED));
  });

  it("records 'edited' — and says so — once the user types over the suggestion", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ initialPrompt: undefined });
    fireEvent.click(screen.getByRole("button", { name: /suggest a prompt/i }));
    fireEvent.change(screen.getByLabelText(/image prompt/i), {
      target: { value: `${SUGGESTED} and a scar` },
    });
    expect(screen.getByText(/your own text · regenerate replaces it/i)).toBeInTheDocument();
    generate();
    await waitFor(() =>
      expect(recordOutcome).toHaveBeenCalledWith("edited", expect.stringContaining("scar")),
    );
  });
});

describe("ImageStudio — insufficient balance", () => {
  it("disables Generate but never HIDES it, and keeps the price legible", () => {
    balance = { availableMicro: 10_000, availableUsd: 0.01 }; // under the $0.02 price
    setup();
    const btn = screen.getByRole("button", { name: /generate — \$0\.02/i });
    expect(btn).toBeInTheDocument();
    expect(btn).toBeDisabled();
    expect(screen.getByText(/this image costs/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /top up/i })).toHaveAttribute("href", "/settings/billing");
  });

  it("shows the same nudge when the SERVER answers 402", async () => {
    apiSend.mockRejectedValue(new ApiError(402, "Add credit to generate images."));
    setup();
    generate();
    await waitFor(() => expect(screen.getByText(/this image costs/i)).toBeInTheDocument());
    // The model + prompt survive, so a top-up round-trip loses nothing.
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue("red hair, freckles");
  });

  it("does NOT pre-disable when the balance is unknown — the server re-checks", () => {
    balance = undefined; // outage / still loading
    setup();
    expect(screen.getByRole("button", { name: /generate — \$0\.02/i })).toBeEnabled();
    expect(screen.queryByText(/this image costs/i)).not.toBeInTheDocument();
  });

  it("routes the wand's 402 into the studio's own gate — one notice, not two (OQ 29)", () => {
    balance = undefined; // balance not loaded yet, so the gate can ONLY come from the hand-off
    setup();
    expect(wandProps?.onInsufficient).toBeTypeOf("function");
    act(() => wandProps?.onInsufficient?.());
    // Exactly one insufficient notice — the studio's gate; the wand shows none.
    expect(screen.getAllByText(/this image costs/i)).toHaveLength(1);
    expect(screen.queryByText(/out of credit/i)).not.toBeInTheDocument();
  });
});

describe("ImageStudio — failure and refusal are refunded and SAY so", () => {
  it("a failed generation says the user was not charged and offers a one-tap retry", async () => {
    apiSend.mockRejectedValue(
      // The real server message. The refund sentence is the UI's, in green — the
      // server must NOT also say it, or the card reads it twice.
      new ApiError(502, "Something went wrong on our side."),
    );
    setup();
    generate();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/something went wrong on our side\. you were not charged\./i);
    expect(screen.getByRole("button", { name: /try again/i })).toBeEnabled();
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue("red hair, freckles");
  });

  it("a safety refusal is calm, keeps the prompt, and states the refund", async () => {
    apiSend.mockRejectedValue(new ApiError(422, "Try a different scene."));
    setup();
    generate();
    await waitFor(() => expect(screen.getByText(/couldn’t be created/i)).toBeInTheDocument());
    expect(screen.getByText(/you were not charged/i)).toBeInTheDocument();
    expect(screen.getByText(/try a different scene/i)).toBeInTheDocument();
    // Calm: it is a status, not an alert, and carries no policy lecture.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue("red hair, freckles");
    // §02 echoes the prompt back as "Prompt · kept" — nothing you wrote was lost.
    expect(screen.getByText(/prompt · kept/i)).toBeInTheDocument();
  });

  it("says 'not charged' exactly ONCE — the server message must not repeat it", async () => {
    apiSend.mockRejectedValue(new ApiError(502, "Something went wrong on our side."));
    setup();
    generate();
    await screen.findByRole("alert");
    expect(screen.getAllByText(/you were not charged/i)).toHaveLength(1);
  });
});

describe("ImageStudio — progress and result", () => {
  it("shows in-place progress but keeps the prompt EDITABLE while generating", async () => {
    apiSend.mockReturnValue(new Promise(() => {})); // never settles
    setup();
    generate();
    expect(await screen.findByText(/generating… usually 10–30 s/i)).toBeInTheDocument();
    // The whole point of the queue: nothing locks while a generation runs.
    expect(screen.getByLabelText(/image prompt/i)).not.toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: /^generate —/i })).toBeEnabled();
  });

  it("pressing Generate again QUEUES another generation and counts them", async () => {
    apiSend.mockReturnValue(new Promise(() => {})); // never settles
    setup();
    generate();
    generate();
    expect(await screen.findByText(/generating 2 images…/i)).toBeInTheDocument();
    expect(apiSend).toHaveBeenCalledTimes(2);
  });

  it("each queued generation is charged the prompt it was pressed with", async () => {
    apiSend.mockReturnValue(new Promise(() => {})); // never settles
    setup();
    generate();
    // Editing after the press must not change what the first request paid for.
    fireEvent.change(screen.getByLabelText(/image prompt/i), {
      target: { value: "green hair instead" },
    });
    generate();
    expect(apiSend).toHaveBeenNthCalledWith(
      1,
      "POST",
      "/api/images/generate",
      expect.objectContaining({ prompt: "red hair, freckles" }),
      expect.anything(),
      expect.anything(),
    );
    expect(apiSend).toHaveBeenNthCalledWith(
      2,
      "POST",
      "/api/images/generate",
      expect.objectContaining({ prompt: "green hair instead" }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("a delivered image offers Generate another / Set as avatar / Discard — and NO Publish", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ onSetAsAvatar: vi.fn() });
    generate();
    expect(await screen.findByRole("img", { name: /generated image/i })).toHaveAttribute("src", IMAGE.url);
    for (const name of [/set as avatar/i, /generate another/i, /^discard$/i]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    // The form is NOT replaced by the result: prompt + priced Generate stay
    // mounted so the next generation is one press away.
    expect(screen.getByLabelText(/image prompt/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^generate —/i })).toBeEnabled();
    // Publish is slice 5c's; there must be nothing to click here yet.
    expect(screen.queryByRole("button", { name: /publish/i })).not.toBeInTheDocument();
  });

  it("an explicit-flagged result shows no 18+ badge and gates nothing", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: true, verdict: "flag" });
    setup({ onSetAsAvatar: vi.fn() });
    generate();
    await screen.findByRole("img", { name: /generated image/i });
    // The whole platform is 18+; labeling one result was misleading (owner call).
    expect(screen.queryByText("18+")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /set as avatar/i })).toBeEnabled();
  });

  it("Discard deletes the image server-side (it was already saved)", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup();
    generate();
    await screen.findByRole("button", { name: /^discard$/i });
    apiSend.mockClear();
    apiSend.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: /^discard$/i }));
    await waitFor(() => expect(apiSend).toHaveBeenCalledWith("DELETE", `/api/images/${IMAGE.id}`));
  });

  it("'Generate another' immediately re-runs generation with the same prompt and model", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup();
    generate();
    await screen.findByRole("button", { name: /generate another/i });
    apiSend.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /generate another/i }));
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      "/api/images/generate",
      expect.objectContaining({ prompt: "red hair, freckles", modelId: "realistic" }),
      expect.anything(),
      expect.anything(),
    );
    // The prompt and model survive the round-trip.
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue("red hair, freckles");
  });
});

describe("ImageStudio — the library viewer (first visit + navigation)", () => {
  it("first visit shows the LATEST generated image without generating anything", () => {
    libraryImages = [libraryImage("img-new"), libraryImage("img-old")];
    setup();
    expect(screen.getByRole("img", { name: /generated image/i })).toHaveAttribute(
      "src",
      "/img/img-new",
    );
    // And the form is still there — the viewer never replaces it.
    expect(screen.getByRole("button", { name: /^generate —/i })).toBeEnabled();
  });

  it("the on-image arrows walk the library, with the edges disabled", () => {
    libraryImages = [libraryImage("img-3"), libraryImage("img-2"), libraryImage("img-1")];
    setup();
    const img = () => screen.getByRole("img", { name: /generated image/i });
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    // Newest first: at the latest image the "previous" (newer) arrow is dead.
    expect(screen.getByRole("button", { name: /previous image/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /next image/i }));
    expect(img()).toHaveAttribute("src", "/img/img-2");
    fireEvent.click(screen.getByRole("button", { name: /next image/i }));
    expect(img()).toHaveAttribute("src", "/img/img-1");
    expect(screen.getByRole("button", { name: /next image/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /previous image/i }));
    expect(img()).toHaveAttribute("src", "/img/img-2");
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
  });

  it("tapping the image opens it full size in the lightbox", async () => {
    libraryImages = [libraryImage("img-2"), libraryImage("img-1")];
    setup();
    fireEvent.click(screen.getByRole("button", { name: /view full image/i }));
    const dialog = await screen.findByRole("dialog", { name: /full image/i });
    expect(dialog).toBeInTheDocument();
    // The lightbox gets the gallery nav too — swipe/arrow keys work in there.
    expect(screen.getAllByText("1 / 2").length).toBeGreaterThan(0);
  });

  it("an already-published library image shows its state, not a second Publish", () => {
    libraryImages = [libraryImage("img-pub", { publishedId: "pub-1" })];
    setup({ publish: { characterPublic: true, characterUrl: "/c/abc" } });
    expect(screen.getByRole("link", { name: /published ✓/i })).toHaveAttribute(
      "href",
      "/c/abc?img=pub-1",
    );
    expect(screen.queryByRole("button", { name: /^publish/i })).not.toBeInTheDocument();
  });

  it("deleting a library image (not the fresh result) asks for confirmation first", async () => {
    libraryImages = [libraryImage("img-old")];
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    setup();
    fireEvent.click(screen.getByRole("button", { name: /^discard$/i }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(apiSend).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });
});

describe("ImageStudio — modal mode", () => {
  it("collapses the result to a single 'Use as avatar' action", async () => {
    const onUse = vi.fn();
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ compact: true, onUse });
    generate();
    fireEvent.click(await screen.findByRole("button", { name: /use as avatar/i }));
    await waitFor(() => expect(onUse).toHaveBeenCalledWith(expect.objectContaining({ id: IMAGE.id })));
    expect(screen.queryByRole("button", { name: /generate another/i })).not.toBeInTheDocument();
  });
});

describe("ImageStudio — a failed roster load is not an empty one (rule 13)", () => {
  it("roster error says 'couldn't load', not 'not available'", () => {
    setup({ models: [], rosterError: true });
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn’t load the image models/i);
    expect(screen.queryByText(/isn’t available on this instance/i)).not.toBeInTheDocument();
  });

  it("a genuinely empty roster says exactly that", () => {
    setup({ models: [] });
    expect(screen.getByText(/isn’t available on this instance/i)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
