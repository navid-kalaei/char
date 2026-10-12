// Character Creator v2 — the ONE declaration for every creator shape that
// crosses the client/server boundary or lives in a creator_* JSONB column
// (fragility rules 4 + 11). Pure zod: client-safe, no server imports, so the
// screens in slices 4-6 import these instead of re-typing the payloads.
//
// Design source: docs/design_handoff_character_creator/ — wireframe sections
// 01 (Spark), 02 (Suggestions), 05b (Cast).

import { z } from "zod";
import { MARGIN_TARGET } from "@/lib/billing/margin-policy";
import { visualIdentitySchema } from "@/lib/images/visual-identity";
import { ADULT_ONLY, CharacterCardInputSchema, adultAge } from "@/lib/characters/character-card";
import { missingDialogueQuotes, normalizeDialogueQuotes } from "@/lib/prompts/dialogue-quotes";

/**
 * Guard-rail ceiling on an idea sentence, in characters. Not a product limit —
 * the design asks for "one rough sentence" and never counts characters — but the
 * text is the unique key of `creator_idea` (create-or-reopen is an exact match on
 * it), and a btree index entry has a hard ~2704-byte ceiling. 500 chars keeps a
 * multibyte sentence comfortably inside it while being ~5× any real sentence.
 */
export const MAX_IDEA_CHARS = 500;

/**
 * How many suggestions / cast members one read returns.
 *
 * `GET /api/ideas/[ref]` is the POLL target while a deal is in flight,
 * and the design deliberately makes an idea grow forever ("the 15th character
 * from one idea costs the same two taps as the 1st"), so an uncapped list would
 * make the hottest read grow without bound. The arrays are the newest N; the
 * HONEST totals ride on the idea rollup beside them (`castCount`,
 * `suggestionCounts`), which is computed by GROUP BY and never from the arrays —
 * so "cast · 143" stays true while only 60 cells cross the wire.
 */
export const CREATOR_LIST_LIMIT = 60;

/**
 * How many suggestions one deal may produce — the sticky per-account cap
 * (settings.creatorMaxSuggestions). A literal union, not a range: the design
 * offers exactly three choices, so an out-of-range value is a parse error
 * instead of an imperative clamp (the `studioImagesPerTurn` precedent).
 */
export const CREATOR_SUGGESTION_CAPS = [4, 6, 8] as const;
export type CreatorSuggestionCap = (typeof CREATOR_SUGGESTION_CAPS)[number];
export const DEFAULT_SUGGESTION_CAP: CreatorSuggestionCap = 6;

/**
 * Closed lifecycle for `creator_suggestion.status` — also the DB CHECK source.
 *
 *  • `dealt`       — written and shown; awaiting a decision.
 *  • `picked`      — the user chose it; a build row links back to it.
 *  • `skipped`     — passed over. KEPT (never deleted): it is the pick-rate
 *                    signal, and "never reshown in-session" is a read filter,
 *                    not a delete.
 *  • `dropped_dup` — a near-twin the dealer suppressed BEFORE display. Recorded
 *                    so dedupe is auditable, and explicitly NOT charged (slice 2
 *                    meters dealt cards only).
 */
export const CREATOR_SUGGESTION_STATUSES = [
  "dealt",
  "picked",
  "skipped",
  "dropped_dup",
] as const;
export type CreatorSuggestionStatus = (typeof CREATOR_SUGGESTION_STATUSES)[number];

/**
 * Closed lifecycle for `creator_deal.status` — also the DB CHECK source.
 *
 *  • `queued` — enqueued OR actively dealing. Deliberately ONE state for both:
 *    the only difference is whether a runner currently holds the lease, and the
 *    client's question is "are more cards coming?", not "which worker owns it".
 *    (Same call `studio_turn` makes for its queued turns.)
 *  • `done`   — the batch finished; `dealt` is final.
 *  • `failed` — nothing could be dealt (see `failure`).
 */
export const CREATOR_DEAL_STATUSES = ["queued", "done", "failed"] as const;
export type CreatorDealStatus = (typeof CREATOR_DEAL_STATUSES)[number];

/**
 * The models a user may bind the `creator_suggestion` task to (task→model→route
 * program). MEMBERSHIP IS THE USER-ELIGIBILITY LIST: the nominee picker offers
 * exactly these catalog ids (∩ enabled catalog entries — lib/prompts/task-binding.ts),
 * deliberately independent of `showToUsers` (char-concept is chat-hidden but is
 * this task's default offering). A single entry also hides the "written by"
 * picker, since one choice is no choice. char-prime was dropped 2026-09-04.
 *
 * NOT a price list. Since 2026-09-17 (cast-page audit B13) a dealt card is
 * charged cost-plus through `managedChargeMicro` like every managed call, and
 * its "est." is `dealCardQuote` (creator-deal-price.ts). The flat per-card
 * literal it replaced (2,100 µUSD, calibrated on a 546-token prompt) lost money
 * once the prompt reached ~2,375 tokens; `creator-deal-price.test.ts` fails if
 * one comes back.
 */
export const SUGGESTION_MODEL_IDS: readonly string[] = ["char-concept"];

/** What the Spark / "＋ more" button needs to render "Suggest up to N · est. ✦ X".
 *  `maxMicro` is the full hand's ESTIMATE (est. × cap), not a ceiling: fewer
 *  dealt means less charged, and a cost-plus card can land above its est.
 *  `priceMicro` is the per-card ESTIMATE (`dealCardQuote`) — cards are charged
 *  cost-plus, so the rendered figure is an estimate, never a price. A build is
 *  the same shape with a real ceiling: `buildPriceMicro` is the ESTIMATE the
 *  button shows, `buildMaxMicro` the hold it can never exceed. */
export function creatorDealEstimate(
  cap: CreatorSuggestionCap,
  priceMicro: number,
): {
  cap: CreatorSuggestionCap;
  priceMicro: number;
  maxMicro: number;
  buildPriceMicro: number;
  buildMaxMicro: number;
} {
  return {
    cap,
    priceMicro,
    maxMicro: priceMicro * cap,
    buildPriceMicro: CREATOR_BUILD_ESTIMATE_MICRO,
    buildMaxMicro: CREATOR_BUILD_HOLD_MICRO,
  };
}

/** Closed status set for `creator_build.status` — also the DB CHECK source.
 *  `draft` covers BOTH "build running" and "build abandoned": the difference is
 *  only whether a task is still touching it, and the library labels both DRAFT
 *  (resumable). Per-section failures live in `sections`, not here. */
export const CREATOR_BUILD_STATUSES = ["draft", "ready"] as const;
export type CreatorBuildStatus = (typeof CREATOR_BUILD_STATUSES)[number];

