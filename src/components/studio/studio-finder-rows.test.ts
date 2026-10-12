// The finder's grouping: scope → which groups, query → ranking + "N matches"
// labels, the first row as the resume door, the create row always last, and
// the rule-13 failed community group.

import { describe, expect, it } from "vitest";
import { buildFinderGroups, sortByStudioRecency } from "./studio-finder-rows";
import { characterSearchText } from "@/lib/characters/search-text";
import type { Character } from "@/lib/characters/characters";
import type {
  StudioCommunityCharacter,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";

function char(
  name: string,
  over: Partial<StudioPickerCharacter> = {},
  card: Partial<Character> = {},
): StudioPickerCharacter {
  return {
    ref: name.toLowerCase(),
    name,
    avatarPath: "/a",
    favorite: false,
    lastUsedAt: 0,
    studioUsedAt: 0,
    imageCount: 0,
    searchText: characterSearchText({ name, description: "", tags: [], ...card }),
    ...over,
  };
}

/** Mirrors `listGenerableCharacters`: `searchText` = the card fields + `@handle`. */
function comm(
  name: string,
  over: Partial<Omit<StudioCommunityCharacter, "searchText">> = {},
  card: Partial<Character> = {},
): StudioCommunityCharacter {
  const base = {
    publicId: name.toLowerCase(),
    name,
    avatarPath: "/c",
    creatorHandle: "maker",
    popularity: 1200,
    chatStarted: 0,
    tags: ["fantasy"],
    isMine: false,
    ...over,
  };
  return {
    ...base,
    searchText: characterSearchText(
      { name, description: "", tags: base.tags, ...card },
      base.creatorHandle ? [`@${base.creatorHandle}`] : [],
    ),
  };
}

const MINE = [char("Astrid", { studioUsedAt: 1 }), char("Hester", { studioUsedAt: 5 }), char("Wren")];
const COMMUNITY = [comm("Senna"), comm("Kestrel", { tags: ["anime"], creatorHandle: null })];

/** One card carrying a distinct probe word in every searchable field, plus
 *  two fields `characterSearchFields` deliberately excludes. */
const CARD: Partial<Character> = {
  description: "keeps a lighthouse",
  personality: "a pressure valve for the crew",
  scenario: "a stranded zeppelin",
  identity: { age: "30", pronouns: "she/her", hook: "losing her nerve" },
  tags: ["noir"],
  desire: { kinks: ["candlewax"], turnOns: ["velvet gloves"], turnOffs: ["loud chewing"] },
  systemPrompt: "secretprompt",
  firstMessage: "greetingtext",
};

const communityNames = (groups: ReturnType<typeof buildFinderGroups>) =>
  groups.find((g) => g.key === "community")?.rows.map((r) => (r.kind === "community" ? r.name : "?"));
const mineNames = (groups: ReturnType<typeof buildFinderGroups>) =>
  groups.find((g) => g.key === "mine")?.rows.map((r) => (r.kind === "mine" ? r.name : "?"));

describe("sortByStudioRecency", () => {
  it("studio recency first, then chat recency, then name", () => {
    const out = sortByStudioRecency([
      char("B"),
      char("A"),
      char("Chat", { lastUsedAt: 9 }),
      char("Studio", { studioUsedAt: 1 }),
    ]);
    expect(out.map((c) => c.name)).toEqual(["Studio", "Chat", "A", "B"]);
  });
});

describe("buildFinderGroups", () => {
  it("scope all, no query: mine (resume door first) · community · create", () => {
    const groups = buildFinderGroups({ query: "", scope: "all", characters: MINE, community: COMMUNITY });
    expect(groups.map((g) => g.key)).toEqual(["mine", "community", "create"]);
    expect(groups[0]?.label).toBe("My characters · 3");
    const first = groups[0]?.rows[0];
    expect(first?.kind === "mine" && first.name).toBe("Hester");
    expect(first?.kind === "mine" && first.meta).toMatch(/^Continue · /);
    expect(groups[1]?.label).toBe("From the community · 2");
    const senna = groups[1]?.rows[0];
    expect(senna?.kind === "community" && senna.meta).toBe("@maker · 1.2k");
  });

  it("a query ranks prefix hits before substring hits and labels the counts", () => {
    const groups = buildFinderGroups({
      query: "es",
      scope: "all",
      characters: [char("Wesley"), char("Esme"), char("Hester")],
      community: COMMUNITY,
    });
    expect(groups[0]?.label).toBe("My characters · 3 matches");
    expect(groups[0]?.rows.map((r) => (r.kind === "mine" ? r.name : "?"))).toEqual([
      "Esme",
      "Hester",
      "Wesley",
    ]);
    // Community matches on name, handle or tag.
    expect(groups[1]?.label).toBe("From the community · 1 match");
    const tagHit = buildFinderGroups({ query: "anime", scope: "all", characters: [], community: COMMUNITY });
    expect(tagHit[1]?.rows.map((r) => (r.kind === "community" ? r.name : "?"))).toEqual(["Kestrel"]);
    const handleHit = buildFinderGroups({ query: "maker", scope: "all", characters: [], community: COMMUNITY });
    expect(handleHit[1]?.rows).toHaveLength(1);
  });

  describe("card-text search", () => {
    const mine = [char("Amara", {}, CARD), char("Bram")];
    const community = [comm("Senna", { creatorHandle: "inkwell" }, CARD), comm("Kestrel", { creatorHandle: null })];
    const find = (query: string) =>
      buildFinderGroups({ query, scope: "all", characters: mine, community });

    it.each([
      ["description", "lighthouse"],
      ["personality", "pressure valve"],
      ["scenario", "zeppelin"],
      ["identity hook", "losing her nerve"],
      ["tag", "noir"],
      ["kink", "candlewax"],
      ["turn-on", "velvet"],
      ["turn-off", "chewing"],
    ])("finds own + community characters by %s", (_field, query) => {
      const groups = find(query);
      expect(mineNames(groups)).toEqual(["Amara"]);
      expect(communityNames(groups)).toEqual(["Senna"]);
    });

    it("finds a community character by its creator's @handle (with or without the @)", () => {
      expect(communityNames(find("@inkwell"))).toEqual(["Senna"]);
      expect(communityNames(find("inkwell"))).toEqual(["Senna"]);
      // The handle is a community-only extra — own characters don't carry one.
      expect(mineNames(find("inkwell"))).toEqual([]);
    });

    it("every word must match, across fields; one stray word fails the row", () => {
      expect(communityNames(find("inkwell candlewax zeppelin"))).toEqual(["Senna"]);
      expect(mineNames(find("candlewax zeppelin"))).toEqual(["Amara"]);
      expect(communityNames(find("inkwell dragon"))).toEqual([]);
    });

    it("a word that appears nowhere shows both groups' zero", () => {
      const groups = find("xylophone");
      expect(mineNames(groups)).toEqual([]);
      expect(groups.find((g) => g.key === "community")?.label).toBe("From the community · 0 matches");
    });

    it("never matches a field characterSearchFields excludes", () => {
      for (const q of ["secretprompt", "greetingtext"]) {
        expect(mineNames(find(q))).toEqual([]);
        expect(communityNames(find(q))).toEqual([]);
      }
    });

    it("own rows keep the picker's ranking: name-prefix, name-contains, then other fields", () => {
      const groups = buildFinderGroups({
        query: "mar",
        scope: "mine",
        characters: [
          char("Ella", { studioUsedAt: 30 }, { scenario: "a marigold field" }),
          char("Tamar", { studioUsedAt: 20 }),
          char("Marlowe", { studioUsedAt: 10 }),
        ],
        community: [],
      });
      expect(mineNames(groups)).toEqual(["Marlowe", "Tamar", "Ella"]);
    });
  });

  it("scope narrows to one group; the create row stays", () => {
    const mine = buildFinderGroups({ query: "", scope: "mine", characters: MINE, community: COMMUNITY });
    expect(mine.map((g) => g.key)).toEqual(["mine", "create"]);
    const community = buildFinderGroups({ query: "", scope: "community", characters: MINE, community: COMMUNITY });
    expect(community.map((g) => g.key)).toEqual(["community", "create"]);
  });

  it("empty community hides its group; a zero under a query shows the zero", () => {
    expect(
      buildFinderGroups({ query: "", scope: "all", characters: MINE, community: [] }).map((g) => g.key),
    ).toEqual(["mine", "create"]);
    const zero = buildFinderGroups({ query: "zzz", scope: "all", characters: MINE, community: COMMUNITY });
    expect(zero[0]?.rows).toHaveLength(0);
    expect(zero[1]?.label).toBe("From the community · 0 matches");
    expect(zero.at(-1)?.key).toBe("create");
  });

  it("a FAILED community read is its own group state (rule 13), never 'nobody'", () => {
    const groups = buildFinderGroups({ query: "", scope: "all", characters: MINE, community: null });
    const community = groups.find((g) => g.key === "community");
    expect(community?.failed).toBe(true);
    expect(community?.rows).toHaveLength(0);
  });
});
