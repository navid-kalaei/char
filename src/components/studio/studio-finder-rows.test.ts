// The finder's grouping: scope → which groups, query → "N matches" labels,
// the first row as the resume door, the create row always last, and the
// rule-13 failed groups. BOTH groups are the SERVER's answer — own characters
// from `GET /api/characters?shape=studio` (ranked in SQL — test:list-paging),
// community from `GET /api/studio/community` (test:studio-community-search) —
// so here they only keep their order, their count and their paging row;
// nothing filters or re-ranks them.

import { describe, expect, it } from "vitest";
import { buildFinderGroups, communityMeta } from "./studio-finder-rows";
import type { FinderCommunity, FinderMine } from "./studio-finder-rows";
import type {
  StudioCommunityCharacter,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";

function char(name: string, over: Partial<StudioPickerCharacter> = {}): StudioPickerCharacter {
  return {
    ref: name.toLowerCase(),
    name,
    avatarPath: "/a",
    favorite: false,
    lastUsedAt: 0,
    studioUsedAt: 0,
    imageCount: 0,
    ...over,
  };
}

describe("communityMeta", () => {
  it("leads with the price for a paid character the viewer has not unlocked", () => {
    const paid = comm("Mira", { price: { priceMicro: 4_990_000, listPriceMicro: 4_990_000, saleEndsAt: null } });
    expect(communityMeta(paid)).toBe("$4.99 to unlock · @maker · 1.2k");
    expect(communityMeta(comm("Free"))).toBe("@maker · 1.2k");
  });
});

function comm(name: string, over: Partial<StudioCommunityCharacter> = {}): StudioCommunityCharacter {
  return {
    publicId: name.toLowerCase(),
    name,
    avatarPath: "/c",
    creatorHandle: "maker",
    price: null,
    popularity: 1200,
    chatStarted: 0,
    tags: ["fantasy"],
    isMine: false,
    ...over,
  };
}

/** A server answer: these rows, of `total` matches (default: all shown). */
function list(rows: StudioCommunityCharacter[], over: Partial<FinderCommunity> = {}): FinderCommunity {
  return { rows, total: rows.length, any: true, failed: false, ...over };
}

/** A server answer for own characters: these rows, of `total`. */
function own(rows: StudioPickerCharacter[], over: Partial<FinderMine> = {}): FinderMine {
  return { rows, total: rows.length, failed: false, ...over };
}

// In the server's studio order (studio recency → chat recency → name).
const MINE = own([char("Hester", { studioUsedAt: 5 }), char("Astrid", { studioUsedAt: 1 }), char("Wren")]);
const COMMUNITY = list([comm("Senna"), comm("Kestrel", { tags: ["anime"], creatorHandle: null })]);

const communityNames = (groups: ReturnType<typeof buildFinderGroups>) =>
  groups.find((g) => g.key === "community")?.rows.map((r) => (r.kind === "community" ? r.name : "?"));
const mineNames = (groups: ReturnType<typeof buildFinderGroups>) =>
  groups.find((g) => g.key === "mine")?.rows.map((r) => (r.kind === "mine" ? r.name : "?"));

describe("buildFinderGroups", () => {
  it("scope all, no query: mine (resume door first) · community · create", () => {
    const groups = buildFinderGroups({ query: "", scope: "all", mine: MINE, community: COMMUNITY });
    expect(groups.map((g) => g.key)).toEqual(["mine", "community", "create"]);
    expect(groups[0]?.label).toBe("My characters · 3");
    const first = groups[0]?.rows[0];
    expect(first?.kind === "mine" && first.name).toBe("Hester");
    expect(first?.kind === "mine" && first.meta).toMatch(/^Continue · /);
    expect(groups[1]?.label).toBe("From the community · 2");
    const senna = groups[1]?.rows[0];
    expect(senna?.kind === "community" && senna.meta).toBe("@maker · 1.2k");
  });

  it("a query labels both groups with the server's match counts", () => {
    const groups = buildFinderGroups({
      query: "es",
      scope: "all",
      mine: own([char("Esme"), char("Hester"), char("Wesley")]),
      community: COMMUNITY,
    });
    expect(groups[0]?.label).toBe("My characters · 3 matches");
    expect(groups[0]?.rows.map((r) => (r.kind === "mine" ? r.name : "?"))).toEqual([
      "Esme",
      "Hester",
      "Wesley",
    ]);
    // The community group is the server's answer, labelled with ITS count.
    expect(groups[1]?.label).toBe("From the community · 2 matches");
  });

  it("community rows keep the server's order and are never filtered here", () => {
    const groups = buildFinderGroups({
      query: "zzz-not-in-any-row",
      scope: "community",
      mine: own([]),
      community: list([comm("Zed"), comm("Abe")]),
    });
    expect(communityNames(groups)).toEqual(["Zed", "Abe"]);
  });

  it("a 'Show more' row closes the group while the server holds more", () => {
    const groups = buildFinderGroups({
      query: "",
      scope: "community",
      mine: own([]),
      community: list([comm("Senna"), comm("Kestrel")], { total: 130 }),
    });
    const community = groups.find((g) => g.key === "community");
    expect(community?.label).toBe("From the community · 130");
    expect(community?.rows.map((r) => r.kind)).toEqual(["community", "community", "more"]);
    // Everything shown → no paging row.
    const all = buildFinderGroups({ query: "", scope: "community", mine: own([]), community: COMMUNITY });
    expect(all.find((g) => g.key === "community")?.rows.map((r) => r.kind)).toEqual(["community", "community"]);
  });

  it("own rows keep the server's order (its rank) and are never filtered here", () => {
    const groups = buildFinderGroups({
      query: "zzz-not-in-any-row",
      scope: "mine",
      mine: own([char("Zed"), char("Abe")]),
      community: list([]),
    });
    expect(mineNames(groups)).toEqual(["Zed", "Abe"]);
    // No resume-door meta under a query.
    const first = groups[0]?.rows[0];
    expect(first?.kind === "mine" && first.meta).toBe("no images yet");
  });

  it("an own 'Show more' row closes the group while the server holds more", () => {
    const groups = buildFinderGroups({ query: "", scope: "mine", mine: own([char("Hester")], { total: 57 }), community: list([]) });
    const mine = groups.find((g) => g.key === "mine");
    expect(mine?.label).toBe("My characters · 57");
    expect(mine?.rows.map((r) => r.kind)).toEqual(["mine", "more"]);
    expect(mine?.rows.at(-1)).toMatchObject({ kind: "more", group: "mine" });
  });

  it("an own search still in flight shows no count (no guessed '0 matches')", () => {
    const groups = buildFinderGroups({ query: "zed", scope: "mine", mine: own([], { pending: true }), community: list([]) });
    expect(groups[0]?.label).toBe("My characters");
  });

  it("a FAILED own read is its own group state (rule 13), with a retry row", () => {
    const groups = buildFinderGroups({ query: "zed", scope: "all", mine: own([], { failed: true }), community: list([]) });
    const mine = groups.find((g) => g.key === "mine");
    expect(mine?.failed).toBe(true);
    expect(mine?.label).toBe("My characters");
    expect(mine?.rows).toEqual([{ kind: "retry", id: "mine-retry", group: "mine" }]);
  });

  it("scope narrows to one group; the create row stays", () => {
    const mine = buildFinderGroups({ query: "", scope: "mine", mine: MINE, community: COMMUNITY });
    expect(mine.map((g) => g.key)).toEqual(["mine", "create"]);
    const community = buildFinderGroups({ query: "", scope: "community", mine: MINE, community: COMMUNITY });
    expect(community.map((g) => g.key)).toEqual(["community", "create"]);
  });

  it("empty community hides its group; a zero under a query shows the zero", () => {
    const empty = list([], { any: false });
    expect(
      buildFinderGroups({ query: "", scope: "all", mine: MINE, community: empty }).map((g) => g.key),
    ).toEqual(["mine", "create"]);
    // Nobody opted in at all: a query has nothing to report either.
    expect(
      buildFinderGroups({ query: "zzz", scope: "all", mine: MINE, community: empty }).map((g) => g.key),
    ).toEqual(["mine", "create"]);
    const zero = buildFinderGroups({ query: "zzz", scope: "all", mine: own([]), community: list([]) });
    expect(zero[0]?.rows).toHaveLength(0);
    expect(zero[1]?.label).toBe("From the community · 0 matches");
    expect(zero.at(-1)?.key).toBe("create");
  });

  it("a FAILED community read is its own group state (rule 13), with a retry row", () => {
    const groups = buildFinderGroups({
      query: "",
      scope: "all",
      mine: MINE,
      community: list([], { failed: true }),
    });
    const community = groups.find((g) => g.key === "community");
    expect(community?.failed).toBe(true);
    expect(community?.rows.map((r) => r.kind)).toEqual(["retry"]);
  });
});
