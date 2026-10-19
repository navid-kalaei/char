// The avatar modal's generate form, proven against the real DOM. The full-page
// studio this suite used to cover was retired for the chat-driven Studio
// (which has its own suites); what remains is the compact form's state
// machine — each state is a promise a refactor could quietly break:
//   • insufficient balance → disabled, never HIDDEN; the amber banner is the
//     ONLY unprompted money UI
//   • failed               → "you were not charged", inputs untouched, one-tap retry
//   • safety-refused       → calm, no lecture, prompt KEPT
//   • result               → collapses to ONE "Use as avatar" action
//   • roster failure       → "couldn't load", never "not available" (rule 13)
//
// The wand is mocked: its own behaviour is covered where it lives, and the studio
// only cares that the trigger renders and the outcome is recorded at commit.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-client";
import { ImageStudio, type StudioSubject } from "./image-studio";
import { IMAGES_API } from "@/lib/api-urls";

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

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: () => ({
    data: balance,
    error: undefined,
    isLoading: false,
    mutate: vi.fn(() => Promise.resolve(undefined)),
  }),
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
  ref: "lin2345abcdq",
  name: "Mirelle",
  description: "a tall alchemist",
  personality: "wry",
  tags: "fantasy",
};

const IMAGE = {
  id: "img-1",
  hash: "a".repeat(64),
  url: `/img/${"a".repeat(64)}`,
  tileUrl: `/img/${"a".repeat(64)}?tile=1`,
  viewUrl: `/img/${"a".repeat(64)}?view=1`,
};

function setup(over: Partial<React.ComponentProps<typeof ImageStudio>> = {}) {
  return render(
    <ImageStudio
      subject={SUBJECT}
      models={[MODEL]}
      initialPrompt="red hair, freckles"
      onUse={vi.fn()}
      {...over}
      rosterLoading={over.rosterLoading ?? false}
    />,
  );
}

/** Press the priced Generate CTA. */
function generate() {
  fireEvent.click(screen.getByRole("button", { name: /^generate — \$0\.02$/i }));
}

beforeEach(() => {
  apiSend.mockReset();
  recordOutcome.mockReset();
  window.localStorage.clear();
  balance = { availableMicro: 5_000_000, availableUsd: 5 };
});

describe("ImageStudio — the form", () => {
  it("Generate is disabled until the field has text, and never shows a wallet readout", () => {
    const { container } = setup({ initialPrompt: undefined });
    expect(screen.getByRole("button", { name: /^generate — \$0\.02$/i })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/image prompt/i), { target: { value: "red hair" } });
    expect(screen.getByRole("button", { name: /^generate — \$0\.02$/i })).toBeEnabled();
    // No wallet balance readout anywhere (the mocked balance is $5).
    expect(container.textContent).not.toMatch(/\$5/);
  });

  it("keeps the derive-on-open wand (the modal opens on an explicit generate intent)", () => {
    setup({ initialPrompt: undefined });
    expect(wandProps?.autoStart).toBe(true);
  });

  it("an initial prompt SKIPS the derive-on-open", () => {
    setup();
    expect(wandProps?.autoStart).toBe(false);
  });

  it("records the run-log outcome as 'accepted' when the suggestion is used as-is", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ initialPrompt: undefined });
    fireEvent.click(screen.getByRole("button", { name: /suggest a prompt/i }));
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue(SUGGESTED);
    generate();
    await waitFor(() => expect(recordOutcome).toHaveBeenCalledWith("accepted", SUGGESTED));
  });

  it("records 'edited' once the user types over the suggestion", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ initialPrompt: undefined });
    fireEvent.click(screen.getByRole("button", { name: /suggest a prompt/i }));
    fireEvent.change(screen.getByLabelText(/image prompt/i), {
      target: { value: `${SUGGESTED} and a scar` },
    });
    generate();
    await waitFor(() =>
      expect(recordOutcome).toHaveBeenCalledWith("edited", expect.stringContaining("scar")),
    );
  });

  it("each queued generation is charged the prompt it was pressed with", () => {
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
      IMAGES_API,
      expect.objectContaining({ prompt: "red hair, freckles" }),
      expect.anything(),
      expect.anything(),
    );
    expect(apiSend).toHaveBeenNthCalledWith(
      2,
      "POST",
      IMAGES_API,
      expect.objectContaining({ prompt: "green hair instead" }),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe("ImageStudio — insufficient balance (the ONLY unprompted money UI)", () => {
  it("disables Generate but never HIDES it, and the banner carries the fix", () => {
    balance = { availableMicro: 10_000, availableUsd: 0.01 }; // under the $0.02 price
    setup();
    const btn = screen.getByRole("button", { name: /^generate — \$0\.02$/i });
    expect(btn).toBeInTheDocument();
    expect(btn).toBeDisabled();
    expect(screen.getByText(/nothing was charged/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /top up/i })).toHaveAttribute("href", "/settings/billing");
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
    expect(screen.getByRole("button", { name: /^generate — \$0\.02$/i })).toBeEnabled();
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

describe("ImageStudio — the result", () => {
  it("collapses to a single 'Use as avatar' action", async () => {
    const onUse = vi.fn();
    apiSend.mockResolvedValue({ ...IMAGE, explicit: false, verdict: "allow" });
    setup({ onUse });
    generate();
    fireEvent.click(await screen.findByRole("button", { name: /use as avatar/i }));
    await waitFor(() => expect(onUse).toHaveBeenCalledWith(expect.objectContaining({ id: IMAGE.id })));
    // The result is an open view: the 1200 px WebP tier, never the master.
    for (const img of screen.getAllByAltText("Generated image")) {
      expect(img).toHaveAttribute("src", IMAGE.viewUrl);
    }
    expect(screen.queryByRole("button", { name: /generate another/i })).not.toBeInTheDocument();
  });

  it("an explicit-flagged result shows no 18+ badge and gates nothing", async () => {
    apiSend.mockResolvedValue({ ...IMAGE, explicit: true, verdict: "flag" });
    setup();
    generate();
    await screen.findByRole("img", { name: /generated image/i });
    // The whole platform is 18+; labeling one result was misleading (owner call).
    expect(screen.queryByText("18+")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /use as avatar/i })).toBeEnabled();
  });
});

describe("ImageStudio — a failed roster load is not an empty one (rule 13)", () => {
  it("roster error says 'couldn't load', not 'not available'", () => {
    setup({ models: [], rosterError: true });
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn’t load the image models/i);
    expect(screen.queryByText(/isn’t available on this instance/i)).not.toBeInTheDocument();
  });

  it("a roster still loading says loading, not 'not available'", () => {
    setup({ models: [], rosterLoading: true });
    expect(screen.getByRole("status")).toHaveTextContent(/loading image models/i);
    expect(screen.queryByText(/isn’t available on this instance/i)).not.toBeInTheDocument();
  });

  it("a genuinely empty roster says exactly that", () => {
    setup({ models: [] });
    expect(screen.getByText(/isn’t available on this instance/i)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
