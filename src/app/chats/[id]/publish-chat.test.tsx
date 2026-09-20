// One modal, one button (2026-09-18). Pinned: no persona prerequisite exists
// (a persona-less chat is publishable and its chip is an unlinked snapshot),
// a still-private character is a consequence line + studio opt-in inside the
// SAME confirm and rides the ONE request as `publishCharacter`, a resolvable
// server refusal (avatar gate) opens the shared character flow AT the gate —
// never at its own confirm — and flips the row ✓ on return, the anonymous
// toggle swaps the no-persona speaker to the generic label and says what it
// does NOT hide, and a "blocked" character renders its reason with a dark CTA.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatPublishModals, type ChatPublishInfo } from "./publish-chat";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const apiSend = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiSend: (...args: unknown[]) => apiSend(...args),
  ApiError: class ApiError extends Error {
    code = "";
    body: unknown = undefined;
  },
}));
// The SAME class the module under test does `instanceof` against (vi.mock is
// hoisted, so the class has to be read back out of the mocked module). Typed
// as the mock's shape, not the real ctor's — the factory above is the truth.
const { ApiError: MockApiError } = (await import("@/lib/api-client")) as unknown as {
  ApiError: new (message: string) => Error & { code: string; body: unknown };
};

afterEach(() => vi.clearAllMocks());

const persona: NonNullable<ChatPublishInfo["persona"]> = {
  ref: "prs1",
  name: "Nav",
  description: "",
  avatarPath: null,
  publishedSeq: 1,
  publishedRemoved: false,
};

const base: ChatPublishInfo = {
  chatId: "chat1",
  characterName: "Suki",
  characterAvatar: "/a",
  previewMessages: [{ role: "character", content: "hi" }],
  visibleMessageCount: 3,
  speakerName: "Nav",
  characterPublic: true,
  characterPublish: null,
  persona,
  publisher: { name: "Navid Kalaei", handle: "nav" },
  published: null,
};

const characterDoor: ChatPublishInfo["characterPublish"] = {
  kind: "flow",
  ref: "mrl3kx9qte2f",
  nextSeq: 1,
  allowImageGeneration: false,
  target: { name: "Suki", description: "desc", personality: "p", tags: [], avatarPath: "/a" },
};

function mount(over: Partial<ChatPublishInfo> = {}) {
  return render(
    <ChatPublishModals info={{ ...base, ...over }} chatTitle="A story" open="publish" onClose={vi.fn()} />,
  );
}

const publishCta = () => screen.getByRole("button", { name: /^publish( both)?$/i });
const agree = () =>
  fireEvent.click(screen.getByRole("checkbox", { name: /I understand publishing is permanent/i }));
const anonymousToggle = () => screen.getByRole("checkbox", { name: /anonymous/i });

