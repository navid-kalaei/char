// What the scene-derived prompt is actually built FROM (entry points 2a).
//
// This is the only non-trivial pure logic in image mode, and it decides what a
// metered task gets spent on: too little and the prompt is generic, the wrong
// turns and it visualises a moment the user has already left behind. Both
// failure modes are silent in the UI, so they're pinned here.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ImageModeButton, isSceneSetting, sceneFrom, useChatImageMode } from "./chat-image-mode";
import type { Message } from "@/lib/chat/chat-message";
import type { GeneratedImageView } from "@/lib/validators";

const turn = (role: Message["role"], content: string): Message => ({ role, content });

describe("sceneFrom", () => {
  it("labels speakers and keeps the excerpt in chat order", () => {
    const scene = sceneFrom(
      [turn("character", "She looks up."), turn("user", "I sit down.")],
      "Mrs Graves",
      "Alex",
    );
    expect(scene).toBe("Mrs Graves: She looks up.\n\nAlex: I sit down.");
  });

  it("keeps the NEWEST turns, not the oldest — the moment is the tail", () => {
    const many = Array.from({ length: 20 }, (_, i) => turn("character", `line ${i}`));
    const scene = sceneFrom(many, "C", "U");
    expect(scene).toContain("line 19");
    expect(scene).not.toContain("line 0\n");
  });

  it("skips hidden and empty turns (hidden is invisible to the model too)", () => {
    const scene = sceneFrom(
      [{ ...turn("character", "secret"), hidden: true }, turn("user", "  "), turn("character", "shown")],
      "C",
      "U",
    );
    expect(scene).toBe("C: shown");
  });

  it("is empty when there is nothing to visualise (the wand stays disabled)", () => {
    expect(sceneFrom([], "C", "U")).toBe("");
  });
});

// ── the moment nudge's trigger (2b) ─────────────────────────────────────────
// The throttle and the snooze are visible to the user the moment they misfire;
// the CUE test is the silent one — too loose and the pill nags every turn, too
// tight and the feature never appears at all.

describe("isSceneSetting", () => {
  it("fires on a turn that sets place, light and action together", () => {
    expect(
      isSceneSetting(
        "She shrugs off the grey cardigan and pins her hair up, the evening rain streaking the tall windows behind her desk.",
      ),
    ).toBe(true);
  });

  it("does not fire on dialogue", () => {
    expect(isSceneSetting('"Eyes on your work," she says, not looking up at you.')).toBe(false);
  });

  it("does not fire on a single cue family, however long", () => {
    expect(
      isSceneSetting(
        "The kitchen, the hallway, the bedroom, the balcony and the garden were all part of the house she had grown up in and never once thought about leaving.",
      ),
    ).toBe(false);
  });

  it("does not fire on a short line even with cues", () => {
    expect(isSceneSetting("She leans on the window.")).toBe(false);
  });
});

// ── batch identity (2c) ─────────────────────────────────────────────────────
// A result card IS its batch key: `pending[key]` sizes its skeleton row and
// `onDelivered(image, key)` decides which card an arriving image lands in. The
// key used to be `${useId()}-${batches.length}` — read from state, so it is
// whatever the last COMMIT left there, and two things fell out of that. Both
// show up as a card holding tiles that are not its own:
//   • two Generate presses inside ONE React batch mint the SAME key — one
//     identity for two cards, so every delivery renders in both and the pending
//     count is doubled (8 skeletons for 4 in-flight images);
//   • `reset()` (the chat switch) empties `batches`, so the next batch re-mints
//     `…-0` while the previous chat's generations are still in flight — and
//     they deliver into it, putting another character's image in the card.
// The fix is a monotonic per-mount counter: a key is never reused, so a late
// delivery has nowhere wrong to land.

const apiSend = vi.fn();

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

const MODEL = {
  id: "realistic",
  name: "Realistic",
  hintTag: "photorealistic",
  tier: "ultra" as const,
  priceMicroPerImage: 20_000,
  explicitCapable: true,
  promptFormat: "booru" as const,
};

