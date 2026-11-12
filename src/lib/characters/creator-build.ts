// Character Creator v2 slice 3 — the build pipeline: a picked suggestion (or
// the raw idea) becomes a full character, section by section, server-side.
//
// Design: docs/design_handoff_character_creator/, wireframe + hi-fi §03/04/05b.
// The contracts, and the structure that makes each one true:
//
//  1. PIPELINE SHAPE (blueprint→parallel, reworked 2026-08-18 — measured
//     design + gate: docs/archive/benchmarks/creator-build-benchmark-2026-08-18.md
//     §10-§12): ONE blueprint call fixes the canon (identity, hard facts,
//     voice spec + calibration line, look, scenario seed, opening angles),
//     persisted on the build row; then profile ∥ opening ∥ voice ∥ lore all
//     expand from it in ONE parallel wave, and the FIRST PORTRAIT auto-renders
//     the moment the blueprint's look line lands. READY = the FULL card: the
//     status flips draft→ready when every text section is done and the
//     portrait has SETTLED (done or failed — a failed portrait keeps its retry
//     on the Ready card; it never strands a finished character as a draft).
//  2. EVERY SECTION PERSISTS THE MOMENT IT LANDS. Card fields write through
//     `updateCharacterCard` (content-addressed CAS — every landing is a lineage
//     snapshot, so History & revert work day one), and section states merge
//     into `creator_build.sections` via a jsonb `||` so no writer can lose
//     another's key (the slice-1 `setBuildState` replaces wholesale and is NOT
//     used here).
//  3. THE BUILD ROW IS THE QUEUE (creator_deal / studio_turn shape): leased
//     FOR UPDATE SKIP LOCKED, kicked detached from the route, re-leased after a
//     crash — resume is just "recompute remaining work from `sections`". A
//     failed section waits for a HUMAN retry (next_attempt_at goes NULL); only
//     crashes spend `attempts`.
//  4. MONEY: COST-PLUS under ONE hold (`CREATOR_BUILD_HOLD_MICRO`) per
//     character, first portrait included (2026-09-23; flat-priced before). The
//     stages + first portrait are PLATFORM-paid; the runner holds the cap before
//     its first spend, sums the provider cost of every leg it PAID FOR, and
//     settles that × MARGIN_TARGET through `managedCappedChargeMicro` — never
//     above the hold. It re-anchors the settle inputs on every landed section
//     (so the wallet reconciler finishes a crashed-but-delivering build at
//     cost-so-far, not first-section), settles at pass end when anything
//     landed, and releases when NOTHING did — `charge='refunded'` is the API
//     "saying so". A retry of a refunded build re-holds: it is economically a
//     fresh build. A failed attempt is summed when the provider priced it (a
//     timeout never is — no figure exists), and a resumed pass seeds the sum
//     from the anchor (audit F3); the portrait's cost enters at KICK, from the catalog,
//     so a render the sweeper finishes after the pass settled is still paid for.
//  5. REROLL ≠ RETRY. Retry re-runs a FAILED stage inside the settled build
//     (free, platform-paid, resumes the pipeline through its dependents). Reroll
//     re-runs a DONE stage through `runTask` — the per-field wand machinery and
//     its per-token pricing, verbatim — parented from idea + identity, never
//     touching siblings; prose sections stay restorable via card history, lore
//     via the `prev_lore` stash.
//
// Isolation (fragility rule 6): every read/write here is scoped by the userId
// on the build row, never by an id handed in from a request.

