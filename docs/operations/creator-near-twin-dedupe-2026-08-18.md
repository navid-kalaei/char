# Creator near-twin drop disabled — 2026-08-18 backlog

**Status: OPEN — the judgement is OFF; decide its permanent replacement.**
Owner call (2026-08-18): the creator suggestion dealer's near-twin drop was
"causing more harm than benefit", so it is temporarily disabled in code —
every generated nominee now deals (and is charged; CHARGED == DEALT holds).
The code is kept, not deleted: one flag re-arms everything.

## Where the switch is

- `NEAR_TWIN_DROP_ENABLED = false` in `src/lib/characters/creator-deal.ts`
  (right above `TakenSet`). Flipping it to `true` restores the drop AND
  re-arms the dedupe test sections in `scripts/creator-suggest-tests.ts`
  (§2–§5 gate on the exported flag; while off, the suite asserts the disabled
  contract instead — identical siblings all deal, nothing records
  `dropped_dup`).

## Why it was disabled

The check (`TakenSet.claim`) is purely lexical — no look at hook/blurb, no
semantic judgement. A concept dropped if ANY of: same normalized full name,
same FIRST name, or **2+ tags shared with a single taken card** (idea's own
cards + cast, the user's library newest-500, and same-batch siblings).

Observed harm (live, 2026-08-18, idea "a wry canal-boat mechanic…"):

- A count-2 top-up hand dealt **0 cards** — both concepts were genuinely
  distinct characters but shared the two genre/tone tags every concept for
  that idea converges on (`urban-fantasy`, `dry-humor`). "＋ more" appeared
  to do nothing.
- The first-name rule dropped "Suki Meredith" (folk-horror) because a "Suki
  Marwick" (urban-fantasy) existed — different characters entirely.

Two mitigations shipped the same day and REMAIN active:

- the prompt tells the model the tag rule outright and to tag from its angle
  (tasks.ts `creator_suggestion` — this alone took a 4-hand from ~heavy
  drops to 4/4 dealt in live testing);
- the Suggestions screen reports a short hand instead of silently retracting
  seats (`creator-suggestions.tsx` shortfall notice).

## What the disable costs (why this must not rot)

- **Users can now be charged for true duplicates.** The flat per-card price
  is charged per dealt card; a model that repeats itself (same pitch, same
  name) now bills every copy. The old promise "near-twins are dropped
  silently and never charged" is stale while off — the screen's footnote
  copy still says it (left as-is, it describes the intended contract).
- §14's resume regression guard is weakened (it used "zero drops" to prove a
  resumed hand only dealt the remainder).
- Library dedupe ("shuffles don't serve near-twins of characters you already
  have", wireframe §02) is off too — the flag is one switch for all layers.

## The decision to make

Pick one and retire this doc:

1. **Semantic dedupe** — replace the lexical check with a cheap judgement
   (embedding similarity over name+hook+blurb, or a platform-paid nano-model
   verdict per batch, not per card). Costs COGS per hand; kills both failure
   modes (idea-entailed tags, common first names) and both blind spots
   (re-worded same-pitch sails through today).
2. **Tune the lexical check** — e.g. drop the first-name rule, raise tag
   overlap to 3-of-3, exclude the batch's own idea-entailed tags. Free, but
   still lexical: keeps some false positives and all false negatives.
3. **Retire the drop permanently** — keep only the prompt-side avoidance +
   the shortfall notice; delete `TakenSet`, the flag, and §2–§5. Simplest;
   accepts occasional billed duplicates.

Whichever wins: flip/remove `NEAR_TWIN_DROP_ENABLED`, re-run
`npm run test:creator-suggest`, and update the Suggestions screen footnote
copy to match the real contract.
