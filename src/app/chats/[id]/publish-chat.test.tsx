// The chat publish prerequisites are a checklist INSIDE the confirm, with a
// door for each unmet row — not a separate gate screen. Pinned: a private
// character gets a "Publish it" door (it used to have none, so the chat was
// unpublishable from here), the door runs the character flow in place and
// flips the row ✓, the CTA stays muted until both rows are ✓, and an honest
// "blocked" reason (older snapshot / deleted) renders without a door.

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
  characterPublic: true,
  characterPublish: null,
  persona,
  publisher: { name: "Nav", handle: "nav" },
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

const publishCta = () => screen.getByRole("button", { name: /^publish$/i });
const agree = () =>
  fireEvent.click(screen.getByRole("checkbox", { name: /I understand publishing is permanent/i }));

describe("ChatPublishModals — prerequisites inside the confirm", () => {
  it("everything public: straight to the confirm, no checklist, CTA lights on agree", () => {
    mount();
    expect(screen.getByText(/publish this chat — permanently/i)).toBeInTheDocument();
    expect(screen.queryByText(/before it goes live/i)).toBeNull();
    agree();
    expect(publishCta()).toBeEnabled();
  });

  it("a private character gets a door; the CTA stays muted until it's resolved", async () => {
    apiSend.mockResolvedValueOnce({ publicId: "c1", seq: 1, url: "/c/c1/suki" });
    mount({ characterPublic: false, characterPublish: characterDoor });
    expect(screen.getByText(/before it goes live/i)).toBeInTheDocument();
    expect(screen.getByText(/character isn't public/i)).toBeInTheDocument();
    agree();
    expect(publishCta()).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /publish it/i }));
    // The character flow, in place.
    expect(screen.getByText(/publish this character — permanently/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /I understand publishing is permanent/i }));
    fireEvent.click(screen.getByRole("button", { name: /^publish character$/i }));

    // Back on the confirm with the row ✓ and the CTA available.
    await waitFor(() => expect(screen.getByText(/character is public/i)).toBeInTheDocument());
    expect(apiSend).toHaveBeenCalledTimes(1);
    agree();
    expect(publishCta()).toBeEnabled();
  });

  it("a blocked character says why and offers no door", () => {
    mount({
      characterPublic: false,
      characterPublish: { kind: "blocked", reason: "This chat is pinned to an older version of Suki." },
    });
    expect(screen.getByText(/pinned to an older version/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /publish it/i })).toBeNull();
    agree();
    expect(publishCta()).toBeDisabled();
  });

  it("a private persona gets its door too, on the same screen", () => {
    mount({ persona: { ...persona, publishedSeq: null } });
    expect(screen.getByText(/persona isn't published/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /publish it/i })).toBeInTheDocument();
    agree();
    expect(publishCta()).toBeDisabled();
  });
});