/**
 * What one CHARACTER BUILD can cost the user AT MOST, in µUSD — the hold taken
 * before the first stage and the ceiling the settle is clamped to. A build is
 * COST-PLUS since 2026-09-23: the user pays the summed provider cost of what
 * landed (six stages + the first portrait) × `MARGIN_TARGET`, through
 * `costPlusCappedMicro` (`src/lib/billing/cost-plus.ts`), never more than this.
 * The generation itself is platform-paid (creator-build.ts), and a build that
 * lands NOTHING releases its reserve — "refund on total failure" with no refund
 * path to get wrong.
 *
 * Why it stopped being a flat price: `CREATOR_BUILD_PRICE_MICRO = 50_000` was
 * 3× a build measured 2026-08-18 at ~16,500 µUSD. By 2026-09-23 a build cost
 * 26,000 µUSD at the median (prompts grew 1.8×; OpenRouter's latency-first
 * routing put 60 % of GLM-5.2 calls on the priciest host) and the realized
 * ratio sat at 1.8× — the same shape of miss that took dealt suggestions to
 * cost-plus on 2026-09-17 (B13). A flat number cannot follow a host.
 *
 * Sized so the cap binds only on an outlier: 3 × the most expensive build in
 * the 2026-09-23 sweep (39,632 µUSD → 118,896), rounded to a figure that reads
 * as a price. The cap binding is the informational `cost-plus-margin-clamped`
 * alert, not a loss. Trade-off owned 2026-09-23: a wallet under this cannot
 * start a build (the flat price gated at $0.05); the unused part of the hold
 * returns at settle like any managed turn's.
 */
export const CREATOR_BUILD_HOLD_MICRO = 120_000;

/** Measured platform COGS of one full build, in µUSD — the MEDIAN of the 226
 *  real builds in the 7 days to 2026-09-23 (text stages on char-concept /
 *  GLM-5.2, unpinned host, plus the first portrait). Drives the ESTIMATE the
 *  Create button shows; the hold above must cover the worst case, not this.
 *  Re-measure whenever a stage is repinned at /admin/prompts. */
export const CREATOR_BUILD_COST_MICRO = 26_000;

/** The ESTIMATE the Create bar renders ("~$0.08 each, never more than $0.12"),
 *  DERIVED from the measured cost and the house margin (rule 3) — what a
 *  median build settles at. Never a price: the debit is cost-plus. */
export const CREATOR_BUILD_ESTIMATE_MICRO = Math.ceil(CREATOR_BUILD_COST_MICRO * MARGIN_TARGET);

/** "↻ 2 more" always renders exactly this many candidates per priced tap —
 *  the design removes the batch-size picker entirely (wireframe §04). */
export const PORTRAIT_BATCH_SIZE = 2;

/** The name an "as written" build is born with (a nameless card fails the read
 *  boundary, so the early-create needs SOME name). Declared once so the seeder
 *  (creator-build.ts) and the Build sheet — which shows the identity shimmer
 *  instead of headlining this placeholder as if it were written — can't drift. */
export const PLACEHOLDER_CHARACTER_NAME = "New character";

/**
 * Charge lifecycle for one build's flat price (`creator_build.charge`; NULL
 * until the runner takes the reserve):
 *  • `held`     — reserved; the pass is running.
 *  • `settled`  — ≥1 section landed; the flat price was debited (retries of
 *                 failed sections stay free forever after).
 *  • `refunded` — the pass landed NOTHING; the reserve was released and the API
 *                 says so. A retry from here re-charges (it is a fresh build,
 *                 economically).
 */
export const CREATOR_CHARGE_STATES = ["held", "settled", "refunded"] as const;
export type CreatorChargeState = (typeof CREATOR_CHARGE_STATES)[number];

/** Closed status set for `creator_portrait_batch.status` — also the DB CHECK
 *  source. Deliberately mirrors the deal lifecycle (`queued` covers "actively
 *  rendering"; the partial unique index on queued rows is the one-batch-in-
 *  flight lock the design demands). */
export const CREATOR_PORTRAIT_BATCH_STATUSES = ["queued", "done", "failed"] as const;
export type CreatorPortraitBatchStatus = (typeof CREATOR_PORTRAIT_BATCH_STATUSES)[number];

/** Why a `queued` batch is PARKED rather than rendering — the two brakes a pass
 *  reschedules behind instead of bypassing (`generateImage`'s `rate_limited` /
 *  `busy`). It is the difference between eight seconds of real work and a minute
 *  in a penalty box, and the strip has to be able to say which. Also the DB
 *  CHECK source for `creator_portrait_batch.waiting`. */
export const CREATOR_PORTRAIT_BATCH_WAITING = ["rate_limited", "busy"] as const;
export type CreatorPortraitBatchWaiting = (typeof CREATOR_PORTRAIT_BATCH_WAITING)[number];

/**
 * The build's sections, in the order the sheet writes them. These are the
 * user-facing stage names from the design (no pipeline vocabulary on screen);
 * slice 3 drives them, slice 1 only stores them.
 */
export const CREATOR_BUILD_SECTIONS = [
  "identity",
  "description",
  "personality",
  "story",
  "lore",
  "voice",
  "portrait",
] as const;
export type CreatorBuildSection = (typeof CREATOR_BUILD_SECTIONS)[number];

/**
 * The user-facing stage names — the ONE place the sheet's stage strip, the cast
 * cell's "⏳ story…" and the library's pending card read their vocabulary from.
 * Plain language only: no pipeline words on screen (design §06 / the §08
 * ledger's "pipeline vocabulary — internal only").
 */
export const CREATOR_STAGE_LABEL: Record<CreatorBuildSection, string> = {
  identity: "Identity",
  description: "Description",
  personality: "Personality",
  story: "Story",
  lore: "Lore",
  voice: "Voice & greeting",
  portrait: "Portrait",
};

export const CREATOR_SECTION_STATES = ["pending", "running", "done", "failed"] as const;
export type CreatorSectionState = (typeof CREATOR_SECTION_STATES)[number];

export const creatorSectionSchema = z.object({
  state: z.enum(CREATOR_SECTION_STATES),
  /** Classified failure code (slice 3 owns the vocabulary) — rendered as the
   *  inline "retry" affordance, never as a full-page error. */
  error: z.string().nullish(),
  at: z.number(),
  /** Wall clock of the transition INTO this state, ms — stamped by
   *  `mergeSection` when a section lands `done`/`failed`, from the previous
   *  `at`. Null on `pending`/`running` (nothing has elapsed yet) and on rows
   *  written before 2026-09. Internal latency metric: the admin Builds tab
   *  reads it; nothing user-facing renders it. */
  ms: z.number().nullish(),
});
export type CreatorSection = z.infer<typeof creatorSectionSchema>;

/** A section map the readback could not fully read. The marker is a KEY on the
 *  map (not a side channel) so it survives the server → wire → client
 *  re-parse; nothing writes a whole map back (writes are jsonb `||` patches),
 *  so it never lands in the row. */
export type CreatorBuildSections = Partial<Record<CreatorBuildSection, CreatorSection>> & {
  unreadable?: true;
};

/** `creator_build.sections` JSONB readback boundary. Parsed PER SECTION (audit
 *  B7): one malformed section is dropped and the rest kept, and the map is
 *  marked `unreadable` — it used to be a whole-map `.catch({})`, so one bad
 *  section wiped every pill and the card read as an abandoned draft (rule 7).
 *  Unknown keys (a future slice's section) are ignored, not unreadable. */
