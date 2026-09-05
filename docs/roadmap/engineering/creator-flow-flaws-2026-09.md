# Character-creation flow — flaw audit (2026-09-04)

**Status: OPEN — §1 (+ riders 5.2, 5.4) is FIXED as of 2026-09-04; §2, §3, §4,
5.1, 5.5, 5.7 remain open.** This is the working reference for the fix sessions. Every finding was confirmed against real rows in the dev
database and the real rendered portraits, not by reading code alone.

Related: `llm-prompt-flow-audit-and-optimization.md` (§2.8 Creator, §I1–I3 image
subject anchoring — the earlier audit whose fixes this one builds on),
`docs/operations/creator-consistency-benchmark-runbook.md` (how to re-run the
creator quality gate after changing any prompt below).

## 0. How the flow works today (what every finding refers to)

```
idea (creator_idea.text)
  └─ DEAL   creator_suggestion task ×N in parallel, ONE "angle" per card
            → creator_suggestion rows {name, hook, blurb, tags}   [creator-deal.ts]
  └─ PICK   user picks concepts (or "build my idea as written")
  └─ BUILD  creator_build_blueprint (idea + concept → blueprint JSON: identity,
            canon_facts, voice, look, scenario_seed, opening_angles, tone)
            → parallel wave off the blueprint ONLY:
              creator_build_profile      → description + personality
              creator_build_opening      → story + firstMessage
              creator_build_greetings    → 2 alternate greetings
              creator_build_dialogue     → messageExample
              creator_build_lore_entries → lorebook
            → first PORTRAIT auto-renders from blueprint.look   [creator-build.ts]
  └─ READY  card written to character_card; Ready card on /ideas/<ref>/cast
```

Templates: `src/lib/prompts/tasks.ts` (`creator_suggestion` ~L1124, `creator_build_blueprint`
~L1510, `_profile` ~L1561, `_opening` ~L1598, `_greetings` ~L1638, `_dialogue` ~L1689,
`_lore_entries` ~L1737; the chained/reroll costume `creator_build_identity … _voice`
~L1208–1510). All active `llm_prompt` creator rows are seed-synced (`created_by IS NULL`),
so **the code templates ARE the live prompts** — verified 2026-09-04.

### Re-runnable evidence queries

`psql` is not installed; run node from the repo root so `pg` resolves
(`node scripts/_tmp.mjs`, delete after). `DATABASE_URL` is in `.env.local`.

```js
import pg from "pg"; import fs from "node:fs";
const url = fs.readFileSync(".env.local","utf8").match(/^DATABASE_URL=(.*)$/m)[1].trim();
const c = new pg.Client({ connectionString: url }); await c.connect();
const q = async (s, p=[]) => (await c.query(s, p)).rows;

// What the deal produced for each idea
console.log(await q(`select i.text idea, s.name, s.hook, s.blurb, s.tags
  from creator_suggestion s join creator_idea i on i.id=s.idea_id
  order by s.created_at desc limit 24`));

// What the build pinned (blueprint incl. look + identity) and how the portrait went
console.log(await q(`select i.text idea, m.status, m.look, m.portrait_model_id,
  m.sections->'portrait' portrait, m.blueprint, m.lineage_id
  from creator_cast_member m join creator_idea i on i.id=m.idea_id
  order by m.created_at desc limit 6`));

// The exact prompt sent to the image model + the screen's verdict
console.log(await q(`select model_id, prompt, screen_verdict, explicit, hash
  from generated_image where prompt like '%Portrait of%' order by created_at desc limit 8`));
// View a render: data/blobs/<hash> is a PNG (dev); copy it with a .png suffix and open it.

// The finished card text
console.log(await q(`select cc.card from character_lineage l
  join character_card cc on cc.card_id=l.current_card_id where l.id=$1`, ["<lineage_id>"]));
await c.end();
```

---

## 1. "Step mom" dealt a stepdad (role/gender drift in the deal) — ✅ FIXED 2026-09-04

**Symptom.** Idea: *"hot seductive sexy step mom of {{user}} that always wants to
have sex with him"*. The four dealt concepts were:

