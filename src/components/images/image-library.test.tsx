// The private library strip + viewer (Prompt 8 §03) and the inline avatar modal
// (§04). The assertions that matter here are the honest-state ones: a library
// that couldn't LOAD must never render as a library that is EMPTY, because the
// empty state's whole job is to talk the user into paying for an image they may
// already have.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CharacterImageLibrary } from "./image-library";
import { AvatarGenerationModal } from "./avatar-generation-modal";
import type { GeneratedImageView } from "@/lib/validators";

const apiSend = vi.fn();
/** key → { data, error } for whatever `useApiQuery` is asked for. */
let responses: Record<string, { data?: unknown; error?: Error }> = {};
const mutate = vi.fn();

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string | null) => {
    const r = key ? responses[key] : undefined;
    return {
      data: r?.data,
      error: r?.error,
      isLoading: key != null && r === undefined,
      mutate,
    };
  },
}));

// The studio has its own suite; here it only needs to exist so the modal's
// Generate tab renders without pulling in the balance/wand machinery.
vi.mock("./image-studio", () => ({
  ImageStudio: () => <div data-testid="studio" />,
}));

const IMG: GeneratedImageView = {
  id: "img-1",
  hash: "b".repeat(64),
  url: `/img/${"b".repeat(64)}`,
  modelId: "realistic",
  modelName: "Realistic",
  priceMicroPerImage: 20_000,
  prompt: "red hair, freckles, portrait",
  negative: null,
  explicit: false,
  publishedId: null,
  characterLineageShortId: "lin1short2345",
  characterLineageId: "lin-1",
  personaId: null,
  createdAt: Date.UTC(2026, 6, 26),
};

const LIST_KEY = "/api/images?characterLineageId=lin-1";
const STUDIO = "/characters/lin-1/images";

function library() {
  return render(
    <CharacterImageLibrary lineageId="lin-1" characterName="Mirelle" studioHref={STUDIO} />,
  );
}

beforeEach(() => {
  apiSend.mockReset();
  mutate.mockReset();
  responses = {};
});

describe("CharacterImageLibrary — load states", () => {
  it("a FAILED load says so and offers Retry — never the empty state", () => {
    responses[LIST_KEY] = { error: new Error("boom") };
    library();
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn’t load your images/i);
    expect(screen.getByRole("button", { name: /retry/i })).toBeEnabled();
    expect(screen.queryByText(/no images of mirelle yet/i)).not.toBeInTheDocument();
  });

  it("a genuinely empty library teaches the studio", () => {
    responses[LIST_KEY] = { data: { images: [] } };
    library();
    expect(screen.getByText(/no images of mirelle yet/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open the studio/i })).toHaveAttribute("href", STUDIO);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders a tile per image and keeps the studio entry point", () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    library();
    expect(screen.getByRole("button", { name: /red hair, freckles/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open studio/i })).toHaveAttribute("href", STUDIO);
  });
});