import { randomInt, randomUUID } from "crypto";
// Through render.ts, never `providers/*` — a domain module reaching into a
// provider directory is what the spend guard exists to catch, and render.ts is
// the seam that re-exports the contract's constants for exactly this.
import { SEED_MAX } from "@/lib/images/render";
import { and, desc, eq, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/index";
import { creatorCastMember, creatorPortraitBatch, creatorSuggestion } from "@/db/schema/creator";
import {
  cogsFromQuote,
  getBalance,
  readSettleAnchorCogs,
  recordSettleInputs,
  releaseReserve,
  reserveForTurn,
  settleTurn,
  type DebitCogs,
} from "@/lib/billing/wallet";
import { quoteBaseCostMicro, MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { costPlusCappedMicro, managedCappedChargeMicro, type Charge } from "@/lib/billing/cost-plus";
import { CHARGE_BASIS_KEY } from "@/lib/billing/margin-sql";
import {
  loadCharConfig,
  resolveCatalogModel,
  getCredentialFrom,
  reasoningOutputCap,
  type CharBackend,
  type CharModel,
} from "@/lib/billing/char-catalog";
import { recordInternalTaskUsage } from "@/lib/billing/usage-log";
import { isFakeInferenceEnabled, resolveFakeConfig } from "@/lib/billing/fake-inference";
import { buildModel, markedTextGenerateWithModel, structuredGenerateWithModel } from "@/lib/inference/provider";
import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { traceGeneration } from "@/lib/prompts/platform";
import type { ActivePrompt } from "@/lib/prompts/platform";
import { renderTemplate, runTask } from "@/lib/prompts/task-executor";
import { TASK_DEFS, type LlmTask } from "@/lib/prompts/tasks";
import { generateImage } from "@/lib/images/generate";
import { countLiveRenderTasks, hasLiveRenderTask } from "@/lib/images/render-tasks";
import { emitJobEvent } from "@/lib/analytics/job-lifecycle";
import { applyImageAsAvatar } from "@/lib/images/library";
import { resolveImageModel, type ImageModel } from "@/lib/images/image-catalog";
import {
  detectBodyForm,
  renderVisualIdentity,
  subjectTag,
  visualIdentitySchema,
  type PromptFormat,
} from "@/lib/images/visual-identity";
import { pickStudioModel } from "@/lib/studio/models";
import { addEntry, createLorebook, deleteEntry, getLorebook } from "@/lib/lorebooks/lorebooks";
import {
  CharacterEditConflict,
  characterToCardInput,
  createCharacterCard,
  getCharacterById,
  updateCharacterCard,
  type Character,
} from "@/lib/characters/characters";
import { normalizeCharacterCard, type CharacterCardInput } from "@/lib/characters/character-card";
import { normalizeDialogueQuotes } from "@/lib/prompts/dialogue-quotes";
import { normalizePlaceholders } from "@/lib/prompts/templating";
import { rejectsReasoningKnob } from "@/lib/prompts/task-call";
import { failureCodeForThrown, isTimeoutError } from "@/lib/inference/upstream-error";
import { getLineage } from "@/lib/characters/character-store";
import {
  createCastMember,
  getIdea,
  getMember,
  lineageForSuggestion,
  releaseSuggestionPick,
} from "@/lib/characters/creator-store";
import {
  buildReadyGateMet,
  buildSectionsSchema,
  CREATOR_BUILD_HOLD_MICRO,
  CREATOR_BUILD_SECTIONS,
  CREATOR_TEXT_SECTIONS,
  type CreatorTextSection,
  CREATOR_REROLL_SECTIONS,
  PLACEHOLDER_CHARACTER_NAME,
  PORTRAIT_BATCH_SIZE,
  blueprintDriftWarnings,
  creatorBlueprintResultSchema,
  storedBlueprintSchema,
  creatorDescriptionResultSchema,
  creatorDialogueResultSchema,
  creatorGreetingsResultSchema,
  creatorOpeningResultSchema,
  creatorProfileResultSchema,
  creatorIdentityResultSchema,
  creatorLoreResultSchema,
  creatorPersonalityResultSchema,
  creatorStoryResultSchema,
  creatorVoiceResultSchema,
  type CreatorBlueprintResult,
  type StoredBlueprint,
  type CreatorBuildDetailWire,
  type CreatorBuildSection,
  type CreatorBuildSections,
  type CreatorPortraitBatchWaiting,
  type CreatorChargeState,
  type CreatorDescriptionResult,
  type CreatorIdentityResult,
  type CreatorLoreResult,
  type CreatorPersonalityResult,
  type CreatorStoryResult,
  type CreatorVoiceResult,
} from "@/lib/characters/creator-schema";
import { publishedStateForLineage } from "@/lib/characters/published-catalog";
import { notify } from "@/lib/community/notifications";
import { characterUrl } from "@/lib/community/urls";
import { checkRateLimit } from "@/lib/rate-limit";
import { numEnv } from "@/lib/env-flags";
import { makeSlotPool } from "@/lib/slot-pool";
import { readSettings } from "@/lib/settings/settings";
import { reportError } from "@/lib/report-error";
import { nowMs } from "@/lib/now";
import { assertNever } from "@/lib/utils";
import { unlockAchievement } from "@/lib/achievements/unlock";
import type { ModelMessage } from "ai";

/** The reserve's `model` string and the ledger-meta `kind` for one build's flat
 *  price — declared once so the writer and every money query agree (rule 3;
 *  the CREATOR_RESERVE_MODEL precedent one file over). */
export const CREATOR_BUILD_RESERVE_MODEL = "creator:build";
export const CREATOR_BUILD_LEDGER_META_KIND = "creator_build";

/** One pass covers up to 6 sequential/parallel LLM stages (≤60 s each, now ×
 *  `STAGE_ATTEMPTS`) plus a portrait render (≤90 s). 15 min covers the realistic
 *  worst case with retries (measured stages land in 9-17 s), and resetting an
 *  orphaned `running` section is only safe because no live runner can still be
 *  inside the window. Deliberately NOT the pathological all-timeouts ceiling
 *  (~18 min): the lease is also how long a crashed build waits before a human
 *  can retry it, and the section-level `running` guard bounds the damage if a
 *  second runner ever did overlap. */
const BUILD_LEASE_MS = 15 * 60_000;
/**
 * How many times ONE stage may be generated before the section is marked failed.
 *
 * Load-bearing, not defensive. Measured live 2026-08-15 against the pinned
 * `char-prime` (aion-2.0): a stage returns no usable object about 1 call in 9 —
 * the model spends its budget on reasoning, or answers with something the schema
 * rejects. That is survivable for the DEALER (a lost card just shrinks the hand
 * and is never billed) but fatal for a build: one miss marks the section failed
 * and `break sequential` abandons every stage after it, so ~11 % per stage
 * compounded to a measured ~44 % chance that all six landed in one pass — i.e.
 * most builds needed a manual retry and many delivered nothing.
 *
 * Retries are PLATFORM-paid, exactly like the first attempt: the user pays the
 * flat build price once, so this trades a little COGS for the difference between
 * a sheet that writes itself and one that stalls. Three attempts take the
 * per-stage miss rate to ~0.1 %.
 */
const STAGE_ATTEMPTS = 3;
/** Crash-resume ceiling: attempts only increment on a lease, and enqueue/retry
 *  reset them — so hitting this means the pass itself keeps dying. The runner
 *  quiesces the build (blocking section → failed) for a human retry. */
const MAX_BUILD_ATTEMPTS = 3;
const STAGE_TIMEOUT_MS = 60_000;
/** The PIN's budget (attempt 1). The healthy host for every build stage
 *  answers in ~6 s (Friendli p99 19 s over 7 days, 4 070 calls); a host that
 *  needs more is the one OpenRouter should not have picked — and what a dead
 *  pin costs is paid once per stage per member, before the fallback even
 *  starts. 2026-10-01: glm-5.2 routed to Together at a 55 s p90 burned the
 *  full 60 s on 13 of 16 members' every stage. Only the pin is shortened — a
 *  fallback that is itself slow still gets the whole budget, because after it
 *  there is nothing. */
const PIN_TIMEOUT_MS = STAGE_TIMEOUT_MS / 2;
/** A `running` mark FRESHER than this belongs to a live writer (a reroll in
 *  flight, this pass's own portrait) — never reset it; older is a dead runner's
 *  orphan. Comfortably above runTask's 150 s chain budget. */
const RUNNING_STALE_MS = 5 * 60_000;

/** The abuse/infra brake on the two taps that START platform-paid work. It is
 *  NOT redundant with the wallet: the stages and the first portrait are
 *  platform-paid, and a build that lands NOTHING is refunded — so a build whose
 *  first stage keeps failing, and every free `retry` tap after it, burns
 *  provider spend at zero user cost. Same hole the dealer's `creator_deal`
 *  bucket closes, same budgets: a human building characters and a human dealing
 *  hands tap at the same order of magnitude. `numEnv`, not `Number()`
 *  (fragility 2); fails open (rate-limit.ts). Rerolls ride the wand bucket and
 *  portrait batches the image bucket — those two taps are already covered. */
const BUILD_RATE_PER_MIN = numEnv(process.env.CHAR_CREATOR_BUILD_RATE_PER_MIN, 6);
const BUILD_RATE_PER_DAY = numEnv(process.env.CHAR_CREATOR_BUILD_RATE_PER_DAY, 150);

/** Per-user ceiling on concurrently RUNNING builds (a leased row IS a running
 *  build: only the lease pushes `next_attempt_at` into the future). Picks past
 *  the cap stay queued (`next_attempt_at <= now`) — the cast grid already
 *  renders them as pending cells — and start as running slots free: a finishing
 *  runner drains the queue (`runDueCreatorBuilds` loops) and the 5s worker tick
 *  is the backstop. Bounds platform COGS exposure per user; measured 2026-08-18
 *  (benchmark §7.3) GLM does NOT throttle at 5-way fan-out, so this is a spend
 *  brake, not a latency fix. Raised 3→8 on 2026-08-23: every build is
 *  prepaid, and 8 is the largest hand (cap 4|6|8), so a full pick lands in
 *  one wave instead of the 4th+ waiting on a sibling. */
const BUILD_MAX_CONCURRENT = numEnv(process.env.CHAR_CREATOR_BUILD_MAX_CONCURRENT, 8);

// ── First-portrait resilience (2026-08-23 incident: 4 builds kicked 4 portraits
// in one burst; Novita served 2 in 43 s and the other 2 missed the 90 s wall —
// the same model answered in 8 s a minute later). Three brakes, each cheap:
/** Provider budget for the build's first portrait. The build is a detached
 *  queue runner with a 15-min lease, so it can wait longer than an
 *  interactive studio turn (GENERATION_TIMEOUT_MS = 90 s). Still far inside
 *  RESERVE_TTL_MIN (10 min). */
const PORTRAIT_TIMEOUT_MS = 150_000;
/** One free retry when the FIRST attempt timed out (the hold was released, a
 *  retry costs nothing extra; the seed is frozen so the result is faithful).
 *
 *  NARROWED by the durable handoff (2026-09-07): a render that misses the wall
 *  clock now comes back `pending`, not `timedOut`, so this no longer re-fires
 *  on a slow render — which is the whole point. It was the second cold start.
 *  What is left for it is the case where `/run` itself never answered, so there
 *  is no job id to hand off and nothing was started to wait for. */
const PORTRAIT_TIMEOUT_RETRIES = 1;
/** Per-process cap on first-portrait renders IN FLIGHT — the burst brake. A
 *  4-way fan-out is what stalled the provider queue; two at a time keeps every
 *  render inside its budget. Excess kicks wait (poll), they are not refused.
 *  `=0` disables.
 *  ponytail: per-PROCESS, like `acquireImageSlot` — N replicas give N× the
 *  burst. Fine on today's single host; a second replica halves this knob or
 *  moves the counter behind a DB advisory lock (`withChatTx`-style). */
const portraitGate = makeSlotPool(() =>
  numEnv(process.env.CHAR_CREATOR_PORTRAIT_MAX_CONCURRENT, 2),
);
const PORTRAIT_GATE_POLL_MS = 500;
async function withPortraitSlot<T>(fn: () => Promise<T>): Promise<T> {
  let release = portraitGate.acquire();
  while (!release) {
    await new Promise((r) => setTimeout(r, PORTRAIT_GATE_POLL_MS));
    release = portraitGate.acquire();
  }
  try {
    return await fn();
  } finally {
    release();
  }
}
/** Test/observability seam. */
export function portraitRendersInFlight(): number {
  return portraitGate.inFlight();
}

// Crash recovery only — how long a dead runner's batch stays un-retried. LEFT
// AT 5 MIN (2026-09-17, after the parked-batch work): it is not the retry delay
// anyone actually waits on (a brake park sets its own short `next_attempt_at`,
// and PORTRAIT_TIMEOUT_MS is 150 s), so shortening it buys nothing in the normal
// case and buys a double-pay risk in the abnormal one — the in-flight guard
// (`countLiveRenderTasks`) only sees a render once the provider has ISSUED a job
// id, so a second runner leasing inside the submit window would pay twice. What
// makes this feel like a stall is dev-only: every file save hot-reloads and kills
// the floating `void runDuePortraitBatches()` the portrait route kicks.
const BATCH_LEASE_MS = 5 * 60_000;
const BATCH_STALE_MS = 30 * 60_000;
const MAX_BATCH_ATTEMPTS = 3;

/** §05b suppression: a build whose owner polled its sheet within this window is
 *  being WATCHED — the card flipping to ready IS its notification. */
const WATCH_WINDOW_MS = 20_000;
/** The sheet polls every few seconds; only rewrite `watched_at` when it aged
 *  past this (the `TOUCH_DEBOUNCE_MS` reasoning one file over). */
const WATCH_DEBOUNCE_MS = 10_000;

/** The ONE `watched_at` write — always owner-scoped, debounced in SQL. */
async function stampWatched(userId: string, which: SQL): Promise<void> {
  const now = nowMs();
  await db
    .update(creatorCastMember)
    .set({ watchedAt: now })
    .where(
      and(
        eq(creatorCastMember.userId, userId),
        which,
        sql`coalesce(${creatorCastMember.watchedAt}, 0) < ${now - WATCH_DEBOUNCE_MS}`,
      ),
    );
}

/**
 * The CAST PAGE is watching every build under this idea (audit §3.11): its one
 * idea read carries `?watch=1` instead of N member-detail polls, so that read
 * is the heartbeat. Only DRAFT rows — a ready member has nothing left to
 * suppress. The idea page and the sheet's sibling read never call this: they
 * look at chips, and would silently kill a sibling's notification.
 */
export async function watchIdeaCast(userId: string, ideaId: string): Promise<void> {
  await stampWatched(
    userId,
    sql`${creatorCastMember.ideaId} = ${ideaId} and ${creatorCastMember.status} = 'draft'`,
  );
}

// ── Fake seam (CHAR_FAKE_INFERENCE / CHAR_FAKE_IMAGE do the money-path halves;
// this knob forces per-stage FAILURES, the only way a suite can reach the
// failure-isolation and refund paths without a provider) ─────────────────────

/** Comma-separated section names whose fake generation FAILS
 *  (`CHAR_FAKE_BUILD_FAIL=story,voice`). A `section@modelId` entry fails only
 *  when that model is being tried (`voice@char-concept`) — the one way a suite
 *  can prove the fallback-model chain rescues a stage. An ENV knob rather than
 *  an idea-text marker on purpose: the idea text is the immutable reopen key,
 *  so a marker living there could never let the retry path SUCCEED. Read per
 *  call, so a suite flips it between drains; inert in production
 *  (fake-flag gated). */
export const FAKE_BUILD_FAIL_ENV = "CHAR_FAKE_BUILD_FAIL";

function fakeStageResult(
  task: LlmTask,
  vars: Record<string, string>,
  modelId: string,
): unknown | null {
  const failing = (process.env[FAKE_BUILD_FAIL_ENV] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const failFor = (section: CreatorBuildSection): boolean =>
    failing.includes(section) || failing.includes(`${section}@${modelId}`);
  switch (task) {
    case "creator_build_identity": {
      // ECHO the pitched name/hook when the build came from a suggestion —
      // which is exactly what the real template is told to do ("KEEP that name
      // and sharpen the rest"). A hard-coded fixture named every member of a
      // cast the same thing, so the §05b grid, the tab strip and the library's
      // pending cards were all unverifiable in a fake pass (slice 5's open
      // question). `conceptBlock` writes "Name — hook" on its first line.
      const [pitchName, pitchHook] = (vars.concept ?? "").split("\n")[0]?.split(" — ") ?? [];
      return failFor("identity")
        ? null
        : {
            name: pitchName?.trim() || "Maren Voss",
            age: "34",
            pronouns: "she/her",
            hook: pitchHook?.trim() || "she thinks you're the storm that finally answered back",
            tags: ["melancholy", "coastal-gothic", "slow-burn"],
          };
    }
    case "creator_build_description":
      return failFor("description")
        ? null
        : {
            description:
              "Keeper of the decommissioned Vess Point light — tall, wind-bitten, salt in the seams of everything she owns. (fake description)",
            look: "windswept dark hair, oilskin coat, lantern light, grey sea behind",
          };
    case "creator_build_personality":
      return failFor("personality")
        ? null
        : { personality: "Quiet, dry, precise; fiercely loyal once warmed. (fake personality)" };
    case "creator_build_story":
      return failFor("story")
        ? null
        : {
            story:
              "The Vess Point light was decommissioned four years ago. Maren stayed anyway — someone has to answer when the storms call {{user}} by name. (fake story)",
          };
    case "creator_build_lore":
      return failFor("lore")
        ? null
        : {
            entries: [1, 2, 3, 4].map((n) => ({
              title: `Fake lore ${n}`,
              keys: [`fake-key-${n}`],
              content: `Fake lore fact number ${n}.`,
            })),
          };
    case "creator_build_voice":
      return failFor("voice")
        ? null
        : {
            firstMessage:
              'The lamp room smells of salt and hot metal. "Third visit this week, {{user}}." (fake first message)',
            alternateGreetings: ["Fake alternate greeting one.", "Fake alternate greeting two."],
            messageExample: "<START>\n{{user}}: Hello?\n{{char}}: The sea heard you first.",
          };
    // ── The blueprint→parallel tasks (Phase 4). Failure stays keyed by the
    // SECTION the task lands, so existing suite knobs (`story`, `voice`, …)
    // keep meaning the same thing across the rework. ─────────────────────────
    case "creator_build_blueprint": {
      const [pitchName, pitchHook] = (vars.concept ?? "").split("\n")[0]?.split(" — ") ?? [];
      return failFor("identity")
        ? null
        : {
            identity: {
              name: pitchName?.trim() || "Maren Voss",
              age: "34",
              pronouns: "she/her",
              hook: pitchHook?.trim() || "she thinks you're the storm that finally answered back",
              tags: ["melancholy", "coastal-gothic", "slow-burn"],
            },
            logline: "Keeper of a decommissioned light who answers when storms call. (fake)",
            canon_facts: [
              "Keeps the Vess Point light though it was decommissioned four years ago",
              "The lamp room smells of salt and hot metal",
              "Owns one oilskin coat, patched at the left elbow",
              "The storms address visitors by name",
              "Has not left the point since the decommissioning",
            ],
            voice: {
              register: "quiet, dry, precise",
              tics: ["storm metaphors", "trailing ellipses"],
              calibration_line: '"The sea heard you first." (fake calibration)',
            },
            visual: {
              // Present on the FIXTURE on purpose: without it every fake-seam
              // suite ran the form-less path and stayed green while the real
              // pipeline dropped the trait 45% of the time.
              form: "winged angel",
              age_look: "early forties",
              hair: "windswept dark hair",
              eyes: "grey eyes",
              skin: "wind-bitten pale skin",
              build: "tall, lean",
              marks: ["salt-stiff braid"],
              // The suites used to steer the fake image provider through the
              // user-editable look line; the look is derived now, so a
              // FAKE_IMAGE_* marker in the IDEA rides into the pinned outfit.
              outfit: `${/FAKE_IMAGE_[A-Z_]+/.exec(vars.idea ?? "")?.[0] ?? "patched"} oilskin coat`,
            },
            scenario_seed:
              "The light has been dark four years; tonight it is burning again and {{user}} came to ask why. (fake seed)",
            opening_angles: [
              "the lamp room at dusk, mid-repair",
              "a quieter beat on the seawall",
              "mid-storm, higher stakes",
            ],
            tone: ["melancholy", "wry"],
            // The wholesome control: empty kinks, null heat — the register
            // shape a non-sexual seed must build to (flaws audit §4).
            register: "wholesome",
            frame: {
              relationship: "the keeper {{user}} keeps coming back to",
              reader_role: "the visitor who asks about the light",
              taboo: null,
            },
            desire: {
              want: "to be asked why the light is burning, and not to answer",
              dynamic: "guarded, lets you approach",
              pace: "slow, across visits",
              kinks: [],
              turn_ons: ["someone who waits out a silence"],
              turn_offs: ["being pitied"],
              cost: "every visitor is a chance she has to refuse",
              breaking_point: "being told the wreck was her fault",
              aftercare: "makes tea without asking, says nothing about it",
            },
            presence: {
              body: "tall, wind-bitten, salt in the seams of everything she owns",
              flirt_style: "she does not; she notices, and lets you see her notice",
              heat_voice: null,
            },
          };
    }
    case "creator_build_profile":
      return failFor("description") || failFor("personality")
        ? null
        : {
            description:
              "Keeper of the decommissioned Vess Point light — tall, wind-bitten, salt in the seams of everything she owns, and the lamp burning again after four dark years. (fake description, long enough to clear the completeness floor for the schema.)",
            personality:
              "Quiet, dry, precise; fiercely loyal once warmed, and never the first to say why the light is back. (fake personality, padded to clear the completeness floor.)",
          };
    case "creator_build_opening":
      return failFor("story")
        ? null
        : {
            story:
              "The Vess Point light was decommissioned four years ago. Maren stayed anyway — someone has to answer when the storms call {{user}} by name. (fake story padded to clear the completeness floor.)",
            // Two paragraphs + a quoted line: the opener guard's bar
            // (creatorOpeningResultSchema), same as the real template asks.
            firstMessage:
              '*The lamp room smells of salt and hot metal.*\n\n"Third visit this week, {{user}}." (fake first message padded to clear the completeness floor.)',
          };
    case "creator_build_greetings":
      return failFor("voice")
        ? null
        : {
            alternateGreetings: [
              // Deliberately SINGLE-quoted: this is the live glm-5.2 miss the
              // card write normalizes (enforceDialogueQuotes). A fake that only
              // ever emits the compliant shape proves the path and not the
              // payload — creator-build-tests.ts asserts this comes back
              // double-quoted.
              "*Fake alternate greeting one, padded out to clear the floor.*\n\n'You came back,' she says.",
              "*Fake alternate greeting two, padded out to clear the completeness floor of the greetings schema.*\n\n'Sit down,' she says.",
            ],
          };
    case "creator_build_dialogue":
      return failFor("voice")
        ? null
        : {
            messageExample:
              "<START>\n{{user}}: Hello?\n{{char}}: The sea heard you first.\n{{user}}: And you?\n{{char}}: I heard the sea. (fake)",
          };
    case "creator_build_lore_entries":
      return failFor("lore")
        ? null
        : {
            entries: [1, 2, 3, 4].map((n) => ({
              title: `Fake lore ${n}`,
              keys: [`fake-key-${n}`],
              content: `Fake lore fact number ${n}, elaborated just enough to be a sentence.`,
            })),
          };
    default:
      // Not a build stage — the seam only fakes what it owns.
      return null;
  }
}

// ── Stage plumbing ───────────────────────────────────────────────────────────

/** Everything below `portrait` runs an LLM task; portrait runs an image. */
type TextSection = CreatorTextSection;
const TEXT_SECTIONS = CREATOR_TEXT_SECTIONS;

/** The REROLL costume's task per section — the six chained single-section
 *  tasks, deliberately NOT the blueprint-flow tasks: a reroll regenerates one
 *  section against the FINISHED card (idea + identity + upstream sections),
 *  which is exactly the conditioning these templates carry. The build pipeline
 *  itself runs the blueprint-flow tasks (see runBuild). */
const STAGE_TASKS: Record<TextSection, LlmTask> = {
  identity: "creator_build_identity",
  description: "creator_build_description",
  personality: "creator_build_personality",
  story: "creator_build_story",
  lore: "creator_build_lore",
  voice: "creator_build_voice",
};

/** The suggestion pitch as one prompt block, or "" for "build as written".
 *
 *  LINE 1 IS LOAD-BEARING: the fake-inference identity fixture parses it back
 *  out with `.split("\n")[0]?.split(" — ")` (see the CHAR_FAKE_INFERENCE branch
 *  above), so `Name — hook` stays exactly where it is. Anything new goes below.
 *
 *  `gender`/`age` are what the blueprint's `identity` inherits instead of
 *  guessing (flaws audit §1.2); both are nullable for rows dealt before
 *  migration 0078, and such a row renders exactly as it did before.
 *  Exported for creator-deal.test.ts, which pins line 1's format. */
export function conceptBlock(
  s: {
    name: string;
    hook: string;
    blurb: string;
    tags: string[];
    gender?: string | null;
    age?: number | null;
  } | null,
): string {
  if (!s) return "";
  const who = [s.gender?.trim() || null, s.age != null ? `${s.age}` : null].filter(Boolean);
  const whoLine = who.length > 0 ? `\n${who.join(", ")}` : "";
  const tags = s.tags.length > 0 ? `\ntags: ${s.tags.join(", ")}` : "";
  return `${s.name} — ${s.hook}\n${s.blurb}${whoLine}${tags}`;
}

/** Recover `visual.form` from `presence.body` when the blueprint dropped it.
 *
 *  Measured 2026-09-07 over 17 real builds: `presence.body` carried the trait
 *  14/17 and `visual.form` only 6/17, and `form` was never set without `body`.
 *  The model understands the character every time — it records the fact in the
 *  field the prompt argues hardest for and stops. Only `form` reaches an image,
 *  so those characters render as ordinary humans forever: `visual` has ONE
 *  writer, write-once, and no edit route.
 *
 *  This is the belt to the prompt's braces. It never INVENTS a trait — it only
 *  copies one the model already wrote — so the worst case is a redundant tag.
 *  Returns the blueprint unchanged when there is nothing to do. */
export function repairBlueprintForm<T extends CreatorBlueprintResult>(bp: T): T {
  if (bp.visual.form?.trim()) return bp;
  const marker = detectBodyForm(bp.presence.body);
  if (!marker) return bp;
  // Count it: a rising rate here is the prompt regressing, and it is the only
  // early warning we get before a plain-woman portrait ships.
  console.warn(`[creator-build] blueprint dropped visual.form — recovered "${marker}" from presence.body`);
  return { ...bp, visual: { ...bp.visual, form: marker } };
}

/** The blueprint facts a REROLL would otherwise lose, as one prompt block.
 *
 *  The legacy per-section tasks are parented from the idea + the landed card,
 *  never from the blueprint — so anything the blueprint pinned but the card's
 *  prose only implies gets re-inferred, and can be re-inferred away. That is
 *  how a futa rerolled back into a plain woman: `visual.form` and the anatomy
 *  in `presence.body` live nowhere in `identityLine`.
 *
 *  Deliberately NOT the whole blueprint (that is `bpJson()`, for the expansion
 *  writers): a reroll is parented from the landed card by design, and this adds
 *  back only the two fields a section can silently drop. "" when the row has no
 *  parseable blueprint — every legacy build predates the column. */
export function pinnedCanonBlock(bp: StoredBlueprint | null): string {
  if (!bp) return "";
  const form = bp.visual?.form?.trim();
  const body = bp.presence.body.trim();
  return [
    `register: ${bp.register}`,
    ...(form ? [`form (what kind of being they are): ${form}`] : []),
    ...(body ? [`body: ${body}`] : []),
  ].join("\n");
}

/** The landed identity as one prompt line — what "parented from idea +
 *  identity" means concretely for every later stage and every reroll. */
function identityLine(c: Character): string {
  const bits = [c.name, c.identity?.age, c.identity?.pronouns].filter(
    (x): x is string => Boolean(x && x.trim()),
  );
  const head = bits.join(" · ");
  const hook = c.identity?.hook?.trim() ? ` — ${c.identity.hook.trim()}` : "";
  const tags = c.tags.length > 0 ? ` — tags: ${c.tags.join(", ")}` : "";
  return `${head}${hook}${tags}`;
}

/** The variables one stage's template consumes. REROLL ONLY — `runBuild` runs
 *  the blueprint→parallel tasks and has not called this since that rework.
 *  Each stage is parented from the idea + identity + its upstream sections,
 *  never from its own current text (a reroll is a fresh roll, not a
 *  paraphrase) — plus `pinned`, the blueprint facts that parentage loses. */
function stageVariables(
  section: TextSection,
  ctx: {
    ideaText: string;
    concept: string;
    character: Character | null;
    blueprint: StoredBlueprint | null;
  },
): Record<string, string> {
  const c = ctx.character;
  const base = {
    idea: ctx.ideaText,
    concept: ctx.concept,
    pinned: pinnedCanonBlock(ctx.blueprint),
  };
  const identity = c ? identityLine(c) : "";
  switch (section) {
    case "identity":
      return base;
    case "description":
      return { ...base, identity };
    case "personality":
      return { ...base, identity, description: c?.description ?? "" };
    case "story":
      return {
        ...base,
        identity,
        description: c?.description ?? "",
        personality: c?.personality ?? "",
      };
    case "lore":
      return { ...base, identity, description: c?.description ?? "", story: c?.scenario ?? "" };
    case "voice":
      return {
        ...base,
        identity,
        description: c?.description ?? "",
        personality: c?.personality ?? "",
        story: c?.scenario ?? "",
      };
    default:
      return assertNever(section);
  }
}

interface StageGen<T> {
  object: T;
}

/** Where a stage call's provider cost goes — every ANSWERED attempt, landed or
 *  not (audit F3): the pass's running COGS sum. */
type StageSpend = (costMicro: number, known: boolean) => void;

/**
 * One PLATFORM-paid stage, retried up to `STAGE_ATTEMPTS` times before the
 * caller marks the section failed — see that constant for the measured miss rate
 * this exists to absorb. Only the pipeline retries: a section REROLL runs
 * through `runTask`, where the user is metered per token and a silent retry
 * would spend their money twice.
 */
async function generateStageObject<T>(
  userId: string,
  task: LlmTask,
  vars: Record<string, string>,
  schema: z.ZodType<T>,
  spend: StageSpend,
  sessionId?: string,
  flowId?: string,
  /** Extra trace metadata (ideaId/lineageId) — filterable in Langfuse. */
  stageMeta?: Record<string, unknown>,
): Promise<StageGen<T> | null> {
  let active: ActivePrompt;
  try {
    active = await getActivePrompt(task);
  } catch (err) {
    reportError("creator.build/generate", err, { userId, task });
    return null;
  }
  // Attempt 1 runs the pin; attempt ≥2 walks the admin-curated fallback chain
  // (runTask's pinChain shape). Measured 2026-08-18: a stage that misses the
  // schema tends to miss it AGAIN on the same model (aion voice burned all 3
  // serial attempts), so the retry's real value is switching models.
  const chain = [active.model, ...active.fallbackModels];
  for (let attempt = 1; attempt <= STAGE_ATTEMPTS; attempt++) {
    const modelId = chain[Math.min(attempt - 1, chain.length - 1)] ?? active.model;
    const got = await generateStageOnce(userId, task, vars, schema, active, modelId, spend, sessionId, flowId, stageMeta, attempt);
    if (got) return got;
    if (attempt < STAGE_ATTEMPTS) {
      // Countable against the usage_event rows the failed attempt still wrote —
      // a retried stage costs COGS with nothing to show for it, so the rate is
      // worth watching rather than swallowing.
      console.warn(`[creator-build] ${task} produced nothing (attempt ${attempt}/${STAGE_ATTEMPTS}) — retrying`);
    }
  }
  return null;
}

/**
 * WHY a stage call produced nothing, as a short code for `usage_event`.
 * NULL when it delivered.
 *
 * The split is the whole diagnosis and the two halves need opposite fixes:
 * `no_object` is the provider returning nothing (refusal, filter, dead host),
 * `schema:<field>` is the model writing fine and OUR contract refusing it —
 * which is what 3 of 3 diagnosable creator-build failures turned out to be on
 * 2026-09-07 (`visual.build` 16 chars over its cap, `tone` as a string, a
 * greeting closing on the italic marker). Until this landed the only record was
 * a Langfuse trace, and `CHAR_PROMPT_PLATFORM` is `fake` in staging and prod.
 *
 * Pure, and returns a PATH, never provider prose — the usage log must not carry
 * model output.
 */
function stageFailureCode(schema: z.ZodType<unknown>, text: string): string {
  if (!text) return "no_object";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "unparseable_json";
  }
  const res = schema.safeParse(parsed);
  if (res.success) return "schema"; // the SDK refused it for a reason zod cannot see
  const path = res.error.issues[0]?.path.join(".");
  return path ? `schema:${path}` : "schema";
}

/**
 * ONE attempt at a stage (the creator-deal shape: getActivePrompt +
 * renderTemplate + structured generation + recordInternalTaskUsage — never
 * runTask, whose settle would meter the user per-token on top of the flat
 * price). Returns null on ANY failure; never throws. The cost rides back with
 * the object so the build's one settle can carry the real summed COGS.
 */
async function generateStageOnce<T>(
  userId: string,
  task: LlmTask,
  vars: Record<string, string>,
  schema: z.ZodType<T>,
  active: ActivePrompt,
  modelId: string,
  spend: StageSpend,
  sessionId?: string,
  flowId?: string,
  stageMeta?: Record<string, unknown>,
  /** Which link of the chain this is (1 = the pin). Rides onto the usage row so
   *  "how often does a stage escalate, and to what" is a SQL question. Deriving
   *  it from `model != pin` only works until the chain is edited — a historical
   *  row would then be scored against today's chain. */
  attempt = 1,
): Promise<StageGen<T> | null> {
  // EVERY way this attempt can fail lands ONE usage_event row (failure_code)
  // and ONE GlitchTip event — the catch at the bottom and the early returns
  // alike. Until 2026-10-12 only a timeout and a schema miss wrote a row: a
  // 402 credit-reserve refusal, a dead socket or a missing catalog model
  // returned null with nothing in the usage log, so 580 refusals in 14 days
  // were visible only in GlitchTip and the retry rate was not a SQL question.
  const startedAt = Date.now();
  let resolved: { model: CharModel; backend: CharBackend } | null = null;
  const fail = (code: string, err: unknown = new Error(code)): null => {
    recordInternalTaskUsage({
      kind: "task",
      userId,
      model: resolved?.model.id ?? modelId,
      realModel: resolved?.backend.model ?? modelId,
      task,
      credential: resolved?.backend.credential,
      backendCost: resolved?.backend.cost ?? null,
      promptTokens: 0,
      completionTokens: 0,
      hasProviderUsage: false,
      costUsd: null,
      durationMs: Date.now() - startedAt,
      servedHost: null,
      finishReason: null,
      attempts: attempt,
      failureCode: code,
    });
    reportError("creator.build/generate", err, { userId, task, model: modelId, attempt, failureCode: code });
    return null;
  };
  try {
    const def = TASK_DEFS[task];
    const parsedVars = def.variables.safeParse(vars);
    if (!parsedVars.success) return fail(`vars:${parsedVars.error.issues[0]?.path.join(".") ?? "?"}`);

    if (isFakeInferenceEnabled()) {
      console.warn(`⚠ FAKE CREATOR BUILD STAGE (${task}) — no model call.`);
      const cfg = resolveFakeConfig();
      const raw = fakeStageResult(task, vars, modelId);
      const object = raw === null ? null : schema.safeParse(raw);
      const usage = {
        promptTokens: cfg.noUsage ? 0 : cfg.promptTokens,
        completionTokens: cfg.noUsage ? 0 : cfg.completionTokens,
        costUsd: cfg.noUsage ? null : cfg.costUsd,
      };
      recordInternalTaskUsage({
        kind: "task",
        userId,
        model: modelId,
        realModel: modelId,
        task,
        hasProviderUsage: !cfg.noUsage,
        attempts: attempt,
        failureCode: object && object.success ? null : stageFailureCode(schema, raw === null ? "" : JSON.stringify(raw)),
        ...usage,
      });
      // Fake branch traces too (no rendered prompt) — FakePlatform wiring assertions.
      traceGeneration({
        private: false,
        userId,
        task,
        model: modelId,
        input: "",
        output: raw === null ? null : JSON.stringify(raw),
        sessionId,
        flowId,
        flowName: "creator_build",
        metadata: stageMeta,
        promptId: active.id,
        promptVersion: active.version,
        variant: active.variant,
      });
      const landed = object?.success ? object : null;
      if (landed || usage.costUsd != null) {
        const base = quoteBaseCostMicro({
          providerCostUsd: usage.costUsd,
          realModel: modelId,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
        });
        spend(base.costMicro, base.priceKnown);
      }
      return landed ? { object: landed.data } : null;
    }

    const model = await resolveCatalogModel(modelId);
    if (!model) return fail("model_missing");
    const cfg = await loadCharConfig();
    if (!cfg) return fail("config_missing");
    const primary = model.backends[0];
    if (!primary) return fail("backend_missing");
    resolved = { model, backend: primary };
    const cred = getCredentialFrom(cfg, primary.credential);

    const rendered = renderTemplate(active.template, parsedVars.data as Record<string, unknown>, def, model);
    const messages: ModelMessage[] = [
      { role: "system", content: rendered.system },
      { role: "user", content: rendered.user },
    ];
    // The dealer's measured shape (creator-deal.ts): ask the provider to SKIP
    // reasoning first — on glm-5.2 that is both faster and MORE JSON-reliable —
    // and retry once WITH reasoning + the catalog's headroom multiplier when an
    // endpoint hard-rejects the knob ("Reasoning is mandatory", aion-2.0,
    // measured live 2026-08-12; the char-prime FALLBACK model in the chain is
    // exactly that endpoint, so the retry path is load-bearing, not defensive).
    const timeoutMs = attempt === 1 ? PIN_TIMEOUT_MS : STAGE_TIMEOUT_MS;
    const attemptOnce = (disableReasoning: boolean) => {
      const languageModel = buildModel(
        cred.provider,
        primary.model,
        cred.apiKey,
        { reverse_proxy: cred.reverseProxy, proxy_password: cred.proxyPassword },
        // `managed` = host routing; the backend's effective routing replaces the global pin
        // (the 2026-08-18 GLM host lock lives THERE — a call site that drops this
        // silently un-pins the serving host).
        {
          ...(disableReasoning ? { disableReasoning: true } : {}),
          managed: true,
          routing: primary.routing,
        },
      );
      const call = {
        messages,
        schema,
        // With reasoning on, a thinking model bills its chain of thought as
        // completion tokens; the operator's declared multiplier is the headroom
        // that keeps the JSON closing inside the cap.
        maxOutputTokens: disableReasoning ? def.outputTokenCap : reasoningOutputCap(model, def.outputTokenCap),
        // Warm (0.8) but below the dealer's 0.9: these are the character's real words,
        // not a spread of pitches to dedupe. The value lives in the registry (audit
        // F2), so a section REROLL through runTask samples the stage identically.
        temperature: def.temperature,
        signal: AbortSignal.timeout(timeoutMs),
      };
      // A `textParse` task answers in marker text, not a json_schema response —
      // the openers, whose `"` JSON mode cannot carry (creator-schema.ts
      // `markedSections`). Same result shape either way.
      return def.textParse
        ? markedTextGenerateWithModel(languageModel, { ...call, parse: def.textParse })
        : structuredGenerateWithModel(languageModel, { ...call, schemaName: task, schemaDescription: def.description });
    };
    let result;
    try {
      result = await attemptOnce(def.disableReasoning === true);
    } catch (err) {
      if (isTimeoutError(err)) {
        // The abort fires BEFORE the provider answers, so there is no usage,
        // no host and no finish reason — the ROW (`failure_code='timeout'`,
        // `durationMs` ≈ the budget, which is what it cost) is written by the
        // catch at the bottom, like every other throw. Without one a timed-out
        // pin is invisible in `usage_event` (the retry mark lands on the
        // fallback host's row, and `host-health-watch` reads a 60 s host as
        // healthy); 65 of these in one cast showed up only as GlitchTip noise
        // (2026-10-01).
        // ponytail: a timeout is never billed into the build (audit F3) — OpenRouter
        // does bill the abandoned generation, but the abort leaves no cost and no
        // generation id to look it up by. Upgrade: estimate from the rendered prompt's
        // tokens × the backend input price, if the ledger shows timeouts matter.
        console.warn(`[creator-build] ${task} timed out after ${timeoutMs} ms (model=${model.id}, attempt ${attempt})`);
      }
      // NARROW on purpose: only an endpoint refusing the "don't think" knob is
      // worth a second paid call. A blanket catch doubled the spend of every
      // timeout, 429 and upstream 5xx, and doubled the real per-stage wall clock
      // against the lease budget. `rejectsReasoningKnob`'s own docstring names
      // this site as the wrong one.
      if (!rejectsReasoningKnob(err)) throw err;
      result = await attemptOnce(false);
    }
    recordInternalTaskUsage({
      kind: "task",
      userId,
      model: model.id,
      realModel: primary.model,
      task,
      credential: primary.credential,
      backendCost: primary.cost ?? null,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      hasProviderUsage: result.hasProviderUsage,
      costUsd: result.costUsd,
      durationMs: result.durationMs,
      servedHost: result.servedHost,
      finishReason: result.finishReason,
      // The two columns that make "which stage escalates, and why" a SQL
      // question instead of a Langfuse expedition (2026-09-07).
      attempts: attempt,
      failureCode: result.object ? null : stageFailureCode(schema, result.text),
    });
    traceGeneration({
      private: false,
      userId,
      task,
      model: model.id,
      input: `${rendered.system}\n\n${rendered.user}`,
      // On a miss, trace the REJECTED TEXT rather than null. `structuredGenerate
      // WithModel` swallows NoObjectGeneratedError and hands back `text`, so a
      // "no_object" is usually the model writing fine and OUR schema refusing it
      // — and tracing null threw away the only evidence of which field. That is
      // why a week of these failures was undiagnosable.
      output: result.object ? JSON.stringify(result.object) : result.text || null,
      sessionId,
      flowId,
      flowName: "creator_build",
      promptId: active.id,
      promptVersion: active.version,
      variant: active.variant,
      costMicro: result.costUsd != null ? Math.round(result.costUsd * MICRO_PER_USD) : null,
      durationMs: result.durationMs,
      metadata: { servedModel: primary.model, ...stageMeta },
      ...(result.object
        ? {}
        : {
            level: "ERROR" as const,
            // `textLen` separates the two causes at a glance: 0 = the provider
            // really returned nothing (refusal/filter); >0 = we rejected it.
            statusMessage: `no_object: ${result.finishReason ?? "unknown"} (textLen=${result.text.length})`,
          }),
    });
    // A miss is billed too (audit F3) — but only at the provider's own figure:
    // a price-table guess for a call that produced nothing would mark the whole
    // build's COGS estimated over a number nobody measured.
    if (result.object || result.costUsd != null) {
      const base = quoteBaseCostMicro({
        providerCostUsd: result.costUsd,
        backendCost: primary.cost ?? null,
        realModel: primary.model,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
      });
      spend(base.costMicro, base.priceKnown);
    }
    if (!result.object) {
      // The miss `STAGE_ATTEMPTS` exists for: the platform paid for this call and
      // got nothing back. Logged with the token counts because a completion that
      // ran to the cap is a truncation (raise the cap / reasoning multiplier),
      // while a short one is a refusal or a schema miss — different fixes.
      console.warn(
        `[creator-build] ${task} produced no object (model=${model.id}, completion=${result.completionTokens}, ` +
          `finish=${result.finishReason ?? "unknown"}, textLen=${result.text.length})` +
          // A schema rejection is OUR bug and is fixable; an empty body is the
          // provider's. They are indistinguishable without this line.
          (result.text.length > 0 ? ` — SCHEMA REJECTED a ${result.text.length}-char body` : " — provider returned NOTHING"),
      );
      return null;
    }
    return { object: result.object };
  } catch (err) {
    return fail(failureCodeForThrown(err), err);
  }
}


// ── Section-state writes (jsonb merge — never wholesale) ─────────────────────

/** Section failures that are the USER'S state, not ours — reported at warning level. */
const SECTION_FAILURE_USER_STATES = new Set(["insufficient_balance", "screen_refused"]);

/**
 * Merge ONE section's state into `creator_build.sections` atomically
 * (`sections || patch` at the database). The slice-1 `setBuildState` replaces
 * the whole map and would let the runner, a reroll and a retry silently drop
 * each other's keys; the merge makes every writer safe regardless of who else
 * is writing (rule 8's spirit without a lock).
 */
async function mergeSection(
  userId: string,
  memberId: string,
  section: CreatorBuildSection,
  state: { state: "pending" | "running" | "done" | "failed"; error?: string | null },
): Promise<void> {
  // A section landing FAILED is the user-visible outcome, so it is ONE
  // GlitchTip event per (section, reason) from this ONE writer — alertable
  // without a terminal. A user state (empty wallet, a refused picture) is a
  // warning, not a page. Until 2026-10-12 this wrote the JSONB and nothing else.
  if (state.state === "failed") {
    const reason = state.error ?? "unknown";
    reportError(
      "creator.build/section-failed",
      new Error(`${section}: ${reason}`),
      { userId, memberId, section, reason },
      SECTION_FAILURE_USER_STATES.has(reason) ? "warning" : undefined,
    );
  }
  const now = nowMs();
  // Per-stage latency, computed IN the UPDATE: a SET expression reads the OLD
  // row, so the previous transition's `at` is available without a second query
  // and without a read-modify-write (fragility rule 8). Only a LANDING
  // transition has elapsed time; pending/running reset `ms` to null.
  // ponytail: a stage resumed after a crashed pass measures the stall too —
  // wall clock is the honest number, and attempts > 1 marks those rows.
  const landed = state.state === "done" || state.state === "failed";
  const ms = landed
    ? sql`${now}::bigint - COALESCE((${creatorCastMember.sections} -> ${section} ->> 'at')::bigint, ${now}::bigint)`
    : sql`NULL::bigint`;
  await db
    .update(creatorCastMember)
    .set({
      sections: sql`${creatorCastMember.sections} || jsonb_build_object(${section}::text, jsonb_build_object(
        'state', ${state.state}::text,
        'error', ${state.error ?? null}::text,
        'at', ${now}::bigint,
        'ms', ${ms}
      ))`,
      updatedAt: now,
    })
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)));
}