/** The roster the mocked query answers with — `undefined` = still loading. */
let rosterData: { models: (typeof MODEL)[] } | undefined = { models: [MODEL] };

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string | null) => ({
    data:
      key == null
        ? undefined
        : key.includes("models")
          ? rosterData
          : { availableMicro: 50_000_000, availableUsd: 50 },
    error: undefined,
    isLoading: false,
    mutate: vi.fn(() => Promise.resolve(undefined)),
  }),
}));

// The wand owns its own suite; here it only has to not derive a prompt.
vi.mock("@/components/generate-wand", () => ({
  useGenerateWand: () => ({ trigger: null, panel: null, recordOutcome: vi.fn() }),
}));

const onBatch = vi.fn();

const THREAD: Message[] = [
  turn("character", "She leans on the window, rain streaking the glass."),
  turn("user", "I sit down."),
];

const CHAT_REF = "chat1";

/** A gallery row as the list API returns it — anchored in THIS chat unless told otherwise. */
function galleryRow(n: number, over: Partial<GeneratedImageView> = {}): GeneratedImageView {
  const d = delivered(n);
  return {
    id: d.id,
    hash: d.hash,
    url: d.url,
    tileUrl: `${d.url}?tile=1`,
    viewUrl: `${d.url}?view=1`,
    modelId: MODEL.id,
    modelName: MODEL.name,
    priceMicroPerImage: MODEL.priceMicroPerImage,
    prompt: "a lighthouse",
    negative: null,
    explicit: false,
    characterRef: "abc123",
    subjectRef: "abc123",
    subjectName: "Mirelle",
    createdAt: 1000 + n,
    anchor: { chatRef: CHAT_REF, afterIndex: THREAD.length - 1 },
    published: null,
    avatarFor: [],
    ...over,
  };
}

/** The hook's rendered halves — the bar, the cards under the last turn, and the
 *  chat-switch reset the panel calls during its own render. */
function Harness({ gallery = [] }: { gallery?: GeneratedImageView[] }) {
  const image = useChatImageMode({
    characterRef: "abc123",
    characterName: "Mirelle",
    description: "an alchemist",
    userName: "You",
    chatRef: CHAT_REF,
    galleryImages: gallery,
    messages: THREAD,
    onGenerated: () => {},
    onBatch,
  });
  return (
    <div>
      {image.button}
      {image.bar}
      <button type="button" onClick={image.reset}>
        switch chat
      </button>
      <button type="button" onClick={() => image.regenerate("a red lantern")}>
        regenerate from gallery
      </button>
      <div data-testid="thread">{image.cardsAfter(THREAD.length - 1, true)}</div>
    </div>
  );
}

function thread() {
  const t = screen.getByTestId("thread");
  return {
    srcs: [...t.querySelectorAll("img")].map((i) => i.getAttribute("src")),
    pending: t.querySelectorAll('[aria-label="Generating image"]').length,
    cards: t.querySelectorAll('[role="group"]').length,
  };
}

/** The `n`th result card's own wrapper + tile-grid class strings. */
function cardClasses(n = 0) {
  const card = screen.getAllByRole("group")[n];
  if (!card) throw new Error(`expected a result card at ${n}`);
  const grid = card.querySelector(":scope > div");
  if (!grid) throw new Error("expected the card's tile grid as its first child");
  return { wrapper: card.className, grid: grid.className };
}

/** Click "More images"/"Fewer images" `n` times (n<0 = fewer). */
function bumpCount(n: number) {
  const label = n < 0 ? /fewer images/i : /more images/i;
  const button = screen.getByRole("button", { name: label });
  act(() => {
    for (let i = 0; i < Math.abs(n); i++) fireEvent.click(button);
  });
}

const delivered = (n: number) => {
  const hash = String(n % 10).repeat(64);
  return {
    id: `ref${n}`,
    hash,
    url: `/img/${hash}`,
    tileUrl: `/img/${hash}?tile=1`,
    viewUrl: `/img/${hash}?view=1`,
    explicit: false,
    verdict: "allow" as const,
  };
};

/** Open image mode with a prompt in the field (the deriving wand is mocked out). */
function openBar() {
  fireEvent.click(screen.getByRole("button", { name: /generate an image/i }));
  fireEvent.change(screen.getByLabelText(/image prompt/i), { target: { value: "a lighthouse" } });
}
const generateButton = () => screen.getByRole("button", { name: /^generate$/i });

