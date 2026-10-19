// The private library strip + viewer (Prompt 8 §03) and the inline avatar modal
// (§04). The assertions that matter here are the honest-state ones: a library
// that couldn't LOAD must never render as a library that is EMPTY, because the
// empty state's whole job is to talk the user into paying for an image they may
// already have.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CharacterImageLibrary, ImageGridView } from "./image-library";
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

const PROMPT = "red hair, freckles, portrait";
const IMG: GeneratedImageView = {
  id: "img-1",
  hash: "b".repeat(64),
  url: `/img/${"b".repeat(64)}`,
  tileUrl: `/img/${"b".repeat(64)}?tile=1`,
  viewUrl: `/img/${"b".repeat(64)}?view=1`,
  modelId: "realistic",
  modelName: "Realistic",
  priceMicroPerImage: 20_000,
  prompt: PROMPT,
  negative: null,
  explicit: false,
  published: null,
  avatarFor: [],
  anchor: null,
  characterRef: "lin1short2345",
  subjectRef: "lin1short2345",
  subjectName: "Vossin",
  createdAt: Date.UTC(2026, 6, 26),
};

// §10 A4: the per-subject list is a sub-collection under its parent now.
const LIST_KEY = "/api/characters/lin2345abcdq/images";
const STUDIO = "/studio/lin1short2345";

function library() {
  return render(
    <CharacterImageLibrary lineageRef="lin2345abcdq" characterName="Mirelle" studioHref={STUDIO} />,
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
  it("shows the source prompt, the provenance line, and a reuse link carrying the prompt", () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    library();
    // The grid cell draws the tile; the viewer it opens draws the view.
    expect(screen.getByRole("button", { name: /red hair, freckles/i }).querySelector("img")).toHaveAttribute(
      "src",
      IMG.tileUrl,
    );
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    expect(screen.getByAltText("Generated image")).toHaveAttribute("src", IMG.viewUrl);
    expect(screen.getByText(PROMPT)).toBeInTheDocument();
    // The provenance card: label, prompt, then model · price · date — the price
    // in its own (money-green) span, which is why this reads the card's text.
    const made = screen.getByText(/^made with$/i).parentElement;
    expect(made?.textContent).toMatch(/Realistic · \$0\.02 ·/i);
    // Prompt only: the studio picks its model server-side per turn.
    const reuse = screen.getByRole("link", { name: /reuse this prompt/i });
    expect(reuse).toHaveAttribute("href", `${STUDIO}?prompt=${encodeURIComponent(PROMPT)}`);
  });

  it("an image without the user's words shows no prompt and no reuse link (VT-100)", () => {
    responses[LIST_KEY] = { data: { images: [{ ...IMG, prompt: null }] } };
    library();
    fireEvent.click(screen.getByRole("button", { name: /^generated image$/i }));
    expect(screen.getByText(/^made with$/i)).toBeInTheDocument();
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /reuse this prompt/i })).not.toBeInTheDocument();
  });

  it("a model that has left the roster still shows the image, without the price line", () => {
    responses[LIST_KEY] = {
      data: { images: [{ ...IMG, modelName: null, priceMicroPerImage: null }] },
    };
    library();
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    expect(screen.getByText(PROMPT)).toBeInTheDocument();
    expect(screen.queryByText(/\$0\.02/)).not.toBeInTheDocument();
  });

  it("Delete asks in the app's dialog; Cancel deletes nothing, Delete image calls the scoped endpoint", async () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    const native = vi.spyOn(window, "confirm");
    library();
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));
    let dialog = screen.getByRole("dialog", { name: "Delete this image?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete this image?" })).toBeNull();
    expect(apiSend).not.toHaveBeenCalled(); // cancelled → nothing happened

    apiSend.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));
    dialog = screen.getByRole("dialog", { name: "Delete this image?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete image" }));
    await waitFor(() => expect(apiSend).toHaveBeenCalledWith("DELETE", "/api/images/img-1"));
    // Success closes the viewer and the dialog — and reopening the viewer must
    // not bring the dialog back with it.
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete this image?" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    expect(screen.queryByRole("dialog", { name: "Delete this image?" })).toBeNull();
    expect(native).not.toHaveBeenCalled();
    native.mockRestore();
  });

  it("deleting a character's portrait source warns that the character can't be published with it", () => {
    responses[LIST_KEY] = { data: { images: [{ ...IMG, avatarFor: ["Vossin"] }] } };
    library();
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));
    const dialog = screen.getByRole("dialog", { name: "Delete this image?" });
    expect(dialog).toHaveTextContent(/this image is vossin’s portrait/i);
    expect(dialog).toHaveTextContent(/vossin can’t be published with it once the original is deleted/i);
  });

  it("an image that is nobody's portrait gets no portrait warning", () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    library();
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));
    expect(screen.getByRole("dialog", { name: "Delete this image?" })).not.toHaveTextContent(/portrait/i);
  });

  it("a failed delete stays in the dialog with the reason, and Delete image retries", async () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    apiSend.mockRejectedValueOnce(new Error("Image is still rendering"));
    library();
    fireEvent.click(screen.getByRole("button", { name: /red hair, freckles/i }));
    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));
    const dialog = screen.getByRole("dialog", { name: "Delete this image?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete image" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Image is still rendering");

    apiSend.mockResolvedValue({ ok: true });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete image" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete this image?" })).toBeNull());
    expect(apiSend).toHaveBeenCalledTimes(2);
  });
});