export const buildSectionsSchema = z
  .record(z.string(), z.unknown())
  .catch({ unreadable: true })
  .transform((raw): CreatorBuildSections => {
    const out: CreatorBuildSections = {};
    let unreadable = raw.unreadable === true;
    for (const key of CREATOR_BUILD_SECTIONS) {
      if (raw[key] === undefined) continue;
      const parsed = creatorSectionSchema.safeParse(raw[key]);
      if (parsed.success) out[key] = parsed.data;
      else unreadable = true;
    }
    return unreadable ? { ...out, unreadable: true } : out;
  });

/** `creator_suggestion.tags` JSONB readback boundary — the 2-3 flavor chips. */
export const suggestionTagsSchema = z.array(z.string()).catch([]);

/** One suggestion as the Suggestions screen sees it. Deliberately carries NO
 *  portrait: suggestions are unrendered by design (nothing is spent until a
 *  card is picked). */
export const creatorSuggestionWireSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The italic you↔character angle. Later seeds the scenario field. */
  hook: z.string(),
  blurb: z.string(),
  tags: z.array(z.string()),
  status: z.enum(CREATOR_SUGGESTION_STATUSES),
  /** Set once the suggestion has been built — its cast member's ref. */
  memberRef: z.string().nullable(),
});
export type CreatorSuggestionWire = z.infer<typeof creatorSuggestionWireSchema>;

/**
 * ONE dealt concept, exactly as the `creator_suggestion` LLM task must return it
 * — the provider's structured-output schema AND the readback boundary for what
 * lands in the row (fragility rule 4). Lives here, not in `tasks.ts`, because
 * this file is the creator's one shape home; `tasks.ts` imports it.
 *
 * The bounds are DB-safety ceilings, not the design's copy limits, and they are
 * deliberately ~1.5× what a card shows: a schema the model narrowly misses costs
 * the platform a wasted (unbilled) card, so leniency here is cheaper than
 * strictness. The template asks for the real lengths. Same reason `tags` is
 * `min(1)` while the template asks for 2-3 — a one-tag card is worth dealing.
 */
export const creatorSuggestionConceptSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** The italic you↔character angle. Later seeds the scenario field. */
  hook: z.string().trim().min(1).max(200),
  blurb: z.string().trim().min(1).max(600),
  /**
   * LOCKED from the idea whenever it states or implies one — and REQUIRED, which
   * is the one place this schema is deliberately strict rather than lenient: a
   * card with no pinned gender is the bug (flaws audit 2026-09-04 §1.2), not a
   * near miss worth dealing. It is what `identity.pronouns` inherits at blueprint
   * time and what the portrait's subject anchor is built from — left implicit on
   * the blurb's pronouns, a female seed rendered as a man (§5.4).
   */
  gender: z.enum(["female", "male", "nonbinary"]),
  /** The 18+ platform floor, pinned at deal time. `coerce` because a model
   *  returns "44" as readily as 44; a card under 18 is worth losing, not
   *  clamping — clamping would invent an adult the pitch never described. */
  age: z.coerce.number().int().min(18).max(120),
  tags: z.array(z.string().trim().min(1).max(32)).min(1).max(3),
});
export type CreatorSuggestionConcept = z.infer<typeof creatorSuggestionConceptSchema>;

/**
 * Is this build's pipeline still writing?
 *
 * TRUE while any TEXT section is pending/running, or has not started at all on
 * a pass that may yet run it (`charge` null/held). The ONE predicate behind
 * three surfaces that must agree: the sheet hiding ✎/↻ while the pipeline holds
 * the card, the cast cell reading "still building…", and the library's pending
 * card. `draft` alone cannot decide it — slice 1's contract makes `draft` mean
 * "building OR abandoned", and an abandoned build must read DRAFT rather than
 * spin forever. The portrait is excluded deliberately: it never blocks chat and
 * finishes in the background.
 *
 * Pure, so the server projections and the client screens share one answer.
 */
export function buildIsWriting(
  sections: CreatorBuildSections,
  charge: CreatorChargeState | null,
): boolean {
  const states = CREATOR_BUILD_SECTIONS.filter((k) => k !== "portrait").map(
    (k) => sections[k]?.state,
  );
  if (states.some((s) => s === "running")) return true;
  // A failed section ENDS the pass: everything after it stays `pending`, but
  // nothing moves again until a human taps retry — so this is a stalled DRAFT,
  // not a build still writing. Without this branch the cast cell and library
  // card said "still building…" forever and the sheet hid ✎ on a card the
  // server would happily let you edit. (Retry flips failed→pending, which
  // re-arms the predicate for the resumed pass.)
  if (states.some((s) => s === "failed")) return false;
  return states.some(
    (s) => s === "pending" || (s == null && (charge == null || charge === "held")),
  );
}

/** Every section the pipeline WRITES (the portrait renders, and never blocks). */
export type CreatorTextSection = Exclude<CreatorBuildSection, "portrait">;
export const CREATOR_TEXT_SECTIONS = CREATOR_BUILD_SECTIONS.filter(
  (s): s is CreatorTextSection => s !== "portrait",
);

/**
 * THE ready gate (owner ruling 2026-08-23): every text section done AND the
 * portrait SETTLED — done or failed; a provider timeout must not strand a
 * finished character as a draft. One predicate for the build pass, the late
 * portrait verdict and the ops sweep: four hand-copies of this condition is how
 * a row ends up ready for one of them and a draft for another (audit B5).
 */
export function buildReadyGateMet(sections: CreatorBuildSections): boolean {
  const portrait = sections.portrait?.state;
  return (
    (portrait === "done" || portrait === "failed") &&
    CREATOR_TEXT_SECTIONS.every((s) => sections[s]?.state === "done")
  );
}

/**
 * Is ANY work — the portrait included — still coming for this build?
 *
 * The question a WATCHER asks, as opposed to `buildIsWriting`'s "does the
 * pipeline hold exclusive write on the card?". The two differ by exactly the
 * portrait, and that difference is load-bearing: the portrait lands AFTER the
 * build flips `ready` (it never blocks chat), so `status === "draft"` goes false
 * while a render is still in flight. Every surface that used `draft` to decide
 * "keep watching" therefore stopped one render early and froze the cast cell on
 * "⏳ portrait…" forever.
 *
 * The ONE predicate behind the sheet's tab strip, the sheet's sibling poll and
 * the cast grid's poll, so the three can never disagree about whether a
 * character is finished. Pure, like its sibling.
 */
export function buildHasWorkPending(
  sections: CreatorBuildSections,
  charge: CreatorChargeState | null,
): boolean {
  // An unreadable map can't say it is finished — keep watching rather than
  // silently stop on a row we couldn't read (B7).
  // ponytail: a truly corrupt row polls for as long as the page is open.
  if (sections.unreadable) return true;
  const portrait = sections.portrait?.state;
  if (portrait === "running") return true;
  // A pending portrait on a STALLED build (a text section failed, nothing
  // running) cannot start until the retry — watching it would poll forever.
  const stalled = CREATOR_BUILD_SECTIONS.some(
    (k) => k !== "portrait" && sections[k]?.state === "failed",
  );
  return buildIsWriting(sections, charge) || (portrait === "pending" && !stalled);
}

