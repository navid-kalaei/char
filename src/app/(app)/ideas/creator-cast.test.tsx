// The cast page (/ideas/[ideaRef]/cast) and the pure primitives its
// cells share with /characters, which renders the same progress costume on the
// server.
//
// What is load-bearing here:
//   • Page = f(URL), never f(status): every member is one full-width card that
//     GROWS IN PLACE — a writing member shows its stage strip and the door to
//     its sheet; the moment its detail reads ready the SAME card becomes the
//     full Ready card (Start chat, publish corner). The page itself never
//     navigates on a poll.
//   • "more suggestions" spends money through the same `dealIdea` path Spark
//     uses, and a 409 (a deal already in flight) is a SUCCESS: cards are coming.
//   • `buildIsWriting` separates "still being written" from an abandoned DRAFT —
//     `status: "draft"` alone cannot, and a wrong answer either spins forever or
//     tells the user a live build is dead.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreatorCast, IDLE_POLL_MS } from "./creator-cast";
import { IDEA_NEW_PATH, castMemberUrl, creatorIdeaUrl } from "@/lib/app-urls";
import { ApiError } from "@/lib/api-client";
import {
  CREATOR_BUILD_HOLD_MICRO,
  buildHasWorkPending,
  buildIsWriting,
  buildSectionsSchema,
} from "@/lib/characters/creator-schema";
import { usdFromMicro, usdRoughFromMicro } from "@/components/images/price";
import { BuildStageStrip, buildStageWord } from "@/components/creator/build-stage-strip";
import { BILLING_BALANCE_API, ideaWatchApi } from "@/lib/api-urls";

const apiSend = vi.fn();
const push = vi.fn();
let responses: Record<string, { data?: unknown; error?: Error }> = {};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: (url: string) => push(url), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});
// The moments mount is not in this tree; assert the trigger, not the toast.
vi.mock("@/lib/moments/refetch", () => ({ refetchMoments: vi.fn() }));
import { refetchMoments } from "@/lib/moments/refetch";

/** Every key the page subscribed to, and the config it passed — the polling
 *  contract (audit §3.11 / B11) is the config, so the mock keeps it. */
let queries: Record<string, { revalidateOnFocus?: boolean; refreshInterval?: (d: unknown) => number }> = {};

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string | null, _schema: unknown, config: (typeof queries)[string]) => {
    if (key) queries[key] = config;
    const r = key ? responses[key] : undefined;
    return { data: r?.data, error: r?.error, isLoading: false, mutate: vi.fn() };
  },
}));

const IDEA = "idea-1";
const IDEA_KEY = `/api/ideas/${IDEA}`;
/** The cast page's ONE polled read — the watch variant of the idea read. */
const IDEA_READ = ideaWatchApi(IDEA);
const VIEWER = { name: "You", handle: null, personaName: "Nav" };

const sec = (state: "pending" | "running" | "done" | "failed") => ({ state, at: 1 });
const allDone = () => ({
  identity: sec("done"),
  description: sec("done"),
  personality: sec("done"),
  story: sec("done"),
  lore: sec("done"),
  voice: sec("done"),
  portrait: sec("done"),
});
/** Mid-build: story is being written, the rest of the pass is still to come. */
const writingSections = () => ({
  identity: sec("done"),
  description: sec("done"),
  personality: sec("done"),
  story: sec("running"),
  lore: sec("pending"),
  voice: sec("pending"),
  portrait: sec("pending"),
});

/** One row of the idea read's cast — the card's data until its detail lands. */
function member(over: Record<string, unknown> = {}) {
  return {
    memberRef: "mbr-maren",
    characterRef: "chr-maren" as string | null,
    name: "Maren Voss",
    hook: "the storm that answered back",
    avatarHash: "hash-1" as string | null,
    avatarPath: "/api/avatars/card-maren" as string | null,
    status: "ready",
    sections: allDone(),
    charge: "settled",
    suggestionId: null,
    createdAt: 1,
    ...over,
  };
}

/** The member's OWN detail (each card polls it through useBuildSheet). */
function detail(memberRef: string, over: Record<string, unknown> = {}) {
  return {
    memberRef,
    characterRef: "chr-maren",
    lineageId: "lin-1",
    cardId: "card-7",
    ideaRef: IDEA,
    ideaText: "a melancholy lighthouse keeper who talks to storms",
    status: "ready",
    sections: allDone(),
    look: "windswept dark hair, oilskin coat",
    loreRestorable: false,
    charge: "settled",
    portraitBatch: null,
    character: {
      name: "Maren Voss",
      age: "34",
      pronouns: "she/her",
      hook: "the storm that answered back",
      tags: ["melancholy"],
      description: "Keeper of the light.",
      personality: "Quiet.",
      scenario: "The light was decommissioned.",
      firstMessage: "The radio crackles.",
      alternateGreetings: [],
      messageExample: "<START>",
      desire: { kinks: [], turnOns: [], turnOffs: [] },
      avatarUrl: "/img/hash-1",
      avatarHash: "hash-1",
    },
    cardInput: {
      name: "Maren Voss",
      description: "Keeper of the light.",
      personality: "Quiet.",
      scenario: "The light was decommissioned.",
      firstMessage: "The radio crackles.",
      alternateGreetings: [],
      messageExample: "<START>",
      tags: ["melancholy"],
    },
    lore: null,
    published: null,
    estimate: { portraitBatchMicro: 20_000 },
    ...over,
  };
}

function wireIdea(cast: Record<string, unknown>[]) {
  responses[IDEA_READ] = {
    data: {
      idea: {
        ref: IDEA,
        text: "a melancholy lighthouse keeper who talks to storms",
        createdAt: 1,
        lastOpenedAt: 1,
        suggestionCounts: {},
        readyCount: 0,
        buildingCount: 0,
        stalledCount: 0,
        castCount: cast.length,
        castAvatars: [],
        dealing: false,
      },
      suggestions: [],
      cast,
      estimate: { cap: 6, priceMicro: 1_400, maxMicro: 8_400, buildPriceMicro: 34_000 },
    },
  };
  responses[BILLING_BALANCE_API] = { data: { availableMicro: 5_000_000, availableUsd: 5 } };
}

function wireMember(memberRef: string, d: Record<string, unknown>) {
  responses[`${IDEA_KEY}/cast/${memberRef}`] = { data: d };
  responses[`${IDEA_KEY}/cast/${memberRef}/portraits`] = { data: { images: [] } };
}

