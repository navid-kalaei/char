// One modal, one button (2026-09-18). Pinned: no persona prerequisite exists
// (a persona-less chat is publishable and its chip is an unlinked snapshot),
// a still-private character is a consequence line + studio opt-in inside the
// SAME confirm and rides the ONE request as `publishCharacter`, the §10.2
// gate is shown UP FRONT from the server's `avatarGenerated` (a row with the
// fix beside it) and resolved by the shared avatar modal OVER this confirm —
// never by the character flow's own confirm — re-submitting the chat by
// itself when the user had already pressed Publish, the server's refusal
// still routes to that same modal, the anonymous toggle swaps the no-persona
// speaker to the generic label and says what it does NOT hide, and a
// "blocked" character renders its reason with a dark CTA.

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

// The avatar modal stands in: what matters here is WHEN it opens, what it is
// told about the portrait, and what applying does to the flow around it.
type Applied = { kind: "character"; avatarUrl: string; cardId: string; changed: boolean; version: number | null; image: { id: string; hash: string; url: string; explicit: boolean } };
let modalProps:
  | {
      portrait?: { url: string; uploaded: boolean };
      create?: { characterRef: string; onApplied: (res: Applied) => void | Promise<void> };
      onApply: (image: { id: string; hash: string; url: string }) => void | Promise<void>;
      onClose: () => void;
    }
  | undefined;