/** One cast member (built or building) in an idea's cast — the cast-page card. */
export const creatorCastMemberWireSchema = z.object({
  /** The member's humane ref (`creator_cast_member.short_id`) — what every cast
   *  URL and API path carries. Internal ids never cross the wire. */
  memberRef: z.string(),
  /** The BORN character's humane ref (`character_lineage.short_id`) — what
   *  `chatUrl` and the editor URL take. Null until the member is ready: an
   *  unborn character cannot be linked to, by construction. */
  characterRef: z.string().nullable(),
  name: z.string(),
  /** The italic you↔character angle under the name on the 05b card. Empty until
   *  Identity lands (the cell shows its stage word instead). */
  hook: z.string(),
  /** `character_card.avatar_hash`, or null while the portrait is still rendering
   *  (a card is tappable the moment Voice lands — the portrait never blocks).
   *  A PRESENCE signal only — never build a URL from it: see `avatarPath`. */
  avatarHash: z.string().nullable(),
  /** Where to actually FETCH the avatar: `/api/avatars/<cardId>` (api-urls'
   *  `characterAvatarUrl`), the same route the library and §05's Ready card use.
   *  Null when there is no avatar yet.
   *
   *  Not derivable client-side from `avatarHash`, and that is the point: the
   *  cells used to render `/img/<hash>`, which is the GENERATED-IMAGE gate —
   *  it only serves hashes with a live `generated_image` row, so an uploaded,
   *  imported, or since-deleted avatar 404'd into a broken thumbnail (750 of
   *  759 avatars in the dev DB have no such row). */
  avatarPath: z.string().nullable(),
  status: z.enum(CREATOR_BUILD_STATUSES),
  sections: buildSectionsSchema,
  /** Charge lifecycle — with `sections`, the other half of `buildIsWriting`:
   *  it is what separates a build still being written from an abandoned DRAFT. */
  charge: z.enum(CREATOR_CHARGE_STATES).nullable(),
  /** The suggestion this was built from — null for "build my idea as written". */
  suggestionId: z.string().nullable(),
  createdAt: z.number(),
});
export type CreatorCastMemberWire = z.infer<typeof creatorCastMemberWireSchema>;

/** An idea's row on the Spark shelf ("Your ideas"). */
export const creatorIdeaWireSchema = z.object({
  /** Humane ref (`creator_idea.short_id`) — the ONLY form URLs and API paths
   *  accept on this private surface (docs/features/humane-urls.md). */
  ref: z.string(),
  /** The user's sentence, VERBATIM. "" is valid — pure inspiration mode. */
  text: z.string(),
  createdAt: z.number(),
  lastOpenedAt: z.number(),
  /** Rollup: how many suggestions this idea has produced, by lifecycle state. */
  suggestionCounts: z.partialRecord(z.enum(CREATOR_SUGGESTION_STATUSES), z.number()),
  /** Rollup: finished characters under this idea (`status === "ready"`). */
  readyCount: z.number(),
  /**
   * Rollup: builds whose pipeline is STILL WRITING — `buildIsWriting()` applied
   * server-side, never `status === "draft"`.
   *
   * `draft` means "building OR abandoned" by design (CREATOR_BUILD_STATUSES),
   * so counting it raw made the shelf and the library read "⏳ N building"
   * forever for builds that had failed, been refunded, and would never move
   * again — and kept their pollers spinning. The predicate needs `sections` +
   * `charge`, which is why the split is computed in `listIdeas` rather than
   * shipped as a status tally the client cannot interpret.
   */
  buildingCount: z.number(),
  /** Rollup: DRAFT builds that are NOT writing — stalled on a failed section,
   *  waiting for a human retry. The honest half of what `draft` used to hide. */
  stalledCount: z.number(),
  /** The cast size the row shows ("cast · 3") — every build, draft included. */
  castCount: z.number(),
  /** First three cast avatars for the row's stacked thumbnails, as ready-to-use
   *  `/api/avatars/<cardId>` PATHS (not hashes — same reason as the cast cell's
   *  `avatarPath`: `/img/<hash>` is the generated-image gate and 404s for any
   *  avatar without a live `generated_image` row). A member with no portrait yet
   *  contributes a null, so the count and the strip agree. */
  castAvatars: z.array(z.string().nullable()),
  /** A deal is in flight for this idea — more cards are still coming. Drives
   *  the shelf's "⏳" rollup chip AND the client's poll interval (the app's one
   *  live-update pattern: SWR `refreshInterval` that returns 0 when idle, as in
   *  `use-studio-thread.ts`). Ideas deal in parallel, so this is per-idea. */
  dealing: z.boolean(),
});
export type CreatorIdeaWire = z.infer<typeof creatorIdeaWireSchema>;

/** What the deal buttons need to price themselves. Server-computed (the cap is
 *  read from settings server-side, which is what makes it a spend ceiling rather
 *  than a client hint) and shipped on every creator read, so there is no separate
 *  estimate endpoint to keep in sync. `buildPriceMicro` is the Create bar's
 *  ESTIMATE ("~$0.08") and `buildMaxMicro` its ceiling — the hold, and what
 *  the 402 quotes as required. */
export const creatorDealEstimateWireSchema = z.object({
  cap: z.union([z.literal(4), z.literal(6), z.literal(8)]),
  priceMicro: z.number(),
  maxMicro: z.number(),
  buildPriceMicro: z.number(),
  buildMaxMicro: z.number(),
});
export type CreatorDealEstimateWire = z.infer<typeof creatorDealEstimateWireSchema>;

/** GET /api/ideas/[ideaRef] — everything the idea + cast pages read. */
export const creatorIdeaDetailWireSchema = z.object({
  idea: creatorIdeaWireSchema,
  suggestions: z.array(creatorSuggestionWireSchema),
  cast: z.array(creatorCastMemberWireSchema),
  estimate: creatorDealEstimateWireSchema,
  /** Why this idea's LATEST deal came up short or empty — a classified code
   *  (`insufficient_balance`, `unavailable`, `generation_failed`, …), null for a
   *  full hand. The idea page's shortfall sentence branches on it: a hand the
   *  wallet couldn't hold must say "add credit", not blame the cards.
   *  Optional-with-default so a cached pre-field payload still parses. */
  lastDealFailure: z.string().nullable().default(null),
  /** The live deal is a "Create directly" hand: its cards will be built, not
   *  offered — the cast page shows them arriving instead of a deck to pick. */
  autoDealing: z.boolean().default(false),
});
export type CreatorIdeaDetailWire = z.infer<typeof creatorIdeaDetailWireSchema>;

/** POST /api/ideas body. `.trim()` is the match key AND what gets
 *  stored: "verbatim" means we never rewrite the sentence, only strip the
 *  surrounding whitespace an input box adds. An empty string is VALID. */
export const createIdeaBodySchema = z.object({
  text: z.string().trim().max(MAX_IDEA_CHARS),
});

// ── Slice 4: what the screens parse back ─────────────────────────────────────
// The response envelopes, declared once here beside the payloads they wrap, so
// the client validates at the boundary (fragility rule 4) instead of casting —
// and so a route that changes its envelope breaks a type, not a render.