// ── Applying stage results (card writes = lineage snapshots) ─────────────────

/**
 * Apply one stage's validated output to the character. Reads the current card
 * and writes through `updateCharacterCard`'s CAS — ONE conflict retry, because
 * the only legitimate concurrent writer during a build is the §10.3 avatar
 * apply this same module serializes; a second conflict means a real outside
 * edit won the race, and losing to it is correct. Returns false on failure.
 */
/**
 * The `"double quotes"` convention, enforced on the way into the card rather
 * than asked for a fourth time. The build's `char-concept` pin (glm-5.2) ignores
 * `QUOTE_RULE` in prose — 3/3 single-quoted on the ACTIVE creator_build_opening
 * prompt, live 2026-09-03 — so every model-written greeting shipped against the
 * chat runtime's own style guard.
 *
 * Only fields THIS stage actually changed are rewritten, so a value the user
 * typed earlier in the build rides through untouched on a later stage's write
 * (every stage spreads the whole card, so most fields arrive here unchanged).
 * Non-dialogue fields are never touched: an apostrophe in a description is just
 * an apostrophe.
 */
function enforceDialogueQuotes(
  before: CharacterCardInput,
  next: CharacterCardInput,
): CharacterCardInput {
  return {
    ...next,
    firstMessage:
      next.firstMessage === before.firstMessage
        ? next.firstMessage
        : normalizeDialogueQuotes(next.firstMessage),
    messageExample:
      next.messageExample === before.messageExample
        ? next.messageExample
        : normalizeDialogueQuotes(next.messageExample),
    alternateGreetings: next.alternateGreetings.map((g, i) =>
      g === before.alternateGreetings[i] ? g : normalizeDialogueQuotes(g),
    ),
  };
}

/**
 * Repair a mangled `{{user}}` / `{{char}}` the model wrote instead of the
 * literal placeholder — `{{User}}`, `{{ user }}`, `{user}`, `[user]`.
 *
 * Several creator templates require the placeholder VERBATIM (the scenario,
 * first message, greetings and messageExample), because the chat runtime
 * substitutes it per-reader at compose time. `applyTemplating` matches the
 * exact lower-case form only, so any mangled variant is text that shows up in
 * every future chat forever. `placeholderProblems` has caught this offline in
 * the evals for a while; nothing repaired it on the write path.
 *
 * Same shape as `enforceDialogueQuotes`: only fields THIS stage changed are
 * rewritten. A bare word "User" with no brackets is deliberately left alone —
 * in prose it is ambiguous, and a wrong rewrite corrupts rather than repairs.
 */
function repairPlaceholders(
  before: CharacterCardInput,
  next: CharacterCardInput,
): CharacterCardInput {
  const fix = (was: string, now: string) => (now === was ? now : normalizePlaceholders(now));
  return {
    ...next,
    scenario: fix(before.scenario, next.scenario),
    firstMessage: fix(before.firstMessage, next.firstMessage),
    messageExample: fix(before.messageExample, next.messageExample),
    alternateGreetings: next.alternateGreetings.map((g, i) =>
      g === before.alternateGreetings[i] ? g : normalizePlaceholders(g),
    ),
  };
}

async function applyCardStage(
  userId: string,
  lineageId: string,
  mutate: (input: CharacterCardInput) => CharacterCardInput,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const c = await getCharacterById(userId, lineageId);
    if (!c) return false; // character deleted mid-build → canceled
    try {
      const before = characterToCardInput(c);
      const next = repairPlaceholders(before, enforceDialogueQuotes(before, mutate(before)));
      await updateCharacterCard(userId, lineageId, next, null, c.cardId);
      return true;
    } catch (err) {
      if (err instanceof CharacterEditConflict) continue;
      reportError("creator.build/apply", err, { userId, lineageId });
      return false;
    }
  }
  return false;
}