vi.mock("@/components/images/avatar-generation-modal", () => ({
  AvatarGenerationModal: (props: NonNullable<typeof modalProps>) => {
    modalProps = props;
    return (
      <div data-testid="avatar-modal" data-uploaded={String(props.portrait?.uploaded ?? "")}>
        <button
          type="button"
          onClick={() => {
            void Promise.resolve(props.onApply({ id: "img-9", hash: "f".repeat(64), url: "/img/new" })).then(
              () => props.onClose(),
            );
          }}
        >
          apply-stub
        </button>
        {props.create ? (
          <button
            type="button"
            data-ref={props.create.characterRef}
            onClick={() => {
              const res: Applied = { kind: "character", avatarUrl: "/img/created", cardId: "c3", changed: true, version: 3, image: { id: "img-c", hash: "e".repeat(64), url: "/img/created", explicit: false } };
              void Promise.resolve(props.create?.onApplied(res)).then(() => props.onClose());
            }}
          >
            create-stub
          </button>
        ) : null}
      </div>
    );
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  modalProps = undefined;
});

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
  avatarGenerated: true,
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

  it("the server's avatar refusal opens the avatar modal OVER the confirm; applying re-submits the chat by itself", async () => {
    const refusal = Object.assign(
      new MockApiError("Give this character a generated avatar before publishing it."),
      { code: "character_publish_failed", body: { inner: "avatar_not_generated" } },
    );
    apiSend
      .mockRejectedValueOnce(refusal) // the chat POST
      .mockResolvedValueOnce({ kind: "character", avatarUrl: "/img/new", cardId: "c2", changed: true, version: 2 }) // the crossover
      .mockResolvedValueOnce({ publicId: "s1", url: "/s/s1/a-story" }); // the re-submit
    mount({ characterPublic: false, characterPublish: characterDoor });
    agree();
    fireEvent.click(publishCta());
    // The avatar modal, not the character's own confirm — and the confirm is
    // still there underneath (consent kept).
    await waitFor(() => expect(screen.getByTestId("avatar-modal")).toBeInTheDocument());
    expect(screen.getByTestId("avatar-modal")).toHaveAttribute("data-uploaded", "true");
    expect(screen.queryByText(/publish this character — permanently/i)).toBeNull();
    expect(screen.getByText(/publish this chat — permanently/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /apply-stub/i }));
    await waitFor(() => expect(screen.getByText(/your story is live/i)).toBeInTheDocument());
    // crossover → re-submit, with the character half still riding along.
    expect(apiSend).toHaveBeenCalledTimes(3);
    expect(apiSend.mock.calls[1]?.[1]).toBe("/api/images/img-9/avatar");
    const resubmit = apiSend.mock.calls[2]?.[2] as Record<string, unknown>;
    expect(resubmit.publishCharacter).toEqual({ allowImageGeneration: true });
  });

  it("a known-imported portrait is a STEP in the confirm: the row, the fix, and ✓ in place once applied — no request spent", async () => {
    apiSend.mockResolvedValueOnce({ kind: "character", avatarUrl: "/img/new", cardId: "c2", changed: true, version: 2 });
    mount({ characterPublic: false, characterPublish: { ...characterDoor, avatarGenerated: false } });
    expect(screen.getByText(/needs a portrait made on char/i)).toBeInTheDocument();
    expect(screen.getByText(/suki’s portrait was uploaded/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /choose a portrait/i }));
    expect(screen.getByTestId("avatar-modal")).toHaveAttribute("data-uploaded", "true");
    fireEvent.click(screen.getByRole("button", { name: /apply-stub/i }));
    await waitFor(() => expect(screen.getByText(/portrait ready/i)).toBeInTheDocument());
    expect(screen.queryByText(/needs a portrait made on char/i)).toBeNull();
    // Only the crossover ran: the user hadn't pressed Publish, so nothing was published.
    expect(apiSend).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/your story is live/i)).toBeNull();
  });

  it("pressing Publish on a known-imported portrait opens the modal WITHOUT a wasted request, then finishes on apply", async () => {
    apiSend
      .mockResolvedValueOnce({ kind: "character", avatarUrl: "/img/new", cardId: "c2", changed: true, version: 2 })
      .mockResolvedValueOnce({ publicId: "s1", url: "/s/s1/a-story" });
    mount({ characterPublic: false, characterPublish: { ...characterDoor, avatarGenerated: false } });
    agree();
    fireEvent.click(publishCta());
    expect(screen.getByTestId("avatar-modal")).toBeInTheDocument();
    expect(apiSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /apply-stub/i }));
    await waitFor(() => expect(screen.getByText(/your story is live/i)).toBeInTheDocument());
    expect(apiSend).toHaveBeenCalledTimes(2);
    expect(apiSend.mock.calls[1]?.[1]).toBe("/api/community/chats");
  });

  it("the ONE-CLICK create (server-side) finishes the chat publish on its own — no crossover call from the client", async () => {
    apiSend.mockResolvedValueOnce({ publicId: "s1", url: "/s/s1/a-story" });
    mount({ characterPublic: false, characterPublish: { ...characterDoor, avatarGenerated: false } });
    agree();
    fireEvent.click(publishCta());
    expect(screen.getByRole("button", { name: /create-stub/i })).toHaveAttribute("data-ref", "mrl3kx9qte2f");
    fireEvent.click(screen.getByRole("button", { name: /create-stub/i }));
    await waitFor(() => expect(screen.getByText(/your story is live/i)).toBeInTheDocument());
    // The server applied the portrait inside the create call: the only request
    // from here is the chat re-submit.
    expect(apiSend).toHaveBeenCalledTimes(1);
    expect(apiSend.mock.calls[0]?.[1]).toBe("/api/community/chats");
  });

  it("a re-submit that fails says so IN the confirm and leaves it open", async () => {
    apiSend
      .mockResolvedValueOnce({ kind: "character", avatarUrl: "/img/new", cardId: "c2", changed: true, version: 2 })
      .mockRejectedValueOnce(new MockApiError("This character can't be published under the content rules."));
    mount({ characterPublic: false, characterPublish: { ...characterDoor, avatarGenerated: false } });
    agree();
    fireEvent.click(publishCta());
    fireEvent.click(screen.getByRole("button", { name: /apply-stub/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/content rules/i));
    expect(screen.getByText(/publish this chat — permanently/i)).toBeInTheDocument();
    expect(screen.queryByText(/your story is live/i)).toBeNull();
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