/** Resolve queued POSTs and let the delivery callbacks land. */
async function deliver(queue: ((image: unknown) => void)[], from = 0) {
  await act(async () => {
    queue.slice(from).forEach((resolve, i) => resolve(delivered(from + i + 1)));
    await Promise.resolve();
  });
}

/** Queue slot `i`, or a failed test — keeps the suite off `!` (fragility rule 9). */
function slot<T>(queue: T[], i: number): T {
  const entry = queue[i];
  if (!entry) throw new Error(`expected a queued request at ${i}, saw ${queue.length}`);
  return entry;
}

/** Fail one queued POST and let the engine's catch + finally settle. */
async function failOne(reject: (err: unknown) => void, message = "Something went wrong on our side.") {
  await act(async () => {
    reject(new Error(message));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("result-card batches", () => {
  beforeEach(() => {
    apiSend.mockReset();
    onBatch.mockReset();
    window.localStorage.clear();
  });

  // Generate is Send: the bar flips back to chat and the press is reported so
  // the thread can follow the card. Leaving the prompt sitting in an open bar
  // read as "nothing was sent", and the card below the fold as "nothing
  // happened" — a second press for the same picture.
  it("leaves image mode on Generate and reports the new card, keeping the prompt for re-entry", () => {
    apiSend.mockImplementation(() => new Promise(() => {}));
    render(<Harness />);
    openBar();
    act(() => {
      generateButton().click();
    });
    expect(screen.queryByLabelText(/image prompt/i)).toBeNull();
    expect(onBatch).toHaveBeenCalledTimes(1);
    expect(thread().cards).toBe(1);
    // Re-entering shows the same prompt — no second metered derive.
    fireEvent.click(screen.getByRole("button", { name: /generate an image/i }));
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue("a lighthouse");
  });

  it("gives each press its own card, and each delivery lands in exactly one of them", async () => {
    const queue: ((image: unknown) => void)[] = [];
    apiSend.mockImplementation(() => new Promise((resolve) => queue.push(resolve)));

    render(<Harness />);
    openBar();
    // Two presses inside ONE React batch — the state a key would read is stale.
    act(() => {
      generateButton().click();
      generateButton().click();
    });

    expect(thread().cards).toBe(2);
    // One skeleton per in-flight request, not two cards' worth of the same ones.
    expect(thread().pending).toBe(queue.length);

    await deliver(queue);

    const { srcs, pending } = thread();
    expect(pending).toBe(0);
    expect(srcs).toHaveLength(queue.length);
    expect(new Set(srcs).size).toBe(srcs.length); // nothing rendered in both cards
  });

  // The card is rebuilt after a reload from the gallery list, so the POST has
  // to say where it was asked for — without this the row has no anchor and the
  // image only ever shows in the gallery (the bug: refresh, cards gone).
  it("anchors every generation to this chat and the message it was asked under", () => {
    apiSend.mockImplementation(() => new Promise(() => {}));
    render(<Harness />);
    openBar();
    act(() => {
      generateButton().click();
    });
    const body = apiSend.mock.calls[0]?.[2] as { anchor?: unknown } | undefined;
    expect(body?.anchor).toEqual({ chatRef: CHAT_REF, afterIndex: THREAD.length - 1 });
  });

  it("rebuilds cards from gallery rows anchored in this chat, one card per press, oldest first", () => {
    render(
      <Harness
        gallery={[
          galleryRow(3, { prompt: "a red lantern" }), // another press → its own card
          galleryRow(2), // newest first, as the API lists them
          galleryRow(1),
          galleryRow(4, { anchor: { chatRef: "otherchat", afterIndex: 1 } }),
          galleryRow(5, { anchor: null }), // a studio render of the same character
        ]}
      />,
    );
    const { cards, srcs } = thread();
    expect(cards).toBe(2);
    // The result grid renders the tile tier, never the master.
    expect(srcs).toEqual([delivered(1).tileUrl, delivered(2).tileUrl, delivered(3).tileUrl]);
  });

  it("the result lightbox opens the view tier; its Download stays the master", () => {
    render(<Harness gallery={[galleryRow(2), galleryRow(1)]} />);
    fireEvent.click(screen.getByRole("button", { name: /view image 1 of 2/i }));
    const stage = screen.getAllByAltText(/generated image of/i)[0];
    expect(stage).toHaveAttribute("src", delivered(1).viewUrl);
    const download = screen.getByRole("link", { name: /download/i });
    expect(download).toHaveAttribute("href", delivered(1).url);
    // Never the browser's default (the bare 64-char hash): `imageDownloadName`.
    expect(download).toHaveAttribute("download", "mirelle-11111111.webp");
  });

  it("a row this session delivered is not rendered a second time once it lands in the gallery", async () => {
    const queue: ((image: unknown) => void)[] = [];
    apiSend.mockImplementation(() => new Promise((resolve) => queue.push(resolve)));
    const { rerender } = render(<Harness />);
    openBar();
    act(() => {
      generateButton().click();
    });
    await deliver(queue);
    const live = thread().srcs;
    expect(live.length).toBeGreaterThan(0);
    // The delivery's refetch brings the same rows back with their anchor.
    rerender(<Harness gallery={live.map((_, i) => galleryRow(i + 1))} />);
    expect(thread().srcs).toEqual(live);
    expect(thread().cards).toBe(1);
  });

  it("a generation still in flight from the chat you left cannot fill the next chat's card", async () => {
    const queue: ((image: unknown) => void)[] = [];
    apiSend.mockImplementation(() => new Promise((resolve) => queue.push(resolve)));

    render(<Harness />);
    openBar();
    act(() => {
      generateButton().click();
    });
    const stale = queue.length;
    expect(stale).toBeGreaterThan(0);

    // Chat switch: the cards go, the in-flight requests do not (the panel is
    // never unmounted, so `generateOne` keeps running and will still deliver).
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /switch chat/i }));
    });
    expect(thread().cards).toBe(0);

    // A batch in the NEW chat, then the OLD chat's images arrive.
    openBar();
    act(() => {
      generateButton().click();
    });
    expect(thread().cards).toBe(1);
    await deliver(queue, 0);

    // Only the new chat's own generations may fill it.
    expect(thread().srcs).toHaveLength(queue.length - stale);
  });
});