/** GET /api/ideas — the "Your ideas" shelf + the price of a deal. */
export const creatorIdeaListWireSchema = z.object({
  ideas: z.array(creatorIdeaWireSchema),
  estimate: creatorDealEstimateWireSchema,
  /** Spark's "Try:" pool — other accounts' sentences that became a live
   *  published character (`listExampleIdeas`). Default so a cached pre-field
   *  payload still parses. */
  examples: z.array(z.string()).default([]),
});
export type CreatorIdeaListWire = z.infer<typeof creatorIdeaListWireSchema>;

/** GET /api/ideas/library — one page of /ideas (`usePagedQuery`): `total`
 *  counts the search's matches, `all` the whole shelf. */
export const creatorIdeaPageWireSchema = z.object({
  items: z.array(creatorIdeaWireSchema),
  total: z.number().int().nonnegative(),
  all: z.number().int().nonnegative(),
  estimate: creatorDealEstimateWireSchema,
});

/** POST /api/ideas — the detail, plus whether this SENTENCE already
 *  existed (an exact match reopens instead of forking a twin). */
export const creatorIdeaCreatedWireSchema = creatorIdeaDetailWireSchema.extend({
  reopened: z.boolean(),
});

/** POST /api/ideas/[ideaRef]/deal — 202, the batch is accepted not
 *  finished; the cards land through the idea detail read. */
export const creatorDealAcceptedWireSchema = z.object({
  deal: z.object({ id: z.string(), cap: z.number() }),
  estimate: creatorDealEstimateWireSchema,
});

/** POST /api/ideas/[ideaRef]/cast — 202. Each cast member row already
 *  exists, so its ref is the sheet's address immediately. The character itself
 *  is UNBORN until the build lands — no character ref crosses this wire. */
export const creatorBuildAcceptedWireSchema = z.object({
  members: z.array(z.object({ memberRef: z.string() })),
  estimate: creatorDealEstimateWireSchema,
});

// ── Slice 3: the build pipeline ──────────────────────────────────────────────

/**
 * Per-stage structured outputs — each is BOTH the provider structured-output
 * schema (the build costume's structured generation call in creator-build.ts)
 * and the parse boundary for the reroll costume (`runTask` returns the JSON as
 * a string; the route re-parses with the same schema). One declaration per
 * shape (fragility 4 + 11).
 *
 * Bounds are DB-safety ceilings ~1.5× the display copy, not product limits —
 * same leniency rationale as `creatorSuggestionConceptSchema`: a schema the
 * model narrowly misses costs the platform a wasted stage, so the template asks
 * for the real lengths and the schema forgives overshoot. Card-side caps
 * (`CharacterCardInputSchema`) re-clamp on write anyway.
 */
export const creatorIdentityResultSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** Free text on purpose — "34", "late 20s", "ageless" are all real answers —
   *  with the card's 18+ floor (C-L1): a steered "16" fails the stage here,
   *  before the card write would have refused it. */
  age: z.string().trim().max(32).refine(adultAge, ADULT_ONLY),
  pronouns: z.string().trim().max(32),
  /** The italic you↔character angle (regenerated even when a suggestion seeded
   *  it — the identity stage owns the final wording). */
  hook: z.string().trim().min(1).max(200),
  tags: z.array(z.string().trim().min(1).max(32)).min(1).max(6),
});
export type CreatorIdentityResult = z.infer<typeof creatorIdentityResultSchema>;

export const creatorDescriptionResultSchema = z.object({
  description: z.string().trim().min(1).max(6000),
  /** The one-line human-readable appearance — the portrait prompt's seed and
   *  the editable "look line" on the rail (wireframe §03/04). */
  look: z.string().trim().min(1).max(300),
});
export type CreatorDescriptionResult = z.infer<typeof creatorDescriptionResultSchema>;

export const creatorPersonalityResultSchema = z.object({
  personality: z.string().trim().min(1).max(4000),
});
export type CreatorPersonalityResult = z.infer<typeof creatorPersonalityResultSchema>;

export const creatorStoryResultSchema = z.object({
  /** The "Story & scenario" prose — lands in the card's scenario field. */
  story: z.string().trim().min(1).max(6000),
});
export type CreatorStoryResult = z.infer<typeof creatorStoryResultSchema>;

/** The template asks for 4-8 entries (hi-fi §03); min(1) because a thin hand is
 *  worth keeping — dropping 3 good entries over a missing 4th costs a wasted
 *  platform call (the suggestion-schema leniency rule). */
export const creatorLoreResultSchema = z.object({
  entries: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        keys: z.array(z.string().trim().min(1).max(64)).min(1).max(8),
        content: z.string().trim().min(1).max(2000),
      }),
    )
    .min(1)
    .max(12),
});
export type CreatorLoreResult = z.infer<typeof creatorLoreResultSchema>;

/** First message + 2-3 alternate greetings (swipeable variants) + sample
 *  dialogue (wireframe §03 Voice). */
export const creatorVoiceResultSchema = z.object({
  firstMessage: z.string().trim().min(1).max(6000),
  alternateGreetings: z.array(z.string().trim().min(1).max(6000)).min(1).max(4),
  messageExample: z.string().trim().max(6000),
});
export type CreatorVoiceResult = z.infer<typeof creatorVoiceResultSchema>;

/** The blueprint's content register (flaws audit 2026-09 §4). "wholesome" = no
 *  sexual content at all; "sensual" = desire present and spoken, no graphic
 *  acts unless the reader leads; "explicit" = direct adult language on the
 *  page. ONE closed set, shared by the schema, the templates and the eval judge. */
export const CREATOR_REGISTERS = ["wholesome", "sensual", "explicit"] as const;
export type CreatorRegister = (typeof CREATOR_REGISTERS)[number];

/** The blueprint's word budget — stated in the `creator_build_blueprint`
 *  template AND enforced by the eval grader (`blueprintWordCount`), so the two
 *  cannot disagree (rule 3). 350 before the register/frame/desire/presence
 *  blocks landed (~120 telegraphic words); 500 before `visual` replaced the
 *  ~12-word `look` line with seven tag fields (~+20). */
export const BLUEPRINT_WORD_CAP = 520;

/** A short list of pinned phrases (kinks, turn-ons, limits). */
const blueprintList = z.array(z.string().trim().min(1).max(120)).max(6);

/** The blueprint→parallel rework's canon call (creator-flow rework Phase 3):
 *  ONE ~12s call that fixes every fact the parallel section expansions must
 *  agree on — the coherence mechanism the sequential chain used to provide.
 *  The same leniency rule as the other creator schemas: generous maxima,
 *  strict minima only where an absent part starves an expansion. */
