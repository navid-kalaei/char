// Audit S2: the character sheet lives in the room's ONE right-hand slot. Rendered
// through the real ChatPanel (network stubbed to never answer) so the test pins
// the wiring, not a copy of it: every sheet door replaces an open memory or
// gallery panel, and memory/gallery replace the sheet in turn.

import * as React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPanel } from "./chat-panel";
import type { Message } from "@/lib/chat/chat-message";
import type { KeyStatus } from "@/lib/private-chat/key-session";
import { sealText } from "@/lib/private-chat/crypto";
import { ENVELOPE_PREFIX, isEnvelope } from "@/lib/private-chat/envelope";
import { chatMessagesApi, chatSessionApi, privateChatBudgetApi, privateChatMessagesApi } from "@/lib/api-urls";
import type { StoredPrivateMessage } from "@/lib/private-chat/private-turn";

// The private-chat key session, controllable per test: `status`, and the chat
// key `dekFor` hands back (a real, non-extractable AES-GCM key).
const keys = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = { status: "unlocked" as KeyStatus, dek: null as CryptoKey | null };
  const dekFor = async () => {
    if (!state.dek) throw new Error("no key");
    return state.dek;
  };
  return Object.assign(state, {
    dekFor,
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    /** Change the status and notify subscribers, like the real session. */
    set(next: KeyStatus) {
      state.status = next;
      for (const l of listeners) l();
    },
  });
});
vi.mock("@/lib/private-chat/key-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/private-chat/key-session")>()),
  dekFor: keys.dekFor,
  usePrivateKeys: () => ({
    status: React.useSyncExternalStore(keys.subscribe, () => keys.status, () => keys.status),
    bindOwner: () => {},
    unlock: () => {},
    lockNow: () => {},
    getMasterKey: () => null,
    dekFor: keys.dekFor,
  }),
}));
// The UI agent's panels, stubbed: the room only decides WHEN they show.
vi.mock("@/components/private-chat/lock-panel", () => ({
  PrivateLockPanel: () => <div data-testid="lock-panel">locked</div>,
}));
vi.mock("@/components/private-chat/unlock-dialog", () => ({ PrivateUnlockDialog: () => null }));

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
  privateData: null,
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
  beforeEach(async () => {
    keys.status = "unlocked";
    keys.dek = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  });
  /** Seal plaintext messages the way the browser stored them (each under its
   *  own id), and render the room with that ciphertext as `privateData`. */
  const sealRoom = async (plain: Message[]): Promise<StoredPrivateMessage[]> =>
    Promise.all(
      plain.map(async (m, i) => {
        const id = `a0000000-0000-4000-8000-00000000000${i}`;
        const binding = { chatRef: props.chatRef, kind: "message" as const, messageId: id };
        if (!keys.dek) throw new Error("no key");
        return { id, role: m.role, content: await sealText(keys.dek, binding, m.content), at: 1 };
      }),
    );
  const renderPrivate = async (over: Partial<typeof props> = {}, plain?: Message[]) => {
    const stored = await sealRoom(plain ?? over.initialMessages ?? props.initialMessages);
    renderRoom({
      isPrivate: true,
      privateChatsEnabled: true,
      ...over,
      initialMessages: [],
      privateData: { wrappedDek: "enc:v2:k", stored, encryptedTitle: "", encryptedNote: "", createdAt: 1 },
    });
    // Mounted (the lazy panels resolved), decrypted and open before the test acts.
    await waitFor(() => first(/^Memory/));
    if (keys.status === "unlocked") {
      await waitFor(() => expect(screen.queryByTestId("private-skeleton")).toBeNull());
    }
    return stored;
  };
  const fetchedUrls = () =>
    vi.mocked(fetch).mock.calls.map(([u]) => (typeof u === "string" ? u : String(u)));

  it("wears a lock and 'Private' beside the title (desktop and mobile headers)", async () => {
    await renderPrivate({
      siblingChats: [
        { id: "u", shortId: "cht1", title: "Private chat", updatedAt: 1, isActive: true, isEmpty: true, preview: "", private: true },
      ],
    });
    await waitFor(() => first(/^Memory/));
    expect(screen.getAllByTestId("private-mark")).toHaveLength(2);
  });

  it("requests none of the sink routes: memory, lore, token count, images", async () => {
    await renderPrivate();
    await waitFor(() => first(/^Memory/));
    const urls = fetchedUrls().join("\n");
    for (const sink of ["/memory", "/lore", "/api/tokens", "/api/images"]) {
      expect(urls).not.toContain(sink);
    }
  });

  it("Memory, Gallery and image mode stay visible but disabled, with the reason on tap", async () => {
    await renderPrivate();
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
    await renderPrivate();
    const line = await waitFor(() => screen.getByText(/Private chats don’t use long-term memory\./));
    expect(line).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(screen.queryByText(/Private chats don’t use long-term memory\./)).toBeNull(),
    );
    expect(window.localStorage.getItem("char.private.noteSeen")).toBe("1");
    cleanup();
    await renderPrivate();
    await waitFor(() => first(/^Memory/));
    expect(screen.queryByText(/Private chats don’t use long-term memory\./)).toBeNull();
  });

  it("the room renders without browser storage (the line just shows)", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    await renderPrivate();
    expect(await waitFor(() => screen.getByText(/Private chats don’t use long-term memory\./))).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("does not offer a private start on a private chat, and a normal chat offers it only when enabled", async () => {
    await renderPrivate();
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
      await renderPrivate();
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
    await renderPrivate({ initialMessages: twoTurns });
    await openFirstRowMenu();
    await screen.findByRole("menuitem", { name: /Edit/ });
    expect(screen.queryByRole("menuitem", { name: /Remember/ })).toBeNull();
  });

  // ── slice 2: the room decrypts in the browser ───────────────────────────

  it("unknown key status: a neutral skeleton — neither the lock panel nor any text", async () => {
    keys.status = "unknown";
    await renderPrivate();
    expect(await screen.findByTestId("private-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("lock-panel")).toBeNull();
    expect(screen.queryByText("The lamp turns.")).toBeNull();
    expect(document.body.innerHTML).not.toContain(ENVELOPE_PREFIX);
  });

  it("locked: the lock panel replaces the messages; no decrypted text, no ciphertext; the header stays", async () => {
    keys.status = "locked";
    await renderPrivate({}, twoTurns);
    expect(await screen.findByTestId("lock-panel")).toBeInTheDocument();
    for (const m of twoTurns) expect(screen.queryByText(m.content)).toBeNull();
    expect(document.body.innerHTML).not.toContain(ENVELOPE_PREFIX);
    expect(composerBox()).toBeDisabled();
    expect(screen.getAllByTestId("private-mark")).toHaveLength(2);
  });

  it("unlocked: every message is decrypted and rendered", async () => {
    await renderPrivate({}, twoTurns);
    for (const m of twoTurns) expect(screen.getByText(m.content)).toBeInTheDocument();
    expect(screen.queryByTestId("lock-panel")).toBeNull();
    expect(document.body.innerHTML).not.toContain(ENVELOPE_PREFIX);
    expect(composerBox()).not.toBeDisabled();
  });

  it("locking an OPEN room takes every decrypted word out of the DOM and shows the lock panel", async () => {
    await renderPrivate({}, twoTurns);
    for (const m of twoTurns) expect(screen.getByText(m.content)).toBeInTheDocument();
    act(() => keys.set("locked"));
    expect(await screen.findByTestId("lock-panel")).toBeInTheDocument();
    for (const m of twoTurns) expect(document.body.textContent).not.toContain(m.content);
    expect(document.body.innerHTML).not.toContain(ENVELOPE_PREFIX);
  });

  it("an opener stored with {{char}} / {{user}} renders with the names resolved — first message and alternate", async () => {
    if (!keys.dek) throw new Error("no key");
    const opener = "a0000000-0000-4000-8000-0000000000aa";
    const binding = { chatRef: props.chatRef, kind: "message" as const, messageId: opener };
    const swipes = await Promise.all(
      ["{{char}} trims the wick for {{user}}.", "{{user}}, it's {{char}}. Rain again."].map((t) =>
        sealText(keys.dek as CryptoKey, binding, t),
      ),
    );
    renderRoom({
      isPrivate: true,
      initialMessages: [],
      userName: "Nav",
      privateData: {
        wrappedDek: "enc:v2:k",
        stored: [{ id: opener, role: "character", content: swipes[0] ?? "", swipes, swipeId: 0 }],
        encryptedTitle: "",
        encryptedNote: "",
        createdAt: 1,
      },
    });
    expect(await screen.findByText(`${NAME} trims the wick for Nav.`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Opening 2 of 2" }));
    expect(await screen.findByText(`Nav, it's ${NAME}. Rain again.`)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\{\{(char|user)\}\}/);
  });

  it("a message that does not decrypt is a placeholder in its place, and the room says so once", async () => {
    const stored = await sealRoom(twoTurns);
    const [first, second, third] = stored;
    if (!first || !second || !third || !keys.dek) throw new Error("setup");
    // Sealed for a DIFFERENT message: authenticates nowhere else.
    const moved = { ...second, content: third.content };
    renderRoom({
      isPrivate: true,
      privateData: { wrappedDek: "enc:v2:k", stored: [first, moved, third], encryptedTitle: "", encryptedNote: "", createdAt: 1 },
      initialMessages: [],
    });
    expect(await screen.findByTestId("undecryptable-message")).toHaveTextContent("This message couldn’t be decrypted.");
    expect(screen.getByText("Evening.")).toBeInTheDocument();
    expect(screen.getByText(/1 message in this chat couldn’t be decrypted/)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(ENVELOPE_PREFIX);
  });

  describe("a private turn through the real room", () => {
    const CHAT = props.chatRef;
    type Sent = { url: string; method: string; body: Record<string, unknown> | undefined };
    let sent: Sent[] = [];
    let failStore: (n: number) => boolean = () => false;
    beforeEach(() => {
      sent = [];
      failStore = () => false;
      let stores = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = init?.method ?? "GET";
          const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
          sent.push({ url, method, body });
          if (url === privateChatBudgetApi(CHAT)) {
            return Response.json({
              model: "m",
              contextWindow: 8000,
              inputBudgetTokens: 1000,
              charsPerTokenCeiling: 8,
              maxTranscriptMessages: 5000,
              maxTranscriptChars: 100000,
            });
          }
          if (url === privateChatMessagesApi(CHAT)) {
            return failStore(++stores)
              ? Response.json({ error: "down" }, { status: 500 })
              : Response.json({ appended: 1 }, { status: 201 });
          }
          if (url === chatMessagesApi(CHAT)) return new Response("The tide is in.");
          if (url === chatSessionApi(CHAT) && method === "PATCH") return Response.json({});
          return new Promise<Response>(() => {});
        }),
      );
    });
    // The chat's own writes and turns (not the budget read, the derived-title
    // PATCH beside the turn, or analytics).
    const relevant = () =>
      sent.filter((c) => c.url === privateChatMessagesApi(CHAT) || c.url === chatMessagesApi(CHAT));
    const stored = (c: Sent | undefined) => (c?.body?.messages as { id: string; content: string }[] | undefined)?.[0];

    it("stores the sealed user message, THEN runs the turn on plaintext, THEN stores the sealed reply", async () => {
      await renderPrivate();
      sendDraft("Is the light on?");
      expect(await screen.findByText("The tide is in.")).toBeInTheDocument();
      await waitFor(() => expect(relevant()).toHaveLength(3));
      const [userWrite, turn, replyWrite] = relevant();
      expect([userWrite?.url, turn?.url, replyWrite?.url]).toEqual([
        privateChatMessagesApi(CHAT),
        chatMessagesApi(CHAT),
        privateChatMessagesApi(CHAT),
      ]);
      expect(isEnvelope(stored(userWrite)?.content)).toBe(true);
      expect(turn?.body).toMatchObject({
        mode: "reply",
        transcript: [
          { role: "character", content: "The lamp turns." },
          { role: "user", content: "Is the light on?" },
        ],
      });
      expect(turn?.body).not.toHaveProperty("message");
      expect(JSON.stringify(turn?.body)).not.toContain(ENVELOPE_PREFIX);
      expect(stored(replyWrite)?.id).toBe(turn?.body?.replyMessageId);
      expect(isEnvelope(stored(replyWrite)?.content)).toBe(true);
    });

    it("a user message that cannot be stored is never sent: the draft comes back with an inline error", async () => {
      failStore = () => true;
      await renderPrivate();
      sendDraft("Is the light on?");
      expect(await screen.findByText(/Couldn’t save your message, so it wasn’t sent/)).toBeInTheDocument();
      expect(sent.some((c) => c.url === chatMessagesApi(CHAT))).toBe(false);
      await waitFor(() => expect(composerBox()).toHaveValue("Is the light on?"));
      expect(screen.queryByText("Is the light on?", { selector: "p, div" })).toBeNull();
    });

    it("a reply that cannot be stored stays, marked Not saved; Retry re-stores it without a new turn", async () => {
      failStore = (n) => n === 2;
      await renderPrivate();
      sendDraft("Is the light on?");
      expect(await screen.findByTestId("unsaved-marker")).toHaveTextContent("Not saved.");
      expect(screen.getByText("The tide is in.")).toBeInTheDocument();
      const turns = () => sent.filter((c) => c.url === chatMessagesApi(CHAT)).length;
      expect(turns()).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(screen.queryByTestId("unsaved-marker")).toBeNull());
      const writes = sent.filter((c) => c.url === privateChatMessagesApi(CHAT));
      expect(writes).toHaveLength(3);
      expect(stored(writes[2])?.id).toBe(stored(writes[1])?.id);
      expect(turns()).toBe(1);
    });
  });

  it("a normal chat is unchanged: memory is live and image mode opens", async () => {
    renderRoom();
    expect(await waitFor(() => first(/^Memory/))).not.toHaveAttribute("aria-disabled");
    expect(fetchedUrls().join("\n")).toContain("/memory");
    expect(screen.queryByTestId("private-mark")).toBeNull();
  });
});