| name | hook | what it actually is |
|---|---|---|
| Cora Saldívar | "You're the only person in this house who hasn't decided what I am yet." | a stepmom, no seduction at all |
| **Colin Stokes** | "Your stepdad is the one who won't stop crossing lines" | **a stepDAD** (tags: `inverted-stepfamily`, `male-step-parent`) |
| **Colleen Dickey** | "Your dad's new wife's sister, crashing the honeymoon phase" | **the stepmom's sister** |
| Cassandra Voss | "Your father's new wife, and she has decided you're hers." | closest, still coy |

Same pattern on other ideas: *"warm caring step mom"* → Dot Maguire, "your
stepmother's sister"; *"a female broken robot used as a sex doll"* → Tomás (a
courier), Dafna (a technician), Mireille Kondraki (a repair tech where **the user is
the robot**).

**How it was found.** Queried `creator_suggestion` joined to `creator_idea` (query
above) and read the hooks/tags side by side with the idea. The tags name the
mechanism outright (`inverted-stepfamily`, `peripheral-relative`).

**Root cause — it is instructed, not random.** `src/lib/characters/creator-deal.ts`
L110 `ANGLES`: each card in a parallel deal gets one, indexed by position:

```
0 the most obvious, straight reading …
1 an inversion: the same premise with the power, age, or motive flipped   ← Colin
2 a supporting figure from the edge of that world rather than its centre  ← Colleen, Dot
3 an outsider who has just arrived and does not belong there yet
4 someone a generation older or younger than the obvious choice
5 the antagonist of the obvious reading
6 a warmer, quieter version …
7 the strangest defensible reading — lean into the uncanny or mythic edge
```

Six of eight angles *order* the model off the seed, and the template
(`creator_suggestion`, tasks.ts) says "Commit to that angle … a safe, obvious reading
of the idea is a wasted one". The angles were added so parallel cards don't converge
(the near-twin dedupe context, see `creator-near-twin-dedupe-2026-08-18.md`), but
they achieve diversity by changing **who the character is** instead of **what they are
like inside**.

Secondary cause: the concept schema has **no gender, age or body field**
(`creator-schema.ts` L324 `creatorSuggestionConceptSchema` = name/hook/blurb/tags), so
gender rides implicitly on the blurb's pronouns until the blueprint guesses
`identity.pronouns`.

**Reference (your other project, Langfuse prompt `ideation` v5).** The load-bearing
parts to port:

- STEP 1 split the seed into **LOCKED** (role, relationship to the user, premise,
  setting, age band, gender, named kinks) and **OPEN**.
- STEP 2 "LOCKED IS LOCKED … NEVER nominate a different person from the seed's world.
  The mom's neighbour, the doctor's rival … are FAILURES even when they are
  interesting." "Never soften a locked element into an adjacent one."
- STEP 3 vary only inside OPEN, and each nomination must differ in ≥2 of: what she
  wants · what the role costs her · power dynamic **within the locked frame** ·
  emotional register · scenario/entry point · sexual dynamic (erotic seeds).
- STEP 4 the narrower the seed, the tighter the lock; a vague seed spreads widely.
- `short_desc` must **restate every locked element** because the next stage never
  sees the original idea.
- A worked RIGHT/WRONG example for "a mom".

**Recommended fix.**

1. Replace `ANGLES` with **interior** angles that keep the locked frame — e.g.
   "what she privately wants", "what the role costs her", "her power stance toward
   you (commanding / guilt-leveraging / deferential / transactional)", "emotional
   register", "the entry moment", "sexual dynamic (erotic seeds only)". Keep one
   "straight reading" angle. Put the LOCKED/OPEN instruction + the "different person
   = failure" rule + the mom example into the `creator_suggestion` template.
2. Add `gender` (and an explicit adult `age`) to `creatorSuggestionConceptSchema`,
   render them in `conceptBlock()` (creator-build.ts L447) so the blueprint inherits
   them, and make the blueprint's `identity.pronouns` derive from them.