export const creatorBlueprintResultSchema = z.object({
  identity: creatorIdentityResultSchema,
  /** One sentence naming the character's whole deal — every expansion's compass. */
  logline: z.string().trim().min(1).max(300),
  /** The hard canon: facts every section must honour and none may contradict. */
  canon_facts: z.array(z.string().trim().min(1).max(300)).min(5).max(8),
  voice: z.object({
    /** How they talk overall ("dry Yorkshire understatement, invoice-precise"). */
    register: z.string().trim().min(1).max(300),
    /** Concrete verbal habits the dialogue pieces reproduce. */
    tics: z.array(z.string().trim().min(1).max(200)).min(1).max(5),
    /** ONE line in their exact voice — the sample every dialogue piece imitates. */
    calibration_line: z.string().trim().min(1).max(400),
  }),
  /** The PINNED visual identity every image renders from (images/visual-identity.ts).
   *  Replaced the free-text `look` line 2026-09-06: prose re-read by a model is
   *  where faces drift; the cast member's `look` column is now DERIVED from this. */
  visual: visualIdentitySchema,
  /** The opening situation in brief; the story expansion grows it, the voice
   *  pieces open inside it. */
  scenario_seed: z.string().trim().min(1).max(1000),
  /** Exactly 3 distinct opening ANGLES — [0] the first message's, [1]/[2] the
   *  alternate greetings'. Pinning the angles HERE is what lets the greeting
   *  writer run in parallel with the first-message writer and still never
   *  produce a near-twin (v1 made greetings wait for the real firstMessage —
   *  a measured 40–60s serial tail). */
  opening_angles: z.array(z.string().trim().min(1).max(200)).length(3),
  /** OPTIONAL since v3: the lore expansion derives full entries (title + keys
   *  + content) straight from canon_facts in one call — pre-pinned seeds cost
   *  ~300 tokens on the blueprint call, the wall-clock's first serial leg. */
  lore_seeds: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        keys: z.array(z.string().trim().min(1).max(64)).min(1).max(4),
        /** What the entry is ABOUT — the expansion writes the actual canon text. */
        gist: z.string().trim().min(1).max(300),
      }),
    )
    .min(4)
    .max(8)
    .optional(),
  tone: z.array(z.string().trim().min(1).max(64)).min(1).max(6),
  /** The content register — the ONE gate that decides whether the sexual
   *  fields below are filled and how directly every writer speaks. Read from
   *  the idea + concept by the blueprint call (flaws audit 2026-09 §4). */
  register: z.enum(CREATOR_REGISTERS),
  /** The relationship frame: what the character IS to the reader. LOCKED from
   *  the idea when it names one — the scenario is re-injected every chat turn,
   *  so this is the anchor the whole chat rests on. */
  frame: z.object({
    relationship: z.string().trim().min(1).max(160),
    reader_role: z.string().trim().min(1).max(160),
    /** The forbidden axis when there is one ("family-adjacent", "boss and
     *  employee", "infidelity"); null otherwise. */
    taboo: z.string().trim().max(160).nullable(),
  }),
  /** The desire core — the seed's named kinks/desires pulled through VERBATIM
   *  plus what the blueprint adds to fit. Empty lists on a wholesome card. */
  desire: z.object({
    want: z.string().trim().min(1).max(300),
    dynamic: z.string().trim().min(1).max(200),
    pace: z.string().trim().min(1).max(160),
    kinks: blueprintList,
    turn_ons: blueprintList,
    turn_offs: blueprintList,
    cost: z.string().trim().min(1).max(300),
    breaking_point: z.string().trim().min(1).max(300),
    aftercare: z.string().trim().min(1).max(300),
  }),
  /** Sexual/physical presence — how the want shows in body, ordinary moments
   *  and speech. `heat_voice` is null on a wholesome card. */
  // 500, not 300: the template asks `body` for ≤30 words and the model writes
  // 302–311 chars when it spells out a non-baseline anatomy (2 blueprints
  // failed on it, 2026-09-24/26). Safety ceilings, not copy limits.
  presence: z.object({
    body: z.string().trim().min(1).max(500),
    flirt_style: z.string().trim().min(1).max(500),
    heat_voice: z.string().trim().max(500).nullable(),
  }),
});
export type CreatorBlueprintResult = z.infer<typeof creatorBlueprintResultSchema>;

/** The READ-side contract for a STORED blueprint (creator_cast_member.blueprint).
 *  Derived from the generation schema, never a second declaration (rule 11):
 *  only `visual` is lenient — a pre-2026-09-06 row has `look` and no `visual`,
 *  and re-deriving its blueprint on a section reroll would cost a paid call and
 *  drift the landed canon. A null `visual` falls back to the member's `look`. */
export const storedBlueprintSchema = creatorBlueprintResultSchema.extend({
  visual: visualIdentitySchema.nullable().catch(null),
});
export type StoredBlueprint = z.infer<typeof storedBlueprintSchema>;

/** Prose that arrives without terminal punctuation was truncated mid-sentence
 *  (a real v1-prototype ship) — reject it so the stage retry gets a second
 *  chance instead of the card carrying a cut-off paragraph.
 *
 *  `*` is in the class because our OWN dialogue convention puts it last: a
 *  greeting that closes on an `*action*` block ends "…hands steady anymore.*",
 *  a finished sentence whose final character is the italic marker. Without it
 *  the guard called that truncated and burned a fallback call on a perfect
 *  greeting (live 2026-09-07, creator_build_greetings 07:19:49). */
