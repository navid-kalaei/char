// The studio's STATE MACHINE (Hi-Fi v2), proven against the real DOM.
//
// Every state the design draws gets an assertion here, because each one is a
// promise to the user that a refactor could quietly break:
//   • insufficient balance → disabled, never HIDDEN; the amber banner is the
//     ONLY unprompted money UI; dropping the count re-enables instantly
//   • failed               → "you were not charged", inputs untouched, one-tap retry
//   • safety-refused       → calm, no lecture, prompt KEPT
//   • explicit-flagged     → no badge (owner call) and nothing gated
//   • viewer               → glass Set avatar / Publish, delete alone in its
//                            corner, chevrons walk the whole library
//   • filmstrip/grid       → implicit multi-select summons the batch bar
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

// Key-aware: the studio asks for the subject's image LIBRARY as well as the
// balance (the viewer is a window onto the library; the filmstrip shares the key).
let libraryImages: unknown[] = [];
// Overrides for the rule-13 states: still-loading (undefined data) and a failed
// load, which must never masquerade as an empty library.
let libraryLoading = false;
let libraryError: Error | undefined;
vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string | null) =>
    key?.startsWith("/api/images")
      ? {
          data: libraryLoading || libraryError ? undefined : { images: libraryImages },
          error: libraryError,
          isLoading: libraryLoading,
          // Like SWR's, mutate resolves — the studio awaits it to hold each
          // skeleton tile until the refreshed list contains its image.
          mutate: vi.fn(() => Promise.resolve(undefined)),
        }
      : { data: balance, error: undefined, isLoading: false, mutate: vi.fn(() => Promise.resolve(undefined)) },
}));

// The wand stands in for the derivation task: its trigger writes a suggestion into
// the field exactly as `fillOnResult` does, so the studio's Suggested-vs-Edited
// distinction can be exercised without a network round-trip. The received props
// are captured so the 402 hand-off (`onInsufficient`, open question 29) can be
// fired from a test.
const SUGGESTED = "score-free booru tags, red hair";
let wandProps:
  | { onAccept: (t: string) => void; onInsufficient?: () => void; autoStart?: boolean }
  | undefined;
vi.mock("@/components/generate-wand", () => ({
  useGenerateWand: (props: {
    onAccept: (t: string) => void;
    onInsufficient?: () => void;
    autoStart?: boolean;
  }) => {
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
  tier: "ultra" as const,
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

/** Press the page's Generate (chat-Send parity: plain label, no price). */
function generate() {
  fireEvent.click(screen.getByRole("button", { name: /^generate$/i }));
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
    published: null,
    ...over,
  };
}

beforeEach(() => {
  apiSend.mockReset();
  recordOutcome.mockReset();
  window.localStorage.clear();
  // Most tests exercise single-image presses; the stepper's own suite covers
  // the default of 2 and the bounds.
  window.localStorage.setItem("char.image.count", "1");
  balance = { availableMicro: 5_000_000, availableUsd: 5 };
  libraryImages = [];
  libraryLoading = false;
  libraryError = undefined;
});

describe("ImageStudio — the composer", () => {
  it("keeps the model chip price-free and never shows a wallet readout", () => {
    const { container } = setup();
    // Name only on the chip — the price lives in the picker modal and the
    // shortfall banner, never beside the model name (owner call 2026-08-03).
    const chip = screen.getByRole("button", { name: /^model: realistic — change$/i });
    expect(chip.textContent).not.toMatch(/\$/);
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeEnabled();
    // No wallet balance readout anywhere (the mocked balance is $5).
    expect(container.textContent).not.toMatch(/\$5/);
  });

  it("Generate is disabled until the field has text", () => {
    setup({ initialPrompt: undefined });
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/image prompt/i), { target: { value: "red hair" } });
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeEnabled();
  });

  it("opens the roster from the model chip — display name + hint, nothing that routes", () => {
    const { container } = setup();
    fireEvent.click(screen.getByRole("button", { name: /model: realistic/i }));
    expect(screen.getByText("photorealistic")).toBeInTheDocument();
    // The roster type can't carry a checkpoint, but assert the rendered output
    // too — this is the seam a future "helpful" debug field would break.
    expect(container.textContent).not.toMatch(/safetensors|novita|sampler/i);
  });

  it("does NOT auto-fire the metered wand on mount — user-initiated only", () => {
    setup({ initialPrompt: undefined });
    expect(wandProps?.autoStart).toBe(false);
  });

  it("records the run-log outcome as 'accepted' when the suggestion is used as-is", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ initialPrompt: undefined });
    fireEvent.click(screen.getByRole("button", { name: /suggest a prompt/i }));
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue(SUGGESTED);
    // The field carries the wand state: the ✨ Suggested tag while the text is
    // the wand's own.
    expect(screen.getByText(/✨ suggested/i)).toBeInTheDocument();
    generate();
    await waitFor(() => expect(recordOutcome).toHaveBeenCalledWith("accepted", SUGGESTED));
  });

  it("records 'edited' — and drops the Suggested tag — once the user types over it", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ initialPrompt: undefined });
    fireEvent.click(screen.getByRole("button", { name: /suggest a prompt/i }));
    fireEvent.change(screen.getByLabelText(/image prompt/i), {
      target: { value: `${SUGGESTED} and a scar` },
    });
    expect(screen.queryByText(/✨ suggested/i)).not.toBeInTheDocument();
    generate();
    await waitFor(() =>
      expect(recordOutcome).toHaveBeenCalledWith("edited", expect.stringContaining("scar")),
    );
  });
});

