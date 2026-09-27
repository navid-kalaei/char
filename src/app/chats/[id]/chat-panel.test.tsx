// Audit S2: the character sheet lives in the room's ONE right-hand slot. Rendered
// through the real ChatPanel (network stubbed to never answer) so the test pins
// the wiring, not a copy of it: every sheet door replaces an open memory or
// gallery panel, and memory/gallery replace the sheet in turn.

import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    desire: undefined,
    lorebooks: [],
    origin: undefined,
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
    speakerName: "Nav",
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

function renderRoom(over: Partial<typeof props> = {}) {
  render(
    <React.Suspense fallback={null}>
      <ChatPanel {...props} {...over} />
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
    expect(screen.getByTestId("slot-wrapper")).toHaveClass("xl:pr-[340px]");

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
    expect(screen.getByTestId("slot-wrapper")).not.toHaveClass("xl:pr-[340px]");
    expect(memory()).not.toBeInTheDocument();
    expect(gallery()).not.toBeInTheDocument();
  });
});

// Audit Z5/Z6/A4: zen's one strip of chrome and the cinematic backdrop. The
// strip carries the way out and the last reply's swipe pill, so a reader never
// leaves zen to regenerate; the cinematic flag is persisted beside the zen flag
// and its backdrop mounts only while BOTH are on.
describe("zen reading surface (audit Z5/Z6/A4)", () => {
  afterEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-zen");
  });

  it("entering zen shows the strip with the name, the swipe pill and a labelled exit that names the shortcut", async () => {
    // A user turn: before it the greeting row hands its pill to the opening picker (L3).
    renderRoom({ initialMessages: [...(props.initialMessages ?? []), { role: "user", content: "Hi." }, { role: "character", content: "Evening." }] });
    expect(screen.queryByTestId("zen-strip")).toBeNull();
    fireEvent.click(await waitFor(() => first("Zen mode")));
    const strip = await waitFor(() => screen.getByTestId("zen-strip"));
    expect(strip).toHaveTextContent(NAME);
    // The last message is a character reply, so the pill rides the strip too
    // (the transcript's own copy makes two).
    expect(screen.getAllByTestId("swipe-controls")).toHaveLength(2);
    const exit = screen.getByTestId("zen-exit");
    expect(exit).toHaveAccessibleName("Exit zen mode");
    expect(exit).toHaveAttribute("title", expect.stringMatching(/Esc or Ctrl\/⌘ \./));
    fireEvent.click(exit);
    await waitFor(() => expect(screen.queryByTestId("zen-strip")).toBeNull());
    expect(document.documentElement.hasAttribute("data-zen")).toBe(false);
  });

  it.each(["row-avatar", "row-name"])("a reply's %s opens the character sheet", async (testId) => {
    renderRoom();
    const [door] = await waitFor(() => screen.getAllByTestId(testId));
    if (!door) throw new Error(`no ${testId}`);
    expect(door).toHaveAccessibleName(`${NAME} — view character sheet`);
    expect(sheet()).not.toBeInTheDocument();
    fireEvent.click(door);
    await waitFor(() => expect(sheet()).toBeInTheDocument());
  });

  it("the strip's name opens the character sheet — zen hides the header, so it is the only door", async () => {
    renderRoom();
    fireEvent.click(await waitFor(() => first("Zen mode")));
    const name = await waitFor(() => screen.getByTestId("zen-name"));
    expect(name).toHaveAccessibleName(`${NAME} — view character sheet`);
    expect(sheet()).not.toBeInTheDocument();
    fireEvent.click(name);
    await waitFor(() => expect(sheet()).toBeInTheDocument());
  });

  it("the strip names the persona — zen hides the 'Speaking as' hint row", async () => {
    renderRoom({ personaName: "Mara" });
    fireEvent.click(await waitFor(() => first("Zen mode")));
    expect(await waitFor(() => screen.getByTestId("zen-name"))).toHaveTextContent(`${NAME} · as Mara`);
  });

  it("the cinematic toggle is off by default, persists, and mounts the backdrop only inside zen", async () => {
    renderRoom();
    fireEvent.click(await waitFor(() => first("Zen mode")));
    const toggle = await waitFor(() => screen.getByTestId("zen-cinematic"));
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("zen-cinematic-backdrop")).toBeNull();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByTestId("zen-cinematic-backdrop")).toHaveAttribute("src", props.avatarPath);
    expect(window.localStorage.getItem("char.chat.zen.cinematic")).toBe("true");

    // Leaving zen drops the backdrop but keeps the choice for next time.
    fireEvent.click(screen.getByTestId("zen-exit"));
    await waitFor(() => expect(screen.queryByTestId("zen-cinematic-backdrop")).toBeNull());
    expect(window.localStorage.getItem("char.chat.zen.cinematic")).toBe("true");
  });
});