const finishedProse = (s: string): boolean => /[.!?…"”’'»›)\]}~*-]$/.test(s.trim());
const proseField = (max: number) =>
  z
    .string()
    .trim()
    .min(40)
    .max(max)
    .refine(finishedProse, "prose looks truncated (no terminal punctuation)");

// ── The blueprint→parallel expansion contracts (rework Phase 4). ONE call per
// schema; each conditions ONLY on the blueprint (+ pinned angles), which is
// what lets the whole wave run in parallel. The measured design + judging:
// docs/archive/benchmarks/creator-build-benchmark-2026-08-18.md §10–§12. ─────────────

/** description + personality from ONE writer — they can't drift apart. */
export const creatorProfileResultSchema = z.object({
  description: proseField(6000),
  personality: proseField(4000),
});
export type CreatorProfileResult = z.infer<typeof creatorProfileResultSchema>;

/** An OPENER (first message, alternate greeting): `proseField` plus spoken
 *  lines in quotes — the half of `OPENER_SHAPE` (tasks.ts) the chat runtime
 *  depends on and nothing downstream can repair. Measured 2026-10-01
 *  (docs/operations/creator-build-together-host-2026-10-01.md): glm-5.2 served
 *  from Together/DigitalOcean/Inceptron returned openers with the paragraph
 *  breaks AND the quote marks stripped, and the deepseek-v4-flash fallback
 *  closed the JSON string right before the first quoted line — one-paragraph,
 *  quote-less openers that `proseField` accepted because they ended on `*`.
 *  Rejecting them costs ONE fallback call instead of a shipped card.
 *
 *  Quotes are judged AFTER `normalizeDialogueQuotes`, because single-quoted
 *  dialogue is the glm miss the card write already repairs — only speech with
 *  no marks at all is unrepairable.
 *
 *  Paragraph breaks are deliberately NOT required, although the template asks
 *  for them: measured the same day, the fallback writes greetings as one
 *  paragraph 10 times in 14 even on a healthy host, so a `\n` rule made the
 *  voice section fail all three attempts the moment the pin's host was bad —
 *  a gate the fallback cannot pass is an outage, not a quality bar. */
const openerField = (max: number) =>
  proseField(max).refine((s) => missingDialogueQuotes(normalizeDialogueQuotes(s)).length === 0, "opener has no quoted dialogue");

/**
 * The WIRE FORMAT of the two opener stages: plain text cut by `=== NAME ===`
 * marker lines, parsed into the object the schemas below judge. NOT JSON,
 * because an opener is the one output whose content is full of `"` — and JSON
 * ends a string on the same character. Measured 2026-10-04 on the prompts that
 * had failed that day (Langfuse replays; n=16–32 per cell, pass = the schema):
 *
 *                              JSON      marker text
 *   char-concept (the pin)     31/32     56/56
 *   char-flash (the fallback)   9/32     28/32   (Alibaba excluded, see below)
 *
 * The fallback's JSON misses were all the collision: the string closed right
 * before the first spoken line (a 40-word stub), the speech emitted as a second
 * array element, or the marks dropped. Since the `openerField` quote gate
 * (2026-10-03) rejects exactly those, a pin miss + two fallback misses failed
 * the Story/Voice section in ~1 build of 7 — the "Retry" the owner kept seeing.
 *
 * A SEPARATE fault the format cannot fix: Alibaba, one of char-flash's hosts,
 * cuts explicit openers mid-sentence (`finish_reason: other`, 11/24) in either
 * format. That is a routing `ignore`, not a prompt change.
 *
 * Returns the text under each marker, in `markers` order (undefined = marker
 * absent — the schema then names the missing field), or null when the reply
 * carries NO marker at all. Only the task's own names split, so a `===` rule
 * inside the prose is prose.
 */
export function markedSections(text: string, markers: readonly string[]): (string | undefined)[] | null {
  const names = markers.map((m) => m.replace(/ /g, "\\s+")).join("|");
  // Tolerates the decorations a chat model adds to a "heading": case, `**`/`#`.
  const parts = text.split(new RegExp(`^[ \\t*#]*={2,}[ \\t]*(${names})[ \\t]*={2,}[ \\t*]*$`, "gim"));
  if (parts.length < 3) return null;
  const key = (s: string): string => s.toUpperCase().replace(/\s+/g, " ");
  return markers.map((m) => {
    const i = parts.findIndex((part, at) => at % 2 === 1 && key(part) === m);
    return i < 0 ? undefined : parts[i + 1]?.trim();
  });
}
export const markerLine = (name: string): string => `=== ${name} ===`;
export const OPENING_MARKERS = ["STORY", "FIRST MESSAGE"] as const;
export const GREETING_MARKERS = ["GREETING 1", "GREETING 2"] as const;
/** A reply with NO markers, read as the JSON object the pre-2026-10-04 template
 *  asked for (fence or preamble tolerated). Not nostalgia: `syncPrompts` never
 *  clobbers an admin-edited ACTIVE prompt row, so an environment can run this
 *  code against a template that still says "JSON" until an operator activates
 *  the held draft — and without this every Story/Voice section there would fail. */
function legacyJsonReply(text: string): unknown {
  try {
    return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
}
/** Marker text → the candidate `creatorOpeningResultSchema` judges. */
export function parseOpeningText(text: string): unknown {
  const s = markedSections(text, OPENING_MARKERS);
  return s ? { story: s[0], firstMessage: s[1] } : legacyJsonReply(text);
}
/** Marker text → the candidate `creatorGreetingsResultSchema` judges. */
export function parseGreetingsText(text: string): unknown {
  const s = markedSections(text, GREETING_MARKERS);
  return s ? { alternateGreetings: s } : legacyJsonReply(text);
}

/** story + firstMessage from ONE writer — the opener can't contradict its own
 *  scenario (and must not restate it; the template owns that rule). */
export const creatorOpeningResultSchema = z.object({
  story: proseField(6000),
  firstMessage: openerField(6000),
});
export type CreatorOpeningResult = z.infer<typeof creatorOpeningResultSchema>;

/** Exactly 2 alternate greetings, angle-pinned by the blueprint (the near-twin
 *  guard that lets this run parallel with the firstMessage writer). */
export const creatorGreetingsResultSchema = z.object({
  alternateGreetings: z.array(openerField(6000)).length(2),
});
export type CreatorGreetingsResult = z.infer<typeof creatorGreetingsResultSchema>;

export const creatorDialogueResultSchema = z.object({
  messageExample: z
    .string()
    .trim()
    .min(60)
    .max(6000)
    .refine((s) => s.startsWith("<START>"), 'must start with "<START>"')
    .refine(
      (s) => (s.match(/\{\{char\}\}:/g) ?? []).length >= 2,
      "needs at least 2 {{char}}: lines",
    ),
});
export type CreatorDialogueResult = z.infer<typeof creatorDialogueResultSchema>;

/** The five reroll-able section keys — portrait rerolls are the priced batch
 *  endpoint, never a section reroll (wireframe §04). Derived, never re-typed. */
export const CREATOR_REROLL_SECTIONS = CREATOR_BUILD_SECTIONS.filter(
  (s): s is Exclude<CreatorBuildSection, "portrait"> => s !== "portrait",
);

/** One live portrait batch as the sheet sees it ("rendering 2…"). A
 *  `done` batch may still be SHORT (`delivered < requested`: one candidate
 *  failed, refunded by construction) — `failure` carries the classified code
 *  so the rail can say so instead of re-arming as if nothing happened. */
export const creatorPortraitBatchWireSchema = z.object({
  status: z.enum(CREATOR_PORTRAIT_BATCH_STATUSES),
  requested: z.number(),
  delivered: z.number(),
  failure: z.string().nullable(),
  /** Set only while `queued` AND parked behind a brake: the strip must not
   *  claim to be rendering while the row is sitting out a rate-limit window
   *  (a 60 s wait that pulses like work was the actual defect — 2026-09-17).
   *  `sec` is the server's own countdown to `next_attempt_at`, recomputed on
   *  every poll rather than ticked on the client. */
  waiting: z
    .object({ reason: z.enum(CREATOR_PORTRAIT_BATCH_WAITING), sec: z.number() })
    .nullable(),
});
export type CreatorPortraitBatchWire = z.infer<typeof creatorPortraitBatchWireSchema>;

/**
 * GET /api/ideas/[ideaRef]/cast/[memberRef] — everything the
 * member's sheet polls. The card content rides along because the sheet IS a
 * render of the persisted character + a live tail; candidate images ride the
 * member-scoped `…/portraits` list instead of being duplicated here. No
 * internal id crosses this wire — every action path is member-scoped.
 */
export const creatorBuildDetailWireSchema = z.object({
  memberRef: z.string(),
  /** The BORN character's humane ref — what `chatUrl` and the editor URL take.
   *  Null until the member is ready: an unborn character cannot be linked to,
   *  by construction. */
  characterRef: z.string().nullable(),
  /** The born character's internal lineage uuid. NOTE the publish flow no
   *  longer takes it: publishing is `POST /api/community/characters` with the
   *  humane `characterRef` (§10 A2) — this uuid is for server-keyed reads only.
   *  Null until ready, same rule as `characterRef`: pre-birth, no character
   *  identifier of any kind crosses the creator wire. */
  lineageId: z.string().nullable(),
  /** Current card snapshot — the `baseCardId` the next ✎ commit must send. */
  cardId: z.string(),
  ideaRef: z.string(),
  /** The verbatim idea — the stage strip's "your idea: «…»" caption. */
  ideaText: z.string(),
  status: z.enum(CREATOR_BUILD_STATUSES),
  sections: buildSectionsSchema,
  /** The look line; null until the blueprint lands it. Since 2026-09-06 it is
   *  DERIVED from the pinned visual identity on new builds (read-only on the
   *  rail — `visualPinned`); only a pre-visual member's line is editable. */
  look: z.string().nullable(),
  /** TRUE when the member carries a pinned visual identity: the rail shows the
   *  look read-only ("explore other looks in the Studio"), and the look PATCH
   *  route answers 409 `visual_pinned`. */
  visualPinned: z.boolean(),
  /** True when the lore section has a stashed previous version — §03's ⋯
   *  "restore previous" for the one section outside the card snapshot chain
   *  (prose sections restore through the character's history instead). */
  loreRestorable: z.boolean(),
  /** NULL until the runner reserves; then held → settled | refunded. `refunded`
   *  is the API "saying so" — the design's refund-on-total-failure is a visible
   *  state, not a silent ledger event. */
  charge: z.enum(CREATOR_CHARGE_STATES).nullable(),
  portraitBatch: creatorPortraitBatchWireSchema.nullable(),
  character: z.object({
    name: z.string(),
    age: z.string(),
    pronouns: z.string(),
    hook: z.string(),
    tags: z.array(z.string()),
    description: z.string(),
    personality: z.string(),
    scenario: z.string(),
    firstMessage: z.string(),
    alternateGreetings: z.array(z.string()),
    messageExample: z.string(),
    /** `data.extensions.desire` — empty lists when the card has none. */
    desire: z.object({
      kinks: z.array(z.string()),
      turnOns: z.array(z.string()),
      turnOffs: z.array(z.string()),
    }),
    avatarUrl: z.string().nullable(),
    /** The chosen-candidate predicate: a rail image is the avatar iff its hash
     *  equals this (the §10.3 byte copy preserves the hash). */
    avatarHash: z.string().nullable(),
  }),
  /**
   * The FULL card body (`characterToCardInput` of the current snapshot).
   * `updateCharacterCard` REPLACES the card from the payload, so a one-field ✎
   * commit must round-trip everything — including fields the sheet never shows
   * (creator's notes / idea stamp, depth prompt, sampling). There is no GET
   * route for it; this read is the sheet's only source.
   */
  cardInput: CharacterCardInputSchema,
  /** The build's lore hand as removable rows (§03) — the entries the pipeline
   *  wrote, addressed by their REAL lorebook rows (✕/✎ hit
   *  `/api/lorebooks/[bookId]/entries/[entryId]`). Null until lore lands.
   *  Deliberately filtered to the build's own entry ids: the sheet shows the
   *  hand, the lore page shows the whole book. */
  lore: z
    .object({
      /** The book's humane short id — the ONE ref for both links
       *  (`lorebookEditorUrl`) and the entry APIs (`lorebookEntryApi`), which
       *  resolve short refs only. There used to be a `bookId` twin here whose
       *  comment claimed it was "the UUID the entry APIs take" — it carried the
       *  SAME short id under a second name, and two names for one value is how
       *  wire drift starts (rule 11). */
      bookRef: z.string(),
      entries: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          keys: z.array(z.string()),
          content: z.string(),
        }),
      ),
    })
    .nullable(),
  /**
   * This lineage's live community publication, or null when it has never been
   * published — §05's quiet "Publish…" side door. The flow's copy is about
   * irreversibility ("publishing as version N", "anyone can remix this"), so it
   * must not open as a FIRST publish on a character that already has one; a
   * ready sheet stays reachable at its cast-member URL long after a publish.
   */
  published: z
    .object({
      /** The public page (`/c/[id]`) — the door reads "Published ↗" once live. */
      url: z.string(),
      /** What the next publish would be numbered: currentSeq + 1. */
      nextSeq: z.number(),
      /** Sticky studio opt-in — the flow's checkbox default on a republish. */
      allowImageGeneration: z.boolean(),
    })
    .nullable(),
  estimate: z.object({
    /** Price of one "↻ 2 more" tap (PORTRAIT_BATCH_SIZE renders at the build's
     *  pinned image model price) — the ✦ figure IN the button. NULL when the
     *  catalog can't price a render: the button then disarms and says so
     *  instead of rendering an unloaded price as "✦ $0.00". */
    portraitBatchMicro: z.number().nullable(),
  }),
});
export type CreatorBuildDetailWire = z.infer<typeof creatorBuildDetailWireSchema>;

