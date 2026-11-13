import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatListRow } from "./chat-list-row";
import type { ChatRow } from "@/lib/chat/chat-list-row";
import type { CharacterPeekData } from "@/components/discover/character-peek";
import { characterPeekApi } from "@/lib/api-urls";
import { chatUrl } from "@/lib/app-urls";
import { sealText } from "@/lib/private-chat/crypto";

// The avatar and the character's name open the character's peek (fetched on
// open); every other part of the row is still the chat's link. A failed load
// is its own state with a retry — never an empty profile.

const api = vi.hoisted(() => ({
  apiGet: vi.fn<(url: string) => Promise<unknown>>(),
}));
vi.mock("@/lib/api-client", () => ({ apiGet: api.apiGet, apiSend: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/chat-actions", () => ({ ChatActions: () => null }));
// The private-chat key session, controllable per test (a real AES-GCM chat key).
const keys = vi.hoisted(() => {
  const state = { status: "locked" as "unknown" | "locked" | "unlocked", dek: null as CryptoKey | null };
  const dekFor = async () => {
    if (!state.dek) throw new Error("no key");
    return state.dek;
  };
  return Object.assign(state, { dekFor });
});
vi.mock("@/lib/private-chat/key-session", () => ({
  usePrivateKeys: () => ({ status: keys.status, dekFor: keys.dekFor }),
}));

const row: ChatRow = {
  characterRef: "astrid-ref",
  chatRef: "chat-ref",
  characterName: "Astrid",
  characterAvatar: "",
  title: "By the lighthouse",
  preview: "hello",
  messageCount: 4,
  updatedAt: 0,
  activityAt: 0,
  activityLabel: "now",
  activityTitle: "now",
  isActive: false,
  isEmpty: false,
  archived: false,
  private: false,
  published: null,
};

const peek: CharacterPeekData = {
  name: "Astrid",
  characterRef: "astrid-ref",
  avatarPath: "",
  traits: [],
  tags: [],
  description: "A keeper of the northern light.",
  personality: "",
  scenario: "",
  saved: true,
  href: chatUrl("astrid-ref"),
};

function renderRow() {
  return render(
    // A fresh cache per test: SWR would otherwise serve the last test's answer.
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <ul>
        <ChatListRow row={row} sort="recent" />
      </ul>
    </SWRConfig>,
  );
}

afterEach(() => {
  cleanup();
  api.apiGet.mockReset();
});

describe("ChatListRow character peek", () => {
  it("keeps the rest of the row as the chat link, outside of which sit the peek triggers", () => {
    renderRow();
    const link = screen.getByRole("link", { name: "By the lighthouse" });
    expect(link.getAttribute("href")).toBe(chatUrl("astrid-ref", "chat-ref"));
    for (const trigger of screen.getAllByRole("button", { name: /Astrid/ })) {
      expect(trigger.closest("a")).toBeNull();
    }
    expect(api.apiGet).not.toHaveBeenCalled();
  });

  it.each([
    ["the name", () => screen.getByRole("button", { name: "Astrid" })],
    ["the avatar", () => screen.getByRole("button", { name: "About Astrid" })],
  ])("clicking %s opens the peek with the character's profile", async (_label, trigger) => {
    api.apiGet.mockResolvedValue(peek);
    renderRow();
    fireEvent.click(trigger());
    expect(await screen.findByText("A keeper of the northern light.")).toBeTruthy();
    expect(api.apiGet).toHaveBeenCalledWith(characterPeekApi("astrid-ref"), expect.anything());
    expect(screen.getByRole("link", { name: /Continue chatting/ }).getAttribute("href")).toBe(chatUrl("astrid-ref"));
  });

  it("a failed load says so with a retry, and the retry fills the profile in", async () => {
    api.apiGet.mockRejectedValueOnce(new Error("down")).mockResolvedValue(peek);
    renderRow();
    fireEvent.click(screen.getByRole("button", { name: "Astrid" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn’t load");
    expect(screen.queryByText("A keeper of the northern light.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText("A keeper of the northern light.")).toBeTruthy());
  });
});

describe("ChatListRow, private chat", () => {
  const privateRow: ChatRow = { ...row, private: true, title: "Private chat", preview: "" };
  const renderPrivate = (over: Partial<ChatRow> = {}) =>
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <ul>
          <ChatListRow row={{ ...privateRow, ...over }} sort="recent" />
        </ul>
      </SWRConfig>,
    );

  it("shows the label and the character, a lock badge, and NO preview line", () => {
    renderPrivate();
    expect(screen.getByRole("link", { name: "Private chat" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Astrid" })).toBeTruthy();
    expect(screen.getByText("private")).toBeTruthy();
    // Not even the empty-chat placeholder: it would claim something about content.
    expect(screen.queryByText("No messages yet.")).toBeNull();
  });

  it("never wears the published chip, even if a stale row carried a publication", () => {
    renderPrivate({
      published: {
        url: "/s/x",
        anonymous: false,
        viewCount: 1,
        forkCount: 0,
        reactionCount: 0,
      },
    });
    expect(screen.queryByText("published")).toBeNull();
    expect(screen.queryByText("View public")).toBeNull();
  });

  it("a normal row keeps its preview and has no lock badge", () => {
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <ul>
          <ChatListRow row={row} sort="recent" />
        </ul>
      </SWRConfig>,
    );
    expect(screen.getByText("hello")).toBeTruthy();
    expect(screen.queryByText("private")).toBeNull();
  });
});

describe("ChatListRow, private chat title (decrypted in the browser)", () => {
  const privateRow: ChatRow = { ...row, private: true, title: "Private chat", preview: "", wrappedDek: "enc:v2:k" };
  const show = (over: Partial<ChatRow>) =>
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <ul>
          <ChatListRow row={{ ...privateRow, ...over }} sort="recent" />
        </ul>
      </SWRConfig>,
    );
  const sealed = async (chatRef: string, title: string) => {
    keys.dek = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    return sealText(keys.dek, { chatRef, kind: "title" }, title);
  };

  it("unlocked: shows the decrypted title, never a preview", async () => {
    keys.status = "unlocked";
    show({ encryptedTitle: await sealed("chat-ref", "Storm night") });
    expect(await screen.findByRole("link", { name: "Storm night" })).toBeTruthy();
    expect(screen.queryByText("No messages yet.")).toBeNull();
  });

  it.each(["locked", "unknown"] as const)("%s: the fixed label, the ciphertext never shown", async (status) => {
    const encryptedTitle = await sealed("chat-ref", "Storm night");
    keys.status = status;
    show({ encryptedTitle });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole("link", { name: "Private chat" })).toBeTruthy();
    expect(screen.queryByText("Storm night")).toBeNull();
    expect(document.body.innerHTML).not.toContain("enc:v2:");
  });

  it("unlocked but untitled, or a title that does not open: the fixed label", async () => {
    keys.status = "unlocked";
    show({ encryptedTitle: "" });
    expect(screen.getByRole("link", { name: "Private chat" })).toBeTruthy();
    cleanup();
    // Sealed for ANOTHER chat: does not authenticate for this row.
    show({ encryptedTitle: await sealed("other-ref", "Storm night") });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole("link", { name: "Private chat" })).toBeTruthy();
    expect(screen.queryByText("Storm night")).toBeNull();
  });
});