// Audit T5/K1/K3: the first turn and the composer. Starters and the opening
// picker only exist before the user's first turn and never send; the keyboard
// hint retires after one send in this browser; a draft survives image mode.
describe("first turn and composer (audit T5/K1/K3)", () => {
  afterEach(() => {
    window.localStorage.clear();
  });
  const composer = () => screen.getByPlaceholderText(`Message ${NAME}…`);

  it("before the first turn: the opening picker swaps the greeting without sending", async () => {
    renderRoom({ alternateGreetings: ["The fog rolls in."] });
    const starters = await waitFor(() => screen.getByTestId("empty-chat-starters"));
    const second = within(starters).getByRole("button", { name: "Opening 2 of 2" });
    expect(within(starters).getByRole("button", { name: "Opening 1 of 2" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(second);
    await waitFor(() => expect(second).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getAllByText("The fog rolls in.").length).toBeGreaterThan(0);
    // Not sent: still no user turn, so the picker is still offered.
    expect(screen.getByTestId("empty-chat-starters")).toBeInTheDocument();
  });

  it("the greeting row drops its swipe pill while the opening picker shows, and gets it back after a user turn (L3)", async () => {
    renderRoom({ alternateGreetings: ["The fog rolls in."] });
    await waitFor(() => screen.getByTestId("empty-chat-starters"));
    expect(screen.queryByTestId("swipe-controls")).toBeNull();
    // The zen strip carries the same pill as the last row, so it yields too (S10 leftover).
    fireEvent.click(await waitFor(() => first("Zen mode")));
    await waitFor(() => screen.getByTestId("zen-strip"));
    expect(screen.queryByTestId("swipe-controls")).toBeNull();
    fireEvent.click(screen.getByTestId("zen-exit"));
    await waitFor(() => expect(screen.queryByTestId("zen-strip")).toBeNull());
    cleanup();

    renderRoom({
      alternateGreetings: ["The fog rolls in."],
      initialMessages: [
        { role: "character", content: "The lamp turns." },
        { role: "user", content: "Hello." },
        { role: "character", content: "Evening." },
      ],
    });
    await waitFor(() => first(/^Memory/));
    expect(screen.queryByTestId("empty-chat-starters")).toBeNull();
    expect(screen.getAllByTestId("swipe-controls")).toHaveLength(1);
  });

  it("no opening picker without alternate greetings", async () => {
    renderRoom();
    await waitFor(() => first(/^Memory/));
    expect(screen.queryByTestId("empty-chat-starters")).toBeNull();
  });

  it("is absent when the chat already has a user turn", async () => {
    renderRoom({
      initialMessages: [
        { role: "character", content: "The lamp turns." },
        { role: "user", content: "Hello." },
        { role: "character", content: "Evening." },
      ],
    });
    await waitFor(() => first(/^Memory/));
    expect(screen.queryByTestId("empty-chat-starters")).toBeNull();
  });

  it("the keyboard hint shows until the first send, then stays gone for this browser", async () => {
    renderRoom();
    await waitFor(() => expect(screen.getByText(/to send/)).toBeInTheDocument());
    fireEvent.change(composer(), { target: { value: "Hello." } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(screen.queryByText(/to send/)).toBeNull());
    expect(window.localStorage.getItem("char.chat.sentOnce")).toBe("true");
  });

  it("image mode shows the chat draft greyed above the bar, and Esc restores it exactly", async () => {
    renderRoom();
    const draft = "  I lean on the rail.\nAnd wait.  ";
    fireEvent.change(await waitFor(() => composer()), { target: { value: draft } });
    const [imageButton] = screen.getAllByRole("button", { name: "Generate an image" });
    if (!imageButton) throw new Error("no image button");
    fireEvent.click(imageButton);
    const shown = await waitFor(() => screen.getByTestId("image-mode-draft"));
    expect(shown).toHaveTextContent("I lean on the rail.");
    expect(screen.queryByPlaceholderText(`Message ${NAME}…`)).toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(composer()).toHaveValue(draft));
    expect(screen.queryByTestId("image-mode-draft")).toBeNull();
  });
});