/**
 * Write (or REPLACE) the build's lorebook entries. Replace deletes exactly the
 * entry ids the build previously wrote — user-added rows are untouchable by
 * construction — and stashes what it deleted into `prev_lore`, the "restore
 * previous" for the one section that lives outside the card snapshot chain.
 */
async function writeLoreEntries(
  userId: string,
  build: BuildRow,
  characterName: string,
  result: CreatorLoreResult,
): Promise<boolean> {
  try {
    let bookId = build.loreBookId;
    let prev: unknown = null;
    if (bookId) {
      const book = await getLorebook(userId, bookId);
      if (!book) {
        bookId = null; // book deleted by the user — start a fresh one
      } else if (build.loreEntryIds && build.loreEntryIds.length > 0) {
        const mine = new Set(build.loreEntryIds);
        prev = book.entries
          .filter((e) => mine.has(e.id))
          .map((e) => ({ title: e.title, keys: e.keys, content: e.content }));
        for (const id of build.loreEntryIds) {
          await deleteEntry(userId, bookId, id).catch(() => {}); // already-removed rows are fine
        }
      }
    }
    if (!bookId) {
      // The junction takes the humane ref now (§10 A2) and resolves it back to
      // the uuid internally; the build row only carries the uuid.
      const lineage = await getLineage(userId, build.lineageId);
      const book = await createLorebook(userId, {
        name: characterName.trim() || "Lorebook",
        characterRefs: lineage ? [lineage.shortId] : [],
      });
      bookId = book.id;
    }
    const ids: string[] = [];
    for (const e of result.entries) {
      const entry = await addEntry(userId, bookId, {
        title: e.title,
        keys: e.keys,
        content: e.content,
      });
      ids.push(entry.id);
    }
    await db
      .update(creatorCastMember)
      .set({
        loreBookId: bookId,
        loreEntryIds: ids,
        ...(prev !== null ? { prevLore: prev } : {}),
        updatedAt: nowMs(),
      })
      .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, build.id)));
    build.loreBookId = bookId;
    build.loreEntryIds = ids;
    return true;
  } catch (err) {
    reportError("creator.build/lore", err, { userId, lineageId: build.lineageId });
    return false;
  }
}

/** Apply one parsed stage result — shared verbatim by the pipeline and the
 *  reroll costume ("one implementation, two costumes"). */
async function applySectionResult(
  userId: string,
  build: BuildRow,
  section: TextSection,
  parsed: unknown,
): Promise<boolean> {
  switch (section) {
    case "identity": {
      const r = parsed as CreatorIdentityResult;
      return applyCardStage(userId, build.lineageId, (i) => ({
        ...i,
        name: r.name,
        tags: r.tags,
        identity: { age: r.age, pronouns: r.pronouns, hook: r.hook },
      }));
    }
    case "description": {
      const r = parsed as CreatorDescriptionResult;
      const ok = await applyCardStage(userId, build.lineageId, (i) => ({
        ...i,
        description: r.description,
      }));
      // The look line lands ONCE (first build) and is user-editable after; a
      // description reroll refreshes the prose but never clobbers a tuned look
      // ("tweak the look" owns it — wireframe §04).
      if (ok && !build.look) {
        await db
          .update(creatorCastMember)
          .set({ look: r.look, updatedAt: nowMs() })
          .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, build.id)));
        build.look = r.look;
      }
      return ok;
    }
    case "personality": {
      const r = parsed as CreatorPersonalityResult;
      return applyCardStage(userId, build.lineageId, (i) => ({ ...i, personality: r.personality }));
    }
    case "story": {
      const r = parsed as CreatorStoryResult;
      return applyCardStage(userId, build.lineageId, (i) => ({ ...i, scenario: r.story }));
    }
    case "lore": {
      const c = await getCharacterById(userId, build.lineageId);
      if (!c) return false;
      return writeLoreEntries(userId, build, c.name, parsed as CreatorLoreResult);
    }
    case "voice": {
      const r = parsed as CreatorVoiceResult;
      return applyCardStage(userId, build.lineageId, (i) => ({
        ...i,
        firstMessage: r.firstMessage,
        alternateGreetings: r.alternateGreetings,
        messageExample: r.messageExample,
      }));
    }
    default:
      return assertNever(section);
  }
}

function stageSchema(section: TextSection): z.ZodType<unknown> {
  switch (section) {
    case "identity":
      return creatorIdentityResultSchema;
    case "description":
      return creatorDescriptionResultSchema;
    case "personality":
      return creatorPersonalityResultSchema;
    case "story":
      return creatorStoryResultSchema;
    case "lore":
      return creatorLoreResultSchema;
    case "voice":
      return creatorVoiceResultSchema;
    default:
      return assertNever(section);
  }
}

// ── Enqueue ──────────────────────────────────────────────────────────────────

export type EnqueueBuildsResult =
  | { ok: true; members: { memberRef: string }[] }
  | {
      ok: false;
      code: "not_found" | "invalid_selection" | "insufficient_balance" | "rate_limited";
      message: string;
      requiredMicro?: number;
      availableMicro?: number;
      retryAfterSec?: number;
    };

/** All seven sections start pending — the sheet's queued list. */
function initialSections(): CreatorBuildSections {
  const now = nowMs();
  const out: CreatorBuildSections = {};
  for (const s of CREATOR_BUILD_SECTIONS) out[s] = { state: "pending", error: null, at: now };
  return out;
}

/** The shared brake for the two taps that start platform-paid build work
 *  (build start, section retry) — returns the refusal, or null to proceed. It
 *  lives in the data layer, beside the money gates, so a direct API call is
 *  bounded exactly like a tap (the dealer's reasoning, one file over). */
async function buildTapAllowed(
  userId: string,
): Promise<{ ok: false; code: "rate_limited"; message: string; retryAfterSec: number } | null> {
  const rate = await checkRateLimit({
    bucket: "creator_build",
    subject: userId,
    perMin: BUILD_RATE_PER_MIN,
    perDay: BUILD_RATE_PER_DAY,
  });
  if (rate.ok) return null;
  return {
    ok: false,
    code: "rate_limited",
    message: `Too many builds started — try again in ${rate.retryAfterSec}s (${rate.scope} limit).`,
    retryAfterSec: rate.retryAfterSec,
  };
}

function ideaStamp(text: string): string {
  return text.trim() ? `Built from the idea: "${text.trim()}"` : "Built with the Character Creator.";
}

/** Thrown inside the claim transaction when fewer suggestions were claimable
 *  than were asked for. Its only job is to roll the transaction back — it never
 *  escapes `enqueueBuilds`, which maps it to the `invalid_selection` result. */
class ClaimShort extends Error {}

/**
 * Start N parallel builds for one idea: each picked suggestion (or the raw
 * idea, `asWritten`) becomes a character row NOW — the resumable DRAFT — plus a
 * queued build. All-or-nothing 402 (an explicit multi-select must never
 * silently shrink to what the wallet covers; the dealer's clamp is for
 * interchangeable cards, these are named picks). Money is only CHECKED here;
 * the runner takes the actual reserve right before it first spends.
 *
 * The caller kicks `runDueCreatorBuilds()` once per build, detached.
 */
export async function enqueueBuilds(
  userId: string,
  ideaId: string,
  picks: { suggestionRefs: string[] } | { asWritten: true },
): Promise<EnqueueBuildsResult> {
  const idea = await getIdea(userId, ideaId);
  if (!idea) return { ok: false, code: "not_found", message: "Idea not found." };

  const wanted = "suggestionRefs" in picks ? [...new Set(picks.suggestionRefs)] : [];
  const n = "suggestionRefs" in picks ? wanted.length : 1;
  if (n === 0) {
    return { ok: false, code: "invalid_selection", message: "Nothing selected to build." };
  }

  // The brake runs BEFORE the wallet gate, like the dealer's: refusing a tap
  // must cost nothing, and this is the tap that starts platform-paid work.
  const rate = await buildTapAllowed(userId);
  if (rate) return rate;

  const { availableMicro } = await getBalance(userId);
  const requiredMicro = n * CREATOR_BUILD_HOLD_MICRO;
  if (availableMicro < requiredMicro) {
    return {
      ok: false,
      code: "insufficient_balance",
      message: "Add credit to build characters.",
      requiredMicro,
      availableMicro,
    };
  }

  // Claim the picks atomically (status dealt → picked) so two concurrent build
  // taps can't both build the same suggestion. Unclaimable ids — foreign,
  // unknown, already picked/skipped — fail the WHOLE request: the bar said
  // "Build N", and quietly building fewer would lie about the count.
  //
  // ONE statement inside ONE transaction, never a loop with a JS unwind: a
  // short claim throws, and the DATABASE reverts every row it already flipped.
  // The loop this replaced reverted in JavaScript, so an interruption mid-unwind
  // stranded suggestions in `picked` — owned by no build, and unmatchable by the
  // `status = 'dealt'` claim predicate ever again, i.e. unrecoverable without
  // manual SQL. `= ANY(…::text[])` (ONE array param, the remix.ts convention),
  // not `inArray`.
  let claimed: { id: string; ref: string; name: string; hook: string; blurb: string; tags: string[] }[];
  try {
    claimed = await db.transaction(async (tx) => {
      const rows = await tx
        .update(creatorSuggestion)
        .set({ status: "picked" })
        .where(
          and(
            eq(creatorSuggestion.userId, userId),
            eq(creatorSuggestion.ideaId, ideaId),
            // §10 A2: the client names suggestions by their humane SHORT ref, so
            // the claim predicate matches on that column — the internal uuid is
            // never sent and never accepted.
            sql`${creatorSuggestion.shortId} = ANY(${sql.param(wanted)}::text[])`,
            eq(creatorSuggestion.status, "dealt"),
          ),
        )
        .returning({
          id: creatorSuggestion.id,
          ref: creatorSuggestion.shortId,
          name: creatorSuggestion.name,
          hook: creatorSuggestion.hook,
          blurb: creatorSuggestion.blurb,
          tags: creatorSuggestion.tags,
        });
      // Restore the user's pick order — RETURNING has NO ordering guarantee, and
      // this order is what the build tab strip, the cast grid, and the library's
      // newest-first sort all render by (each character is created in this loop's
      // order below). Re-keying by `wanted` also IS the all-or-nothing check.
      const byRef = new Map(rows.map((r) => [r.ref, r] as const));
      const ordered = wanted.map((ref) => byRef.get(ref)).filter((r) => r !== undefined);
      if (ordered.length !== wanted.length) throw new ClaimShort();
      return ordered.map((r) => ({ ...r, tags: Array.isArray(r.tags) ? r.tags : [] }));
    });
  } catch (err) {
    if (!(err instanceof ClaimShort)) throw err;
    return {
      ok: false,
      code: "invalid_selection",
      message: "A selected suggestion is no longer available.",
    };
  }

  const sources: ({ id: string; ref: string; name: string; hook: string; blurb: string; tags: string[] } | null)[] =
    "suggestionRefs" in picks ? claimed : [null];

  const members: { memberRef: string }[] = [];
  const now = nowMs();
  for (const s of sources) {
    // The lineage — the member's private STORAGE — exists from build start
    // (unborn until the build lands: `unbornLineageIds` hides it product-wide):
    // name + tags seeded from the pick, the hook riding the identity extension,
    // and the creator notes stamped with the verbatim idea — the one "silent
    // sensible default" that is a write, not an omission (system prompt and
    // sampling stay unset: the app defaults ARE the sensible default, and
    // writing explicit values would pin them).
    //
    // The placeholder, never "": a nameless card fails the read boundary
    // (`StCharacterEntrySchema` requires a name — a card with no name has no
    // identity), so an as-written build would be born unreadable and the
    // runner would see it as deleted. The identity stage renames it moments
    // later; until then the library shows an honest placeholder DRAFT.
    const input = normalizeCharacterCard({
      name: s?.name ?? PLACEHOLDER_CHARACTER_NAME,
      tags: s?.tags ?? [],
      creatorNotes: ideaStamp(idea.text),
      ...(s ? { identity: { hook: s.hook } } : {}),
    });
    // A RE-pick: this card was built before, that build delivered nothing and
    // was refunded, and `releaseSuggestionPick` handed the card back. Resume
    // the character it already owns rather than minting a second one — a fresh
    // lineage here would leave the first orphaned on the cast page and in
    // `castCount` forever, two rows for one card. `createCastMember` re-enters
    // the existing member on the lineage conflict, and the reset below (empty
    // sections, attempts 0, a re-frozen price) makes it a clean build again;
    // `charge = 'refunded'` is what tells the runner to re-reserve.
    const resumedLineageId = s ? await lineageForSuggestion(userId, s.id) : null;
    const lineageId =
      resumedLineageId ?? (await createCharacterCard(userId, input, null)).lineageId;
    const member = await createCastMember(userId, {
      lineageId,
      ideaId,
      suggestionRef: s?.ref ?? null,
    });
    if (!member) continue; // idea/lineage vanished mid-loop — nothing to queue
    await db
      .update(creatorCastMember)
      .set({
        sections: initialSections(),
        // C11: freeze the hold the user was just quoted ("up to $X") — the
        // runner reserves AND caps the settle from the ROW, so a constant
        // change mid-queue can't move this build's ceiling.
        priceMicro: CREATOR_BUILD_HOLD_MICRO,
        attempts: 0,
        nextAttemptAt: now,
        updatedAt: now,
      })
      .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, member.id)));
    emitJobEvent(userId, "job_enqueued", {
      kind: "creator_build",
      job_id: member.id,
      character_id: lineageId,
    });
    members.push({ memberRef: member.shortId });
  }
  return { ok: true, members };
}

// ── The queue: lease, run, drain ─────────────────────────────────────────────

type BuildRow = typeof creatorCastMember.$inferSelect;

/** Lease ONE due build (fleet-safe, the creator-deal shape): pushes the wake
 *  time out by the lease window so no sibling — or the route's own kick —
 *  picks it up mid-run. */
export async function leaseDueBuild(): Promise<BuildRow | null> {
  const now = nowMs();
  const res = await db.transaction(async (tx) => {
    // Serialize ALL leases: an N-pick enqueue fires N near-simultaneous kicks,
    // and without a serialization point each kick's snapshot counts ZERO
    // running builds — the per-user cap below would admit all N at once (the
    // common case, not an edge). Leases are milliseconds against builds that
    // run for minutes, so one global lock is cheap.
    // ponytail: global lease lock — per-user advisory keys if lease throughput
    // ever matters.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('creator_build:lease', 0))`);
    return tx.execute<Record<string, unknown>>(sql`
      UPDATE ${creatorCastMember} SET next_attempt_at = ${now + BUILD_LEASE_MS}, attempts = attempts + 1,
        -- Queue wait (created_at → started_at). COALESCE, not a plain set: a
        -- build is re-leased on every retry and for a late portrait, and the
        -- number we want is when work FIRST began. Free — this UPDATE runs anyway.
        started_at = COALESCE(started_at, ${now})
      WHERE id = (
        SELECT cb.id FROM ${creatorCastMember} cb
        WHERE cb.next_attempt_at IS NOT NULL AND cb.next_attempt_at <= ${now}
          AND (
            SELECT count(*) FROM ${creatorCastMember} r
            WHERE r.user_id = cb.user_id AND r.next_attempt_at > ${now}
          ) < ${BUILD_MAX_CONCURRENT}
        ORDER BY cb.next_attempt_at
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id
    `);
  });
  const raw = res.rows[0];
  if (!raw) return null;
  const rows = await db
    .select()
    .from(creatorCastMember)
    .where(eq(creatorCastMember.id, String(raw.id)))
    .limit(1);
  return rows[0] ?? null;
}

interface PassMoney {
  charge: CreatorChargeState | null;
  reserveId: string | null;
  costMicro: number;
  costKnown: boolean;
}

/** The FROZEN hold of this build (C11) — what was reserved and what the settle
 *  is capped at; legacy rows (pre-freeze NULL) read as the constant. The ONE
 *  accessor every money site uses. */
function buildHoldMicro(build: BuildRow): number {
  return build.priceMicro ?? CREATOR_BUILD_HOLD_MICRO;
}

/** The pass's accumulated provider spend, as the debit seam's required
 *  declaration (`DebitCogs`). Estimated the moment any leg fell back to the
 *  price table. */
function settleCogs(money: PassMoney): DebitCogs {
  return cogsFromQuote(money.costMicro, money.costKnown);
}

/** What `recordSettleInputs` and `settleTurn` are both handed — ONE derivation
 *  of the charge from the summed cost, so the durable anchor and the debit can
 *  never disagree. `charge` is the seam's verdict: the pure twin on every
 *  landed section (silent), the managed twin once, at settle (alerts). */
function settleInputs(build: BuildRow, money: PassMoney, charge: Charge) {
  return {
    actualCostMicro: charge.costMicro,
    cogs: settleCogs(money),
    meta: {
      kind: CREATOR_BUILD_LEDGER_META_KIND,
      memberId: build.id,
      lineageId: build.lineageId,
      ideaId: build.ideaId,
      [CHARGE_BASIS_KEY]: charge.basis,
    },
  };
}

function cappedChargeInput(build: BuildRow, money: PassMoney) {
  return { providerCostMicro: money.costMicro, known: money.costKnown, capMicro: buildHoldMicro(build) };
}

/**
 * Run one leased build to its pass end. Never throws; always clears
 * `next_attempt_at` (a failed section waits for a human, it does not spin) and
 * always resolves the money to held-work-delivered (settle) or
 * nothing-delivered (release → `charge='refunded'`).
 */