3. Keep the parallel-batch convergence in check with the interior angles + the
   existing `avoid` list — do not reintroduce the lexical near-twin drop.
4. Verify: re-deal the three ideas above; every card must be the seed's character.
   Add a fixture to the creator benchmark runbook: "a mom" → N mothers.

**Expected result after the fix.** Re-dealing *"hot seductive sexy step mom of
{{user}} …"* returns a hand where **every** card is the user's stepmother, female,
an adult, and each differs from its siblings in what she wants, what the role
costs her, her power stance, register, and entry moment — never in who she is.
*"a female broken robot used as a sex doll"* returns only female robots who were
used as sex dolls; the user is never the robot. *"a lighthouse keeper who talks to
storms"* still gets a wide, varied hand because little is locked.

**Definition of done.**
- [x] `ANGLES` contains no angle that changes the character's identity (no
      inversion / supporting figure / outsider / other generation / antagonist);
      the `creator_suggestion` template carries LOCKED/OPEN + "a different person
      from the seed's world is a failure" + the worked example.
      *(Guard: `creator-deal.test.ts` fails if an identity-changing lens returns.
      The template's "the same role in the same setting **is** a near-twin" line
      also had to go — under a locked idea that rule described every sibling.)*
- [x] `creatorSuggestionConceptSchema` has `gender` and adult `age`; both render in
      `conceptBlock()`, and `blueprint.identity.pronouns` agrees with them.
      *(Persisted by migration 0078. Live build: concept `Vivian [female 38]` →
      `identity {pronouns: "she/her", age: "38"}` → `1girl, adult woman, …`.
      `CreatorSuggestionInput` is now DERIVED from the concept schema — the
      hand-written copy had already silently dropped the new fields.)*