// ── the short batch says so (rule 13) ───────────────────────────────────────
// `notice` renders inside `ImageModeBar`, and Esc unmounts that. A press for two
// that returned one therefore used to leave a card with one tile and no
// explanation anywhere — a paid-for image that reads as "nothing more was
// generated". The shortfall belongs to the CARD, which outlives the bar.

describe("a batch that came back short", () => {
  beforeEach(() => {
    apiSend.mockReset();
    window.localStorage.clear();
  });

  it("says how many never arrived, on the card, after the bar is closed", async () => {
    const settle: { res: (v: unknown) => void; rej: (e: unknown) => void }[] = [];
    apiSend.mockImplementation(() => new Promise((res, rej) => settle.push({ res, rej })));

    render(<Harness />);
    openBar();
    act(() => {
      generateButton().click();
    });
    await deliver([slot(settle, 0).res], 0);
    await failOne(slot(settle, 1).rej);

    // Esc leaves image mode — the bar (and its notice) is gone.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByLabelText(/image prompt/i)).toBeNull();

    // The card still accounts for the press: one tile, and one stated absence.
    expect(thread().srcs).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent(/1 of 2 didn.t arrive/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/not charged/i);
  });

  it("Try again re-fires only the missing ones, not another whole press", async () => {
    const settle: { res: (v: unknown) => void; rej: (e: unknown) => void }[] = [];
    apiSend.mockImplementation(() => new Promise((res, rej) => settle.push({ res, rej })));

    render(<Harness />);
    openBar();
    act(() => {
      generateButton().click();
    });
    await deliver([slot(settle, 0).res], 0);
    await failOne(slot(settle, 1).rej);
    expect(settle).toHaveLength(2); // the press bought two

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(settle).toHaveLength(3); // …and the retry buys exactly the one missing

    await deliver([slot(settle, 2).res], 0);
    expect(thread().srcs).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Try again with the roster not loaded keeps the notice and fires nothing (audit CH-L1)", async () => {
    const settle: { res: (v: unknown) => void; rej: (e: unknown) => void }[] = [];
    apiSend.mockImplementation(() => new Promise((res, rej) => settle.push({ res, rej })));

    const { rerender } = render(<Harness />);
    openBar();
    act(() => {
      generateButton().click();
    });
    await deliver([slot(settle, 0).res], 0);
    await failOne(slot(settle, 1).rej);

    // The roster drops out from under the card (a refetch in flight).
    rosterData = undefined;
    rerender(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(settle).toHaveLength(2); // nothing fired…
    expect(screen.getByRole("alert")).toHaveTextContent(/1 of 2 didn.t arrive/i); // …and nothing erased

    // Roster back: the same tap now buys exactly the missing one.
    rosterData = { models: [MODEL] };
    rerender(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(settle).toHaveLength(3);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("holds the shortfall until the batch settles — a card mid-render says nothing", async () => {
    const settle: { res: (v: unknown) => void; rej: (e: unknown) => void }[] = [];
    apiSend.mockImplementation(() => new Promise((res, rej) => settle.push({ res, rej })));

    render(<Harness />);
    openBar();
    act(() => {
      generateButton().click();
    });
    await failOne(slot(settle, 0).rej);

    // One still in flight: the card is short, but not FINISHED being short.
    expect(thread().pending).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();

    await deliver([slot(settle, 1).res], 0);
    expect(screen.getByRole("alert")).toHaveTextContent(/1 of 2 didn.t arrive/i);
  });
});

// ── the card fills the transcript, columns follow the batch (2c redesign) ──
// The card lost its 330px cap so a batch can span the transcript's width; the
// tile grid's column count is `min(delivered + pending, 4)`, not a fixed 2.
// A lone tile is the one exception — it still caps near the old card width so
// it doesn't balloon across the whole transcript.

describe("result-card grid columns", () => {
  beforeEach(() => {
    apiSend.mockReset();
    window.localStorage.clear();
  });

  it("a single tile stays capped and centered, not full width", async () => {
    const queue: ((image: unknown) => void)[] = [];
    apiSend.mockImplementation(() => new Promise((resolve) => queue.push(resolve)));

    render(<Harness />);
    openBar();
    bumpCount(-1); // default is 2 — drop to 1
    act(() => {
      generateButton().click();
    });

    const { wrapper, grid } = cardClasses();
    expect(wrapper).toContain("max-w-[330px]");
    expect(grid).toContain("grid-cols-1");
    expect(grid).not.toContain("sm:grid-cols");

    await deliver(queue);
    expect(cardClasses().wrapper).toContain("max-w-[330px]");
  });

  it("two tiles drop the cap and use two columns", async () => {
    const queue: ((image: unknown) => void)[] = [];
    apiSend.mockImplementation(() => new Promise((resolve) => queue.push(resolve)));

    render(<Harness />);
    openBar(); // default count is 2
    act(() => {
      generateButton().click();
    });

    const { wrapper, grid } = cardClasses();
    expect(wrapper).not.toContain("max-w-[330px]");
    expect(grid).toContain("grid-cols-2");
  });

  it("four tiles fill one row at four columns", async () => {
    const queue: ((image: unknown) => void)[] = [];
    apiSend.mockImplementation(() => new Promise((resolve) => queue.push(resolve)));

    render(<Harness />);
    openBar();
    bumpCount(2); // default 2 → 4
    act(() => {
      generateButton().click();
    });

    const { wrapper, grid } = cardClasses();
    expect(wrapper).not.toContain("max-w-[330px]");
    expect(grid).toContain("grid-cols-2"); // the <sm fallback
    expect(grid).toContain("sm:grid-cols-4");
  });

  it("columns cap at four even when the batch is bigger", async () => {
    const queue: ((image: unknown) => void)[] = [];
    apiSend.mockImplementation(() => new Promise((resolve) => queue.push(resolve)));

    render(<Harness />);
    openBar();
    bumpCount(8); // default 2 → COUNT_MAX (10)
    act(() => {
      generateButton().click();
    });

    // 10 in flight, but the grid never asks for more than 4 columns.
    expect(thread().pending).toBe(10);
    const { grid } = cardClasses();
    expect(grid).toContain("sm:grid-cols-4");
    expect(grid).not.toMatch(/grid-cols-[5-9]|grid-cols-10/);
  });

  it("a failure shrinks the column count exactly like a delivery does — failed tiles get no placeholder", async () => {
    const settle: { res: (v: unknown) => void; rej: (e: unknown) => void }[] = [];
    apiSend.mockImplementation(() => new Promise((res, rej) => settle.push({ res, rej })));

    render(<Harness />);
    openBar();
    bumpCount(2); // default 2 → 4
    act(() => {
      generateButton().click();
    });
    expect(cardClasses().grid).toContain("sm:grid-cols-4");

    // One of the four fails immediately: 3 remain in flight, no tile for it.
    await failOne(slot(settle, 0).rej);
    expect(thread().pending).toBe(3);
    expect(cardClasses().grid).toContain("sm:grid-cols-3");

    // The other three land — still 3 columns, no 4th placeholder ever appears.
    await deliver(
      settle.slice(1).map((s) => s.res),
      0,
    );
    expect(thread().srcs).toHaveLength(3);
    expect(cardClasses().grid).toContain("sm:grid-cols-3");
    expect(screen.getByRole("alert")).toHaveTextContent(/1 of 4 didn.t arrive/i);
  });
});

// ── the gallery's "Regenerate here" door (audit I2) ─────────────────────────
// The gallery lightbox hands an image's prompt to `regenerate`: the bar opens
// with THAT prompt as the user's own (no wand tag), and nothing is spent until
// Generate is pressed.

describe("regenerate(prompt)", () => {
  beforeEach(() => {
    apiSend.mockReset();
    window.localStorage.clear();
  });

  it("opens the bar prefilled with the prompt and fires nothing", () => {
    render(<Harness />);
    expect(screen.queryByLabelText(/image prompt/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /regenerate from gallery/i }));

    expect(screen.getByLabelText(/image prompt/i)).toHaveValue("a red lantern");
    expect(screen.queryByText(/from this scene/i)).toBeNull();
    expect(apiSend).not.toHaveBeenCalled();
  });
});

// The ✨ is a quiet ghost icon in Send's seat: no label at any width, and the
// only visual escalation is the pressed (image-mode) state. jsdom has no CSS,
// so the classes are the contract.
describe("ImageModeButton", () => {
  it("is icon-only and never styled as a primary until pressed", () => {
    const { rerender } = render(<ImageModeButton active={false} onClick={() => {}} />);
    const btn = screen.getByRole("button", { name: /generate an image/i });
    expect(btn).toHaveTextContent("");
    expect(btn).toHaveAttribute("aria-pressed", "false");
    expect(btn).not.toHaveClass("bg-remix");
    expect(btn.className).not.toMatch(/border|shadow/);
    rerender(<ImageModeButton active onClick={() => {}} />);
    expect(btn).toHaveAttribute("aria-pressed", "true");
    expect(btn).toHaveClass("bg-remix");
    expect(btn.className).not.toMatch(/shadow/);
  });
});

describe("ImageModeButton, private chat", () => {
  it("is dimmed and aria-disabled, never fires, and says why on tap", () => {
    const onClick = vi.fn();
    render(
      <ImageModeButton active={false} onClick={onClick} disabledReason="Images aren’t available in private chats." />,
    );
    const btn = screen.getByRole("button", { name: /generate an image/i });
    expect(btn).toHaveAttribute("aria-disabled", "true");
    expect(btn).toHaveAttribute("title", "Images aren’t available in private chats.");
    fireEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Images aren’t available in private chats.");
  });
});

describe("useChatImageMode, unavailableReason", () => {
  it("visualize and regenerate are inert: image mode never opens", () => {
    function PrivateHarness() {
      const image = useChatImageMode({
        characterRef: "abc123",
        characterName: "Mirelle",
        description: "an alchemist",
        userName: "You",
        chatRef: "chat1",
        galleryImages: [],
        messages: [{ role: "character", content: "hi" }],
        onGenerated: () => {},
        onBatch: () => {},
        unavailableReason: "Images aren’t available in private chats.",
      });
      return (
        <div>
          <span data-testid="active">{String(image.active)}</span>
          {image.nudge}
          <button type="button" onClick={image.visualize}>visualize</button>
          <button type="button" onClick={() => image.regenerate("x")}>regen</button>
        </div>
      );
    }
    render(<PrivateHarness />);
    fireEvent.click(screen.getByText("visualize"));
    fireEvent.click(screen.getByText("regen"));
    expect(screen.getByTestId("active")).toHaveTextContent("false");
  });
});