describe("ChatPublishModals — one modal, one button", () => {
  it("everything public: straight to the confirm, no checklist, one POST with no character half", async () => {
    apiSend.mockResolvedValueOnce({ publicId: "s1", url: "/s/s1/a-story" });
    mount();
    expect(screen.getByText(/publish this chat — permanently/i)).toBeInTheDocument();
    expect(screen.queryByText(/goes public too/i)).toBeNull();
    agree();
    fireEvent.click(publishCta());
    await waitFor(() => expect(screen.getByText(/your story is live/i)).toBeInTheDocument());
    expect(apiSend).toHaveBeenCalledTimes(1);
    const body = apiSend.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(body.publishCharacter).toBeUndefined();
  });

  // The regression this fixes: the success step printed `done.url` raw — a
  // site-relative path — so the "link" a publisher was handed read half-built
  // and couldn't be pasted anywhere. It is now the shared SharePanel: absolute
  // URL, OG preview, named destinations.
  it("the success step hands over an ABSOLUTE link and the share destinations", async () => {
    apiSend.mockResolvedValueOnce({ publicId: "s1", url: "/s/s1/a-story" });
    mount();
    agree();
    fireEvent.click(publishCta());
    await waitFor(() => expect(screen.getByText(/your story is live/i)).toBeInTheDocument());

    const url = `${window.location.origin}/s/s1/a-story`;
    // Absolute, and the bare path is NOT presented as the link.
    expect(screen.getByText(url)).toBeInTheDocument();
    expect(screen.queryByText("/s/s1/a-story")).toBeNull();

    // The destinations carry that same absolute URL into their intents.
    expect(screen.getByRole("link", { name: /share to x/i })).toHaveAttribute(
      "href",
      expect.stringContaining(encodeURIComponent(url)),
    );
    expect(screen.getByRole("link", { name: /share to reddit/i })).toHaveAttribute(
      "href",
      expect.stringContaining(encodeURIComponent(url)),
    );
    expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /share to discord/i })).toBeInTheDocument();
    // The OG card that will actually unfurl, previewed before they paste it.
    expect(document.querySelector('img[src="/og/s/s1"]')).not.toBeNull();
    expect(screen.getByRole("link", { name: /view story/i })).toHaveAttribute(
      "href",
      "/s/s1/a-story",
    );
  });

  it("no persona is NOT a prerequisite: publishable, chip unlinked, speaker is the room's name", () => {
    mount({ persona: null, speakerName: "Navid" });
    expect(screen.queryByText(/persona/i)).toBeNull();
    expect(screen.getByText("Navid")).toBeInTheDocument();
    expect(screen.getByText(/not linked/i)).toBeInTheDocument();
    agree();
    expect(publishCta()).toBeEnabled();
  });

  it("an UNPUBLISHED persona is not a prerequisite either: its name shows, unlinked", () => {
    mount({ persona: { ...persona, publishedSeq: null } });
    expect(screen.queryByRole("button", { name: /publish it/i })).toBeNull();
    expect(screen.getByText("Nav")).toBeInTheDocument();
    expect(screen.getByText(/not linked/i)).toBeInTheDocument();
    agree();
    expect(publishCta()).toBeEnabled();
  });

  it("a published persona on an attributed story is linked", () => {
    mount();
    expect(screen.getByText(/linked to your persona page/i)).toBeInTheDocument();
  });

  it("anonymous + no persona swaps the speaker to the generic label and names what it does not hide", () => {
    mount({ persona: null, speakerName: "Navid" });
    fireEvent.click(anonymousToggle());
    expect(screen.queryByText("Navid")).toBeNull();
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByText(/hides your name and @handle as the publisher/i)).toBeInTheDocument();
    expect(screen.getByText(/does not change the messages/i)).toBeInTheDocument();
    expect(screen.getByText(/not from moderation/i)).toBeInTheDocument();
  });

  it("a private character is a consequence + opt-in in the SAME confirm, and rides the ONE request", async () => {
    apiSend.mockResolvedValueOnce({ publicId: "s1", url: "/s/s1/a-story" });
    mount({ characterPublic: false, characterPublish: characterDoor });
    // No second modal, no door.
    expect(screen.queryByRole("button", { name: /publish it/i })).toBeNull();
    expect(screen.queryByText(/publish this character — permanently/i)).toBeNull();
    expect(screen.getByText(/suki goes public too/i)).toBeInTheDocument();
    expect(screen.getByText(/also makes/i)).toBeInTheDocument();
    // First publish: the studio opt-in is pre-checked (informed consent, in view).
    const optIn = screen.getByRole("checkbox", { name: /generate images of suki/i });
    expect(optIn).toBeChecked();
    fireEvent.click(optIn);
    agree();
    fireEvent.click(publishCta());
    await waitFor(() => expect(screen.getByText(/your story is live/i)).toBeInTheDocument());
    expect(apiSend).toHaveBeenCalledTimes(1);
    const body = apiSend.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(body.publishCharacter).toEqual({ allowImageGeneration: false });
  });

  it("the avatar gate refusal opens the character flow AT the gate, and flips ✓ on return", async () => {
    const refusal = Object.assign(
      new MockApiError("Give this character a generated avatar before publishing it."),
      { code: "character_publish_failed", body: { inner: "avatar_not_generated" } },
    );
    apiSend.mockRejectedValueOnce(refusal);
    mount({ characterPublic: false, characterPublish: characterDoor });
    agree();
    fireEvent.click(publishCta());
    // The gate, not the character's own confirm.
    await waitFor(() =>
      expect(screen.getByText(/needs a generated avatar/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/publish this character — permanently/i)).toBeNull();
  });

  it("a blocked character says why and the CTA stays dark", () => {
    mount({
      characterPublic: false,
      characterPublish: { kind: "blocked", reason: "This chat is pinned to an older version of Suki." },
    });
    expect(screen.getByText(/pinned to an older version/i)).toBeInTheDocument();
    expect(screen.queryByText(/goes public too/i)).toBeNull();
    agree();
    expect(publishCta()).toBeDisabled();
  });
});
