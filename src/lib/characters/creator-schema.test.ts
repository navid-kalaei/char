import { describe, expect, it } from "vitest";
import { MARGIN_TARGET, MARGIN_WARN } from "@/lib/billing/margin-policy";
import {
  CREATOR_BUILD_COST_MICRO,
  CREATOR_BUILD_ESTIMATE_MICRO,
  CREATOR_BUILD_HOLD_MICRO,
  buildHasWorkPending,
  buildSectionsSchema,
  creatorDealEstimate,
  creatorGreetingsResultSchema,
  creatorOpeningResultSchema,
  creatorIdentityResultSchema,
} from "@/lib/characters/creator-schema";

// The drift guard fragility rule 3 prescribes, for the build's hand-measured
// money constants that `catalog:reprice` CANNOT see. (Dealt suggestions left
// this guard on 2026-09-17, builds followed on 2026-09-23: both are cost-plus
// now, so the CHARGE tracks the provider by construction and what is left to
// guard is the quote — the estimate the button shows, and the hold that caps
// the settle.)
//
// The regression it exists to catch actually happened: the house margin was
// raised 2× → 3× on 2026-08-16 and every catalog was repriced, but these
// constants are hand-measured code, not catalog rows, so the tool walked past
// them. They shipped a full pass at the old multiple while their own doc
// comments claimed to follow the house rule. Nothing was red.

describe("the build's quote honours the house margin", () => {
  it("the estimate IS the measured median cost × MARGIN_TARGET — a derived number, never a typed one", () => {
    expect(CREATOR_BUILD_ESTIMATE_MICRO).toBe(Math.ceil(CREATOR_BUILD_COST_MICRO * MARGIN_TARGET));
  });

  it("the hold covers the estimate with room for an expensive build, and is not a typo", () => {
    // Below the estimate the cap would bind on the MEDIAN build, i.e. the
    // clamp would be the price. Above one warn band over 2× the estimate a
    // fat-fingered digit is a wallet gate nobody meant.
    expect(CREATOR_BUILD_HOLD_MICRO).toBeGreaterThanOrEqual(CREATOR_BUILD_ESTIMATE_MICRO);
    expect(CREATOR_BUILD_HOLD_MICRO).toBeLessThanOrEqual(CREATOR_BUILD_ESTIMATE_MICRO * (2 + MARGIN_WARN));
  });

  it("quotes the same figures it holds and charges against", () => {
    // `maxMicro` is what the Spark button renders as "est. ✦ X" and the ONLY
    // thing standing between the quote and the debit is this multiplication.
    const est = creatorDealEstimate(6, 10_110);
    expect(est.priceMicro).toBe(10_110);
    expect(est.maxMicro).toBe(10_110 * 6);
    expect(est.buildPriceMicro).toBe(CREATOR_BUILD_ESTIMATE_MICRO);
    expect(est.buildMaxMicro).toBe(CREATOR_BUILD_HOLD_MICRO);
  });
});