describe("ImageStudio — the count stepper", () => {
  it("defaults to 2 images and fires one request per image", () => {
    window.localStorage.removeItem("char.image.count");
    apiSend.mockReturnValue(new Promise(() => {}));
    setup();
    expect(screen.getByText("2 images")).toBeInTheDocument();
    generate();
    expect(apiSend).toHaveBeenCalledTimes(2);
  });

  it("steps within 1–10 and disables the buttons at the bounds", () => {
    setup();
    const fewer = screen.getByRole("button", { name: /fewer images/i });
    const more = screen.getByRole("button", { name: /more images/i });
    expect(fewer).toBeDisabled(); // seeded at 1 (the minimum)
    for (let i = 0; i < 12; i++) fireEvent.click(more);
    expect(more).toBeDisabled(); // clamped at 10
    expect(screen.getByText("10 images")).toBeInTheDocument();
  });

  it("a garbage stored count falls back to the default instead of NaN", () => {
    window.localStorage.setItem("char.image.count", '"lots"');
    setup();
    expect(screen.getByText("2 images")).toBeInTheDocument();
  });
});

describe("ImageStudio — insufficient balance (the ONLY unprompted money UI)", () => {
  it("disables Generate but never HIDES it, and the banner carries the fix", () => {
    balance = { availableMicro: 10_000, availableUsd: 0.01 }; // under the $0.02 price
    setup();
    const btn = screen.getByRole("button", { name: /^generate$/i });
    expect(btn).toBeInTheDocument();
    expect(btn).toBeDisabled();
    expect(screen.getByText(/nothing was charged/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /top up/i })).toHaveAttribute("href", "/settings/billing");
    // The model chip rides the banner too — switching to a cheaper model must
    // stay reachable while the shortfall gate is up.
    expect(screen.getByRole("button", { name: /^model:/i })).toBeInTheDocument();
  });

  it("prices the WHOLE press and re-enables the moment the count drops to affordable", () => {
    window.localStorage.setItem("char.image.count", "2");
    balance = { availableMicro: 30_000, availableUsd: 0.03 }; // covers 1, not 2
    setup();
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeDisabled();
    expect(screen.getByText(/nothing was charged/i)).toBeInTheDocument();
    // The stepper rides the banner — dropping the count is one tap.
    fireEvent.click(screen.getByRole("button", { name: /fewer images/i }));
    expect(screen.queryByText(/nothing was charged/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeEnabled();
  });

  it("shows the same banner when the SERVER answers 402", async () => {
    apiSend.mockRejectedValue(new ApiError(402, "Add credit to generate images."));
    setup();
    generate();
    await waitFor(() => expect(screen.getByText(/nothing was charged/i)).toBeInTheDocument());
    // The model + prompt survive, so a top-up round-trip loses nothing.
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue("red hair, freckles");
  });

  it("does NOT pre-disable when the balance is unknown — the server re-checks", () => {
    balance = undefined; // outage / still loading
    setup();
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeEnabled();
    expect(screen.queryByText(/nothing was charged/i)).not.toBeInTheDocument();
  });

  it("routes the wand's 402 into the studio's own gate — one notice, not two (OQ 29)", () => {
    balance = undefined; // balance not loaded yet, so the gate can ONLY come from the hand-off
    setup();
    expect(wandProps?.onInsufficient).toBeTypeOf("function");
    act(() => wandProps?.onInsufficient?.());
    // Exactly one insufficient notice — the studio's banner; the wand shows none.
    expect(screen.getAllByText(/nothing was charged/i)).toHaveLength(1);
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

  it("a rate-limited generation waits out the server's Retry-After and RETRIES", async () => {
    apiSend
      .mockRejectedValueOnce(
        new ApiError(429, "Too many generations — try again in 1s (minute limit).", "rate_limited", {
          error: "Too many generations — try again in 1s (minute limit).",
          code: "rate_limited",
          retryAfterSec: 0.01,
        }),
      )
      .mockResolvedValueOnce(IMAGE);
    setup();
    generate();
    // Queued, not failed: the request goes again after the wait…
    await waitFor(() => expect(apiSend).toHaveBeenCalledTimes(2));
    // …the image is delivered, and no failure banner ever showed.
    await screen.findByRole("img", { name: /generated image/i });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a rate-limit wait BEYOND the retry ceiling (the day window) surfaces as a failure", async () => {
    apiSend.mockRejectedValue(
      new ApiError(429, "Too many generations — try again in 41300s (day limit).", "rate_limited", {
        error: "Too many generations — try again in 41300s (day limit).",
        code: "rate_limited",
        retryAfterSec: 41_300,
      }),
    );
    setup();
    generate();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/day limit/i);
    expect(apiSend).toHaveBeenCalledTimes(1);
  });
});

describe("ImageStudio — the wait and the viewer", () => {
  it("an empty library skeletons the CANVAS and keeps the prompt editable", async () => {
    apiSend.mockReturnValue(new Promise(() => {})); // never settles
    setup();
    generate();
    expect(await screen.findAllByRole("status", { name: /generating image/i })).toHaveLength(1);
    // The whole point of the queue: nothing locks while a generation runs.
    expect(screen.getByLabelText(/image prompt/i)).not.toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeEnabled();
  });

  it("pressing Generate again QUEUES more — one skeleton tile per request", async () => {
    apiSend.mockReturnValue(new Promise(() => {})); // never settles
    setup();
    generate();
    generate();
    expect(await screen.findAllByRole("status", { name: /generating image/i })).toHaveLength(2);
    expect(apiSend).toHaveBeenCalledTimes(2);
  });

  it("with a library, the wait lands in the filmstrip where the result will land", async () => {
    libraryImages = [libraryImage("img-old")];
    apiSend.mockReturnValue(new Promise(() => {}));
    setup();
    generate();
    expect(await screen.findAllByRole("status", { name: /generating image/i })).toHaveLength(1);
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

  it("a delivered image opens in the viewer with glass Set avatar — delete alone in its corner, no Publish", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ onSetAsAvatar: vi.fn() });
    generate();
    expect(await screen.findByRole("img", { name: /generated image/i })).toHaveAttribute("src", IMAGE.url);
    expect(screen.getByRole("button", { name: /set avatar/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /delete image/i })).toBeInTheDocument();
    // The composer is NOT replaced by the result: prompt + Generate stay
    // mounted so the next generation is one press away. There is exactly ONE
    // Generate on the page — no "Generate another".
    expect(screen.getByLabelText(/image prompt/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /generate another/i })).not.toBeInTheDocument();
    // Publish is gated on the `publish` prop; there must be nothing to click here.
    expect(screen.queryByRole("button", { name: /publish/i })).not.toBeInTheDocument();
  });

  it("an explicit-flagged result shows no 18+ badge and gates nothing", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: true, verdict: "flag" });
    setup({ onSetAsAvatar: vi.fn() });
    generate();
    await screen.findByRole("img", { name: /generated image/i });
    // The whole platform is 18+; labeling one result was misleading (owner call).
    expect(screen.queryByText("18+")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /set avatar/i })).toBeEnabled();
  });

  it("deleting the just-delivered image needs no confirm (it was a one-tap discard)", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup();
    generate();
    await screen.findByRole("button", { name: /delete image/i });
    apiSend.mockClear();
    apiSend.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: /delete image/i }));
    await waitFor(() => expect(apiSend).toHaveBeenCalledWith("DELETE", `/api/images/${IMAGE.id}`));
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
    // And the composer is still there — the viewer never replaces it.
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeEnabled();
  });

  it("the band's arrows walk the library and WRAP at both ends", () => {
    libraryImages = [libraryImage("img-3"), libraryImage("img-2"), libraryImage("img-1")];
    setup();
    const img = () => screen.getByRole("img", { name: /generated image/i });
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /next image/i }));
    expect(img()).toHaveAttribute("src", "/img/img-2");
    fireEvent.click(screen.getByRole("button", { name: /next image/i }));
    expect(img()).toHaveAttribute("src", "/img/img-1");
    // Past the oldest, next starts over at the newest — no dead end.
    fireEvent.click(screen.getByRole("button", { name: /next image/i }));
    expect(img()).toHaveAttribute("src", "/img/img-3");
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    // And previous from the newest wraps back to the oldest.
    fireEvent.click(screen.getByRole("button", { name: /previous image/i }));
    expect(img()).toHaveAttribute("src", "/img/img-1");
    expect(screen.getByText("3 / 3")).toBeInTheDocument();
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
    libraryImages = [
      libraryImage("img-pub", {
        published: { id: "pub-1", url: "/c/abc?img=pub-1", reactions: 0, comments: 0 },
      }),
    ];
    setup({ publish: { characterPublic: true, characterUrl: "/c/abc", imagesAllowed: true } });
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
    fireEvent.click(screen.getByRole("button", { name: /delete image/i }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(apiSend).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("the empty library teaches instead of showing an empty viewer", () => {
    setup({ initialPrompt: undefined });
    expect(screen.getByText(/no images of mirelle yet/i)).toBeInTheDocument();
    // Price floor named up front on the teaching card ONLY — the model chip is
    // price-free now, so the card is the one resting money mention.
    expect(screen.getAllByText(/\$0\.02/)).toHaveLength(1);
    expect(screen.getByRole("button", { name: /suggest a prompt/i })).toBeInTheDocument();
  });

  it("a STILL-LOADING library is not an empty one (rule 13)", () => {
    libraryLoading = true;
    setup();
    expect(screen.queryByText(/no images of mirelle yet/i)).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: /loading your images/i })).toBeInTheDocument();
  });

  it("a FAILED library load says so with a retry — never the teaching card (rule 13)", () => {
    libraryError = new Error("boom");
    setup();
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn’t load your images/i);
    expect(screen.getByRole("button", { name: /retry/i })).toBeEnabled();
    expect(screen.queryByText(/no images of mirelle yet/i)).not.toBeInTheDocument();
  });
});

