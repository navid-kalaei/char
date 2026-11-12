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
  isPrivate: false,
  privateChatsEnabled: false,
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

    fireEvent.click(first("Chat menu"));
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

  it("entering zen shows the strip with the name and a labelled exit that names the shortcut", async () => {
    // A user turn: before it the greeting row hands its pill to the opening picker (L3).
    renderRoom({ initialMessages: [...(props.initialMessages ?? []), { role: "user", content: "Hi." }, { role: "character", content: "Evening." }] });
    expect(screen.queryByTestId("zen-strip")).toBeNull();
    fireEvent.click(await waitFor(() => first("Zen mode")));
    const strip = await waitFor(() => screen.getByTestId("zen-strip"));
    expect(strip).toHaveTextContent(NAME);
    // The swipe pill stays on the last row only — the strip doesn't copy it.
    expect(screen.getAllByTestId("swipe-controls")).toHaveLength(1);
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

// Private chats (slice 1): the room is the same component, with the sinks off.
describe("a private chat room", () => {
  afterEach(() => {
    window.localStorage.clear();
  });
  const renderPrivate = (over: Partial<typeof props> = {}) =>
    renderRoom({ isPrivate: true, privateChatsEnabled: true, ...over });
  const fetchedUrls = () =>
    vi.mocked(fetch).mock.calls.map(([u]) => (typeof u === "string" ? u : String(u)));

  it("wears a lock and 'Private' beside the title (desktop and mobile headers)", async () => {
    renderPrivate({
      siblingChats: [
        { id: "u", shortId: "cht1", title: "Private chat", updatedAt: 1, isActive: true, isEmpty: true, preview: "", private: true },
      ],
    });
    await waitFor(() => first(/^Memory/));
    expect(screen.getAllByTestId("private-mark")).toHaveLength(2);
  });

  it("requests none of the sink routes: memory, lore, token count, images", async () => {
    renderPrivate();
    await waitFor(() => first(/^Memory/));
    const urls = fetchedUrls().join("\n");
    for (const sink of ["/memory", "/lore", "/api/tokens", "/api/images"]) {
      expect(urls).not.toContain(sink);
    }
  });

  it("Memory, Gallery and image mode stay visible but disabled, with the reason on tap", async () => {
    renderPrivate();
    const memoryDoor = await waitFor(() => first("Memory — off in private chats"));
    expect(memoryDoor).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(memoryDoor);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Off in private chats"));
    // Nothing opened.
    expect(memory()).not.toBeInTheDocument();

    const galleryDoor = first("Gallery — unavailable in private chats");
    expect(galleryDoor).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(galleryDoor);
    expect(gallery()).not.toBeInTheDocument();

    const [imageBtn] = screen.getAllByRole("button", { name: "Generate an image" });
    expect(imageBtn).toHaveAttribute("aria-disabled", "true");
    expect(imageBtn).toHaveAttribute("title", "Images aren’t available in private chats.");
    fireEvent.click(imageBtn as HTMLElement);
    expect(screen.queryByTestId("image-mode-draft")).toBeNull();
    expect(screen.queryByPlaceholderText(/Describe the image/i)).toBeNull();
  });

  it("shows the one-time line once; dismissing it is remembered in this browser", async () => {
    renderPrivate();
    const line = await waitFor(() => screen.getByText(/Private chats don’t use long-term memory\./));
    expect(line).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(screen.queryByText(/Private chats don’t use long-term memory\./)).toBeNull(),
    );
    expect(window.localStorage.getItem("char.private.noteSeen")).toBe("1");
    cleanup();
    renderPrivate();
    await waitFor(() => first(/^Memory/));
    expect(screen.queryByText(/Private chats don’t use long-term memory\./)).toBeNull();
  });

  it("the room renders without browser storage (the line just shows)", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    renderPrivate();
    expect(await waitFor(() => screen.getByText(/Private chats don’t use long-term memory\./))).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("does not offer a private start on a private chat, and a normal chat offers it only when enabled", async () => {
    renderPrivate();
    await waitFor(() => first(/^Memory/));
    expect(screen.queryByTestId("private-start")).toBeNull();
    cleanup();

    renderRoom({ privateChatsEnabled: true });
    expect(await waitFor(() => screen.getByTestId("private-start"))).toBeInTheDocument();
    cleanup();

    renderRoom({ privateChatsEnabled: false });
    await waitFor(() => first(/^Memory/));
    expect(screen.queryByTestId("private-start")).toBeNull();
  });

  const composerBox = () => screen.getByPlaceholderText(`Message ${NAME}…`);
  const sendDraft = (text: string) => {
    fireEvent.change(composerBox(), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  };
  const memoryPosts = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([u, init]) => String(u).includes("/memory") && init?.method !== undefined && init.method !== "GET");

  it.each(["(remember: she hates tea)", "(forget: tea)", "(scene: the docks)"])(
    "%s is intercepted, never sent, and says memory is off",
    async (verb) => {
      renderPrivate();
      await waitFor(() => first(/^Memory/));
      const before = vi.mocked(fetch).mock.calls.length;
      sendDraft(verb);
      expect(await screen.findByTestId("memory-verb-refused")).toHaveTextContent("Memory is off in private chats.");
      // Not appended as dialogue, no request of any kind (no chat turn, no memory write).
      expect(screen.queryByText(verb)).toBeNull();
      expect(vi.mocked(fetch).mock.calls.length).toBe(before);
      // The next keystroke clears the line.
      fireEvent.change(composerBox(), { target: { value: "h" } });
      expect(screen.queryByTestId("memory-verb-refused")).toBeNull();
    },
  );

  it("in a NORMAL chat the same verb writes to memory (so the private guard can fail)", async () => {
    renderRoom();
    await waitFor(() => first(/^Memory/));
    sendDraft("(remember: she hates tea)");
    await waitFor(() => expect(memoryPosts().length).toBe(1));
    expect(screen.queryByTestId("memory-verb-refused")).toBeNull();
  });

  const twoTurns = [
    { role: "character" as const, content: "The lamp turns." },
    { role: "user" as const, content: "Hello." },
    { role: "character" as const, content: "Evening." },
  ];
  const openFirstRowMenu = async () => {
    const [more] = await waitFor(() => screen.getAllByTestId("message-overflow"));
    fireEvent.click(more as HTMLElement);
  };

  it("the per-message menu offers Remember in a normal chat but not in a private one", async () => {
    renderRoom({ initialMessages: twoTurns });
    await openFirstRowMenu();
    expect(await screen.findByRole("menuitem", { name: /Remember/ })).toBeInTheDocument();
    cleanup();
    renderPrivate({ initialMessages: twoTurns });
    await openFirstRowMenu();
    await screen.findByRole("menuitem", { name: /Edit/ });
    expect(screen.queryByRole("menuitem", { name: /Remember/ })).toBeNull();
  });

  it("a normal chat is unchanged: memory is live and image mode opens", async () => {
    renderRoom();
    expect(await waitFor(() => first(/^Memory/))).not.toHaveAttribute("aria-disabled");
    expect(fetchedUrls().join("\n")).toContain("/memory");
    expect(screen.queryByTestId("private-mark")).toBeNull();
  });
});