export async function runBuild(build: BuildRow): Promise<void> {
  const userId = build.userId;
  const memberId = build.id;
  const lineageId = build.lineageId;
  // Rides every stage trace's metadata so Langfuse can filter builds by idea/character.
  const stageMeta = { ideaId: build.ideaId, lineageId };
  // Lifecycle: one "started" per runner pass (attempts distinguishes retries).
  emitJobEvent(userId, "job_started", {
    kind: "creator_build",
    job_id: memberId,
    character_id: lineageId,
    attempts: build.attempts,
  });
  const money: PassMoney = {
    charge: build.charge,
    reserveId: build.reserveId,
    costMicro: 0,
    costKnown: true,
  };
  const sections: CreatorBuildSections = { ...buildSectionsSchema.parse(build.sections) };
  // The §2 serializer: card writes (voice ∥ the portrait's avatar apply) queue
  // through one chain so the CAS never sees two of OUR writers racing.
  let chain: Promise<void> = Promise.resolve();
  const serialized = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  /** Sections whose provider job outlived a pass and now belong to the
   *  render-task sweeper. They must survive the interrupted-sweep below and the
   *  stale-`running` reset. Seeded from the task table at pass start (a handoff
   *  by an EARLIER pass, audit C-M1) and added to when THIS pass hands off. */
  const handedOff = new Set<CreatorBuildSection>();

  const mark = async (
    section: CreatorBuildSection,
    state: "pending" | "running" | "done" | "failed",
    error?: string | null,
  ): Promise<void> => {
    sections[section] = { state, error: error ?? null, at: nowMs() };
    await mergeSection(userId, memberId, section, { state, error });
    // Re-anchor the settle EVERY time a section lands (still `held`): from the
    // first landing on, a crashed pass is finished by the wallet reconciler at
    // the cost of what had landed × target instead of being abandoned-released
    // at 60 min — the "delivered work gets charged, undelivered work gets
    // refunded" boundary, enforced by infrastructure rather than by this
    // process surviving. Every landing, not just the first: under cost-plus a
    // first-section anchor would bill a crashed six-section build for one.
    if (state === "done" && money.charge === "held" && money.reserveId) {
      await recordSettleInputs({
        userId,
        reserveId: money.reserveId,
        ...settleInputs(build, money, costPlusCappedMicro(cappedChargeInput(build, money))),
      }).catch((e) => console.warn("[creator-build] settle-anchor failed (swallowed):", e));
    }
  };

  try {
    const idea = await getIdea(userId, build.ideaId);
    const character = await getCharacterById(userId, lineageId);
    if (!idea || !character) {
      // Idea or character deleted under us — the row is cascading away.
      if (money.charge === "held" && money.reserveId) {
        await releaseReserve(userId, money.reserveId).catch(() => {});
        await setCharge(userId, memberId, "refunded", money.reserveId);
      }
      await quiesce(userId, memberId);
      emitJobEvent(userId, "job_canceled", {
        kind: "creator_build",
        job_id: memberId,
        character_id: lineageId,
        reason: "user_canceled",
      });
      return;
    }

    // A resumed pass (an earlier one died holding the cap — `held`, so no new
    // reserve) starts from what that pass already spent: the anchor `mark`
    // re-writes on every landing. Starting at 0 settled a stalled resume for $0
    // and a finished one for its own legs only (audit F3).
    // ponytail: the anchor refreshes only on a landing, so spend after the dead
    // pass's last landing (a failed attempt, a kicked portrait) is lost — upgrade
    // by re-anchoring on every spend if the ledger shows it matters.
    if (money.charge === "held" && money.reserveId) {
      const anchored = await readSettleAnchorCogs(userId, money.reserveId);
      if (anchored) {
        money.costMicro = anchored.baseCostMicro;
        money.costKnown = anchored.known;
      }
    }

    if (build.attempts > MAX_BUILD_ATTEMPTS) {
      // The pass itself keeps dying — stop burning provider money and wait for
      // a human. Whatever landed stays; the blocking sections go failed.
      for (const s of CREATOR_BUILD_SECTIONS) {
        const st = sections[s]?.state;
        if (st === "running" || st === "pending") await mark(s, "failed", "stalled");
      }
      await settleOrRelease(userId, build, money, sections);
      await quiesce(userId, memberId);
      emitJobEvent(userId, "job_failed", {
        kind: "creator_build",
        job_id: memberId,
        character_id: lineageId,
        reason: "stalled",
        attempts: build.attempts,
        duration_ms: nowMs() - build.createdAt,
      });
      return;
    }

    // A `running` portrait that a LIVE render task still owns was handed to the
    // sweeper by an earlier pass (this process or another) and is not a dead
    // runner: the sweeper lands it. Re-derive the handoff from the task table
    // (audit C-M1) so neither the stale reset below nor the interrupted-sweep in
    // `finally` buys a second platform render while the first is still rendering.
    if (sections.portrait?.state === "running" && (await hasLiveRenderTask(userId, "creator_build", memberId))) {
      handedOff.add("portrait");
    }

    // Dead-runner recovery: an orphaned `running` mark older than the freshness
    // window belongs to no live writer (SKIP LOCKED + the lease exclude one) —
    // re-run it. A FRESH one is a live reroll; leave it alone this pass.
    const now = nowMs();
    for (const s of CREATOR_BUILD_SECTIONS) {
      const st = sections[s];
      if (handedOff.has(s)) continue;
      if (st?.state === "running" && now - st.at > RUNNING_STALE_MS) await mark(s, "pending");
    }

    // Money: one hold (the cap) per build, taken right before the first spend.
    // `refunded` re-holds — a totally-failed build was refunded, so its
    // retry is economically a fresh build (402 honored via the retry route's
    // soft check; a race lands here and fails the pass cleanly).
    if (money.charge === null || money.charge === "refunded") {
      const reservation = await reserveForTurn({
        userId,
        maxCostMicro: buildHoldMicro(build),
        priceKnown: true,
        model: CREATOR_BUILD_RESERVE_MODEL,
      });
      if (!reservation.ok) {
        const blocking = TEXT_SECTIONS.find((s) => sections[s]?.state === "pending");
        if (blocking) await mark(blocking, "failed", "insufficient_balance");
        // memberId, NOT lineageId: quiesce addresses the cast-member row by its
        // own id, so the lineage matched zero rows. Harmless in practice — the
        // finally block quiesces with the right id — but a no-op call that LOOKS
        // load-bearing is the next reader's trap.
        await quiesce(userId, memberId);
        emitJobEvent(userId, "job_failed", {
          kind: "creator_build",
          job_id: memberId,
          character_id: lineageId,
          reason: "zero_balance",
          duration_ms: nowMs() - build.createdAt,
        });
        return;
      }
      money.charge = "held";
      money.reserveId = reservation.reserveId;
      // Same id fix, and this one HAS an effect: with the lineage id the row kept
      // charge/reserve_id NULL for the whole pass. A normal pass repairs it at
      // settleOrRelease, but a process death in between leaves a resumed pass
      // seeing `charge === null` — so it reserves a SECOND time and the first
      // hold hangs to the 60-min abandon-release.
      await setCharge(userId, memberId, "held", reservation.reserveId);
    }

    const suggestion = build.suggestionId
      ? ((await db
          .select({
            name: creatorSuggestion.name,
            hook: creatorSuggestion.hook,
            blurb: creatorSuggestion.blurb,
            gender: creatorSuggestion.gender,
            age: creatorSuggestion.age,
            tags: creatorSuggestion.tags,
          })
          .from(creatorSuggestion)
          .where(
            and(eq(creatorSuggestion.userId, userId), eq(creatorSuggestion.id, build.suggestionId)),
          )
          .limit(1)
          .then((r) => r[0])) ?? null)
      : null;
    const concept = conceptBlock(
      suggestion ? { ...suggestion, tags: Array.isArray(suggestion.tags) ? suggestion.tags : [] } : null,
    );

    const pendingWork: Promise<void>[] = [];

    const kickPortrait = (): void => {
      const st = sections.portrait?.state;
      if (st === "done" || st === "running") return;
      // A portrait with a VERDICT (`screen_refused`, `generation_failed`,
      // `model_unavailable`) re-fires only from its own retry, which resets it
      // to `pending` — never because a text sibling's retry woke the pass
      // (audit C-H2: platform-paid, and with a frozen seed a refusal repeats
      // deterministically). `interrupted` is not a verdict: the pass died on
      // it, so the resumed pass owes it.
      if (st === "failed" && sections.portrait?.error !== "interrupted") return;
      if (!build.look) return;
      pendingWork.push(
        runFirstPortrait(userId, build, money, mark, serialized, handedOff).catch((err) => {
          reportError("creator.build/portrait", err, { userId, lineageId });
        }),
      );
    };

    // ── The blueprint→parallel pipeline (Phase 4; measured design + judging:
    // benchmark §10-§12). `identity` IS the blueprint call; every other text
    // section expands from the STORED blueprint in ONE parallel wave, and the
    // portrait kicks the moment the look line exists (off the blueprint, ~12s
    // in). The dependency graph is exactly: everything ← blueprint; no text
    // section depends on another — a failed section never blocks a sibling,
    // and its free retry re-runs only its own call(s).

    // The lenient READ contract: a pre-visual stored row parses with
    // `visual: null` and keeps rendering from its `look` line (creator-schema.ts).
    const storedBp = storedBlueprintSchema.safeParse(build.blueprint);
    let blueprint: StoredBlueprint | null = storedBp.success ? storedBp.data : null;

    const spend: StageSpend = (costMicro, known) => {
      money.costMicro += costMicro;
      money.costKnown = money.costKnown && known;
    };

    /** The blueprint: generate if absent, persist BEFORE the identity apply so
     *  a crash (or a single-section retry) never re-buys it. A pre-rework or
     *  mid-deploy row can have identity done with NO stored blueprint — the
     *  re-derived one then feeds the remaining sections without touching the
     *  landed identity fields. */
    const ensureBlueprint = async (): Promise<boolean> => {
      const idDone = sections.identity?.state === "done";
      if (blueprint && idDone) return true;
      if (sections.identity?.state === "running") return false; // a live writer owns it
      if (!blueprint) {
        if (!idDone) await mark("identity", "running");
        const gen = await generateStageObject(
          userId,
          "creator_build_blueprint",
          { idea: idea.text, concept },
          creatorBlueprintResultSchema,
          spend,
          `build:${memberId}`,
          memberId,
          stageMeta,
        );
        if (!gen) {
          if (!idDone) await mark("identity", "failed", "generation_failed");
          // Every text section expands from the blueprint, so none of them can
          // ever run now. Leaving them `pending` made the sheet paint five
          // dashed "queued — …" cards that were never queued, and
          // `retryBuildSection` rejects a `pending` section with
          // `invalid_section` — so the user was shown five things to wait for,
          // none of which were retryable or coming.
          for (const sec of TEXT_SECTIONS) {
            if (sec === "identity") continue;
            if (sections[sec]?.state === "pending") await mark(sec, "failed", "blueprint_failed");
          }
          return false;
        }
        // BEFORE anything reads it: `visual`, `derivedLook` and every expansion
        // writer all hang off this one object.
        const repaired = repairBlueprintForm(gen.object);
        blueprint = repaired;
        await db
          .update(creatorCastMember)
          .set({
            blueprint: repaired,
            // The visual identity lands ONCE (the Studio never writes it), and the
            // legacy `look` line lands ONCE as its prose rendering — a re-derived
            // blueprint never clobbers either (wireframe §04).
            ...(build.visual ? {} : { visual: repaired.visual }),
            ...(build.look ? {} : { look: derivedLook(repaired) }),
            updatedAt: nowMs(),
          })
          .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)));
        build.blueprint = repaired;
        if (!build.visual) build.visual = repaired.visual;
        if (!build.look) build.look = derivedLook(repaired);
      }
      if (!idDone) {
        const id = blueprint.identity;
        // The blueprint's sexual spine, promoted to the CARD so the sheets can
        // show it and an edit/reroll cannot lose it (it used to live only on
        // this build row). Wholesome builds carry empty kinks and warmth-shaped
        // turn-ons — the same lists, no branch.
        const desire = {
          kinks: blueprint.desire.kinks,
          turnOns: blueprint.desire.turn_ons,
          turnOffs: blueprint.desire.turn_offs,
        };
        const applied = await serialized(() =>
          applyCardStage(userId, lineageId, (i) => ({
            ...i,
            name: id.name,
            tags: id.tags,
            identity: { age: id.age, pronouns: id.pronouns, hook: id.hook },
            desire,
          })),
        );
        if (!applied) {
          await mark("identity", "failed", "apply_failed");
          return false;
        }
        await mark("identity", "done");
      }
      return true;
    };

    // The wave. Each runner skips done sections and fresh `running` marks (a
    // live reroll owns those), marks running → calls → applies → marks done;
    // every card write rides the §2 serializer.
    const bpJson = (): string => JSON.stringify(blueprint);
    const angleAt = (i: number): string => blueprint?.opening_angles[i] ?? "";

    const runProfile = async (): Promise<void> => {
      const d = sections.description?.state;
      const p = sections.personality?.state;
      if (d === "done" && p === "done") return;
      if (d === "running" || p === "running") return;
      // ONE call writes both sections, so their states move together — a retry
      // of either re-runs the pair (platform-paid; they fail together anyway).
      await mark("description", "running");
      await mark("personality", "running");
      const gen = await generateStageObject(
        userId,
        "creator_build_profile",
        { blueprint: bpJson() },
        creatorProfileResultSchema,
        spend,
        `build:${memberId}`,
        memberId,
        stageMeta,
      );
      if (!gen) {
        await mark("description", "failed", "generation_failed");
        await mark("personality", "failed", "generation_failed");
        return;
      }
      const r = gen.object;
      const applied = await serialized(() =>
        applyCardStage(userId, lineageId, (i) => ({
          ...i,
          description: r.description,
          personality: r.personality,
        })),
      );
      if (!applied) {
        await mark("description", "failed", "apply_failed");
        await mark("personality", "failed", "apply_failed");
        return;
      }
      await mark("description", "done");
      await mark("personality", "done");
    };

    const runOpening = async (): Promise<void> => {
      const st = sections.story?.state;
      if (st === "done" || st === "running") return;
      await mark("story", "running");
      const gen = await generateStageObject(
        userId,
        "creator_build_opening",
        { blueprint: bpJson(), angle_main: angleAt(0) },
        creatorOpeningResultSchema,
        spend,
        `build:${memberId}`,
        memberId,
        stageMeta,
      );
      if (!gen) {
        await mark("story", "failed", "generation_failed");
        return;
      }
      const r = gen.object;
      const applied = await serialized(() =>
        applyCardStage(userId, lineageId, (i) => ({
          ...i,
          scenario: r.story,
          firstMessage: r.firstMessage,
        })),
      );
      if (!applied) {
        await mark("story", "failed", "apply_failed");
        return;
      }
      await mark("story", "done");
    };

    const runVoice = async (): Promise<void> => {
      const st = sections.voice?.state;
      if (st === "done" || st === "running") return;
      await mark("voice", "running");
      // Two calls, one section: greetings are angle-pinned by the blueprint
      // (the near-twin guard), the dialogue sample imitates its calibration
      // line — neither needs the other, so they run concurrently and apply in
      // ONE card write. A single miss fails the section; the free retry
      // re-runs both (~$0.002 platform COGS, not worth partial-state).
      const [g, dlg] = await Promise.all([
        generateStageObject(
          userId,
          "creator_build_greetings",
          {
            blueprint: bpJson(),
            angle_main: angleAt(0),
            angle_alt1: angleAt(1),
            angle_alt2: angleAt(2),
          },
                    creatorGreetingsResultSchema,
          spend,
          `build:${memberId}`,
          memberId,
          stageMeta,
        ),
        generateStageObject(
          userId,
          "creator_build_dialogue",
          { blueprint: bpJson() },
          creatorDialogueResultSchema,
          spend,
          `build:${memberId}`,
          memberId,
          stageMeta,
        ),
      ]);
      if (!g || !dlg) {
        await mark("voice", "failed", "generation_failed");
        return;
      }
      const applied = await serialized(() =>
        applyCardStage(userId, lineageId, (i) => ({
          ...i,
          alternateGreetings: g.object.alternateGreetings,
          messageExample: dlg.object.messageExample,
        })),
      );
      if (!applied) {
        await mark("voice", "failed", "apply_failed");
        return;
      }
      await mark("voice", "done");
    };

    const runLore = async (): Promise<void> => {
      const st = sections.lore?.state;
      if (st === "done" || st === "running") return;
      await mark("lore", "running");
      const gen = await generateStageObject(
        userId,
        "creator_build_lore_entries",
        { blueprint: bpJson() },
        creatorLoreResultSchema,
        spend,
        `build:${memberId}`,
        memberId,
        stageMeta,
      );
      if (!gen) {
        await mark("lore", "failed", "generation_failed");
        return;
      }
      const name =
        blueprint?.identity.name ?? (await getCharacterById(userId, lineageId))?.name ?? "";
      const ok = await writeLoreEntries(userId, build, name, gen.object);
      if (!ok) {
        await mark("lore", "failed", "apply_failed");
        return;
      }
      await mark("lore", "done");
    };

    if (await ensureBlueprint()) {
      kickPortrait(); // the look line exists the moment the blueprint lands
      await Promise.all([runProfile(), runOpening(), runVoice(), runLore()]);
      // Drift check (§12 guard (a)) — warn-only; countable in the ops feed.
      if (blueprint) {
        const c = await getCharacterById(userId, lineageId);
        if (c) {
          const cardText = [
            c.description,
            c.personality ?? "",
            c.scenario ?? "",
            c.firstMessage ?? "",
            ...c.alternateGreetings,
            c.messageExample ?? "",
          ].join("\n");
          for (const w of blueprintDriftWarnings(blueprint, cardText)) {
            console.warn(`[creator-build] blueprint drift (${lineageId}): ${w}`);
          }
        }
      }
    }
    kickPortrait(); // resume case: look landed on an earlier pass, portrait didn't

    await Promise.all(pendingWork);

    // READY = the full card: every text section done, and the portrait
    // SETTLED — done, or failed (owner ruling 2026-08-23, reversing the
    // avatar-included gate: a provider timeout must not strand a finished
    // character as a draft; the Ready card shows the failed portrait with its
    // own retry, and retryBuildSection re-runs it on a ready member). Also
    // covers the resume case where everything landed on an earlier pass but
    // the flip was lost with the runner — idempotent, the UPDATE is guarded
    // on 'draft'.
    if (buildReadyGateMet(sections)) await flipReadyAndNotify(userId, memberId, lineageId);
    await settleOrRelease(userId, build, money, sections);
  } catch (err) {
    reportError("creator.build/run", err, { userId, lineageId });
    await settleOrRelease(userId, build, money, sections).catch(() => {});
  } finally {
    // Anything still `running` when the pass ends belongs to NO live writer —
    // this pass held the lease, and it is over. Left alone that section strands
    // the whole build: `buildIsWriting` reads `running` as "still writing"
    // forever (the sheet, the cast cell and the library pending card all spin),
    // while `retryBuildSection` only accepts a FAILED section, so there is no
    // way out and `quiesce` below is about to remove the wake time that would
    // have re-leased it.
    //
    // Reachable whenever an exception lands between `mark(running)` and the
    // terminal mark: a rejected card write inside `serialized(...)` throws out
    // of `runTextStage`, and `runFirstPortrait`'s caller `.catch` swallows the
    // same shape for the portrait. Demoting here is the ONE place that covers
    // every section rather than a guard per stage.
    // …EXCEPT a section a durable render task still owns. Only the portrait can
    // be in that state: it handed its job to the sweeper at the deadline and is
    // deliberately still `running`. Demoting it here would report a failure for
    // a render that is about to land, and would settle the portrait so the
    // build flips ready with a bogus "retry" on a picture that then appears.
    for (const s of CREATOR_BUILD_SECTIONS) {
      if (sections[s]?.state !== "running") continue;
      if (handedOff.has(s)) continue;
      await mergeSection(userId, memberId, s, {
        state: "failed",
        error: "interrupted",
      }).catch(() => {});
    }
    await quiesce(userId, memberId).catch(() => {});
  }
}