/** A member mid-write, wired both through the idea read and its own detail. */
function wireWritingEdda() {
  wireIdea([
    member({
      memberRef: "mbr-edda",
      characterRef: null,
      name: "Old Edda",
      status: "draft",
      charge: "held",
      avatarHash: null,
      avatarPath: null,
      sections: writingSections(),
    }),
  ]);
  wireMember(
    "mbr-edda",
    detail("mbr-edda", {
      characterRef: null,
      lineageId: null,
      status: "draft",
      charge: "held",
      sections: writingSections(),
      character: {
        ...detail("mbr-edda").character,
        name: "Old Edda",
        avatarUrl: null,
        avatarHash: null,
      },
    }),
  );
}

/** A landed member, wired the same two ways. */
function wireReadyMaren(detailOver: Record<string, unknown> = {}) {
  wireIdea([member()]);
  wireMember("mbr-maren", detail("mbr-maren", detailOver));
}

beforeEach(() => {
  apiSend.mockReset();
  apiSend.mockResolvedValue({});
  push.mockReset();
  responses = {};
  queries = {};
});

describe("the cast page — cards grow in place", () => {
  it("shows a WRITING member as a progress body with the door to its sheet", () => {
    wireWritingEdda();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText("Old Edda")).toBeInTheDocument();
    // The stage strip + the portrait slot's stage word.
    expect(screen.getAllByText("Writing their story…")).toHaveLength(2);
    // ✎/↻/retry live on the SHEET — this card only watches, and says where.
    expect(screen.getByRole("link", { name: /open the sheet — watch & edit/i })).toHaveAttribute(
      "href",
      `/ideas/${IDEA}/cast/mbr-edda`,
    );
    // An unborn character can't be chatted with.
    expect(screen.queryByRole("link", { name: /start chat/i })).not.toBeInTheDocument();
  });

  it("wears ONE geometry from writing to landing to ready — a poll never reshapes the card", () => {
    // The card used to be a flex row with a 200px portrait while writing, a
    // 220px grid while its detail loaded, and a 300px grid once ready — so
    // every landing build made the page jump. The three states now share the
    // grid, the portrait cell, the name size and the action seat.
    const shape = () => {
      const grid = document.querySelector(".rounded-2xl > .grid");
      const portrait = grid?.firstElementChild;
      const name = grid?.querySelector("h2, span.text-balance");
      // The action seat: the cell that carries the phone's 4th reading slot.
      const bar = grid?.querySelector(":scope > .max-sm\\:order-4");
      return {
        grid: grid?.className,
        portrait: portrait?.className.includes("sm:row-span-3"),
        strip: portrait?.querySelector("[data-cast-strip]")?.className.includes("h-[92px]"),
        name: name?.className,
        bar: bar?.className,
      };
    };
    wireWritingEdda();
    const writing = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const a = shape();
    writing.unmount();
    responses = {};
    wireIdea([member()]); // ready on the idea read, detail not landed yet
    const landing = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const b = shape();
    landing.unmount();
    responses = {};
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const c = shape();
    expect(a.grid).toContain("300px");
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(a.portrait).toBe(true);
    expect(a.bar).toBeTruthy();
  });

  it("renders a READY member as the full Ready card, chat one click away — and never navigates itself", () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByRole("heading", { name: "Maren Voss" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /start chat/i })).toHaveAttribute(
      "href",
      "/chats/chr-maren",
    );
    // The Ready card's lifecycle corner rides along.
    expect(screen.getByRole("button", { name: "Publish…" })).toBeInTheDocument();
    // Landing changed what the card SHOWS — the page never pushed anywhere.
    expect(push).not.toHaveBeenCalled();
    // The portrait seat is a 300 px column / a full-width square on a phone:
    // past the tile band, so the Ready card keeps the MASTER (no `?s=`).
    const srcs = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src") ?? "");
    expect(srcs.some((s) => s.startsWith("/img/hash-1"))).toBe(true);
    expect(srcs.filter((s) => s.includes("?s="))).toEqual([]);
  });

  it("shows the first message the way chat shows it — {{user}} substituted", () => {
    wireReadyMaren({
      character: {
        ...detail("mbr-maren").character,
        firstMessage: 'The lamp room smells of salt. "Third visit this week, {{user}}."',
      },
    });
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText(/Third visit this week, Nav\./)).toBeInTheDocument();
    expect(screen.queryByText(/\{\{user\}\}/)).not.toBeInTheDocument();
  });

  it("calls an ABANDONED draft a draft, not a build that never finishes", () => {
    const stale = {
      status: "draft",
      charge: "settled",
      sections: { identity: sec("done"), description: sec("done") },
    };
    wireIdea([
      member({ memberRef: "mbr-half", characterRef: null, name: "Halfway", avatarHash: null, avatarPath: null, ...stale }),
    ]);
    wireMember(
      "mbr-half",
      detail("mbr-half", {
        characterRef: null,
        lineageId: null,
        character: { ...detail("mbr-half").character, name: "Halfway", avatarUrl: null, avatarHash: null },
        ...stale,
      }),
    );
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText("Draft — open the sheet to finish it.")).toBeInTheDocument();
    expect(screen.queryByText(/fills in as sections land/)).not.toBeInTheDocument();
  });

  it("retries a FAILED section IN PLACE — a dead card must not need another page", async () => {
    const stalled = {
      status: "draft",
      charge: "settled",
      sections: { ...writingSections(), story: sec("failed") },
    };
    wireIdea([
      member({ memberRef: "mbr-edda", characterRef: null, name: "Old Edda", avatarHash: null, avatarPath: null, ...stalled }),
    ]);
    wireMember(
      "mbr-edda",
      detail("mbr-edda", {
        characterRef: null,
        lineageId: null,
        character: { ...detail("mbr-edda").character, name: "Old Edda", avatarUrl: null, avatarHash: null },
        ...stalled,
      }),
    );
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText("Story couldn’t be written.")).toBeInTheDocument();
    // The retry is ON the card now. It posts for the FAILED section specifically
    // (`story` here) — a `pending` one would 400 `invalid_section`, which is why
    // the key matters and `Object.values(...).some(...)` was not enough.
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        `/api/ideas/${IDEA}/cast/mbr-edda/sections/story/retry`,
        undefined,
        undefined,
        expect.anything(),
      ),
    );
    // The door to the sheet stays, it just no longer pretends to be the retry.
    expect(screen.getByRole("link", { name: /open the sheet/i })).toHaveAttribute(
      "href",
      `/ideas/${IDEA}/cast/mbr-edda`,
    );
  });

  it("retries a failed portrait on a READY card in place — the retry is not a navigation (audit B3)", async () => {
    const failedPortrait = { sections: { ...allDone(), portrait: { state: "failed", error: "model_unavailable", at: 1 } } };
    wireIdea([member(failedPortrait)]);
    wireMember("mbr-maren", detail("mbr-maren", failedPortrait));
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    fireEvent.click(screen.getByRole("button", { name: /^retry$/i }));
    await waitFor(() => expect(apiSend).toHaveBeenCalledTimes(1));
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      `/api/ideas/${IDEA}/cast/mbr-maren/sections/portrait/retry`,
      undefined,
      undefined,
      expect.anything(),
    );
    expect(push).not.toHaveBeenCalled();
  });

  it("offers a labelled Edit idea door beside the sentence — not only the crumb", () => {
    wireIdea([member()]);
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    // Two mounts by width (D-2): the phone's on the title row, the desktop's
    // a pencil at the end of the sentence it edits. Both open the spark page.
    const doors = screen.getAllByRole("link", { name: "Edit idea" });
    expect(doors).toHaveLength(2);
    for (const d of doors) expect(d).toHaveAttribute("href", `/ideas/${IDEA}/spark`);
    const sentence = doors
      .map((d) => d.parentElement?.querySelector(`:scope > a[href="/ideas/${IDEA}"]`))
      .filter(Boolean);
    expect(sentence).toHaveLength(1);
  });

  it("keeps the workbench as its own, honestly-labelled door", () => {
    const failedPortrait = { sections: { ...allDone(), portrait: { state: "failed", error: "generation_failed", at: 1 } } };
    wireIdea([member(failedPortrait)]);
    wireMember("mbr-maren", detail("mbr-maren", failedPortrait));
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    // A real link (open-in-new-tab works), not a button that pushes.
    expect(screen.getByRole("link", { name: /change portrait in the workbench/i })).toHaveAttribute(
      "href",
      `/ideas/${IDEA}/cast/mbr-maren`,
    );
    expect(apiSend).not.toHaveBeenCalled();
  });
});