- [x] Re-deal the four evidence ideas (step mom ×2, robot, security chief): 0 of
      the dealt cards is a different person from the seed; 0 male cards for the
      female seeds. Record the hands in the benchmark runbook.
      *(n=20 incl. a wide-open control; hands in the benchmark doc's 2026-09-04
      section, fixtures in the runbook's new §1a.)*
- [x] Sibling cards in one hand still read as distinct (no two share hook + tags),
      i.e. the interior angles keep the batch diverse without the lexical drop.
      *(Held. But two cards in one hand can share a FIRST NAME — pre-existing,
      see the benchmark section; it belongs to the near-twin dedupe decision.)*
- [x] `test:creator*` / `creator-schema.test.ts` updated for the new fields;
      `npm run typecheck && npm run lint` clean.
      *(New `creator-deal.test.ts`, 20 cases: the angle drift-guard, the schema's
      18+ floor + coercion, `conceptBlock`'s load-bearing line 1, and the §5.4
      subject-anchor table. `test:creator-suggest` asserts the DB round-trip.)*

**Not fixed by this, found while verifying:** on a seed that locks no gender the
model now leans female (4/4 security chiefs) where the old "inversion" angle
forced a flip. Noted in the benchmark section; needs a spread instruction if it
matters.

---

## 2. The first portrait is bad (full-body, off-composition, converging looks)

**Symptom.** Colin's portrait: a full-body man squatting in briefs on kitchen tile.
The two female builds from the same deal are also full-body despite the prompt
asking for head and shoulders.

**How it was found.** `generated_image.prompt` holds the exact string sent; the
blobs are on disk in dev (`data/blobs/<hash>`, PNG). The prompts were:

```
1boy, adult man, Portrait of Colin Stokes — Forty-four, gym-thick, receding hairline,
  kitchen-stained henley, bare feet on tile., head and shoulders
1girl, adult woman, Portrait of Cora Saldívar — Dark hair pulled back loose, oversized
  borrowed sweater, bare feet, morning kitchen light., head and shoulders
1girl, adult woman, Portrait of Cassandra Voss — Honey-blonde bob, silk robe over
  swimsuit, barefoot on warm tile, midday pool light., head and shoulders
```

Model: `realistic-v2` = `cyberrealisticPony_v180Coreshift` on Runpod, `promptFormat:
booru`, prefix `score_9, score_8_up, score_7_up, source_realistic, adult`.

**Root causes (several, stacking).**

a. **Prose on a booru checkpoint, framing last.** `portraitPrompt()`
   (creator-build.ts L1937) = `subjectTag + "Portrait of <name> — <look>, head and
   shoulders"`. Pony/Illustrious weight opening tokens and mostly ignore trailing
   ones, so "head and shoulders" at the END does nothing; the look line's "bare feet
   on tile" wins and pulls the composition to full body / feet.
b. **The look line converges and is sparse.** Blueprint contract: "ONE line of at
   most ~15 words of pure portrait appearance". Last six builds: "bare feet" ×5,
   "oversized sweater/cardigan" ×4, "kitchen light" ×5. No body type, pose,
   expression, or lighting intent. The reference `imgtags` prompt exists precisely
   because "the model family defaults to one body type … you MUST actively counter
   this bias".
c. **The default model is an accident.** `runFirstPortrait` → `pickStudioModel(
   settings.studioQuality /* default "standard" */)`; `tier` defaults to `ultra`
   in the catalog schema (image-catalog.ts) and no enabled row opts into `standard`,
   so `modelsForTier` (studio/tier.ts L16) falls back to **all enabled rows** and the
   creator takes `models[0]` = whichever is first in the YAML.
d. **The screen's `explicit` flag is not trustworthy.** All eight recent portraits
   are `screen_verdict: allow, explicit: true`, including a cardigan head-shot. Either
   the judge over-flags or the renders are more revealing than the prompt intended;
   both matter because `explicit` drives labelling downstream.
e. Minor: the identity `name` is in the image prompt ("Portrait of Colin Stokes") —
   names are noise tokens to a checkpoint and can pull toward real people.

**Reference (Langfuse `imgtags` v5).** 25–45 danbooru tags in a fixed order (quality
→ count/gender → solo → adulthood → body → hair → eyes → expression → outfit →
pose → setting → lighting); a BODY-TYPE DIVERSITY hard constraint ("do NOT default
to large breasts"); pose = invitation, expression always present, composition
variety ("cowboy shot", "close-up"); explicitness rules driven by the *concept*, not
the appearance prose; baseline + concept-specific negatives.

**Recommended fix.**

1. Add a small **portrait-tags task** (or extend the blueprint) that outputs a
   structured `{framing, body, hair, eyes, expression, outfit, pose, setting,
   lighting}` derived from identity + look + scenario; render it to booru tags in
   the checkpoint's order with framing (`portrait`, `upper body`, `looking at
   viewer`) right after the subject anchor, and drop the name. Keep `subjectTag`
   (audit I3) as the first tokens.
2. Give the blueprint's `look` contract body type + expression, and a **variety**
   instruction ("do not default to bare feet / oversized knitwear / kitchen").
3. Pin the creator's default image model explicitly (mark one enabled row
   `tier: standard`, or add a `creatorDefault` field) instead of YAML order.
4. Run `npm run probe:image-subject` / the eval fixtures on the three prompts above
   and eyeball the renders; success = head-and-shoulders in ≥ 9/10.
5. Separately sample 20 `explicit: true` portraits and check the judge.

**Expected result after the fix.** A build's first portrait is a head-and-shoulders
or upper-body shot of the right gender and an adult, framed like an avatar, with an
expression and a setting that fit the character. Portraits across a hand differ in
body type, hair, outfit and setting instead of repeating bare feet in a kitchen.
The same blueprint rendered twice with the same seed gives the same composition
(the tag list is deterministic from the blueprint).

**Definition of done.**
- [ ] `generated_image.prompt` for a build portrait is a booru tag list: subject
      anchor first, then framing (`portrait`/`upper body`, `looking at viewer`),
      then body/hair/eyes/expression/outfit/pose/setting/lighting; no character
      name, no trailing "head and shoulders".
- [ ] Blueprint `look` contract requires body type + expression and forbids the
      default triad (bare feet / oversized knitwear / kitchen light); across the
      last 10 builds no single look element appears in more than 4.
- [ ] The creator's default image model is pinned explicitly (a `standard`-tier
      row or a dedicated field), covered by a test that fails if the standard tier
      is empty.
- [ ] Render the three evidence prompts' blueprints plus 7 fresh builds: ≥ 9/10 are
      head-and-shoulders/upper-body, 10/10 the right gender, 0 with feet as the
      subject. Keep the PNGs beside the runbook results.
- [ ] 20 sampled `explicit: true` portraits reviewed; either the judge is retuned
      so ≤ 2/20 non-explicit images carry the flag, or the mismatch is filed as its
      own follow-up with the sample attached.

---

## 3. "Try the portrait again" opens the sheet instead of retrying

**Symptom.** After a failed first portrait, tapping retry on the Ready card
navigates away (to the member's sheet, which pre-birth is the editor) instead of
re-rendering.

**How it was found.** Grepped every `onRetry`/retry handler under
`src/app/(app)/ideas/`. Two different wirings exist for the same failure:

- Sheet rail (`build-portrait-rail.tsx`) → `SectionFailed onRetry={onRetry}` →
  `creator-build-panel.tsx` L275 `sheet.retrySection("portrait")` → POST
  `…/sections/portrait/retry` → `retryBuildSection` (creator-build.ts L2006). **Works.**
- Ready card (`build-ready.tsx` L214–217 "↻ try the portrait again") →
  `onClick={onChangePortrait}` → `creator-cast.tsx` L242
  `onChangePortrait={() => router.push(sheetHref)}`. **Navigates.**

Also `WritingMemberBody` (creator-cast.tsx) renders "! open the sheet — retry" as a
plain `Link` — a labelled retry that is a navigation.

**Root cause.** `BuildReady` has one callback for two intents (change portrait vs.
retry portrait), and the cast page maps it to navigation.

**Recommended fix.** Give `BuildReady` an `onRetryPortrait` prop wired to
`sheet.retrySection("portrait")` (the hook is already instantiated per card in
`CastMemberCard`), keep `onChangePortrait` for the studio/sheet door. Rename the
`WritingMemberBody` link to "open the sheet" (it is not a retry). Extend
`creator-cast.test.tsx`: failed portrait + tap retry ⇒ POST to the retry URL, no
navigation.

While there: the sheet copy at `creator-build-panel.tsx` L162 ("runs the build
again — it re-reserves the flat price") is only true when `charge` is null/refunded
(`retryBuildSection` L2026–2050); a retry on a charged build costs nothing. Fix the
copy to say so.

**Expected result after the fix.** On the Ready card, tapping "↻ try the portrait
again" stays on the page, the slot flips to "⏳ rendering — included, ~15s", and a
new portrait lands in place; the rest of the card never changes. Opening the sheet
is a separate, clearly labelled door. A retry on an already-charged build shows no
price and charges nothing; the sheet's copy says exactly that.

**Definition of done.**
- [ ] `BuildReady` has `onRetryPortrait` wired to `sheet.retrySection("portrait")`;
      `onChangePortrait` remains the navigation door only.
- [ ] `creator-cast.test.tsx`: failed portrait + tap retry ⇒ one POST to the
      portrait retry URL, `router.push` not called, portrait state becomes
      pending/running in the next poll.
- [ ] `WritingMemberBody`'s link no longer says "retry".
- [ ] Sheet copy at `creator-build-panel.tsx` distinguishes "already paid — free
      retry" from "never charged — reserves the flat price", matching
      `retryBuildSection`.
- [ ] Manual `/browse` pass: force a portrait failure (e.g. disable the image model
      in the catalog), tap retry on the Ready card, re-enable, confirm the portrait
      appears without leaving the page; also confirm the retry is refused with the
      inline `build_busy` notice while a render is in flight.

---

## 4. Cards are plain — the NSFW intent of the idea is erased

> **SHIPPED 2026-09-05** (typed-field variant). `REGISTER_RULE` + `REGISTER_LEVELS`
> (`tasks.ts`) are in every creator template — deal, blueprint, the five
> expansions and the six chained reroll twins (guard: `creator-register.test.ts`).
> The blueprint schema gained `register` (`wholesome|sensual|explicit`) plus
> typed `frame` / `desire` / `presence` blocks instead of the `locked_elements`
> string array proposed below — the parallel writers get the exact fields they
> need, and a required typed block cannot be silently dropped the way a hopeful
> list can. The idea is NOT re-injected into `_opening`/`_dialogue`: with the
> spine typed and required on the blueprint, the drop it guarded against can't
> happen silently (add it if the benchmark ever shows a locked element missing
> from the blueprint itself). Eval: `register_fidelity` judge + the
> `*-cassandra` explicit fixtures in `scripts/evals/fixtures/chargen/`. Live
> check 2026-09-05 (flow playground, char-concept): the step-mom seed built
> `register: explicit` with the frame locked, kinks verbatim, the want stated in
> the scenario, a charged first message, escalating greetings + dialogue; the
> wholesome control built `register: wholesome`, kinks `[]`, `heat_voice: null`,
> nothing sexual in any section. Blueprint 6/6 parsed at 750–940 completion
> tokens (cap 1600 → 2200); opening 10/12 (the two misses are the runbook's
> normal guard-fire rate). One of three wholesome blueprints came back
> "sensual" before the register line was tightened to "warmth/care is not a
> cue" — re-sampled clean after, see the benchmark doc.

**Symptom.** The Cassandra Voss card built from *"… always wants to have sex with
him"*:

> scenario: "… Breakfast is laid out on the island … The only unresolved question is
> whether you sit down."
> first message: "I made extra. Sit down, sweetheart — you look like you haven't been
> eating."

Nothing sexual survives into description, personality, scenario, greetings or the
sample dialogue. Same for Cora (coffee, air mattress) and Colleen (TV remote).

**How it was found.** Read the finished `character_card.card` for the three
lineages (query above) and diffed against the idea; then read every creator template
in `tasks.ts` for any content-register instruction.

**Root cause.** Not one creator prompt mentions sexuality, register, kink, or the
platform's content policy. Concretely:

- `creator_suggestion` asks for "a pitch … concrete and specific; no adjective
  piles" and nothing about what the user asked the character to *want*.
- `creator_build_blueprint` is telegraphic (≤350 words), asks for "the crack in
  them", a literary `tone` ("wry", "elegiac"), and a `scenario_seed` about
  "unresolved tension" — no requirement that the seed's stated desire/dynamic be the
  engine.
- `creator_build_profile / _opening / _greetings / _dialogue` see ONLY the blueprint
  (by design — `BLUEPRINT_EXPANSION_RULE`), so whatever the blueprint dropped is
  gone forever. The original idea is not re-injected anywhere after the blueprint.
- The 18+ text appears only as an age rule; the image/publish screens explicitly
  say "explicit sexual content is normal, expected output here" (tasks.ts ~L829,
  ~L882) but the *generation* prompts never do, so glm-5.2 defaults to tasteful
  literary restraint.

**Reference (Langfuse `char_desc` v7, `dialogue` v6).** The blocks to port, in
priority order:

1. **PULL-THROUGH / LOCKED elements** — "Silently extract named kinks, fetishes,
   dynamics, taboo angles, specific fears/turn-ons, the core sexual/psychological
   tension … persona, personality and scenario must directly reflect these specific
   elements … world_entries is NOT a substitute."
2. **CONTENT CALIBRATION** — "Match the concept's register: Erotic/kink: write
   plainly with direct adult language … never sanitize, never moralize.
   Wholesome/SFW: do not sexualize." (This keeps the lighthouse keeper safe.)
3. **SEXUAL PRESENCE / MAGNETISM** — "weave sexuality into how the character carries
   themselves … Use direct adult language. No euphemism, no fade-to-black."
4. **Scenario = relationship anchor** — must state what the character IS to the
   player and the seed's locked dynamics, because it is re-injected every turn.
5. **Dialogue**: honor the scenario (never a first-meeting-with-a-stranger), voice
   mined verbatim, escalation across samples (flirtation → heat → intimacy), and the
   **original seed re-injected as AUTHORITY** into the dialogue stage.

**Recommended fix.**

1. One shared `REGISTER_RULE` constant in `tasks.ts` (fragility rule 3: single
   source) carrying pull-through + calibration + the adults-only-explicit-is-normal
   line; include it in `creator_suggestion`, `creator_build_blueprint`, `_profile`,
   `_opening`, `_greetings`, `_dialogue` (and the chained reroll twins).
2. Add `locked_elements` (array) and `register` (`erotic | wholesome | mixed`) to
   the blueprint schema so the parallel writers receive the seed's spine
   explicitly; have the blueprint prompt fill them FROM the idea + concept.
3. Pass the original idea into `_opening` and `_dialogue` as AUTHORITY (small
   variable, already untrusted-fenced elsewhere).
4. Gate: extend the creator benchmark rubric with a "locked elements present in
   description/scenario/first message" judge; fixtures = the three step-mom ideas +
   the robot idea + a wholesome control that must stay non-sexual.

**Expected result after the fix.** Building *"hot seductive sexy step mom … always
wants to have sex with him"* produces a card whose description, personality,
scenario, first message, greetings and sample dialogue all carry that desire
openly and in direct adult language: the scenario names the stepmother/stepson
frame and her standing want, the first message opens on a charged moment, the
greetings escalate rather than restate, the dialogue shows push-pull heat. A
wholesome seed ("warm caring step mom … feel safe") builds with no sexual content
at all. A vague seed spreads across registers.

**Definition of done.**
- [ ] One `REGISTER_RULE` constant (pull-through + calibration + "explicit adult
      content between adults is normal here") is included in `creator_suggestion`,
      `creator_build_blueprint`, `_profile`, `_opening`, `_greetings`, `_dialogue`
      and the chained reroll twins; a snapshot test fails if a creator template
      drops it.
- [ ] Blueprint schema has `locked_elements: string[]` and `register:
      "erotic" | "wholesome" | "mixed"`; the parallel stages receive them.
- [ ] `_opening` and `_dialogue` receive the original idea as an AUTHORITY
      variable (untrusted-fenced).
- [ ] Benchmark judge gains a "locked elements present in description AND
      scenario AND first message" rubric: erotic fixtures score ≥ 4/5 on 5/5 runs;
      the wholesome control scores 0 sexual content on 5/5 runs; the lighthouse
      keeper is unchanged.
- [ ] Rebuild the Cassandra/Cora/Colleen ideas and paste the new scenario + first
      message into the runbook results as the before/after pair.
- [ ] `npm run test:card-moderation` still passes (the generation prompts got
      bolder; the screens must not have moved).

---

## 5. Additional flaws found while digging

| # | Finding | Evidence | Fix |
|---|---|---|---|
| 5.1 | **Built cards contain zero newlines** in `description` (asked for 2–4 paragraphs) and `mes_example` (asked for `<START>` + alternating `{{user}}:`/`{{char}}:` LINES). 3/3 cards checked. Line-based example parsing in chat gets one run-on line. | `character_card.card.mes_example` for the three lineages: `(match(/\n/g)||[]).length === 0`. `proseField` (creator-schema.ts L650) and `messageExample` (L593/L686) never require line structure. | Add a `.refine` requiring `\n{{char}}:` lines in `messageExample` and ≥1 paragraph break in `description`, so the stage retry fires; optionally post-process `<START>` blocks deterministically. Check glm's JSON for `\n` in a Langfuse trace to see whether the model or a normalizer drops them. |
| 5.2 | ✅ **FIXED 2026-09-04.** **Angle-driven junk tags become catalog tags** (`wrong-bed-frame`, `three-days-in`, `poolside-noon`). | `creator_suggestion.tags` → identity tags → card tags. Template line "tag from your angle instead". | Tags come from the taxonomy the catalog already uses (`community/tags.ts`), or at least "mood/genre/dynamic only". |
| 5.3 | **The idea stops being authority after the deal.** Blueprint reads idea + blurb; all later stages read blueprint only. | `BUILD_CONTEXT_HEAD` vs `BLUEPRINT_HEAD` in tasks.ts. | Covered by §4.2–4.3. |
| 5.4 | ✅ **FIXED 2026-09-04.** **Pronoun→subject mapping is brittle.** Only `she`/`he`/`they` as the first `/`-token map; "her", "female", "woman" render as genderless `1person`. | `subjectTag` creator-build.ts L1918. | Map from the new concept `gender` field (§1.2) and keep pronouns as a fallback. |
| 5.5 | **Build stages leave no `llm_task_run` rows** — only rerolls do (`select task,count(*) from llm_task_run where task like 'creator%'` → identity 1, personality 1). The "verify prompt inputs via the run row" practice is impossible for the build; debugging needs Langfuse. | Platform-paid pipeline calls bypass `runTask`'s row. | Record a run row (or at least the blueprint input/output) per stage; it is what the playground and admin analytics read. |
| 5.6 | Retry copy claims a re-reserve that usually doesn't happen. | See §3. | Copy fix. |
| 5.7 | `image_screen` stamps `explicit: true` on non-explicit portraits. | See §2.d. | Sample + retune / repin the judge (audit §2.9 open question). |

**Expected result / definition of done per row.**

- **5.1** A freshly built card's `description` has ≥ 1 blank-line paragraph break
  and `mes_example` is `<START>` followed by alternating `{{user}}:` / `{{char}}:`
  lines, one per line. Done when: the zod refine exists and is unit-tested on a
  flat string (rejects) and a lined string (accepts); 3 new builds queried show
  `newlines > 0` in both fields; the chat prompt composer's example block renders
  the turns on separate lines.
- **5.2** ✅ The "tag from your angle" line is gone (it was incoherent once the
  angles became interior) and the tag ask is mood/genre/dynamic only. The
  2026-09-04 re-deal produced no tag naming an object, a time or a place.
  **Deliberately NOT done:** tags are still not validated against
  `community/tags.ts` — a closed taxonomy at deal time is its own decision, and
  the junk was coming from the instruction, not from the absence of a whitelist.
- **5.3** Covered by §4 DoD (idea reaches `_opening`/`_dialogue`).
- **5.4** ✅ `subjectTag` now maps "her"/"female"/"woman", "him"/"male"/"man" and
  "them"/"nonbinary" alongside she/he/they; "" still stays genderless-but-adult.
  Unit cases for all of them in `creator-deal.test.ts`. The gender reaches it via
  `identity.pronouns`, which now INHERITS the concept's locked gender (§1.2) —
  that made a separate gender-first parameter unnecessary plumbing.
  `probe:image-subject` not re-run (no render-path change).
- **5.5** Every build stage leaves an inspectable record. Done when: after one
  build, `select task, count(*) from llm_task_run where task like 'creator_build_%'`
  shows one row per stage (blueprint, profile, opening, greetings, dialogue,
  lore_entries) with `variables` and `output` populated, and the admin prompt
  analytics tab shows them.
- **5.6** Covered by §3 DoD (copy matches `retryBuildSection`).
- **5.7** Covered by §2 DoD (judge sample).

---

## 6. Suggested order of work

1. ~~§1 angles + gender field~~ — **DONE 2026-09-04** (with riders 5.2, 5.4).
   Results: benchmark doc §2026-09-04; re-run procedure: runbook §1a.
2. §3 retry wiring + copy (one prop, one line each).
3. ~~§4 register/pull-through block + blueprint `locked_elements`~~ — **DONE
   2026-09-05** as typed `register`/`frame`/`desire`/`presence` blocks (see §4 note).
4. §2 portrait tag derivation + default-model pin + look variety.
5. §5.1 newline refine, §5.5 run rows, §5.2 tags, §5.7 judge sample.

After each prompt change: `npm run typecheck && npm run lint`, then the creator
consistency runbook, then re-deal/build the four evidence ideas and re-run the
queries in §0.

## 7. Security note

The Langfuse keys for the reference project were pasted into a chat session on
2026-09-04. Rotate them if that project matters; this document deliberately
contains none.