async function setCharge(
  userId: string,
  memberId: string,
  charge: CreatorChargeState,
  reserveId: string | null,
): Promise<void> {
  await db
    .update(creatorCastMember)
    .set({ charge, reserveId, updatedAt: nowMs() })
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)));
}

/** Pass-end money resolution: anything landed (this pass or ever) → settle the
 *  flat price; nothing landed → release, `charge='refunded'` — flipped on OUR
 *  decision, not on the release's success (an expired reserve no-ops there but
 *  the abandon sweep still frees it; the user is never charged either way). */
async function settleOrRelease(
  userId: string,
  build: BuildRow,
  money: PassMoney,
  sections: CreatorBuildSections,
): Promise<void> {
  if (money.charge !== "held" || !money.reserveId) return;
  // TEXT_SECTIONS, not CREATOR_BUILD_SECTIONS: `portrait` is in the latter, and
  // the portrait can land WITHOUT any text. `ensureBlueprint` persists `look`
  // before the identity card apply, so an apply failure leaves `build.look` set,
  // the resume `kickPortrait()` passes its `!build.look` guard, the picture
  // renders, and this settled the FULL flat price for a character with a face
  // and zero words. Text is what the user bought.
  const landed = TEXT_SECTIONS.some((s) => sections[s]?.state === "done");
  if (landed) {
    // The ONE alerting derivation of this build's charge: summed cost × target,
    // capped at the hold (cost-plus.ts). Anchor and debit take the same object.
    const inputs = settleInputs(
      build,
      money,
      managedCappedChargeMicro({ ...cappedChargeInput(build, money), model: CREATOR_BUILD_RESERVE_MODEL, scope: "creator.build" }),
    );
    await recordSettleInputs({ userId, reserveId: money.reserveId, ...inputs }).catch((e) =>
      console.warn("[creator-build] settle-anchor refresh failed (swallowed):", e),
    );
    await settleTurn({ userId, reserveId: money.reserveId, ...inputs }).catch((e) =>
      reportError("creator.build/settle", e, { userId }),
    );
    money.charge = "settled";
    await setCharge(userId, build.id, "settled", money.reserveId);
  } else {
    await releaseReserve(userId, money.reserveId).catch(() => {});
    money.charge = "refunded";
    await setCharge(userId, build.id, "refunded", money.reserveId);
    // Nothing was delivered and nothing was charged, so the card the user spent
    // to pick is theirs again — back in the deck, buildable without paying for
    // a fresh hand. This is the ONE place the "nothing landed" verdict is
    // reached, which is why the release lives here and not at each failure
    // site. Swallowed: the money is already right, and a build must never fail
    // its refund over bookkeeping.
    if (build.suggestionId) {
      await releaseSuggestionPick(userId, build.suggestionId).catch((e: unknown) =>
        console.warn("[creator-build] pick release failed (swallowed):", e),
      );
    }
  }
}

/** End the pass: the build goes idle until a human retry (or a reroll). */
async function quiesce(userId: string, memberId: string): Promise<void> {
  await db
    .update(creatorCastMember)
    .set({ nextAttemptAt: null, updatedAt: nowMs() })
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)));
}

/** draft→ready exactly once (guarded UPDATE), then the §05b notification —
 *  suppressed when the owner's sheet polled this build within the watch
 *  window (the card flipping IS the notification for a watcher). */
async function flipReadyAndNotify(userId: string, memberId: string, lineageId: string): Promise<void> {
  const readyAt = nowMs();
  const rows = await db
    .update(creatorCastMember)
    // `ready_at` rides the SAME guarded UPDATE as the flip, so the build's wall
    // clock is stamped exactly once, by whoever won the draft→ready race.
    .set({ status: "ready", readyAt, updatedAt: readyAt })
    .where(
      and(
        eq(creatorCastMember.userId, userId),
        eq(creatorCastMember.id, memberId),
        eq(creatorCastMember.status, "draft"),
      ),
    )
    .returning({ watchedAt: creatorCastMember.watchedAt, createdAt: creatorCastMember.createdAt });
  const flipped = rows[0];
  if (!flipped) return;
  // Achievement: the first cast member to reach ready. Best-effort; never fails
  // the build.
  void unlockAchievement(userId, "first_character");
  // Lifecycle: the flip is the ONE "this build is done" moment (guarded, so it
  // fires exactly once per member).
  emitJobEvent(userId, "job_succeeded", {
    kind: "creator_build",
    job_id: memberId,
    character_id: lineageId,
    duration_ms: readyAt - flipped.createdAt,
  });
  const watched = flipped.watchedAt !== null && nowMs() - flipped.watchedAt < WATCH_WINDOW_MS;
  if (watched) return;
  const lineage = await getLineage(userId, lineageId);
  if (!lineage) return;
  await notify({
    userId,
    kind: "build_ready",
    targetKind: "character",
    // The PRIVATE ref — resolved by listInbox's private branch, never by the
    // published-content resolver.
    targetId: lineage.shortId,
    actorUserId: null,
  });
}

/**
 * The included first portrait: platform-paid, seed + model minted once and
 * frozen onto the build row (faithful rerolls need the checkpoint; an unsent
 * seed records as -1 and reproduces nothing), auto-applied as the avatar — a
 * character is never avatar-less once this lands.
 */
async function runFirstPortrait(
  userId: string,
  build: BuildRow,
  money: PassMoney,
  mark: (
    s: CreatorBuildSection,
    state: "pending" | "running" | "done" | "failed",
    error?: string | null,
  ) => Promise<void>,
  serialized: <T>(fn: () => Promise<T>) => Promise<T>,
  /** The pass's set of sections handed to the render-task sweeper — see the
   *  `pending` branch below and the interrupted-sweep in `finally`. */
  handedOff: Set<CreatorBuildSection>,
): Promise<void> {
  await mark("portrait", "running");
  // The frozen model, or — when it has since been retired — the tier pick,
  // RE-FROZEN below (audit B1: a retry on a retired model used to fail again
  // in <10 ms, forever). The prompt FORMAT comes from this model (subjectTag),
  // so no model at all is a failed portrait, not a booru tag fired at a
  // photoreal checkpoint.
  const frozenModelId = build.portraitModelId;
  const portraitModel = await resolvePortraitModel(userId, build);
  if (!portraitModel) {
    reportModelUnavailable(userId, build.id, frozenModelId);
    await mark("portrait", "failed", "model_unavailable");
    return;
  }
  if (frozenModelId && portraitModel.id !== frozenModelId) {
    reportError(
      "creator.build/portrait-model",
      new Error(`frozen model retired, fell back to ${portraitModel.id}`),
      { userId, memberId: build.id, modelId: frozenModelId, fallbackModelId: portraitModel.id },
      "warning",
    );
  }
  // B12: a seed minted under the old 2**31-1 ceiling is one the Venice arm
  // rejects with a 400 — deterministically, on every retry. Checked on EVERY
  // run, not only on a fallback: the frozen model may itself be a Venice one.
  // Nulling it here is enough — the block below mints and writes the new one.
  if (build.portraitSeed !== null && build.portraitSeed > SEED_MAX) build.portraitSeed = null;
  if (portraitModel.id !== frozenModelId || build.portraitSeed === null) {
    build.portraitModelId = portraitModel.id;
    build.portraitSeed ??= randomInt(0, SEED_MAX);
    await db
      .update(creatorCastMember)
      .set({
        portraitModelId: build.portraitModelId,
        portraitSeed: build.portraitSeed,
        updatedAt: nowMs(),
      })
      .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, build.id)));
  }
  const character = await getCharacterById(userId, build.lineageId);
  // The portrait's COGS enters the sum at KICK, from the catalog — a render is
  // priced per image, not per token, so the number is known before the call.
  // Taken here rather than off the result because a render that outlives the
  // wall clock is handed to the sweeper and the pass SETTLES without it; the
  // catalog figure is exactly what `deliver.ts` would have reported. An
  // in-process failure hands it back below.
  // ponytail: a sweeper-side failure after settle keeps this ×3 (~$0.015) —
  // its free retry re-renders; refund it via `adjust` if that ever shows up.
  const portraitCostMicro = portraitModel.costMicroPerImage ?? null;
  if (portraitCostMicro === null) money.costKnown = false;
  else money.costMicro += portraitCostMicro;
  const render = () =>
    generateImage(userId, {
      modelId: portraitModel.id,
      characterLineageId: build.lineageId,
      sessionId: `build:${build.id}`,
      flowId: build.id,
      flowName: "creator_build",
      prompt: memberPortraitPrompt(
        build,
        character?.name ?? "",
        character?.identity?.pronouns ?? "",
        portraitModel.promptFormat,
      ),
      seed: build.portraitSeed ?? undefined,
      orientation: "portrait",
      platformPaid: true,
      timeoutMs: PORTRAIT_TIMEOUT_MS,
      // DURABLE (2026-09-07). Without this the deadline CANCELS the provider
      // job — and on a scale-to-zero serverless endpoint the deadline is spent
      // almost entirely on someone else's worker cold start, so the cancel
      // throws away ~100 s of boot and the free retry pays for a SECOND cold
      // start from zero. Measured on member 5mmkkahsb4z9: two attempts, two
      // fresh workers, 352 s, no image — the second worker reached its first
      // denoise step 98 s after being created and was killed 36 s later.
      // Handing the job off instead is strictly better here: a build is a
      // detached queue runner, so there is nobody waiting on the response, and
      // the sweeper delivers through the SAME tail (deliver.ts) at whatever
      // moment the render actually lands.
      durable: { origin: "creator_build", originRef: build.id },
    });
  let result = await withPortraitSlot(render);
  for (let i = 0; i < PORTRAIT_TIMEOUT_RETRIES && !result.ok && result.timedOut; i++) {
    result = await withPortraitSlot(render);
  }
  if (!result.ok && result.code === "pending") {
    handedOff.add("portrait");
    // The job outlived our wall clock and the sweeper owns it now. The section
    // stays `running` on purpose: it is the state that says "a writer holds
    // this", the demote-to-`interrupted` sweep in the pass's `finally` skips a
    // section with an open task, `buildHasWorkPending` keeps the watchers
    // watching, and `portraitSettled` stays false so the build waits for the
    // real verdict. `attachDeliveredBuildPortrait` / `failBuildPortrait` below
    // are the two ways out.
    return;
  }
  if (!result.ok) {
    money.costMicro -= portraitCostMicro ?? 0; // nothing rendered, nothing owed
    await mark("portrait", "failed", result.code);
    if (result.code === "screen_refused") await remintPortraitSeed(userId, build.id);
    return;
  }
  // The result's COGS is all-in (render + what the screen actually cost); the
  // kick added the catalog render figure, so only the screen's share is new.
  // ponytail: a sweeper-delivered portrait (the `pending` return above) keeps
  // the render-only figure — ~$0.0026 of screen COGS per handed-off build; fold
  // it into attachDeliveredBuildPortrait if the F3 settle rework touches it.
  if (result.costMicro != null && portraitCostMicro !== null) money.costMicro += result.costMicro - portraitCostMicro;
  // The avatar apply takes the humane ref (§10 A2); `image_ids` keep the uuid.
  await serialized(() => applyPortraitAvatar(userId, result.ref, build.lineageId));
  await mark("portrait", "done");
}

/** A refused portrait with a frozen seed refuses AGAIN, deterministically —
 *  same prompt, same seed, same pixels — and the UI invites the retry (audit
 *  C-H3: one platform render + screen per tap for nothing). Drop the seed so
 *  the retry mints a fresh one; the model stays frozen (faithful rerolls). */
async function remintPortraitSeed(userId: string, memberId: string): Promise<void> {
  await db
    .update(creatorCastMember)
    .set({ portraitSeed: null, updatedAt: nowMs() })
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)));
}

/**
 * Apply a rendered portrait as the avatar and NEVER throw (audit C-H1 / C-L5).
 * `applyImageAsAvatar` throws `CharacterEditConflict` when the card moved
 * between its read and its CAS write — the user rerolling `voice` while the
 * render was in flight is exactly that race. Thrown out of the late-attach path
 * it left the section `running` forever (no retry, no ready); thrown out of the
 * in-pass path it demoted a landed render to `interrupted`. So: retry the CAS
 * once on a fresh read, then report and treat any miss as "apply lost". The
 * render EXISTS either way — landing the section keeps "never avatar-less"
 * honest via the candidate tap. Returns whether the avatar was applied.
 */
export async function applyPortraitAvatar(userId: string, imageRef: string, lineageId: string): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      const applied = await applyImageAsAvatar(userId, imageRef, { kind: "character", characterLineageId: lineageId });
      if (!applied.ok) reportError("creator.build/avatar", new Error(applied.code), { userId, lineageId });
      return applied.ok;
    } catch (err) {
      if (err instanceof CharacterEditConflict && attempt === 0) continue;
      reportError("creator.build/avatar", err, { userId, lineageId });
      return false;
    }
  }
}

// `subjectTag` moved to images/visual-identity.ts (it is an image concern shared
// with the studio); re-exported for creator-deal.test.ts and the probe script.
export { subjectTag };


/** The rail's prompt: the subject tag, then the human-readable look line. The
 *  catalog's quality prefix/negatives are appended inside generateImage — never
 *  here, and that is also where STYLE lives, so no "painterly lighting" of our
 *  own to fight a photoreal checkpoint with.
 *  Exported for `probe:image-subject`, which renders one for real off it. */
/** The ONE portrait prompt for a cast member — first avatar AND every "↻ 2
 *  more" batch: the pinned visual identity rendered in the model's own prompt
 *  family, or the legacy `look` line for a pre-visual member. */
function memberPortraitPrompt(
  build: Pick<BuildRow, "look" | "visual">,
  name: string,
  pronouns: string,
  format: PromptFormat,
): string {
  const visual = visualIdentitySchema.safeParse(build.visual);
  if (!visual.success) return portraitPrompt(name, build.look ?? "", pronouns, format);
  // NOT widened when `visual.form` is set, deliberately: an avatar is a
  // portrait, a per-trait crop branch is a special path per content type, and
  // widening it for everyone is a product-wide visual change. CONSEQUENCE, so
  // nobody re-diagnoses it as a bug: a below-the-neck form (futanari, a tail,
  // wings) is in the prompt but cannot be VISIBLE here — it shows up in the
  // Studio, which is where wider shots are made.
  return `${renderVisualIdentity(visual.data, pronouns, format, { outfit: true })}, Portrait of ${name.trim() || "the character"}, head and shoulders`;
}

/** The legacy `look` column, derived from the blueprint's visual block — what
 *  the cast rail shows read-only and what a pre-visual reader still expects. */
function derivedLook(bp: Pick<CreatorBlueprintResult, "visual" | "identity">): string {
  return renderVisualIdentity(bp.visual, bp.identity.pronouns, "prose", { outfit: true });
}

export function portraitPrompt(
  name: string,
  look: string,
  pronouns: string,
  format: ImageModel["promptFormat"],
): string {
  const subject = name.trim() || "the character";
  return `${subjectTag(pronouns, format)}, Portrait of ${subject}${look.trim() ? ` — ${look.trim()}` : ""}, head and shoulders`;
}

/** Lease and run due builds until none is leasable. Fired detached from the
 *  routes (one kick per enqueued character) and by the worker loop (the
 *  restart backstop). Double-firing is safe: SKIP LOCKED + the pushed-out
 *  lease. The loop, not a single run, is what makes the per-user cap drain:
 *  a runner that just finished a build is the slot its user's queued pick was
 *  waiting for, so it picks that build up itself instead of leaving it to the
 *  next worker tick. */
export async function runDueCreatorBuilds(): Promise<boolean> {
  let ran = false;
  for (;;) {
    const build = await leaseDueBuild();
    if (!build) return ran;
    await runBuild(build);
    ran = true;
  }
}

// ── Retry (free — part of the flat price) ────────────────────────────────────

export type RetryResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | "not_found"
        | "invalid_section"
        | "build_busy"
        | "insufficient_balance"
        | "rate_limited"
        | "model_unavailable";
      message: string;
      requiredMicro?: number;
      availableMicro?: number;
      retryAfterSec?: number;
    };