describe("ImageStudio — filmstrip, grid and implicit multi-select", () => {
  it("clicking a filmstrip thumb navigates the viewer", () => {
    libraryImages = [libraryImage("img-2"), libraryImage("img-1")];
    setup();
    fireEvent.click(screen.getByRole("button", { name: /image generated from: prompt of img-1/i }));
    expect(screen.getByRole("img", { name: /generated image/i })).toHaveAttribute(
      "src",
      "/img/img-1",
    );
  });

  it("the first tick summons the batch bar; Set as avatar rides it ONLY at exactly 1", () => {
    libraryImages = [libraryImage("img-2"), libraryImage("img-1")];
    setup({ onSetAsAvatar: vi.fn(), publish: { characterPublic: true, imagesAllowed: true } });
    const boxes = screen.getAllByRole("checkbox");
    const first = boxes[0];
    const second = boxes[1];
    if (!first || !second) throw new Error("expected two thumbs");
    fireEvent.click(first);
    expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /set as avatar/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /publish 1/i })).toBeInTheDocument();
    fireEvent.click(second);
    expect(screen.getByText(/2 selected/i)).toBeInTheDocument();
    // At 2+ Set as avatar leaves the bar entirely — not disabled.
    expect(screen.queryByRole("button", { name: /set as avatar/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /publish 2/i })).toBeInTheDocument();
  });

  it("unticking the last selection (or Esc) dismisses the bar — no Done button", () => {
    libraryImages = [libraryImage("img-1")];
    setup();
    const box = screen.getAllByRole("checkbox")[0];
    if (!box) throw new Error("expected a thumb");
    fireEvent.click(box);
    expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText(/selected/i)).not.toBeInTheDocument();
  });

  it("batch delete confirms with the count, then deletes each selected image", async () => {
    libraryImages = [libraryImage("img-2"), libraryImage("img-1")];
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    apiSend.mockResolvedValue({ ok: true });
    setup();
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));
    await waitFor(() => expect(apiSend).toHaveBeenCalledTimes(2));
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringMatching(/2 images/i));
    expect(apiSend).toHaveBeenCalledWith("DELETE", "/api/images/img-2");
    expect(apiSend).toHaveBeenCalledWith("DELETE", "/api/images/img-1");
    confirmSpy.mockRestore();
  });

  it("already-published images are SKIPPED by batch publish, not blocked", () => {
    libraryImages = [
      libraryImage("img-pub", {
        published: { id: "pub-1", url: "/c/abc?img=pub-1", reactions: 0, comments: 0 },
      }),
      libraryImage("img-2"),
    ];
    setup({ publish: { characterPublic: true, characterUrl: "/c/abc", imagesAllowed: true } });
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    expect(screen.getByText(/2 selected/i)).toBeInTheDocument();
    // Only the unpublished one counts toward the publish action.
    expect(screen.getByRole("button", { name: /publish 1/i })).toBeInTheDocument();
  });

  it("the '+N' overflow card opens the in-place grid; a tile returns to the viewer", () => {
    libraryImages = Array.from({ length: 10 }, (_, i) => libraryImage(`img-${10 - i}`));
    setup();
    // 10 images, 8 strip cells (the unmeasured-width fallback), the last cell
    // going to the overflow card → 7 thumbs + an EMPTY "+3" card (no artwork —
    // an image under a scrim reads as just another image, not a way into the grid).
    const card = screen.getByRole("button", { name: /show all 10 images/i });
    expect(card).toHaveTextContent("+3");
    expect(card.querySelector("img")).toBeNull();
    fireEvent.click(card);
    expect(screen.getByRole("button", { name: /← viewer/i })).toBeInTheDocument();
    expect(screen.getByText(/newest first/i)).toBeInTheDocument();
    // The composer stays docked and live below the grid.
    expect(screen.getByRole("button", { name: /^generate$/i })).toBeInTheDocument();
    // Clicking a tile returns to the viewer on that image.
    fireEvent.click(screen.getByRole("button", { name: /image generated from: prompt of img-3/i }));
    expect(screen.getByRole("img", { name: /generated image/i })).toHaveAttribute(
      "src",
      "/img/img-3",
    );
    expect(screen.queryByText(/newest first/i)).not.toBeInTheDocument();
  });
});

describe("ImageStudio — modal mode (compact, out of the redesign's scope)", () => {
  it("keeps the priced CTA and collapses the result to a single 'Use as avatar' action", async () => {
    const onUse = vi.fn();
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ compact: true, onUse });
    fireEvent.click(screen.getByRole("button", { name: /^generate — \$0\.02$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /use as avatar/i }));
    await waitFor(() => expect(onUse).toHaveBeenCalledWith(expect.objectContaining({ id: IMAGE.id })));
    expect(screen.queryByRole("button", { name: /generate another/i })).not.toBeInTheDocument();
  });

  it("keeps the derive-on-open wand (the modal opens on an explicit generate intent)", () => {
    setup({ compact: true, onUse: vi.fn(), initialPrompt: undefined });
    expect(wandProps?.autoStart).toBe(true);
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