describe("CharacterImageLibrary — the viewer", () => {
  it("shows the source prompt, the provenance line, and a reuse link carrying both", () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    library();
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    expect(screen.getByText(IMG.prompt)).toBeInTheDocument();
    // The provenance card: label, prompt, then model · price · date — the price
    // in its own (money-green) span, which is why this reads the card's text.
    const made = screen.getByText(/^made with$/i).parentElement;
    expect(made?.textContent).toMatch(/Realistic · \$0\.02 ·/i);
    const reuse = screen.getByRole("link", { name: /reuse this prompt/i });
    expect(reuse).toHaveAttribute(
      "href",
      `${STUDIO}?prompt=${encodeURIComponent(IMG.prompt)}&model=realistic`,
    );
  });

  it("in-studio reuse is a callback that closes the viewer — never a self-link", () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    const onReusePrompt = vi.fn();
    render(
      <CharacterImageLibrary
        lineageId="lin-1"
        characterName="Mirelle"
        studioHref={STUDIO}
        inStudio
        onReusePrompt={onReusePrompt}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    // A link here would navigate to the page we're already on, dumping the whole
    // prompt into the URL without ever reaching the mounted studio's state.
    expect(screen.queryByRole("link", { name: /reuse this prompt/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /reuse this prompt/i }));
    expect(onReusePrompt).toHaveBeenCalledWith(IMG);
    expect(screen.queryByText(/^made with$/i)).not.toBeInTheDocument(); // viewer closed
  });

  it("a model that has left the roster still shows the image, without the price line", () => {
    responses[LIST_KEY] = {
      data: { images: [{ ...IMG, modelName: null, priceMicroPerImage: null }] },
    };
    library();
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    expect(screen.getByText(IMG.prompt)).toBeInTheDocument();
    expect(screen.queryByText(/\$0\.02/)).not.toBeInTheDocument();
  });

  it("Delete confirms first, then calls the scoped endpoint", async () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    library();
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    fireEvent.click(screen.getByRole("button", { name: /delete/i }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(apiSend).not.toHaveBeenCalled(); // declined → nothing happened

    confirm.mockReturnValue(true);
    apiSend.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: /delete/i }));
    await waitFor(() => expect(apiSend).toHaveBeenCalledWith("DELETE", "/api/images/img-1"));
    confirm.mockRestore();
  });
});

describe("AvatarGenerationModal", () => {
  const SUBJECT = {
    kind: "character" as const,
    lineageId: "lin-1",
    name: "Mirelle",
    description: "d",
    personality: "p",
    tags: "t",
  };

  it("opens on Generate and explains why it opened", () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    render(
      <AvatarGenerationModal
        open
        onClose={vi.fn()}
        subject={SUBJECT}
        reason="Publishing needs a generated avatar"
        onApply={vi.fn()}
      />,
    );
    expect(screen.getByText(/publishing needs a generated avatar/i)).toBeInTheDocument();
    expect(screen.getByText(/create an avatar for mirelle/i)).toBeInTheDocument();
    expect(screen.getByTestId("studio")).toBeInTheDocument();
  });

  it("pick-from-existing single-selects and applies the chosen image", async () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    const onApply = vi.fn();
    render(<AvatarGenerationModal open onClose={vi.fn()} subject={SUBJECT} onApply={onApply} />);
    fireEvent.click(screen.getByRole("tab", { name: /pick from existing/i }));
    expect(screen.getByRole("button", { name: /use as avatar/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    fireEvent.click(screen.getByRole("button", { name: /use as avatar/i }));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ id: "img-1" })));
  });

  it("an EMPTY pick grid falls back to Generate — but an ERRORED one does not (rule 13)", () => {
    responses[LIST_KEY] = { data: { images: [] } };
    const { unmount } = render(
      <AvatarGenerationModal open onClose={vi.fn()} subject={SUBJECT} onApply={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("tab", { name: /pick from existing/i }));
    expect(screen.getByTestId("studio")).toBeInTheDocument(); // fell back
    unmount();

    responses[LIST_KEY] = { error: new Error("boom") };
    render(<AvatarGenerationModal open onClose={vi.fn()} subject={SUBJECT} onApply={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /pick from existing/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn’t load your images/i);
    expect(screen.queryByTestId("studio")).not.toBeInTheDocument();
  });

  it("the profile variant is PICK-ONLY — no Generate tab at all (§10.2)", () => {
    responses["/api/images?scope=all"] = { data: { images: [IMG] } };
    render(
      <AvatarGenerationModal
        open
        onClose={vi.fn()}
        subject={SUBJECT}
        mode="pick"
        pickScope="all"
        title="Choose a profile picture"
        onApply={vi.fn()}
      />,
    );
    expect(screen.getByText(/choose a profile picture/i)).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /generate/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId("studio")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^use$/i })).toBeInTheDocument();
  });
});