async function readBuildRow(userId: string, memberId: string): Promise<BuildRow | null> {
  const rows = await db
    .select()
    .from(creatorCastMember)
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)))
    .limit(1);
  return rows[0] ?? null;
}

function hasFreshRunning(sections: CreatorBuildSections): boolean {
  const now = nowMs();
  return CREATOR_BUILD_SECTIONS.some((s) => {
    const st = sections[s];
    return st?.state === "running" && now - st.at < RUNNING_STALE_MS;
  });
}

/**
 * One-tap retry of a FAILED section: flips it (and nothing else) back to
 * pending and wakes the pipeline, which resumes from there through its
 * dependents. Free — the failure was ours. On a REFUNDED build this is
 * economically a fresh build, so the wallet is soft-checked here (the runner
 * takes the actual reserve).
 */
export async function retryBuildSection(
  userId: string,
  memberId: string,
  section: CreatorBuildSection,
): Promise<RetryResult> {
  const build = await readBuildRow(userId, memberId);
  if (!build) return { ok: false, code: "not_found", message: "Build not found." };
  const sections = buildSectionsSchema.parse(build.sections);
  if (sections[section]?.state !== "failed") {
    return { ok: false, code: "invalid_section", message: "This section has nothing to retry." };
  }
  if (build.nextAttemptAt !== null || hasFreshRunning(sections)) {
    return { ok: false, code: "build_busy", message: "The build is still working — try in a moment." };
  }
  // A portrait retry with no model to render on would be accepted and fail
  // again in the pass — say so now, before the wallet (B1) AND before the
  // brake: a retry we refuse never started work, so it must not spend the
  // budget that also gates starting builds (a catalog outage used to burn it
  // one refused tap at a time). The report is throttled per member instead.
  // The re-freeze onto a fallback model stays in the pass.
  if (section === "portrait" && !(await resolvePortraitModel(userId, build))) {
    reportModelUnavailable(userId, memberId, build.portraitModelId);
    return {
      ok: false,
      code: "model_unavailable",
      message: "No portrait model is available right now.",
    };
  }
  // Same brake as build start, and this is the tap that most needs it: a retry
  // is FREE by design, so an endlessly-retried failing stage is pure platform
  // spend. Checked after the state guards (see above).
  const rate = await buildTapAllowed(userId);
  if (rate) return rate;
  if (build.charge === null || build.charge === "refunded") {
    const { availableMicro } = await getBalance(userId);
    if (availableMicro < CREATOR_BUILD_HOLD_MICRO) {
      return {
        ok: false,
        code: "insufficient_balance",
        message: "Add credit to finish this build.",
        requiredMicro: CREATOR_BUILD_HOLD_MICRO,
        availableMicro,
      };
    }
  }
  await mergeSection(userId, memberId, section, { state: "pending" });
  await db
    .update(creatorCastMember)
    .set({
      attempts: 0,
      nextAttemptAt: nowMs(),
      updatedAt: nowMs(),
      // A retry that will RE-charge is economically a fresh build — re-freeze
      // at the hold quoted NOW (C11). A post-settle retry keeps its frozen
      // hold: nothing new is charged.
      ...(build.charge === null || build.charge === "refunded"
        ? { priceMicro: CREATOR_BUILD_HOLD_MICRO }
        : {}),
    })
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)));
  return { ok: true };
}

// ── Reroll (priced as the wands are — runTask, per-token) ────────────────────

export type RerollResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | "not_found"
        | "invalid_section"
        | "build_busy"
        | "section_not_ready"
        | "generation_failed"
        | string; // runTask's TaskErrorCode passes through (402/429/… mapping at the route)
      message: string;
      retryAfterSec?: number;
      requiredMicro?: number;
      availableMicro?: number;
    };

/**
 * Regenerate ONE landed section — the wand machinery in a section costume.
 * Runs the SAME task kind the build ran, through `runTask` (per-token metering,
 * entitlement, the wand rate bucket, an `llm_task_run` row), parented from
 * idea + identity + upstream sections, never its own current text, never
 * touching siblings. The section is `running` for the duration — the sheet's
 * busy state AND the double-tap guard. Old versions stay restorable: prose via
 * the card history this apply appends to, lore via `prev_lore`.
 */
export async function rerollSection(
  userId: string,
  memberId: string,
  section: string,
): Promise<RerollResult> {
  const key = CREATOR_REROLL_SECTIONS.find((s) => s === section);
  if (!key) return { ok: false, code: "invalid_section", message: "Not a rerollable section." };
  const build = await readBuildRow(userId, memberId);
  if (!build) return { ok: false, code: "not_found", message: "Build not found." };
  const sections = buildSectionsSchema.parse(build.sections);
  if (build.nextAttemptAt !== null || hasFreshRunning(sections)) {
    return { ok: false, code: "build_busy", message: "The build is still writing — reroll after it lands." };
  }
  if (sections[key]?.state !== "done") {
    return { ok: false, code: "section_not_ready", message: "This section hasn't landed yet." };
  }
  const idea = await getIdea(userId, build.ideaId);
  const character = await getCharacterById(userId, build.lineageId);
  if (!idea || !character) return { ok: false, code: "not_found", message: "Build not found." };
  const suggestion = build.suggestionId
    ? ((await db
        .select({
          name: creatorSuggestion.name,
          hook: creatorSuggestion.hook,
          blurb: creatorSuggestion.blurb,
          gender: creatorSuggestion.gender,
          age: creatorSuggestion.age,
          tags: creatorSuggestion.tags,
        })
        .from(creatorSuggestion)
        .where(and(eq(creatorSuggestion.userId, userId), eq(creatorSuggestion.id, build.suggestionId)))
        .limit(1)
        .then((r) => r[0])) ?? null)
    : null;

  await mergeSection(userId, memberId, key, { state: "running" });
  try {
    const vars = stageVariables(key, {
      ideaText: idea.text,
      concept: conceptBlock(
        suggestion
          ? { ...suggestion, tags: Array.isArray(suggestion.tags) ? suggestion.tags : [] }
          : null,
      ),
      character,
      // Already in hand — `readBuildRow` selects every column. Parsed, not
      // trusted: pre-rework rows have no blueprint, and a shape that no longer
      // validates must degrade to "" rather than throw a reroll away.
      // ponytail: an identity reroll rewrites the card's pronouns without
      // writing them back to the blueprint, so this block can go stale after
      // one. Pre-existing; fix by re-persisting the blueprint on that reroll.
      blueprint: storedBlueprintSchema.safeParse(build.blueprint).data ?? null,
    });
    const run = await runTask({
      userId,
      task: STAGE_TASKS[key],
      variables: vars,
      // A fresh group per tap: reroll taps are independent generations (the
      // wand's own convention). The `running` mark above is the double-tap
      // guard runTask's (groupId, attempt) uniqueness would otherwise provide.
      groupId: randomUUID(),
      attempt: 1,
      // Flat on purpose (no flowId): a reroll is ONE call, and grafting it onto
      // the finished build's flow trace would grow that tree forever. The shared
      // sessionId keeps it next to the build in the session view.
      sessionId: `build:${memberId}`,
    });
    if (!run.ok) {
      // Content unchanged — the section is still its landed self.
      await mergeSection(userId, memberId, key, { state: "done" });
      return {
        ok: false,
        code: run.code,
        message: run.message,
        retryAfterSec: run.retryAfterSec,
        requiredMicro: run.requiredMicro,
        availableMicro: run.availableMicro,
      };
    }
    const parsed = stageSchema(key).safeParse(JSON.parse(run.output));
    if (!parsed.success) {
      await mergeSection(userId, memberId, key, { state: "done" });
      return { ok: false, code: "generation_failed", message: "The model returned an unusable result." };
    }
    const applied = await applySectionResult(userId, build, key, parsed.data);
    // `done` either way: on apply failure the section still holds its landed
    // content — the reroll simply didn't take.
    await mergeSection(userId, memberId, key, { state: "done" });
    if (!applied) {
      return { ok: false, code: "generation_failed", message: "Couldn't save the rerolled section." };
    }
    return { ok: true };
  } catch (err) {
    reportError("creator.build/reroll", err, { userId, memberId, section: key });
    await mergeSection(userId, memberId, key, { state: "done" }).catch(() => {});
    return { ok: false, code: "generation_failed", message: "Something went wrong on our side." };
  }
}

// ── Restore previous (lore only — prose restores through card history) ───────

/** The stash `writeLoreEntries` leaves behind, at the read side. Same element
 *  shape as a generated hand, so a restore is just another write of that hand
 *  (fragility 4: the JSONB column is an external boundary, parsed never cast). */
const prevLoreSchema = creatorLoreResultSchema.shape.entries;

export type RestoreLoreResult =
  | { ok: true }
  | { ok: false; code: "not_found" | "nothing_to_restore" | "build_busy"; message: string };

/**
 * §03's "Old version kept under the section's ⋯ (restore previous)" for the ONE
 * section that lives outside the card snapshot chain: lore is real lorebook
 * rows, so a reroll stashes the entries it deleted into `prev_lore` and this is
 * the read side that makes the affordance reachable (prose sections restore
 * through the card history a landing/reroll appends to).
 *
 * Symmetric by construction: the restore writes the stashed hand through the
 * same `writeLoreEntries`, which stashes the CURRENT entries in turn — so
 * "restore previous" undoes itself, and a mis-tap is never a one-way door.
 */
export async function restoreLore(userId: string, memberId: string): Promise<RestoreLoreResult> {
  const build = await readBuildRow(userId, memberId);
  if (!build) return { ok: false, code: "not_found", message: "Build not found." };
  const prev = prevLoreSchema.safeParse(build.prevLore);
  if (!prev.success) {
    return { ok: false, code: "nothing_to_restore", message: "There is no previous version." };
  }
  const sections = buildSectionsSchema.parse(build.sections);
  if (build.nextAttemptAt !== null || hasFreshRunning(sections)) {
    return { ok: false, code: "build_busy", message: "The build is still writing — try in a moment." };
  }
  const character = await getCharacterById(userId, build.lineageId);
  if (!character) return { ok: false, code: "not_found", message: "Build not found." };
  const ok = await writeLoreEntries(userId, build, character.name, { entries: prev.data });
  if (!ok) return { ok: false, code: "not_found", message: "Couldn't restore the previous lore." };
  // The section is `done` either way (its rows exist); a restore that ran on a
  // FAILED lore section has just given it content, so say so.
  await mergeSection(userId, memberId, "lore", { state: "done" });
  return { ok: true };
}

// ── Exclusive write (the sheet owns the card until every section lands) ──────

/**
 * True while the pipeline may write the card: a pass is queued/leased, or a
 * text section is freshly `running` (a reroll). The card-mutating routes 409
 * on this — the CAS underneath remains the hard guard; this is the honest UX.
 * A quiescent failed build (nothing running, nothing queued) is deliberately
 * editable: its DRAFT is resumable, not locked.
 */
export async function buildHasExclusiveWrite(userId: string, lineageId: string): Promise<boolean> {
  // Callers (the card-mutating routes) hold a LINEAGE id, not a member id —
  // resolve through the member's unique lineage column.
  const rows = await db
    .select()
    .from(creatorCastMember)
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.lineageId, lineageId)))
    .limit(1);
  const build = rows[0];
  if (!build) return false;
  if (build.nextAttemptAt !== null) return true;
  const sections = buildSectionsSchema.parse(build.sections);
  const now = nowMs();
  return TEXT_SECTIONS.some((s) => {
    const st = sections[s];
    return st?.state === "running" && now - st.at < RUNNING_STALE_MS;
  });
}

// ── The look line ────────────────────────────────────────────────────────────

/** Edit the portrait look line (editable while queued and any time after —
 *  edits apply to the NEXT batch; wireframe §04). */
export async function updateBuildLook(
  userId: string,
  memberId: string,
  look: string,
): Promise<boolean> {
  const rows = await db
    .update(creatorCastMember)
    .set({ look, updatedAt: nowMs() })
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)))
    .returning({ id: creatorCastMember.id });
  return rows.length > 0;
}

// ── Portrait batches ("↻ 2 more") ────────────────────────────────────────────

export type EnqueueBatchResult =
  | { ok: true; batchId: string; priceMicro: number }
  | {
      ok: false;
      code:
        | "not_found"
        | "portrait_not_ready"
        | "model_unavailable"
        | "batch_in_flight"
        | "insufficient_balance";
      message: string;
      requiredMicro?: number;
      availableMicro?: number;
    };

/** A platform misconfiguration recorded on a user row — ops must see it (audit
 *  B2) — but ONCE a minute per member: the retry and batch routes are taps, and
 *  a loop on either during a catalog outage must not be one event per request.
 *  ponytail: in-process map (one app process today); move to the rate-limit
 *  store if a second replica ever matters for report volume. */
const modelReportAt = new Map<string, number>();
const MODEL_REPORT_EVERY_MS = 60_000;
/** Test seam — the throttle is process state (the `failure-watch` idiom). */
export function __resetModelReportThrottleForTest(): void {
  modelReportAt.clear();
}
function reportModelUnavailable(userId: string, memberId: string, modelId: string | null): void {
  const now = nowMs();
  if (now - (modelReportAt.get(memberId) ?? 0) < MODEL_REPORT_EVERY_MS) return;
  if (modelReportAt.size > 1_000) modelReportAt.clear();
  modelReportAt.set(memberId, now);
  reportError("creator.build/portrait-model", new Error("model_unavailable"), {
    userId,
    memberId,
    modelId,
  });
}

/** The ONE resolve for the model a build's portraits render with: the frozen
 *  id while it is still enabled, else the user's tier pick (a retired model, or
 *  nothing frozen yet). The first portrait re-freezes what this returns; the
 *  batch path and the detail's estimate use it as-is. */
async function resolvePortraitModel(userId: string, build: BuildRow): Promise<ImageModel | null> {
  if (build.portraitModelId) {
    const m = await resolveImageModel(build.portraitModelId);
    if (m) return m;
  }
  const settings = await readSettings(userId);
  return pickStudioModel(settings.studioQuality, null);
}

/**
 * Queue one "↻ 2 more" batch: always exactly PORTRAIT_BATCH_SIZE renders, ONE
 * batch in flight per character (the partial unique index — a second tap
 * inserts nothing), price = size × the model's catalog price, disclosed on the
 * button before the tap. Renders are ordinary USER-paid generations: each
 * reserves and settles itself, so a failed render is refunded by construction.
 */
export async function enqueuePortraitBatch(
  userId: string,
  memberId: string,
): Promise<EnqueueBatchResult> {
  const build = await readBuildRow(userId, memberId);
  if (!build) return { ok: false, code: "not_found", message: "Build not found." };
  const sections = buildSectionsSchema.parse(build.sections);
  if (sections.portrait?.state !== "done") {
    // "↻ 2 more" arms when the FIRST portrait lands (wireframe §04).
    return { ok: false, code: "portrait_not_ready", message: "The first portrait hasn't landed yet." };
  }
  const model = await resolvePortraitModel(userId, build);
  if (!model) {
    reportModelUnavailable(userId, memberId, build.portraitModelId);
    return { ok: false, code: "model_unavailable", message: "No portrait model is available." };
  }
  const priceMicro = model.priceMicroPerImage * PORTRAIT_BATCH_SIZE;
  const { availableMicro } = await getBalance(userId);
  if (availableMicro < priceMicro) {
    return {
      ok: false,
      code: "insufficient_balance",
      message: "Add credit to render more portraits.",
      requiredMicro: priceMicro,
      availableMicro,
    };
  }
  const now = nowMs();
  const rows = await db
    .insert(creatorPortraitBatch)
    .values({
      id: randomUUID(),
      userId,
      memberId,
      status: "queued",
      requested: PORTRAIT_BATCH_SIZE,
      imageIds: [],
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: creatorPortraitBatch.id });
  const row = rows[0];
  if (!row) {
    return { ok: false, code: "batch_in_flight", message: "A batch is already rendering." };
  }
  emitJobEvent(userId, "job_enqueued", { kind: "portrait_batch", job_id: row.id });
  return { ok: true, batchId: row.id, priceMicro };
}

type BatchRow = typeof creatorPortraitBatch.$inferSelect;

async function leaseDueBatch(): Promise<BatchRow | null> {
  const now = nowMs();
  const res = await db.execute<Record<string, unknown>>(sql`
    UPDATE ${creatorPortraitBatch} SET next_attempt_at = ${now + BATCH_LEASE_MS}, attempts = attempts + 1, waiting = NULL
    WHERE id = (
      SELECT id FROM ${creatorPortraitBatch}
      WHERE status = 'queued' AND next_attempt_at <= ${now}
      ORDER BY next_attempt_at
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `);
  const raw = res.rows[0];
  if (!raw) return null;
  const rows = await db
    .select()
    .from(creatorPortraitBatch)
    .where(eq(creatorPortraitBatch.id, String(raw.id)))
    .limit(1);
  return rows[0] ?? null;
}

async function finishBatch(
  batch: BatchRow,
  status: "done" | "failed",
  failure?: string | null,
): Promise<void> {
  // CAS on `queued`: since the durable handoff (2026-09-10) the closer can be a
  // sweeper tick on another replica, so two settles can race for the same batch.
  // The one whose UPDATE matches owns the terminal write AND the job event —
  // without this the loser emits a second job_succeeded/job_failed for one batch.
  const closed = await db
    .update(creatorPortraitBatch)
    .set({ status, failure: failure ?? null, nextAttemptAt: null, waiting: null, updatedAt: nowMs() })
    .where(and(eq(creatorPortraitBatch.id, batch.id), eq(creatorPortraitBatch.status, "queued")))
    .returning({ id: creatorPortraitBatch.id });
  if (closed.length === 0) return;
  emitJobEvent(batch.userId, status === "done" ? "job_succeeded" : "job_failed", {
    kind: "portrait_batch",
    job_id: batch.id,
    attempts: batch.attempts,
    duration_ms: nowMs() - batch.createdAt,
    ...(status === "failed"
      ? {
          reason:
            failure === "stalled" ? ("stalled" as const)
            : failure === "stale" ? ("timeout" as const)
            : ("provider_error" as const),
          code: failure ?? undefined,
        }
      : {}),
  });
}

