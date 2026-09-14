// Audit S2: the character sheet lives in the room's ONE right-hand slot. Rendered
// through the real ChatPanel (network stubbed to never answer) so the test pins
// the wiring, not a copy of it: every sheet door replaces an open memory or
// gallery panel, and memory/gallery replace the sheet in turn.

import * as React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPanel } from "./chat-panel";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/chats/k8u8tjrpe38j",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// next/dynamic needs Next's loader runtime; React.lazy is the same contract.
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType>) =>
    React.lazy(() => loader().then((C) => ({ default: C }))),
}));

const NAME = "Sander Yeo";

const props: React.ComponentProps<typeof ChatPanel> = {
  characterDeleted: false,
  characterId: "00000000-0000-0000-0000-000000000001",
  characterRef: "k8u8tjrpe38j",
  cardId: "card1",
  newerSnapshotAvailable: false,
  upstreamUpdate: null,
  pinnedVersion: null,
  currentVersion: null,
  chatId: "00000000-0000-0000-0000-000000000002",
  chatRef: "cht1",
  replyTokens: { override: null, default: 0 },
  characterName: NAME,
  avatarPath: "/api/avatars/sander.png",
  avatarFocalY: null,
  shortDescription: "Keeps the light",
  tags: ["lighthouse-keeper"],
  sheet: {
    name: NAME,
    avatarPath: "/api/avatars/sander.png",
    tags: ["lighthouse-keeper"],
    description: "Keeps the light at Skerry Point.",
    personality: "",
    scenario: "Letter 848 arrived.",
    lorebooks: [],
    editHref: "/characters/k8u8tjrpe38j/edit",
  },
  firstMessage: "The lamp turns.",
  alternateGreetings: [],
  personas: [],
  activePersonaId: null,
  personaName: null,
  userName: "you",
  initialMessages: [{ role: "character", content: "The lamp turns." }],
  summary: "",
  siblingChats: [],
  connection: {
    profiles: [],
    activeProfileId: "default",
    activeSource: "char",
    activeSourceLabel: "Char",
    activeModel: "char-deep",
    activeModelName: "Char Deep",
    favorites: [],
    recents: [],
  },
  insufficientCreditNoByok: false,
  publish: {
    chatId: "00000000-0000-0000-0000-000000000002",
    characterName: NAME,
    characterAvatar: "/api/avatars/sander.png",
    previewMessages: [],
    visibleMessageCount: 1,
    characterPublic: true,
    characterPublish: null,
    persona: null,
    publisher: { name: "QA", handle: null },
    published: null,
  },
  forkedFrom: null,
};

const sheet = () => screen.queryByRole("dialog", { name: `${NAME} — character sheet` });
const memory = () => screen.queryByRole("dialog", { name: "Memory" });
const gallery = () => screen.queryByRole("dialog", { name: `${NAME} — gallery` });
// jsdom applies no CSS, so the desktop and mobile twins both render: take the first.
const first = (name: string | RegExp) => {
  const [el] = screen.getAllByRole("button", { name });
  if (!el) throw new Error(`no button ${String(name)}`);
  return el;
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  // jsdom has no layout: the transcript's stick-to-bottom scroll is a no-op here.
  Element.prototype.scrollTo = () => {};
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function renderRoom() {
  render(
    <React.Suspense fallback={null}>
      <ChatPanel {...props} />
    </React.Suspense>
  );
}

describe("the right-hand slot holds the character sheet (audit S2)", () => {
  it("the portrait opens the sheet in place of an open memory panel, and memory replaces it back", async () => {
    renderRoom();
    fireEvent.click(await waitFor(() => first(/^Memory/)));
    await waitFor(() => expect(memory()).toBeInTheDocument());

    fireEvent.click(first(`${NAME} — view character sheet`));
    await waitFor(() => expect(sheet()).toBeInTheDocument());
    expect(memory()).not.toBeInTheDocument();
    // The conversation reflows beside the slot on desktop instead of under it.
    expect(screen.getByTestId("slot-wrapper")).toHaveClass("lg:pr-[340px]");

    fireEvent.click(first(/^Memory/));
    await waitFor(() => expect(memory()).toBeInTheDocument());
    expect(sheet()).not.toBeInTheDocument();
  });

  it("the About pill opens the sheet in place of an open gallery", async () => {
    renderRoom();
    fireEvent.click(await waitFor(() => first(/^Gallery/)));
    await waitFor(() => expect(gallery()).toBeInTheDocument());

    fireEvent.click(first(`About ${NAME}`));
    await waitFor(() => expect(sheet()).toBeInTheDocument());
    expect(gallery()).not.toBeInTheDocument();
  });

  it("the ⋯ 'About' row opens the sheet (never toggles it shut), and ✕ empties the slot", async () => {
    renderRoom();
    fireEvent.click(await waitFor(() => first(`${NAME} — view character sheet`)));
    await waitFor(() => expect(sheet()).toBeInTheDocument());

    // Radix opens a menu on pointerdown/keydown, not click.
    fireEvent.keyDown(first("Chat menu"), { key: "Enter" });
    const row = document.querySelector<HTMLElement>('[data-attr="chat:about"]');
    expect(row).toHaveTextContent(`About ${NAME}`);
    if (row) fireEvent.click(row);
    await waitFor(() => expect(document.querySelector('[data-attr="chat:about"]')).toBeNull());
    expect(sheet()).toBeInTheDocument();

    const s = sheet();
    if (!s) throw new Error("sheet missing");
    const [close] = screen.getAllByRole("button", { name: "Close" }).filter((b) => s.contains(b));
    if (!close) throw new Error("no close");
    fireEvent.click(close);
    expect(sheet()).not.toBeInTheDocument();
    expect(screen.getByTestId("slot-wrapper")).not.toHaveClass("lg:pr-[340px]");
    expect(memory()).not.toBeInTheDocument();
    expect(gallery()).not.toBeInTheDocument();
  });
});