describe("AvatarGenerationModal", () => {
  const SUBJECT = {
    kind: "character" as const,
    lineageId: "lin-1",
    ref: "lin2345abcdq",
    name: "Mirelle",
    description: "d",
    personality: "p",
    tags: "t",
  };

  it("opens on PICK when the subject already has generated images (with the count), and explains why it opened", () => {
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
    // "Choose between them instead of generating a new one": the existing
    // images are the first thing shown — the studio (and its metered wand) is
    // not mounted.
    expect(screen.getByRole("tab", { name: /pick from existing/i })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /pick from existing/i })).toHaveTextContent("1");
    expect(screen.queryByTestId("studio")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /red hair, freckles/i })).toBeInTheDocument();
  });

  it("opens on GENERATE when the subject has no images yet", () => {
    responses[LIST_KEY] = { data: { images: [] } };
    render(<AvatarGenerationModal open onClose={vi.fn()} subject={SUBJECT} onApply={vi.fn()} />);
    expect(screen.getByRole("tab", { name: /generate/i })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("studio")).toBeInTheDocument();
  });

  it("decides NOTHING until the list has answered — no studio flash for a user about to see their images", () => {
    delete responses[LIST_KEY];
    render(<AvatarGenerationModal open onClose={vi.fn()} subject={SUBJECT} onApply={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent(/loading/i);
    expect(screen.queryByTestId("studio")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /use as avatar/i })).not.toBeInTheDocument();
  });

  it("the §10.2 gate variant: the why-card names the uploaded portrait", () => {
    responses[LIST_KEY] = { data: { images: [] } };
    render(
      <AvatarGenerationModal
        open
        onClose={vi.fn()}
        subject={SUBJECT}
        portrait={{ url: "/avatars/imported.png", uploaded: true }}
        onApply={vi.fn()}
      />,
    );
    expect(screen.getByText(/can’t confirm mirelle’s portrait was made here, so it can’t go public/i)).toBeInTheDocument();
    expect(screen.getByText(/one whose original image was deleted from your library/i)).toBeInTheDocument();
    expect(screen.queryByText(/was uploaded/i)).not.toBeInTheDocument();
    expect(screen.getByText(/keeps other people’s photos and other artists’ work off public pages/i)).toBeInTheDocument();
  });

  it("the publish-flow variant: ONE 'Create a portrait' button runs the server-side call and reports the applied portrait — no studio, no prompt", async () => {
    responses[LIST_KEY] = { data: { images: [IMG] } };
    responses["/api/images/models"] = {
      data: { models: [{ id: "realistic", name: "Realistic", hintTag: "photorealistic", tier: "standard", priceMicroPerImage: 30_000, explicitCapable: true, promptFormat: "booru" }] },
    };
    const applied = { kind: "character", avatarUrl: "/api/avatars/new.png", cardId: "c2", changed: true, version: 3, image: { id: "img-9", hash: "f".repeat(64), url: "/img/f", explicit: false } };
    apiSend.mockResolvedValueOnce(applied);
    const onApplied = vi.fn();
    const onClose = vi.fn();
    render(
      <AvatarGenerationModal
        open
        onClose={onClose}
        subject={SUBJECT}
        portrait={{ url: "/avatars/imported.png", uploaded: true }}
        create={{ characterRef: "lin2345abcdq", onApplied }}
        onApply={vi.fn()}
      />,
    );
    // No tabs, no studio, no textarea: the button names the price with a ~.
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.queryByTestId("studio")).not.toBeInTheDocument();
    expect(screen.getByText(/or pick one you made · 1/i)).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: /create a portrait — ~\$0\.03/i });
    fireEvent.click(btn);
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith(applied));
    expect(apiSend).toHaveBeenCalledWith("POST", "/api/characters/lin2345abcdq/portrait", undefined, expect.anything());
    expect(onClose).toHaveBeenCalled();
  });

  it("the publish-flow variant: a failed create says so in place and keeps the modal open", async () => {
    responses[LIST_KEY] = { data: { images: [] } };
    apiSend.mockRejectedValueOnce(new Error("Add credit to generate images."));
    const onClose = vi.fn();
    render(
      <AvatarGenerationModal
        open
        onClose={onClose}
        subject={SUBJECT}
        create={{ characterRef: "lin2345abcdq", onApplied: vi.fn() }}
        onApply={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /create a portrait/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/add credit/i));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(/none yet — the button above makes the first one/i)).toBeInTheDocument();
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

// Touch has no hover checkbox, so a grid that CAN select says how (the hint is
// `pointer-coarse:` CSS, so jsdom sees it in either case — the branch is what's
// pinned). A grid without selection (My images) must not promise one.
describe("ImageGridView select hint", () => {
  it("is there when the grid can select", () => {
    render(<ImageGridView images={[IMG]} selected={new Set()} onToggleSelect={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByText(/hold to select/)).toBeInTheDocument();
  });

  it("is absent when it cannot", () => {
    render(<ImageGridView images={[IMG]} href={() => "/images/img-1"} />);
    expect(screen.queryByText(/hold to select/)).toBeNull();
  });
});