/** Run one leased batch: render the remaining candidates in PARALLEL (the rail
 *  says "rendering 2…", not 30), append delivered ids, reschedule on
 *  rate-limit/busy instead of bypassing those brakes, and terminal-write.
 *  Batch renders never touch the avatar — a candidate becomes the avatar only
 *  by the user's tap (`POST /api/images/[id]/avatar`). */
export async function runPortraitBatch(batch: BatchRow): Promise<void> {
  try {
    const build = await readBuildRow(batch.userId, batch.memberId);
    if (!build) {
      await finishBatch(batch, "failed", "character_gone");
      return;
    }
    // Everything still owed is already in the sweeper's hands: leave the row
    // alone. This sits ABOVE the `stalled` guard on purpose — `attempts` counts
    // LEASES, and a handed-off render outliving three of them is normal, not a
    // stall. Settling it here would call a live render dead.
    const inFlight = await countLiveRenderTasks(batch.userId, "portrait_batch", batch.id);
    if (batch.imageIds.length + inFlight >= batch.requested) return;
    if (batch.attempts > MAX_BATCH_ATTEMPTS) {
      await finishBatch(batch, batch.imageIds.length > 0 ? "done" : "failed", "stalled");
      return;
    }
    const model = await resolvePortraitModel(batch.userId, build);
    if (!model) {
      reportModelUnavailable(batch.userId, batch.memberId, build.portraitModelId);
      await finishBatch(batch, batch.imageIds.length > 0 ? "done" : "failed", "model_unavailable");
      return;
    }
    const character = await getCharacterById(batch.userId, build.lineageId);
    const prompt = memberPortraitPrompt(
      build,
      character?.name ?? "",
      character?.identity?.pronouns ?? "",
      model.promptFormat,
    );

    // What is STILL OWED = what was promised, minus what landed, minus what a
    // previous pass handed to the sweeper and is still in flight. Without the
    // in-flight term a rate-limit reschedule would re-render a candidate the
    // sweeper is already paying for.
    const remaining = Math.max(0, batch.requested - batch.imageIds.length - inFlight);
    // The two brakes a pass WAITS behind rather than fails on. Longest wait
    // wins; `rate_limited` wins the naming when both tripped — "you hit your
    // own per-minute limit" is something the user can act on, "the queue is
    // full" is not.
    // Held in a cell, not a bare `let`: TS discards narrowing on a variable a
    // closure assigns to, so `park` would read as `never` after the Promise.all.
    const park: { at: { reason: CreatorPortraitBatchWaiting; retryAfterSec: number } | null } = {
      at: null,
    };
    let handedOff = 0;
    const failures: string[] = [];
    await Promise.all(
      Array.from({ length: remaining }, async () => {
        const result = await generateImage(batch.userId, {
          modelId: model.id,
          // The render still roots in the member's LINEAGE — generated_image is
          // lineage-keyed (§10.2); the member is workflow identity only.
          characterLineageId: build.lineageId,
          sessionId: `build:${build.id}`,
          // The batch is its own multi-call flow (N renders + screens) — nested
          // under the BATCH id, not the long-finished build's trace.
          flowId: batch.id,
          flowName: "portrait_batch",
          prompt,
          // Fresh seed per candidate — rerolls VARY; faithfulness lives in the
          // frozen checkpoint + look line, and each realized seed is recorded
          // on its generated_image row.
          seed: randomInt(0, SEED_MAX),
          orientation: "portrait",
          // The build's first portrait struck this bargain on 2026-09-07; the
          // batch was left on the interactive 90 s + CANCEL shape and paid for
          // it on 2026-09-10 — a scale-to-zero endpoint spent the whole 90 s on
          // a cold start, both candidates were cancelled mid-boot, and the user
          // got a `failed` batch with nothing rendered. A batch is a detached
          // queue runner: nobody is holding an HTTP response open for it, so
          // handing the job off is strictly better than throwing away the boot.
          timeoutMs: PORTRAIT_TIMEOUT_MS,
          durable: { origin: "portrait_batch", originRef: batch.id },
        });
        // Appended one at a time, in SQL: a handed-off sibling can land in the
        // sweeper WHILE this pass is still rendering, so a read-modify-write of
        // the whole array here would clobber it (fragility rule 8).
        if (result.ok) await appendBatchImage(batch.id, result.id);
        // Handed to the sweeper: the hold is KEPT and the delivery lands later.
        // Not a failure, and explicitly not something to re-render.
        else if (result.code === "pending") handedOff += 1;
        else if (result.code === "rate_limited" || result.code === "busy") {
          park.at = {
            reason:
              result.code === "rate_limited" || park.at?.reason === "rate_limited" ? "rate_limited" : "busy",
            retryAfterSec: Math.max(park.at?.retryAfterSec ?? 0, result.retryAfterSec ?? 30),
          };
        } else failures.push(result.code);
      }),
    );

    if (park.at !== null) {
      // The per-user image bucket is the abuse brake — reschedule behind it
      // rather than bypassing it. Only what was BLOCKED comes back: a delivered
      // candidate is already in `image_ids` and a handed-off one has a live
      // render task, and the next lease re-reads both into `remaining` above —
      // so a park never re-renders (or re-charges) a sibling that landed.
      //
      // `waiting` is what makes the wait honest downstream: with it set,
      // `next_attempt_at` is a "come back at" time and not a lease expiry, so
      // the strip can say "waiting ~Ns" instead of pulsing like it is working.
      //
      // The lease's `attempts` increment is GIVEN BACK. That counter decides
      // when a batch is declared `stalled` (MAX_BATCH_ATTEMPTS), and sitting out
      // a rate-limit window is not a failed try — four parks used to be enough
      // to kill a batch that had never failed a single render. Unbounded looping
      // is not the risk it looks like: BATCH_STALE_MS is the backstop.
      await db
        .update(creatorPortraitBatch)
        .set({
          nextAttemptAt: nowMs() + park.at.retryAfterSec * 1000,
          waiting: park.at.reason,
          attempts: Math.max(0, batch.attempts - 1),
          updatedAt: nowMs(),
        })
        .where(eq(creatorPortraitBatch.id, batch.id));
      return;
    }
    // Nothing left for THIS pass to do. The batch is only terminal once no
    // handed-off render is still open — `settleBatch` is what both this pass
    // and the sweeper call, so whichever finishes last closes the row.
    await settleBatch(batch.userId, batch.id, failures[0] ?? null);
  } catch (err) {
    reportError("creator.build/batch", err, { userId: batch.userId });
    await finishBatch(batch, batch.imageIds.length > 0 ? "done" : "failed", "generation_failed").catch(
      () => {},
    );
  }
}

/** Append ONE delivered candidate, atomically and idempotently. The sweeper may
 *  re-run a delivered task's attach (a re-leased row with `image_id` already
 *  set), so the same id must never land twice. */
async function appendBatchImage(batchId: string, imageId: string): Promise<void> {
  const one = JSON.stringify([imageId]);
  await db.execute(sql`
    UPDATE ${creatorPortraitBatch}
    SET image_ids = CASE WHEN image_ids @> ${one}::jsonb THEN image_ids ELSE image_ids || ${one}::jsonb END,
        updated_at = ${nowMs()}
    WHERE id = ${batchId}
  `);
}

/** The ONE terminal write for a batch whose renders have all been accounted for:
 *  `done` when everything promised landed, `done` + a failure code when it came
 *  up short (the rail says so, and per-image holds mean the missing one was
 *  refunded), `failed` when nothing landed at all. Returns without touching the
 *  row while a handed-off render is still open — the sweeper calls this again
 *  when that one lands, and BATCH_STALE_MS is the backstop if it never does. */
async function settleBatch(userId: string, batchId: string, failure: string | null): Promise<void> {
  if (await hasLiveRenderTask(userId, "portrait_batch", batchId)) return;
  const rows = await db
    .select()
    .from(creatorPortraitBatch)
    .where(and(eq(creatorPortraitBatch.userId, userId), eq(creatorPortraitBatch.id, batchId)))
    .limit(1);
  const row = rows[0];
  if (!row || row.status !== "queued") return;
  const landed = row.imageIds.length;
  await finishBatch(
    row,
    landed > 0 ? "done" : "failed",
    landed >= row.requested ? null : (failure ?? "generation_failed"),
  );
}

// ── The sweeper's two doors into a batch (images/render-tasks.ts) ────────────
// Both are called AFTER the task row is terminal, so `settleBatch`'s live-task
// check sees the true remainder. Idempotent: the append dedupes on image id and
// `finishBatch` CASes on `queued`.

/** A handed-off candidate landed: record it, then close the batch if it was the
 *  last one outstanding. */
export async function attachDeliveredBatchImage(
  userId: string,
  batchId: string,
  imageId: string,
): Promise<void> {
  await appendBatchImage(batchId, imageId);
  await settleBatch(userId, batchId, null);
}

/** A handed-off candidate will never land (provider failure, screen refusal, or
 *  the task expired). Its hold was released by the sweeper; the batch closes
 *  short — or `failed`, if this was the only candidate. */
export async function failBatchRender(userId: string, batchId: string, code: string): Promise<void> {
  await settleBatch(userId, batchId, code);
}

/** Lease and run at most one due portrait batch. */
export async function runDuePortraitBatches(): Promise<boolean> {
  const batch = await leaseDueBatch();
  if (!batch) return false;
  await runPortraitBatch(batch);
  return true;
}

/** The reaper: a batch queued past the stale window lost its runner — freeing
 *  the per-character live-batch slot is what matters. */
export async function expireStalePortraitBatches(): Promise<number> {
  const now = nowMs();
  const res = await db
    .update(creatorPortraitBatch)
    .set({ status: "failed", failure: "stale", nextAttemptAt: null, updatedAt: now })
    .where(
      and(
        eq(creatorPortraitBatch.status, "queued"),
        lt(creatorPortraitBatch.createdAt, now - BATCH_STALE_MS),
      ),
    )
    .returning({ userId: creatorPortraitBatch.userId, id: creatorPortraitBatch.id });
  for (const row of res) {
    emitJobEvent(row.userId, "job_canceled", {
      kind: "portrait_batch",
      job_id: row.id,
      reason: "timeout",
      code: "stale",
    });
  }
  return res.length;
}

// ── The sheet's poll read ────────────────────────────────────────────────────

/**
 * Everything the member's sheet renders, in one read — and the WATCH stamp: the
 * owner polling this IS "the watching client telling the server" (§05b), so a
 * ready-flip within the window suppresses its notification. Debounced like
 * `touchIdea`, or every poll tick would rewrite the row.
 */
export async function getMemberDetail(
  userId: string,
  memberId: string,
): Promise<CreatorBuildDetailWire | null> {
  const build = await readBuildRow(userId, memberId);
  if (!build) return null;
  const [idea, character, lineage, live, batchRows] = await Promise.all([
    getIdea(userId, build.ideaId),
    getCharacterById(userId, build.lineageId),
    getLineage(userId, build.lineageId),
    // §05's "Publish…" door: whether this lineage is ALREADY live decides
    // whether the flow opens as a first publish or as version N. Owner-scoped
    // single-row read — the same one the library ⋯ menu drives itself from.
    publishedStateForLineage(userId, build.lineageId),
    db
      .select()
      .from(creatorPortraitBatch)
      .where(
        and(
          eq(creatorPortraitBatch.userId, userId),
          eq(creatorPortraitBatch.memberId, memberId),
        ),
      )
      .orderBy(desc(creatorPortraitBatch.createdAt))
      .limit(1),
  ]);
  if (!idea || !character || !lineage) return null;

  if (build.watchedAt === null || nowMs() - build.watchedAt > WATCH_DEBOUNCE_MS) {
    await stampWatched(userId, eq(creatorCastMember.id, memberId));
  }

  const model = await resolvePortraitModel(userId, build);
  const latest = batchRows[0];

  // The lore hand as rows: the build's own entries, resolved against the real
  // book (a row the user ✕-deleted on the lore page simply drops out).
  let lore: CreatorBuildDetailWire["lore"] = null;
  if (build.loreBookId && build.loreEntryIds && build.loreEntryIds.length > 0) {
    const book = await getLorebook(userId, build.loreBookId);
    if (book) {
      const byId = new Map(book.entries.map((e) => [e.id, e]));
      const entries = build.loreEntryIds.flatMap((id) => {
        const e = byId.get(id);
        return e ? [{ id: e.id, title: e.title, keys: e.keys, content: e.content }] : [];
      });
      lore = { bookRef: book.id, entries };
    }
  }

  return {
    memberRef: build.shortId,
    // The BORN character's refs, for Start-chat/editor links and the publish
    // flow — null until ready: an unborn character cannot be addressed, by
    // construction.
    characterRef: build.status === "ready" ? lineage.shortId : null,
    lineageId: build.status === "ready" ? build.lineageId : null,
    cardId: character.cardId,
    ideaRef: idea.shortId,
    ideaText: idea.text,
    status: build.status,
    sections: buildSectionsSchema.parse(build.sections),
    look: build.look,
    visualPinned: visualIdentitySchema.safeParse(build.visual).success,
    loreRestorable: prevLoreSchema.safeParse(build.prevLore).success,
    charge: build.charge,
    portraitBatch: latest
      ? {
          status: latest.status,
          requested: latest.requested,
          delivered: latest.imageIds.length,
          failure: latest.failure ?? null,
          // Parked behind a brake, not rendering. The countdown is computed
          // HERE, per read, so the sheet's existing poll refreshes it and no
          // client timer has to exist (and a stale `waiting` on a terminal row
          // can never leak — the status gate is first).
          waiting:
            latest.status === "queued" && latest.waiting && latest.nextAttemptAt
              ? {
                  reason: latest.waiting,
                  sec: Math.max(0, Math.ceil((latest.nextAttemptAt - nowMs()) / 1000)),
                }
              : null,
        }
      : null,
    character: {
      name: character.name,
      age: character.identity?.age ?? "",
      pronouns: character.identity?.pronouns ?? "",
      hook: character.identity?.hook ?? "",
      tags: character.tags,
      description: character.description,
      personality: character.personality ?? "",
      scenario: character.scenario ?? "",
      firstMessage: character.firstMessage ?? "",
      alternateGreetings: character.alternateGreetings,
      messageExample: character.messageExample ?? "",
      desire: character.desire ?? { kinks: [], turnOns: [], turnOffs: [] },
      avatarUrl: character.avatarHash ? character.avatarPath : null,
      avatarHash: character.avatarHash ?? null,
    },
    cardInput: characterToCardInput(character),
    lore,
    // A REMOVED publication is not a live one: moderation removal is permanent
    // (community §5), so the door must open as a first publish again rather
    // than offering to ship "version N" of something that can never return.
    published:
      live && !live.removed
        ? {
            url: characterUrl(live.publicId),
            nextSeq: live.currentSeq + 1,
            allowImageGeneration: live.allowImageGeneration,
          }
        : null,
    estimate: {
      // NULL, never 0, when the catalog can't price a render: 0 renders as
      // "✦ $0.00" — a button advertising free work that the tap then refuses
      // with `model_unavailable`. "Price before spend" means the button either
      // carries the real number or admits it doesn't have one (fragility 7/13:
      // a failed load is its own state, never the free/empty one).
      portraitBatchMicro: model ? model.priceMicroPerImage * PORTRAIT_BATCH_SIZE : null,
    },
  };
}

// ── Durable first portrait: the two ways a handed-off render comes back ──────
// Both are called by the render-task sweeper (images/render-tasks.ts), never by
// a request. They are idempotent — the sweeper may retry a tick — and each ends
// by re-checking the ready gate, because the pass that started the build is long
// gone and `flipReadyAndNotify` is guarded on `draft`.

/** The sweeper delivered the first portrait after the build's pass ended: apply
 *  it as the avatar, land the section, and flip the build ready if the text was
 *  already done. The COGS of a late render is NOT added to the build's settle —
 *  that settle closed with the pass — so a handed-off portrait under-reports
 *  platform cost by one render; the `generated_image` row still carries it. */
export async function attachDeliveredBuildPortrait(
  userId: string,
  memberId: string,
  imageRef: string,
): Promise<void> {
  const build = await getMember(userId, memberId);
  if (!build) return;
  if (build.sections.portrait?.state === "done") return; // a re-swept tick
  // The humane ref (§10 A2), exactly like the in-request path one screen up.
  // Never throws: a CAS miss must not strand the member `running` (C-H1).
  await applyPortraitAvatar(userId, imageRef, build.lineageId);
  await mergeSection(userId, memberId, "portrait", { state: "done", error: null });
  await flipReadyIfSettled(userId, memberId);
}

/** The sweeper could not deliver (provider failure, screen refusal, or the task
 *  expired): the portrait is a normal failed section with its own retry, and the
 *  build stops waiting — a failed portrait never blocks a finished character. */
export async function failBuildPortrait(
  userId: string,
  memberId: string,
  code: string,
): Promise<void> {
  const build = await getMember(userId, memberId);
  if (!build) return;
  if (build.sections.portrait?.state === "done") return;
  await mergeSection(userId, memberId, "portrait", { state: "failed", error: code });
  if (code === "screen_refused") await remintPortraitSeed(userId, memberId);
  await flipReadyIfSettled(userId, memberId);
}

/** The ready gate, re-run from the ROW alone — no portrait event needed (audit
 *  B5): a late portrait verdict and the ops sweep (creator-cast-sweep.ts) both
 *  call it. Same condition as the in-pass check: a draft whose every text
 *  section is done and whose portrait is settled either way. True iff THIS
 *  call found a draft that met the gate and it is ready now (a racing flipper
 *  may have won the UPDATE); false for a row that was already ready. */
export async function flipReadyIfSettled(userId: string, memberId: string): Promise<boolean> {
  const build = await getMember(userId, memberId);
  if (!build || build.status !== "draft" || !buildReadyGateMet(build.sections)) return false;
  await flipReadyAndNotify(userId, memberId, build.lineageId);
  return (await getMember(userId, memberId))?.status === "ready";
}