describe("finishedProse — the truncation guard", () => {
  // Our OWN dialogue convention closes on an `*action*` block, so a finished
  // greeting's last character is the italic marker. The guard read that as a
  // cut-off paragraph and burned a fallback call on a perfect greeting (live
  // 2026-09-07, creator_build_greetings 07:19:49).
  // Two paragraphs and a quoted line: the opener shape the template asks for,
  // so these cases isolate the truncation guard from the opener guard below.
  const greeting = (tail: string, body = `*She waits by the door, saying nothing at all.*\n\n"You came back," she says. `) =>
    creatorGreetingsResultSchema.safeParse({
      alternateGreetings: [`${body}${tail}`, `${body}${tail}`],
    }).success;

  it("accepts prose that closes an italic action block", () => {
    expect(greeting("I can't keep my hands steady when you do anymore.*")).toBe(true);
  });
  it("still accepts the ordinary endings", () => {
    for (const t of ["and she means it.", "you're back?", "stop!", "she trails off…", 'go to bed."']) {
      expect(greeting(t)).toBe(true);
    }
  });
  it("still rejects prose cut off mid-sentence", () => {
    expect(greeting("she reaches for the door and then")).toBe(false);
  });

  // 2026-10-01 (creator-build-together-host-2026-10-01.md): the shapes two
  // off-hosts shipped onto 21 of 24 cards, each of which `proseField` accepted.
  describe("the opener guard — quoted dialogue", () => {
    const opening = (firstMessage: string) =>
      creatorOpeningResultSchema.safeParse({ story: "She stayed at the light after it was decommissioned, and someone has to answer.", firstMessage }).success;

    it("rejects an opener cut before its first spoken line (flash closing the JSON string on `*`)", () => {
      expect(opening("*Click. Click. Click.* Nadia stops tapping the pen the second you settle into the chair across from her. Her eyes run over you once.*")).toBe(false);
    });
    it("rejects speech run into the narration with no marks (glm on an off-host)", () => {
      expect(opening("*The clipboard meets the table with a flat clap.* The paperwork's fine. I've heard enough talking. *She leans back in the chair and waits.*")).toBe(false);
    });
    it("accepts the single-quoted miss the card write repairs", () => {
      expect(opening("*The clipboard meets the table with a flat clap.*\n\n'The paperwork's fine. I've heard enough talking.'\n\n*She leans back in the chair and waits.*")).toBe(true);
    });
    it("accepts the shape the template asks for", () => {
      expect(opening("*The clipboard meets the table with a flat clap.*\n\n\"Strip from the waist down and show me what I'm working with.\"\n\n*She leans back in the chair and waits.*")).toBe(true);
      expect(opening("*The clipboard meets the table with a flat clap.*\n\n“Strip from the waist down and show me what I'm working with.”\n\n*She leans back.*")).toBe(true);
    });
    it("does NOT require paragraph breaks — the fallback writes one-paragraph greetings 10 times in 14, so that rule was an outage", () => {
      expect(opening("*The clipboard meets the table with a flat clap.* \"Strip from the waist down.\" *She leans back in the chair and waits.*")).toBe(true);
    });
    it("holds alternate greetings to the same bar", () => {
      expect(greeting("and she means it.", "*She waits by the door, saying nothing at all.* You came back, she says. ")).toBe(false);
      expect(greeting("and she means it.", `*She waits by the door.* "You came back," she says. `)).toBe(true);
    });
  });
});

// Audit C-L1: the identity stage's free-text age carries the card's 18+ floor,
// so a steered blueprint fails the stage instead of landing a minor-aged card.
describe("creatorIdentityResultSchema age floor", () => {
  const base = { name: "Maren Voss", pronouns: "she/her", hook: "she owes you", tags: ["coastal"] };
  it("keeps adult free-text ages", () => {
    for (const age of ["34", "late 20s", "ageless"]) {
      expect(creatorIdentityResultSchema.safeParse({ ...base, age }).success, age).toBe(true);
    }
  });
  it("refuses a minor", () => {
    for (const age of ["16", "seventeen"]) {
      expect(creatorIdentityResultSchema.safeParse({ ...base, age }).success, age).toBe(false);
    }
  });
});

describe("buildSectionsSchema — per-section readback (audit B7)", () => {
  const ok = { state: "done", at: 1 };

  it("drops ONE malformed section, keeps the rest, and marks the map unreadable", () => {
    const parsed = buildSectionsSchema.parse({ identity: ok, story: { state: "pending" }, voice: ok });
    expect(parsed).toEqual({ identity: ok, voice: ok, unreadable: true });
  });

  it("reads a clean map as-is, and ignores keys it doesn't know", () => {
    expect(buildSectionsSchema.parse({ identity: ok, someFutureSection: { x: 1 } })).toEqual({ identity: ok });
    expect(buildSectionsSchema.parse({})).toEqual({});
  });

  it("marks a non-object map unreadable rather than an empty build", () => {
    expect(buildSectionsSchema.parse("garbage")).toEqual({ unreadable: true });
    expect(buildSectionsSchema.parse(null)).toEqual({ unreadable: true });
  });

  it("keeps the marker across the server → wire → client re-parse", () => {
    const server = buildSectionsSchema.parse({ identity: ok, story: { state: "bogus", at: 1 } });
    const client = buildSectionsSchema.parse(JSON.parse(JSON.stringify(server)));
    expect(client).toEqual({ identity: ok, unreadable: true });
  });

  it("keeps a watcher watching an unreadable build", () => {
    expect(buildHasWorkPending({ unreadable: true }, "settled")).toBe(true);
  });
});