/** Two members on one page: a DRAFT whose story failed and a READY member
 *  (with an avatar) whose portrait failed — the audit's "two layouts" pair. */
function wireBothFailures(charge: string = "settled") {
  const draft = {
    memberRef: "mbr-edda",
    characterRef: null,
    status: "draft",
    charge,
    sections: { ...writingSections(), story: sec("failed") },
  };
  const ready = {
    charge,
    sections: { ...allDone(), portrait: { state: "failed", error: "generation_failed", at: 1 } },
  };
  wireIdea([
    member({ ...draft, name: "Old Edda", avatarHash: null, avatarPath: null }),
    member(ready),
  ]);
  wireMember(
    "mbr-edda",
    detail("mbr-edda", {
      ...draft,
      lineageId: null,
      character: { ...detail("mbr-edda").character, name: "Old Edda", avatarUrl: null, avatarHash: null },
    }),
  );
  wireMember("mbr-maren", detail("mbr-maren", ready));
}

describe("one failure block in one slot (audit B4/B6/B7)", () => {
  it("renders the SAME block in the SAME slot for a draft and a ready card, naming the section", () => {
    wireBothFailures();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const alerts = screen.getAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual([
      expect.stringContaining("Story couldn’t be written."),
      expect.stringContaining("The portrait didn’t render."),
    ]);
    // Same slot: the block's wrapper is the FIRST child of each member card,
    // whichever body (draft or Ready) follows it — and the Ready member HAS an
    // avatar, so the failure is still said, never invisible.
    for (const alert of alerts) {
      const card = alert.parentElement?.parentElement;
      expect(card?.firstElementChild).toBe(alert.parentElement);
    }
    expect(screen.getByRole("heading", { name: "Maren Voss" })).toBeInTheDocument();
    // The per-body copies are gone, not hidden.
    expect(screen.queryByText(/A section couldn.t be written/)).not.toBeInTheDocument();
    expect(screen.queryByText(/try the portrait again/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/tweak the look/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/! portrait failed/)).not.toBeInTheDocument();
    // The door to the sheet is never the destructive palette (§3.8).
    const door = screen.getByRole("link", { name: /open the sheet/i });
    expect(door.className).not.toMatch(/destructive/);
    expect(door.className).toMatch(/primary/);
  });

  it("a retry tap posts ONE retry for that card's section and never navigates", async () => {
    wireBothFailures();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const [, portraitRetry] = screen.getAllByRole("button", { name: /^retry$/i });
    if (!portraitRetry) throw new Error("expected two retry buttons");
    fireEvent.click(portraitRetry);
    await waitFor(() => expect(apiSend).toHaveBeenCalledTimes(1));
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      `/api/ideas/${IDEA}/cast/mbr-maren/sections/portrait/retry`,
      undefined,
      undefined,
      expect.anything(),
    );
    expect(push).not.toHaveBeenCalled();
  });

  it("says a REFUSED retry inside the failure slot, full width — not in the portrait column", async () => {
    wireBothFailures();
    apiSend.mockRejectedValue(new ApiError(409, "The build is still working — try in a moment.", undefined));
    const { container } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const [, portraitRetry] = screen.getAllByRole("button", { name: /^retry$/i });
    if (!portraitRetry) throw new Error("expected two retry buttons");
    fireEvent.click(portraitRetry);
    const said = await screen.findByText(/still working/);
    const slot = container.querySelectorAll("[role=alert]")[1]?.parentElement;
    expect(slot?.contains(said)).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it("derives the cost sentence from the charge — free when settled, re-reserves when refunded", () => {
    wireBothFailures("settled");
    const { unmount } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getAllByText("Retry is free — the build price covers it.")).toHaveLength(2);
    expect(screen.queryByText(/re-reserves/)).not.toBeInTheDocument();
    unmount();
    responses = {};
    wireBothFailures("refunded");
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(
      screen.getAllByText(`Retry holds up to ${usdFromMicro(CREATOR_BUILD_HOLD_MICRO)} again and charges what the build costs.`),
    ).toHaveLength(2);
    expect(screen.queryByText(/is free/)).not.toBeInTheDocument();
  });

  it("an unreadable section keeps the other pills and says so — never the draft costume", () => {
    // What the query hook hands the card after the wire schema ran: story is
    // missing its `at`, so it is dropped and the map is marked unreadable.
    const sections = buildSectionsSchema.parse({
      ...allDone(),
      story: { state: "pending" },
      voice: sec("pending"),
    });
    const row = { status: "draft", charge: "settled", characterRef: null, sections };
    wireIdea([member({ ...row, memberRef: "mbr-odd", name: "Odd", avatarHash: null, avatarPath: null })]);
    wireMember(
      "mbr-odd",
      detail("mbr-odd", {
        ...row,
        lineageId: null,
        character: { ...detail("mbr-odd").character, name: "Odd", avatarUrl: null, avatarHash: null },
      }),
    );
    const { container } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t read this build.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    // The readable sections still paint: Identity … Lore landed.
    expect(container.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("4");
    expect(screen.queryByText(/Draft — open the sheet/)).not.toBeInTheDocument();
    expect(screen.queryByText("· draft")).not.toBeInTheDocument();
    // And the watcher keeps watching instead of silently stopping.
    expect(buildHasWorkPending(sections, "settled")).toBe(true);
  });
});

describe("navigation + ONE poller (audit §3.6, §3.11, B11)", () => {
  it("no breadcrumb: the idea subtitle is the one way up, and the title carries no count", () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Your cast$/);
    expect(screen.getByRole("link", { name: /melancholy lighthouse keeper/ })).toHaveAttribute(
      "href",
      creatorIdeaUrl(IDEA),
    );
    // The old back link LEFT the idea — the header still has no way out of it.
    expect(within(screen.getByRole("banner")).queryByRole("link", { name: /new idea/i })).not.toBeInTheDocument();
  });

  it("offers a NEW idea once, below the cast — never in the header beside More", () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const links = screen.getAllByRole("link", { name: /new idea/i });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", IDEA_NEW_PATH);
    expect(links[0]?.closest("footer")).not.toBeNull();
  });

  it("a load failure offers the idea and the index — not only a NEW idea", () => {
    responses[IDEA_READ] = { error: new Error("boom") };
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn’t load this cast/i);
    expect(screen.getByRole("link", { name: /back to the idea/i })).toHaveAttribute("href", creatorIdeaUrl(IDEA));
  });

  it("polls ONE read: a draft card asks for no detail, a ready card for its own, nobody for the plain idea read", () => {
    wireWritingEdda();
    const { unmount } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(Object.keys(queries)).toEqual([IDEA_READ]);
    unmount();

    queries = {};
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(Object.keys(queries).sort()).toEqual(
      [IDEA_READ, `${IDEA_KEY}/cast/mbr-maren`, `${IDEA_KEY}/cast/mbr-maren/portraits`].sort(),
    );
    // The card's detail never runs a timer of its own — except for a portrait
    // batch the card itself ordered, which the idea read does not carry.
    const cardPoll = queries[`${IDEA_KEY}/cast/mbr-maren`]?.refreshInterval;
    expect(cardPoll?.(detail("mbr-maren", { sections: writingSections(), charge: "held" }))).toBe(0);
    expect(cardPoll?.(detail("mbr-maren", { portraitBatch: { status: "queued", delivered: 0 } }))).toBeGreaterThan(0);
  });

  it("follows a build fast, idles slow, and revalidates on focus — never stops (B11)", () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const q = queries[IDEA_READ];
    expect(q?.revalidateOnFocus).toBe(true);
    expect(q?.refreshInterval?.(responses[IDEA_READ]?.data)).toBe(IDLE_POLL_MS);
    wireWritingEdda();
    expect(q?.refreshInterval?.(responses[IDEA_READ]?.data)).toBeLessThan(IDLE_POLL_MS);
  });

  it("a member built elsewhere appears as a new card on the next read — no reload", () => {
    wireReadyMaren();
    const view = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.queryByText("Old Edda")).not.toBeInTheDocument();
    wireIdea([
      member(),
      member({ memberRef: "mbr-edda", characterRef: null, name: "Old Edda", status: "draft", charge: "held", avatarHash: null, avatarPath: null, sections: writingSections() }),
    ]);
    view.rerender(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText("Old Edda")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Maren Voss" })).toBeInTheDocument();
  });

  it("renders members in the WIRE's order (newest first) and a prepend keeps the old card's DOM node", () => {
    const edda = member({ memberRef: "mbr-edda", name: "Old Edda", createdAt: 2 });
    const maren = member({ createdAt: 1 });
    wireIdea([edda, maren]);
    wireMember("mbr-maren", detail("mbr-maren"));
    const view = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    // Each card's name cell, in DOM order — an h2 once the detail landed, the
    // text-balance span until then (the geometry test's same two selectors).
    const names = () =>
      Array.from(document.querySelectorAll(".rounded-2xl > .grid")).map(
        (grid) => grid.querySelector("h2, span.text-balance")?.textContent,
      );
    // Not re-sorted on the client: the page shows exactly what the server sent.
    expect(names()).toEqual(["Old Edda", "Maren Voss"]);
    const marenBefore = screen.getByRole("heading", { name: "Maren Voss" });

    // The next poll prepends a newer member (the server is newest-first).
    wireIdea([member({ memberRef: "mbr-ilya", name: "Ilya Petrov", createdAt: 3 }), edda, maren]);
    wireMember("mbr-maren", detail("mbr-maren"));
    view.rerender(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(names()).toEqual(["Ilya Petrov", "Old Edda", "Maren Voss"]);
    // Keyed on memberRef: the existing card shifted down, it did not remount.
    expect(screen.getByRole("heading", { name: "Maren Voss" })).toBe(marenBefore);
  });

  it("a member-detail failure keeps the failure slot and its retry (rule 13)", () => {
    wireIdea([member({ sections: { ...allDone(), portrait: { state: "failed", error: "generation_failed", at: 1 } } })]);
    responses[`${IDEA_KEY}/cast/mbr-maren`] = { error: new Error("500") };
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText(/couldn’t load maren voss/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});

describe("in-page achievement delivery (decision 5)", () => {
  beforeEach(() => vi.mocked(refetchMoments).mockClear());
  const cast = () => <CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />;
  /** Edda's row once the poll says she landed — same memberRef, so the same card flips. */
  const readyEdda = () => {
    wireIdea([member({ memberRef: "mbr-edda", characterRef: "chr-edda", name: "Old Edda" })]);
    wireMember("mbr-edda", detail("mbr-edda", { characterRef: "chr-edda", character: { ...detail("mbr-edda").character, name: "Old Edda" } }));
  };

  it("asks the moments mount to refetch ONCE when a card flips writing → ready — not on the next poll tick", () => {
    wireWritingEdda();
    const view = render(cast());
    expect(refetchMoments).not.toHaveBeenCalled();
    readyEdda();
    view.rerender(cast());
    expect(refetchMoments).toHaveBeenCalledOnce();
    readyEdda(); // the poller's next read: still ready, nothing new
    view.rerender(cast());
    view.rerender(cast());
    expect(refetchMoments).toHaveBeenCalledOnce();
  });

  it("never refetches for a card that mounted ready — a page load is not a flip", () => {
    wireReadyMaren();
    const view = render(cast());
    view.rerender(cast());
    expect(refetchMoments).not.toHaveBeenCalled();
  });
});

describe("more suggestions on this idea", () => {
  it("deals through the shared path and lands on the idea page, where picking is priced", async () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    // The tap spends and then leaves — the button itself says both BEFORE the
    // tap (audit §3.7): how many cards and what they cost (1_400 × 6), and
    // where they land. ONE price on the button, no second figure beside it.
    const deal = screen.getByRole("button", { name: /6 more/ });
    // Sub-cent: "<$0.01", never a rounded "$0.00" (rule 13).
    expect(deal).toHaveTextContent(usdRoughFromMicro(1_400 * 6));
    expect(screen.queryByText(/free to meet/i)).not.toBeInTheDocument();
    fireEvent.click(deal);
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/ideas/${IDEA}`));
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      `${IDEA_KEY}/deal`,
      undefined,
      expect.anything(),
      expect.anything(),
    );
  });

  it("deals the picked hand size, priced on the button, not the fixed cap", async () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    fireEvent.click(screen.getByRole("radio", { name: "2" }));
    const deal = screen.getByRole("button", { name: /2 more suggestions/ });
    expect(deal).toHaveTextContent(usdRoughFromMicro(1_400 * 2));
    fireEvent.click(deal);
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/ideas/${IDEA}`));
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      `${IDEA_KEY}/deal`,
      { count: 2 },
      expect.anything(),
      expect.anything(),
    );
  });

  it("treats a deal already in flight (409) as cards on their way", async () => {
    wireReadyMaren();
    apiSend.mockRejectedValue(new ApiError(409, "A deal is already running.", undefined));
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    fireEvent.click(screen.getByRole("button", { name: /6 more/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/ideas/${IDEA}`));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("refuses in place when the wallet cannot cover one suggestion", async () => {
    wireReadyMaren();
    apiSend.mockRejectedValue(
      new ApiError(402, "Insufficient balance", undefined, { requiredMicro: 1_400 }),
    );
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    fireEvent.click(screen.getByRole("button", { name: /6 more/ }));
    await waitFor(() => expect(screen.getByText(/1 suggestion needs/i)).toBeInTheDocument());
    // The cast it refused to grow is still on screen (fragility rules 7 + 13).
    expect(screen.getByRole("heading", { name: "Maren Voss" })).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("create directly — deal and build every card, no picking", () => {
  /** The idea read with an explicit estimate (incl. the build ceiling) plus
   *  whatever the case needs on top. */
  function wireAuto(over: { dealing?: boolean; autoDealing?: boolean; suggestions?: unknown[] } = {}) {
    wireReadyMaren();
    const read = responses[IDEA_READ]?.data as Record<string, Record<string, unknown>>;
    responses[IDEA_READ] = {
      data: {
        ...read,
        idea: { ...read.idea, dealing: over.dealing ?? false },
        suggestions: over.suggestions ?? [],
        estimate: { cap: 6, priceMicro: 1_400, maxMicro: 8_400, buildPriceMicro: 34_000, buildMaxMicro: CREATOR_BUILD_HOLD_MICRO },
        autoDealing: over.autoDealing ?? false,
      },
    };
  }

  it("prices BOTH charges per character on the button and stays on the cast page", async () => {
    wireAuto();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild />);
    fireEvent.click(screen.getByRole("radio", { name: "2" }));
    const create = screen.getByRole("button", { name: /create 2 more/i });
    // Suggestion estimate + build estimate, × the hand — never the build alone.
    expect(create).toHaveTextContent(usdRoughFromMicro((1_400 + 34_000) * 2));
    // The ceiling is said before the tap too.
    expect(screen.getByText(/never costs more than/i)).toHaveTextContent(usdFromMicro(CREATOR_BUILD_HOLD_MICRO));
    fireEvent.click(create);
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        `${IDEA_KEY}/deal`,
        { count: 2, autoBuild: true },
        expect.anything(),
        expect.anything(),
      ),
    );
    // No redirect to the picker: the cards are built where the user stands.
    expect(push).not.toHaveBeenCalled();
  });

  it("a 402 quotes the server's whole-press requirement, shared per character", async () => {
    wireAuto();
    apiSend.mockRejectedValue(
      new ApiError(402, "Add credit to create characters.", undefined, { requiredMicro: 300_000 }),
    );
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild />);
    fireEvent.click(screen.getByRole("radio", { name: "2" }));
    fireEvent.click(screen.getByRole("button", { name: /create 2 more/i }));
    // 2 × 150_000 = the server's 300_000 — the total, never one card's hold.
    await waitFor(() => expect(screen.getByText(/2 characters need/i)).toHaveTextContent(usdFromMicro(300_000)));
    expect(push).not.toHaveBeenCalled();
  });

  it("a 409 is NOT success in this mode — the hand in flight won't be built", async () => {
    wireAuto();
    apiSend.mockRejectedValue(new ApiError(409, "This idea is already dealing.", undefined));
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild />);
    fireEvent.click(screen.getByRole("button", { name: /create 6 more/i }));
    await waitFor(() => expect(screen.getByText(/already dealing/i)).toBeInTheDocument());
    expect(push).not.toHaveBeenCalled();
  });

  it("switching the mode remembers it, and the press follows the menu", async () => {
    wireAuto();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const trigger = screen.getByRole("button", { name: /choose what this button does/i });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /create directly/i }));
    expect(apiSend).toHaveBeenCalledWith("PUT", "/api/settings", { creatorAutoBuild: true });
    expect(screen.getByRole("button", { name: /create 6 more/i })).toBeInTheDocument();
  });

  it("shows ONE arriving card while the hand is written — no promised count", () => {
    wireAuto({ dealing: true, autoDealing: true });
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild />);
    expect(screen.getByText(/writing new characters/i)).toBeInTheDocument();
    // A second press while the first is landing would 409 — the button waits.
    expect(screen.getByRole("button", { name: /create 6 more/i })).toBeDisabled();
  });

  it("the arriving card sits ABOVE every member — the result lands under More, not below the fold", () => {
    wireAuto({ dealing: true, autoDealing: true });
    const read = responses[IDEA_READ]?.data as { cast: unknown[] };
    read.cast = [
      member({ memberRef: "mbr-edda", name: "Old Edda" }),
      member(),
      member({ memberRef: "mbr-ilya", name: "Ilya Petrov" }),
    ];
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild />);
    const arriving = screen.getByRole("status");
    const cards = ["Old Edda", "Maren Voss", "Ilya Petrov"].map((n) => screen.getByText(n));
    for (const c of cards) {
      // DOCUMENT_POSITION_FOLLOWING: `c` comes after `arriving` in DOM order.
      expect(arriving.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("cards nobody built are never silently lost — the page points at the picker", () => {
    const card = (id: string, status: string) => ({ id, name: id, hook: "", blurb: "", tags: [], status });
    wireAuto({ suggestions: [card("s1", "dealt"), card("s2", "dealt"), card("s3", "picked")] });
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild />);
    expect(screen.getByText(/2 suggestions are waiting/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /pick who to create/i })).toHaveAttribute("href", `/ideas/${IDEA}`);
  });

  it("…but not while a hand is still landing", () => {
    const card = (id: string) => ({ id, name: id, hook: "", blurb: "", tags: [], status: "dealt" });
    wireAuto({ dealing: true, autoDealing: true, suggestions: [card("s1")] });
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild />);
    expect(screen.queryByText(/waiting for you to pick/i)).not.toBeInTheDocument();
  });
});

describe("buildIsWriting — the ONE predicate three surfaces share", () => {
  it("is true while a section runs, or has not started on a live pass", () => {
    expect(buildIsWriting({ story: sec("running") }, "held")).toBe(true);
    expect(buildIsWriting({ identity: sec("done") }, null)).toBe(true);
    expect(buildIsWriting({ ...allDone(), voice: sec("pending") }, "settled")).toBe(true);
  });

  it("is false for a landed build and for an abandoned one", () => {
    expect(buildIsWriting(allDone(), "settled")).toBe(false);
    // Settled + nothing running + sections that never started = abandoned.
    expect(buildIsWriting({ identity: sec("done") }, "settled")).toBe(false);
    expect(buildIsWriting({}, "refunded")).toBe(false);
  });

  it("ignores the portrait, which never blocks anything", () => {
    expect(buildIsWriting({ ...allDone(), portrait: sec("running") }, "settled")).toBe(false);
  });

  it("calls a STALLED build (a section failed, nothing moving) a draft, not writing", () => {
    // The pass ended on identity; downstream stays `pending` until a human
    // retries — "still building… forever" was the lie this fixes.
    expect(
      buildIsWriting(
        { identity: sec("failed"), description: sec("pending"), voice: sec("pending") },
        "held",
      ),
    ).toBe(false);
    // But a failure BESIDE live work (the lore ∥ voice leg) is still writing.
    expect(buildIsWriting({ lore: sec("failed"), voice: sec("running") }, "held")).toBe(true);
  });
});

describe("buildHasWorkPending — the WATCHER's question", () => {
  it("differs from buildIsWriting by exactly the portrait", () => {
    const rendering = { ...allDone(), portrait: sec("running") };
    // This gap is the bug it exists to close: a build flips `ready` when Voice
    // lands and renders afterwards, so anything that stopped watching on
    // `status === "draft"` froze the cell without its avatar.
    expect(buildIsWriting(rendering, "settled")).toBe(false);
    expect(buildHasWorkPending(rendering, "settled")).toBe(true);
    expect(buildHasWorkPending({ ...allDone(), portrait: sec("pending") }, "settled")).toBe(true);
  });

  it("agrees with buildIsWriting on everything else", () => {
    expect(buildHasWorkPending({ story: sec("running") }, "held")).toBe(true);
    expect(buildHasWorkPending(allDone(), "settled")).toBe(false);
    // A failed portrait is FINISHED work, not pending — watching it forever is
    // exactly the freeze this replaced.
    expect(buildHasWorkPending({ ...allDone(), portrait: sec("failed") }, "settled")).toBe(false);
    expect(buildHasWorkPending({ identity: sec("done") }, "settled")).toBe(false);
  });

  it("stops watching a stalled build — its pending portrait can't start either", () => {
    expect(
      buildHasWorkPending(
        { identity: sec("failed"), description: sec("pending"), portrait: sec("pending") },
        "held",
      ),
    ).toBe(false);
    // A portrait already rendering still finishes, stalled text or not.
    expect(
      buildHasWorkPending({ story: sec("failed"), portrait: sec("running") }, "settled"),
    ).toBe(true);
  });
});

describe("the stage list", () => {
  it("names every stage, marks progress and says which one is being written", () => {
    const { container } = render(
      <BuildStageStrip
        sections={{
          identity: sec("done"),
          description: sec("done"),
          personality: sec("running"),
        }}
      />,
    );
    // Every stage is readable by name, not a glyph.
    for (const label of ["Identity", "Description", "Personality", "Story", "Lore", "Voice & greeting"]) {
      expect(container.textContent).toContain(label);
    }
    expect(container.textContent).toContain("Writing their personality…");
    // No sequential "N of 6" counter — the pass runs stages in parallel.
    expect(container.textContent).not.toMatch(/\d of 6/);
    // The bar reflects two landed stages (+ half for the running one).
    const bar = container.querySelector("[role=progressbar]");
    expect(bar?.getAttribute("aria-valuenow")).toBe("2");
    expect(bar?.firstElementChild?.getAttribute("style")).toContain("41.6666");
  });

  it("names the next queued stage when nothing is running yet", () => {
    expect(buildStageWord({ identity: sec("done") })).toBe("description");
    expect(buildStageWord({ story: sec("running"), identity: sec("done") })).toBe("story");
    expect(buildStageWord(allDone())).toBeNull();
  });
});

// Audit §3.1/3.2/3.3/3.9/3.10 + B8 — the Ready card is a CHARACTER card.
describe("the Ready card — a character card, not a chat teaser", () => {
  const LONG_OPENING = `*The lamp turns.* "You came back, {{user}}." ${"The sea keeps its own counsel tonight. ".repeat(12)}`;
  const withCharacter = (over: Record<string, unknown>) => ({
    character: { ...detail("mbr-maren").character, ...over },
  });
  const wirePortraits = (n: number) => {
    responses[`${IDEA_KEY}/cast/mbr-maren/portraits`] = {
      data: {
        images: Array.from({ length: n }, (_, i) => ({
          id: `img-${i + 1}`,
          hash: `hash-${i + 1}`,
          url: `/img/hash-${i + 1}`,
        })),
      },
    };
  };

  it("says who this is: age · pronouns, tags, and ONE templated description paragraph (B8)", () => {
    wireReadyMaren(
      withCharacter({
        description: "Keeper of the light. She warms slowly toward {{user}}.\n\nSecond paragraph stays in the editor.",
      }),
    );
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText("34 · she/her")).toBeInTheDocument();
    expect(screen.getByText("melancholy")).toBeInTheDocument();
    expect(screen.getByText(/She warms slowly toward Nav\./)).toBeInTheDocument();
    expect(screen.queryByText(/Second paragraph/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\{\{user\}\}/)).not.toBeInTheDocument();
    // The resolved name, never the literal default (hygiene rule 3).
    expect(screen.queryByText(/toward User/)).not.toBeInTheDocument();
  });

  it("prints the idea's sentence templated and bare — the quotes and 'from' are CSS, never copyable text", () => {
    wireReadyMaren();
    responses[IDEA_READ] = {
      data: {
        ...(responses[IDEA_READ]?.data as Record<string, unknown>),
        idea: {
          ...((responses[IDEA_READ]?.data as { idea: Record<string, unknown> }).idea),
          text: "a keeper stuck in an elevator with {{user}}",
        },
      },
    };
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    // ONE copy (the subtitle — no breadcrumb repeating it), {{user}} resolved.
    const sentences = screen.getAllByText("a keeper stuck in an elevator with Nav");
    expect(sentences).toHaveLength(1);
    expect(screen.queryByText(/\{\{user\}\}/)).not.toBeInTheDocument();
    // The decoration lives in pseudo-elements (class), not in the text a
    // selection would copy — the `from “from “…””` idea came from copying it.
    for (const el of sentences) {
      expect(el.textContent).toBe("a keeper stuck in an elevator with Nav");
      expect(el.className).toMatch(/before:content-\['(from_)?“'\]/);
      expect(el.className).toContain("after:content-['”']");
    }
    expect(sentences.some((el) => el.className.includes("from_“"))).toBe(true);
  });

  it("'read more' opens the rest of the sheet IN PLACE — full description, personality, story — templated, never a navigation", () => {
    wireReadyMaren(
      withCharacter({
        description: "Keeper of the light.\n\nSecond paragraph, for {{user}}.",
        personality: "Quiet; she hides a thing for confined spaces from {{user}}.",
        scenario: "The light was decommissioned. {{char}} stayed.",
      }),
    );
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const toggle = screen.getByRole("button", { name: "read more" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/Second paragraph/)).not.toBeInTheDocument();
    expect(screen.queryByText("Personality")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "collapse" })).toHaveAttribute("aria-expanded", "true");
    const sheet = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(sheet).not.toBeNull();
    expect(within(sheet as HTMLElement).getByText(/Second paragraph, for Nav\./)).toBeInTheDocument();
    expect(within(sheet as HTMLElement).getByText("Personality")).toBeInTheDocument();
    expect(within(sheet as HTMLElement).getByText(/confined spaces from Nav\./)).toBeInTheDocument();
    expect(within(sheet as HTMLElement).getByText("Story & scenario")).toBeInTheDocument();
    expect(within(sheet as HTMLElement).getByText(/Maren Voss stayed\./)).toBeInTheDocument();
    // Masked from replay, and {{user}} never leaks in any block.
    expect(sheet?.closest(".ph-no-capture")).not.toBeNull();
    expect(screen.queryByText(/\{\{user\}\}/)).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "collapse" }));
    expect(screen.queryByText(/Second paragraph/)).not.toBeInTheDocument();
  });

  it("Into / Not into chips are on the card WITHOUT expanding, and absent when the card has none", () => {
    wireReadyMaren(
      withCharacter({ desire: { kinks: ["confined spaces"], turnOns: ["being cornered"], turnOffs: ["cruelty"] } }),
    );
    const { unmount } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const into = screen.getByRole("list", { name: "Into" });
    expect(within(into).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["confined spaces", "being cornered"]);
    expect(within(screen.getByRole("list", { name: "Not into" })).getByText("cruelty")).toBeInTheDocument();
    expect(into.closest(".ph-no-capture")).not.toBeNull();
    // Not behind the disclosure: the sheet is still collapsed.
    expect(screen.getByRole("button", { name: "read more" })).toHaveAttribute("aria-expanded", "false");
    unmount();

    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.queryByRole("list", { name: "Into" })).not.toBeInTheDocument();
  });

  it("offers no 'read more' when the paragraph IS the whole sheet", () => {
    wireReadyMaren(withCharacter({ description: "Keeper of the light.", personality: "", scenario: " " }));
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText("Keeper of the light.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "read more" })).not.toBeInTheDocument();
  });

  it("the name is the door to the member's own sheet page — a link, not the editor", () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const name = screen.getByRole("link", { name: "Maren Voss" });
    expect(name).toHaveAttribute("href", castMemberUrl(IDEA, "mbr-maren"));
    expect(name.closest("h2")).not.toBeNull();
    // The heading keeps the bare name as its accessible name.
    expect(screen.getByRole("heading", { name: "Maren Voss" })).toBeInTheDocument();
  });

  it("drops the facts line and the tag list when the card has neither", () => {
    wireReadyMaren(withCharacter({ age: "", pronouns: " ", tags: [] }));
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.queryByText(/she\/her/)).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Tags" })).not.toBeInTheDocument();
  });

  it("clamps a long opening line behind a disclosure — never a navigation", () => {
    wireReadyMaren(withCharacter({ firstMessage: LONG_OPENING }));
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const toggle = screen.getByRole("button", { name: "read the opening" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const region = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(region?.className).toContain("overflow-hidden");
    // Masked from replay: the opening line's container.
    expect(region?.closest(".ph-no-capture")).not.toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "collapse" })).toHaveAttribute("aria-expanded", "true");
    expect(region?.className).not.toContain("overflow-hidden");
    expect(push).not.toHaveBeenCalled();
  });

  it("shows a short opening line whole, with no expander", () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText("The radio crackles.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "read the opening" })).not.toBeInTheDocument();
  });

  it("has ONE primary action — a link, not a button inside a link", () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const starts = screen.getAllByRole("link", { name: /start chat/i });
    expect(starts).toHaveLength(1);
    expect(starts[0]?.querySelector("button")).toBeNull();
  });

  it("has ONE edit door; lore is a badge on it only when there is lore", () => {
    wireReadyMaren();
    const { unmount } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const edit = screen.getByRole("link", { name: "Edit" });
    expect(edit).toHaveAttribute("href", expect.stringContaining("chr-maren"));
    expect(screen.queryByText(/lore/i)).not.toBeInTheDocument();
    unmount();

    const entry = (id: string) => ({ id, title: id, keys: [], content: "…" });
    wireReadyMaren({ lore: { bookRef: "bk-1", entries: [entry("a"), entry("b"), entry("c")] } });
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByRole("link", { name: "Edit — 3 lore entries" })).toHaveTextContent("3 lore");
    // No separate Lore door — lore lives inside the editor.
    expect(screen.queryByRole("link", { name: /^lore/i })).not.toBeInTheDocument();
  });

  it("keeps the Studio off the card — it lives on the portrait's lightbox only", () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.queryByRole("link", { name: /studio/i })).not.toBeInTheDocument();
  });

  it("labels Publish with visible text at every width", () => {
    wireReadyMaren();
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    const publish = screen.getByRole("button", { name: "Publish…" });
    expect(publish).toHaveTextContent("Publish…");
    expect(publish.querySelector(".hidden")).toBeNull();
    expect(publish).not.toHaveAttribute("aria-label");
  });

  it("shows every candidate as a strip tile and marks the live one", async () => {
    wireReadyMaren();
    wirePortraits(3);
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    // The picker is VISIBLE — three candidates, three tiles, no "3 portraits ›"
    // pill to discover first.
    expect(screen.getByRole("button", { name: "Portrait 1 of 3 — the current one" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Portrait 3 of 3" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Portrait 1 of 3/ }));
    // The live one opens as the live one — nothing to pick; Studio is here.
    expect(await screen.findByRole("button", { name: "✓ Current portrait" })).toBeDisabled();
    expect(screen.getByRole("link", { name: /generate more in the studio/i })).toBeInTheDocument();
  });

  it("opens the viewer ON the tile tapped, so a pick is one tap and no paging", async () => {
    wireReadyMaren();
    wirePortraits(3);
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Portrait 2 of 3" }));
    // Straight to img-2: the old chip landed on the current avatar and made
    // every pick a tap plus one "next" per candidate.
    fireEvent.click(await screen.findByRole("button", { name: "Use this portrait" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        `${IDEA_KEY}/cast/mbr-maren/avatar`,
        { imageId: "img-2" },
        undefined,
        expect.anything(),
      ),
    );
  });

  it("folds the tail into ONE +N tile that opens on the first candidate it hides", async () => {
    wireReadyMaren();
    wirePortraits(10);
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    // Three tiles + the overflow — the count the old pill carried survives on it.
    expect(screen.getByRole("button", { name: "Portrait 3 of 10" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Portrait 4 of 10" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "See all 10 portraits" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use this portrait" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        `${IDEA_KEY}/cast/mbr-maren/avatar`,
        { imageId: "img-4" },
        undefined,
        expect.anything(),
      ),
    );
  });

  it("keeps the strip row for a single portrait — one tile — so ordering more never reshapes the card", () => {
    wireReadyMaren();
    wirePortraits(1);
    const { container } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByRole("button", { name: "Portrait 1 of 1 — the current one" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /See all/ })).not.toBeInTheDocument();
    // The strip used to mount on the first "↻ 2 more" tap, growing the
    // portrait column by its own height; now the tap only adds tiles to it.
    expect(container.querySelector("[data-cast-strip]")).toHaveClass("h-[92px]");
  });

  it("prices the +2 tile or omits it — never “n/a”, never a promised duration", () => {
    wireReadyMaren();
    const { unmount } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByRole("button", { name: /^Render 2 more portraits/ })).toHaveTextContent(
      usdFromMicro(20_000),
    );
    unmount();
    wireReadyMaren({ estimate: { portraitBatchMicro: null } });
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.queryByRole("button", { name: /^Render 2 more portraits/ })).not.toBeInTheDocument();
    expect(screen.queryByText("n/a")).not.toBeInTheDocument();
    expect(screen.queryByText(/~15s/)).not.toBeInTheDocument();
  });
});

describe("honest waiting (audit §3.4/§3.5)", () => {
  const NOW = 1_800_000_000_000;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  /** Every text section landed; the first portrait is still rendering — the
   *  member is still `draft` (ready waits for the portrait to settle). */
  function wirePainting(portraitAt: number) {
    const sections = { ...allDone(), portrait: { state: "running", at: portraitAt } };
    const row = {
      memberRef: "mbr-edda",
      characterRef: null,
      name: "Old Edda",
      status: "draft",
      charge: "held",
      avatarHash: null,
      avatarPath: null,
      sections,
    };
    wireIdea([member(row)]);
    wireMember(
      "mbr-edda",
      detail("mbr-edda", {
        ...row,
        lineageId: null,
        character: { ...detail("mbr-edda").character, name: "Old Edda", avatarUrl: null, avatarHash: null },
      }),
    );
  }

  it("(a) says the portrait is painting and the character is written — never 'draft'", () => {
    wirePainting(NOW - 5_000);
    const { container } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText("Painting the portrait…")).toBeInTheDocument();
    expect(screen.getByText(/^Written — /)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/draft/i);
    expect(screen.getByRole("link", { name: /read their sheet/i })).toBeInTheDocument();
    // The shimmer honours reduced motion.
    expect(container.querySelector(".animate-pulse")).toHaveClass("motion-reduce:animate-none");
    expect(container.textContent).not.toMatch(/~\d+s/);
  });

  it("(b) names a small wave and counts a big one", () => {
    const { container, unmount } = render(
      <BuildStageStrip
        sections={{ identity: sec("done"), description: sec("running"), story: sec("running"), lore: sec("running") }}
      />,
    );
    expect(container.textContent).toContain("Writing description, story, lore…");
    unmount();
    const wave = render(
      <BuildStageStrip
        sections={{
          identity: sec("done"),
          description: sec("running"),
          personality: sec("running"),
          story: sec("running"),
          lore: sec("running"),
          voice: sec("running"),
        }}
      />,
    );
    expect(wave.container.textContent).toContain("Writing 5 sections…");
  });

  it("(c) past 60 s the sentence says it is taking longer — without offering a chat an unborn draft can't start", () => {
    wirePainting(NOW - 55_000);
    const { container } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(container.textContent).not.toMatch(/longer than usual/);
    act(() => vi.advanceTimersByTime(6_000));
    expect(screen.getByText("Taking longer than usual…")).toBeInTheDocument();
    expect(container.textContent).toMatch(/Taking longer than usual for the portrait/);
    expect(container.textContent).not.toMatch(/start chatting/);
  });

  it("(c') a born character's slow portrait offers the chat meanwhile", () => {
    wireReadyMaren({
      sections: { ...allDone(), portrait: { state: "running", at: NOW - 90_000 } },
      character: { ...detail("mbr-maren").character, avatarUrl: null, avatarHash: null },
    });
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(
      screen.getByText("Taking longer than usual — you can start chatting meanwhile"),
    ).toBeInTheDocument();
  });

  it("(d) a ready member whose detail hasn't landed wears the Ready silhouette, not the draft body", () => {
    wireIdea([member()]);
    render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.getByText("Maren Voss")).toBeInTheDocument();
    expect(screen.queryByText(/watch & edit/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/draft/i)).not.toBeInTheDocument();
    expect(document.querySelector("[aria-busy]")).not.toBeNull();
  });

  it("(d') the page itself shows a skeleton, not a bare 'Loading…'", () => {
    const { container } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading your cast…");
    expect(container.querySelectorAll(".animate-pulse").length).toBeGreaterThan(3);
  });

  it("(e) unmount clears the timer", () => {
    wirePainting(NOW - 5_000);
    const { unmount } = render(<CreatorCast ideaRef={IDEA} viewer={VIEWER} autoBuild={false} />);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