/** POST /api/characters/[id]/sections/[key]/reroll — the fresh detail rides the
 *  response so the sheet swaps content in place with no extra poll. */
export const creatorSectionRerollWireSchema = z.object({
  ok: z.literal(true),
  detail: creatorBuildDetailWireSchema,
});

// ── Blueprint-drift detection (benchmark §12 guard (a)) ──────────────────────
// Pure, schema-only — it lives HERE and not in creator-build.ts so the eval
// graders (audit §5 layer 1, scripts/evals/validators.ts) can import it without
// dragging in the build runner's database client.

/** Levenshtein distance capped at 2 — enough to ask "is this a one-slip
 *  variant?", cheap enough to run over every token pair. */
function editDistanceAtMost1(a: string, b: string): boolean {
  if (a === b) return false; // identical is not drift
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  // One substitution, or one insertion/deletion, at position i.
  return (
    a.slice(i + 1) === b.slice(i + 1) || // substitution
    a.slice(i + 1) === b.slice(i) || // deletion from a
    a.slice(i) === b.slice(i + 1) // insertion into a
  );
}

const properNouns = (text: string): Set<string> =>
  new Set([...text.matchAll(/\b[A-Z][a-z]{3,}\b/g)].map((m) => m[0]));

/**
 * The §12 audit's mechanically-catchable defect class: a pinned proper noun
 * mutating by one character in a section ("Tessera" → "Tessara"), the slip no
 * prompt can rule out because it isn't a comprehension failure. Pure and
 * warn-only — the measured defect rate is at chained parity, so this is
 * observability first; a post-READY repair pass can consume it later.
 * ponytail: proper nouns only — numbers written as words ("eighth"/"ninth")
 * are the other §12 slip, add if the log ever shows them slipping silently.
 */
export function blueprintDriftWarnings(bp: StoredBlueprint, cardText: string): string[] {
  const pinned = properNouns(
    [bp.identity.name, ...bp.canon_facts, bp.scenario_seed, ...(bp.visual ? [bp.visual.hair, ...bp.visual.marks, bp.visual.outfit] : [])].join(" "),
  );
  const out: string[] = [];
  for (const word of properNouns(cardText)) {
    if (pinned.has(word)) continue;
    for (const pin of pinned) {
      if (word[0] === pin[0] && editDistanceAtMost1(word, pin)) {
        out.push(`"${word}" looks like a one-character drift of pinned "${pin}"`);
        break;
      }
    }
  }
  return out;
}
