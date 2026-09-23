# Cast page — UI/UX + bug audit (2026-09-16)

**Status: CLOSED 2026-09-17 — every finding shipped.** Session 5 (B10, B11, §3.6,
§3.7, §3.11) had never run; it shipped in Session 10, the independent
verification pass, which also fixed defects found in the earlier sessions' work
(execution doc → Session 10). Earlier status: Sessions 1–4 and 6–8 of
`cast-page-ux-audit-execution-sessions.md` landed: S1 retry works (B1 B2 B3 B12,
merge `3ab9b2cd1`), S2 one failure slot (B4 B6 B7 §3.8, `f7368b58a`), S3 the
Ready card as a character card (§3.1 §3.2 §3.3 §3.9 §3.10 B8, `a48a9e4a7`), S4
honest waiting (§3.4 §3.5, `ebadf5025`), S6 sheet rail cap + Radix restore menu
(B9, `17cc8a7d7`), S7 `ops:cast-sweep` + runbook (B5 and the B1/B12
populations, `6566ccec2`), and S8 the end-to-end verification (four
parallel review passes plus fixes: the sheet half of §3.4/B7, a late-start slow
timer, a dead portraits chip, a real-link workbench door, the 409 "still
working" notice, `ph-no-capture` on the cast card and lightbox, and a sweep
that never re-reserves a user's wallet; merge `190dea7ca`).
Still open: Session 5 (navigation + one poller), the staging/prod sweep run (S7), everything listed in §7, and the
execution doc's Leftover triage table. Original status line: *OPEN — no code
is fixed yet; the owner's three stuck rows were repaired by hand during the
audit (§8).* This is the working reference for the cast-page
rework. Every bug in §2 was confirmed against real rows in the dev database and/or
reproduced live in a browser; every UX finding in §3 was observed on rendered
screens, not inferred from code alone. Two real paid builds and one deal were run
on the QA account to film the page through every state (§1, §8). Findings that are
code-derived only are marked *(code-derived)*. Evidence screenshots live in
`cast-page-ux-audit-2026-09-16/` beside this file.

Scope: `/ideas/[ideaRef]/cast` (the cast page — the creator's finish line) and,
because the page delegates to it, the member sheet
`/ideas/[ideaRef]/cast/[memberRef]`, the ideas index `/ideas`, and the portrait
half of the build runner.

Related, and NOT duplicated here:
- `creator-flow-flaws-2026-09.md` §3 — the "retry navigates" bug (still open; re-confirmed below as B3).
- `image-flows-audit-2026-09/flow4-creator-portraits.md` — H1/H2/H3/M1/M2/M6/L4/L5/L7 (portrait runner correctness; M2 = B3 here).
- `docs/design_handoff_character_creator/README.md` — §05 Ready / §05b Cast, the visual spec this page implements.

---

## Contents

0. How the page works today · 1. Method · 2. Confirmed bugs B1–B13 · 3. UX
findings 3.1–3.11 · 4. Guidelines pass · 5. Rework order · 6. Evidence queries ·
7. Not verified · 8. DB changes made during the audit · 9. Browse-pass notes

Evidence screenshots (`cast-page-ux-audit-2026-09-16/`):

| File | Shows |
|---|---|
| `desktop-failed-both-layouts.png` | B4/B6 — draft card with inline retry + red "open the sheet", and Ready card with the navigating "↻ try the portrait again", on one screen (1280×900) |
| `mobile-failed-both-layouts.png` | Same two cards at 390×844 (§3.10) |
| `desktop-writing-identity-t9s.png` | §3.4 — a real build 9 s in: spinner slot, one amber pill |
| `desktop-parallel-wave-t21s.png` | §3.4 — 21 s in: five sections running at once, caption says "2 of 6" |
| `desktop-draft-while-portrait-renders-t25s.png` | §3.4 — every text pill green, slot says "· draft", caption "Draft — open the sheet to finish it." |
| `sheet-rail-40-candidates.png` | B9 — the member sheet with an uncapped 40-thumb portrait rail |

## 0. How the page works today (what every finding refers to)

Files:

| Concern | File |
|---|---|
| Page (server, gates inherited from `(app)/layout.tsx`) | `src/app/(app)/ideas/[ideaRef]/cast/(index)/page.tsx` (404 lookup in its `layout.tsx`, above the `loading.tsx` skeleton) |
| Cast page body (client) | `src/app/(app)/ideas/creator-cast.tsx` — `CreatorCast` → N × `CastMemberCard` → `BuildReady` (ready) or `WritingMemberBody` (draft) |
| Ready card (§05) | `src/app/(app)/ideas/build-ready.tsx` |
| Stage strip (pills + bar) | `src/components/creator/build-stage-strip.tsx` |
| Section chrome, `SectionFailed` retry | `src/app/(app)/ideas/build-section-card.tsx` |
| Portrait rail / candidate grid / `OrderPortraitsButton` | `src/app/(app)/ideas/build-portrait-rail.tsx` |
| Per-member state hook (poll + every mutation) | `src/app/(app)/ideas/use-build-sheet.ts` |
| Member sheet page (workbench) | `src/app/(app)/ideas/creator-build-panel.tsx` |
| Wire schemas + the two predicates | `src/lib/characters/creator-schema.ts` — `buildIsWriting` L367, `buildHasWorkPending` L402 |
| Build runner (portrait half) | `src/lib/characters/creator-build.ts` — `runFirstPortrait` L2173, `retryBuildSection` L2414, `batchModel` L2699, `kickPortrait` L1704 |
| Retry route | `src/app/api/ideas/[ideaRef]/cast/[memberRef]/sections/[key]/retry/route.ts` |

State model a card renders from (`creator_cast_member` row → detail wire):

```
status:   draft | ready            (ready = every TEXT section done AND portrait SETTLED — done OR failed)
sections: identity, description, personality, story, lore, voice, portrait
          each { state: pending|running|done|failed, error, at, ms }
charge:   null | held | settled | refunded
portrait_model_id, portrait_seed   (frozen on the row at first render)
```

Rendering rules in `creator-cast.tsx`:

- `CastMemberCard` (L191) mounts its own `useBuildSheet` → polls the member detail
  every 3 s while `buildHasWorkPending` is true. Until that detail lands it renders
  `WritingMemberBody` from the IDEA read's copy of the member (L205–228).
- `detail.status === "ready"` → `BuildReady` (L231); otherwise `WritingMemberBody` (L245).
- `WritingMemberBody` (L288): avatar `<img>` if `member.avatarPath`, else a dashed
  slot with "Writing {stage}…" / "! portrait failed" / "· draft" (L330–343); name,
  hook, `BuildStageStrip`, a caption (L360), `SectionFailed` for the first failed
  section (L364), and the "open the sheet" link (L366–377).
- `BuildReady`: portrait column (with hover-revealed candidate strip + "+2" tile,
  L131–177; failed state L179–218), name/hook + Publish (L231–263), first-message
  box via `MessageContent` (L269–286), Start chat (L288–296), Studio · Edit
  character · Lore tiles (L307–320).

Money: the build is a flat price (`CREATOR_BUILD_PRICE_MICRO`, first portrait
included, platform-paid). A section retry is FREE unless `charge` is
`null`/`refunded`, in which case it re-reserves the flat price
(`retryBuildSection` L2434–2461). "↻ 2 more" batches are user-paid per image.

---

## 1. Method

1. Read every file in the table above end to end, plus the retry/portrait routes.
2. Queried the dev DB for every member with a failed portrait or `draft` status
   (queries in §6).
3. Booted an isolated `next dev` (port 3030, `NEXT_DIST_DIR=.next-cast`), signed
   in as the QA account `nav-qa-step2@local.dev`, and drove
   `/ideas/ibnpzsd92afv/cast` with the gstack browse daemon at 1280×900 and
   390×844.
4. To see the failure states without spending money, two QA rows were flipped in
   SQL and restored afterwards (backup in the session scratchpad; both rows are
   back to `ready` / portrait `done`, verified; no `wallet_ledger` rows were
   written during the pass):
   - `5gn9kuw2naat` → portrait `failed / model_unavailable` (mirrors the owner's real row `42is2mndt38z`)
   - `n73vncrutcjr` → `status='draft'`, portrait `failed / generation_failed` (mirrors the owner's real row `y5mnuzhdqbwv`)
5. Ran the Web Interface Guidelines checklist (`web-design-guidelines` skill) over the files.
6. With spend approved: dealt 2 + 2 suggestions on the QA idea and built two of
   them for real (members `jx6ic4ukqfsy` "Rowan Mercier" and `abnmi9z7w3zy`
   "Irenya Bostwick"), polling the member detail API every few seconds while
   screenshotting the cast page — the timelines in §3.4/§3.5 come from that.
   Re-fired the owner's three stuck rows through the real build worker by
   flipping the portrait section to `pending` + `next_attempt_at = now` in SQL
   (what `retryBuildSection` does), then clearing `portrait_model_id` /
   `portrait_seed` to test the fix shapes (§2 B1, B12; results in §8).
7. Queried the local GlitchTip database (`loob-glitchtip-postgres`,
   `issue_events_issue`) to confirm which failures were and weren't reported.

---

## 2. Confirmed bugs

### B1. A build frozen to a retired image model can never render its portrait — retry fails again in <10 ms

**Symptom (owner-reported).** Casts built when the platform used a different image
model have a failed portrait; opening the cast and tapping retry fails again with no
message.

**Evidence.** Owner's row `42is2mndt38z` (admin@char.chat): `portrait_model_id = quick`,
`sections.portrait = {state: failed, error: model_unavailable, ms: 9}` stamped
2026-09-16 07:59 UTC (the owner's retry tap). Catalog at audit time (28 rows):
enabled = `lustify-v8`, `wai-illustrious` (venice), `realistic-v2`, `anime-soft-v2`
(runpod); every novita row including `quick` is disabled, as are the other runpod
and fal rows. So the stuck population is the rows frozen to `quick` (novita):
`42is2mndt38z` and `y5mnuzhdqbwv` in the owner's account, `5gn9kuw2naat` /
`n73vncrutcjr` in the QA account (their portraits already landed before the
switch, so only a retry would hit it).

Reproduced live on the QA row `5gn9kuw2naat` (frozen to `quick`): sheet retry →
`POST …/sections/portrait/retry` **202** → detail poll → portrait
`{state: failed, error: model_unavailable, ms: 7}`.

Control: the owner's other failed row `5mmkkahsb4z9` is frozen to `realistic-v2`
(runpod, enabled). Its original failure was `generation_failed` after 352 s (the
2026-09-07 cold-start incident). Re-fired through the worker during the audit it
rendered `done` in 79.9 s — a retry on an enabled model works; only the retired
model is unrecoverable.

**Fix-shape validated live.** Setting `portrait_model_id = NULL` on
`42is2mndt38z` and `y5mnuzhdqbwv` and re-firing made the mint branch run: both
picked `lustify-v8`. `y5mnuzhdqbwv` rendered in 8.0 s. `42is2mndt38z` then hit
B12 (seed ceiling) and rendered in 11.2 s after its seed was re-minted.

**Root cause.** `runFirstPortrait` (creator-build.ts L2173):
- L2188–2207 mint model+seed only when `portrait_model_id IS NULL`. On a retry the id
  already rides the row, so this branch is skipped.
- L2211 `resolveImageModel(build.portraitModelId)` returns `null` for a disabled or
  missing model (image-catalog.ts L428–432 — `m.enabled ? m : null`).
- L2213 `mark("portrait","failed","model_unavailable")` and return.

`retryBuildSection` (L2414) only flips the section to `pending` and wakes the pass;
nothing clears or re-picks the model. So the retry is deterministic failure.

Contrast: the "↻ 2 more" batch path `batchModel` (L2699–2707) DOES fall back to the
tier pick when the frozen model is gone. The first-portrait path does not.

**Fix shape.** In `runFirstPortrait`, when the frozen id resolves to null, fall back
to `pickStudioModel(settings.studioQuality, null)` and **re-freeze** the new id on the
row (same as the mint branch), then report (B2). Re-mint the seed too when it is
outside the new provider's ceiling (B12). Consider the same fallback in
`retryBuildSection` so a retry on a retired model is honest before the pass runs.
A catalog edit that disables a model should also be the moment to sweep
`creator_cast_member` rows still frozen to it (ops runbook item).

**Definition of done.**
- [x] `runFirstPortrait` re-picks + re-freezes when the frozen model is disabled/missing. — ✅ Session 1 (`a1fbdba1c`, `8689edf38`)
- [x] `scripts/creator-build-tests.ts`: freeze a member to a model id, disable it in the fake catalog, retry → portrait lands `done` on the fallback model; `portrait_model_id` updated. — ✅ Session 1 (`a1fbdba1c`, `8689edf38`)
- [x] Any remaining row frozen to a disabled model (§6 query 3) retries successfully after deploy. — ✅ Session 7: `npm run ops:cast-sweep -- --apply` re-fires them through `retryBuildSection` (suite: `sweep(apply)` in `creator-build-tests.ts`). Dev: 28 rows frozen to `quick`, all with portraits already done → no action. Staging/prod: not run (post-deploy runbook item, deployment.md §0).

### B2. `model_unavailable` on the first portrait is never reported (no GlitchTip event)

**Evidence.** Both `mark("portrait","failed","model_unavailable")` sites
(creator-build.ts L2192, L2213) return without `reportError`. The failure happens
BEFORE `generateImage`, so `recordRenderFailure` / the provider failure-watch never
see it either. During the live repro the dev server log contained no creator error
line, and the local GlitchTip issue list (`issue_events_issue`, ids 166–174)
contains no creator entry for either the owner's 07:59 tap or the audit's repros.
By contrast, the Venice 400 in B12 DID arrive as issue 174
(`upstream:images.generate status=n/a`), which proves the reporting path works for
failures that reach the provider seam. The owner's suspicion is correct.

A platform misconfiguration (a retired model still frozen on user rows) is being
recorded as a per-user failed section — invisible to ops.

**Fix shape.** `reportError("creator.build/portrait-model", new Error("model_unavailable"), { userId, memberId, modelId })`
at both sites (with the fallback from B1 this becomes a warning, not a failure).
The same gap exists for the batch path at L2728 / L2847 — `model_unavailable` there
is also silent.

- [x] Every `model_unavailable` write in creator-build.ts reports, with the frozen model id in the extras. — ✅ Session 1 (`a1fbdba1c`, `8689edf38`)

### B3. The Ready card's "↻ try the portrait again" navigates instead of retrying (still open)

**Evidence (live).** At 1280×900, clicking the button under the failed portrait
produced `GET /ideas/ibnpzsd92afv/cast/5gn9kuw2naat?_rsc=…` and no POST. URL
changed to the sheet.

**Cause.** build-ready.tsx L211–218 binds the button to `onChangePortrait`;
creator-cast.tsx L250 passes `onChangePortrait={() => router.push(sheetHref)}`.
`sheet.retrySection` is already available in `CastMemberCard`. Already documented
in `creator-flow-flaws-2026-09.md` §3 and flow4 audit M2; nothing shipped.

- [x] `BuildReady` gets `onRetryPortrait` wired to `sheet.retrySection("portrait")`; `onChangePortrait` stays a separate, honestly-labelled door. — ✅ Session 1 (`a1fbdba1c`, `8689edf38`)
- [x] `creator-cast.test.tsx`: failed portrait + tap → one POST to the portrait retry URL, `router.push` not called. — ✅ Session 1 (`a1fbdba1c`, `8689edf38`)

### B4. The retry control moves between two card layouts (the "jumping button")

**Evidence (live, both on one screen).** `desktop-failed-both-layouts.png` and
`mobile-failed-both-layouts.png` show both variants at once:

| Member state | What renders | Where the retry is | What it does |
|---|---|---|---|
| `ready`, portrait `failed` | `BuildReady` | Small violet pill UNDER the portrait ("↻ try the portrait again", build-ready.tsx L211) | Navigates to the sheet (B3) |
| `draft`, portrait `failed` | `WritingMemberBody` | Inline red sentence in the TEXT column ("couldn't write this — [↻ retry] free — the build price covers it", creator-cast.tsx L364) + a red "open the sheet →" button (L367) | Posts the retry (works) |

Same failure, two components, two positions, two behaviours. The user taps one,
navigates, comes back, taps the other. That is the reported experience.

**Fix shape.** ONE failure block component rendered in ONE slot of the card
regardless of `status`, naming the section that failed ("The portrait didn't
render"), carrying the one retry, and stating the cost honestly (free vs
re-reserves — see B7).

- [x] One `SectionFailed`-style block, one slot, both member states. — ✅ Session 2 (`ff4369c7b`, `46bfac152`)

### B5. A real `draft` row with every text section done is stuck unborn (data + gate bug)

**Evidence.** Owner's row `y5mnuzhdqbwv` (admin@char.chat): identity, description,
personality, story, lore, voice all `done`; portrait `failed / generation_failed`
at 2026-08-23 23:48 UTC; `status = draft`; `charge = settled`.

Under the current ready gate (creator-build.ts L2009–2011: every text section done
AND portrait settled either way) this member should be `ready`. The row predates or
straddled that ruling (owner ruling 2026-08-23, same day). Consequences today:

- `draft` = unborn → filtered out of `/characters` (`unbornLineageIds`), its chat
  URL 307s to the sheet, publish → not_found. The character is invisible and
  unchattable though fully written and paid for.
- On the cast page it renders as `WritingMemberBody` with all six pills green and
  the caption "A section couldn't be written." (B6).
- A portrait retry on it would only re-run the portrait; nothing re-evaluates the
  ready gate unless the portrait lands (`settleLatePortrait` / in-pass check).

**Validated live.** Re-firing the portrait on `y5mnuzhdqbwv` (with the model
cleared, B1) landed the render in 8 s and the row flipped to `ready` on its own —
the late-portrait path does re-run the gate. So the repair for this population is
"make the portrait retry work" (B1/B12), not a status write; a status-only sweep
is needed only for rows whose portrait is `failed` and will stay failed.

**Fix shape.** After B1/B12 ship, sweep: for every `draft` row with all text
sections done and portrait `failed`, retry the portrait (platform-paid, one
render each); anything still failed after that goes through `flipReadyAndNotify`
with the portrait left failed (the gate already allows it).

Dev count at audit time: **1 row** (`y5mnuzhdqbwv`), repaired by hand in §8.
Scripted form: `npm run ops:cast-sweep` (read-only report), then
`npm run ops:cast-sweep -- --apply` (retry via `retryBuildSection`, then
`flipReadyIfSettled` for what stays failed; non-zero exit = a row not repaired).

- [x] Sweep run against dev after B1/B12; count of affected rows recorded here (dev: 1 → repaired by hand in §8). — ✅ Session 7: read-only sweep 2026-09-17 lists 0 ready-gate drafts, 86 rows total, all "portrait done, no action".
- [x] `flipReadyAndNotify` (or a sibling) is callable for a settled-portrait row without a portrait event. — ✅ Session 7: exported `flipReadyIfSettled` (`91b3cab84`).

### B6. Failure copy contradicts the card

- Draft card caption (creator-cast.tsx L360): "A section couldn't be written." —
  shown while all six text pills are ✓ green (only the portrait failed, and the
  portrait is deliberately not a pill).
- Ready card failed slot (build-ready.tsx L192–199): "the portrait didn't render —
  nothing extra was charged / **tweak the look below** and render again" — there is
  no look line anywhere on the cast page; it lives on the sheet's rail.
- When the member already has an avatar (a previous render or batch pick), the
  failed state is invisible: the card shows the avatar and only a small
  "↻ try the portrait again" pill under it, with no sentence saying what failed
  (both QA rows in the pass had avatars; the owner's `42is2mndt38z` has one too).
- The sheet's refunded banner (creator-build-panel.tsx L154–166) says a retry
  "re-reserves the flat price"; `retryBuildSection` only re-reserves when `charge`
  is `null`/`refunded`. On a `settled` build (every case in this audit) it is free.
  Also flow4 L4.

- [x] Copy names the failed section; no reference to controls that aren't on the page; cost sentence derived from `charge`. — ✅ Session 2 (`ff4369c7b`, `46bfac152`)

### B7. A single malformed section object wipes the whole card into a fake "Draft" *(code-derived, triggered by the seed)*

`buildSectionsSchema` (creator-schema.ts L297) is `.catch({})`. One section missing
its required `at` (L280) makes the WHOLE `sections` parse fall back to `{}`. Observed
during the seed (a `{"state":"pending"}` without `at`): every pill dashed, bar
empty, caption "Draft — open the sheet to finish it.", polling stopped
(`buildIsWriting` false because `charge = settled`).

This is fragility rule 7 ("never swallow a load error into an empty product
state"): a corrupt row reads as an abandoned draft with an invitation to go finish
it. Low likelihood in the product (only the runner writes sections), but the
failure mode is silent and the copy is wrong.

- [x] Per-section `.catch` (drop one bad section, keep the rest) or surface a "couldn't read this build" state; never the draft costume. — ✅ Session 2 (`ff4369c7b`, `46bfac152`)
  **Sheet half — Session 8 (`35fe48041`, `4c9029240`):** the sheet's progress label still said "WRITING · ~1 MIN" and the lore card "queued" on a corrupt map; it now reads "couldn't read this build — reload" (`progressLabel` in creator-build-panel.tsx). The detail keeps polling an unreadable map (S2 leftover, deliberate).

### B8. Raw `{{user}}` in prose sections on the sheet

Personality on `5gn9kuw2naat` renders "He warms slowly toward the {{user}}". Only
the first message is templated (`applyTemplating`, build-ready.tsx L278). Prose
sections on the sheet (`BuildSectionCard`, build-section-card.tsx L285–293) print
the stored text verbatim. Two layers: the model wrote "the {{user}}" (prompt hygiene, see the
llm-prompt audit), and the sheet doesn't substitute. Any redesign that surfaces
description/personality on the cast card (§3.1) must template them the way the
first message is.

**Resolved — Session 3 (`75bbeb534`, `576f141bc`, `2c1ff740b`):** `BuildSectionCard` and `BuildVoiceCard` take a REQUIRED `template {char,user}` and DISPLAY `applyTemplating(text, …)`; ✎ still edits the stored text. The sheet page resolves the name with `resolveUserName` (persona → account name). The voice card had the same raw `{{user}}` (greetings + sample dialogue) — found in the live pass on `5gn9kuw2naat`, fixed in the same commit. The Ready card's description/opening go through the same call.

### B9. The sheet's portrait rail has no cap — the retry sits under every render ever made ✅ S6

`PortraitCandidateGrid` (build-portrait-rail.tsx L183–283) renders every image in
`images` ("every render kept" is the spec). The QA member had 40 candidates
(`sheet-rail-40-candidates.png`) → the rail was ~3 000 px tall and the failed-portrait `SectionFailed` (L145) rendered
BELOW all of them, at the bottom of the page. Cap the visible grid (e.g. 6 + "all
N in the Studio") and put state/actions ABOVE the grid.

**Resolved — Session 6 (`479c03b47`):** the grid shows at most `RAIL_VISIBLE_MAX`
(6) thumbs, current avatar first, then "all N in the Studio →" (`studioUrl`);
the failure block, batch notice, look line, "↻ 2 more" and "tweak the look"
render above it. Evidence: `s6-desk-rail.png`, `s6-phone-rail.png`,
`s6-desk-fail.png`, `s6-desk-studio.png` (the link lands in the Studio room,
14 thumbs + "+27" = 41).

### B10. Ideas index shows "open cast" for ideas with zero cast

`/ideas` rows "✓ 0 · cast 0" still render the `open cast` button
(ideas-index.tsx L172–178), which leads to an empty cast page with only the
"More suggestions" CTA. Three of four rows on the QA account are in this state.
Hide the button or label it "no cast yet — deal suggestions".

**Resolved — Session 10:** a row shows the "Cast" door (and "N ready · cast of
M") only when `castCount > 0`; otherwise "no cast yet — see suggestions" links
to the idea page. Live: 1 row with the door, 3 without. `ideas-index.test.tsx`.

### B11. An open cast page never learns about a member built elsewhere

**Evidence (live).** With `/ideas/ibnpzsd92afv/cast` open in the browser, a build
was started through the API. Screenshots at 2 s, 25 s and 35 s are pixel-identical
(two cards); the member existed and was `ready` by 35 s. A reload showed three
cards.

**Cause.** The idea read's `refreshInterval` (creator-cast.tsx L69–75) is a
function of the CACHED response: it polls only while `idea.dealing` or some
already-listed member has work pending. A member that isn't in the cached cast can
never make it poll, and `revalidateOnFocus` is false. In the product flow the page
is usually mounted AFTER the Build tap (fresh fetch), so this bites the second-tab
and "left it open" cases — but "the page never swaps on a poll" (header comment)
was meant as "no navigation", not "no new cards".

- [x] Poll (slowly) or revalidate on focus while the idea is not `dealing`; `test:client-cleanup` still green. — ✅ Session 10: the idea read revalidates on focus and idles at 15 s (`IDLE_POLL_MS`; SWR pauses it while hidden and tears it down on unmount). Live: a member moved into the idea in SQL appeared on the open page within one tick, no reload.

### B12. A frozen seed above the provider's ceiling makes every Venice render 400 — deterministically

**Evidence (live).** Owner's row `42is2mndt38z` carried `portrait_seed =
1412037747` (minted when the ceiling was `2**31-1`). Once its model fell back to
`lustify-v8` (venice), the render failed in 146 ms with
`Venice generate 400 … seed: Number must be less than or equal to 999999999`
(dev log; GlitchTip issue 174). `contract.ts` L38 unified `SEED_MAX` at
999 999 999 since, so NEW builds are fine (both QA builds rendered on venice), but
every row minted before that carries a seed the Venice arm cannot send. With the
seed frozen, retry repeats the 400 forever. Re-minting the seed
(`portrait_seed = NULL` → mint branch) rendered the same row in 11.2 s.

**Fix shape.** In the fallback of B1 (and, defensively, in `runFirstPortrait`
generally): if `portraitSeed > SEED_MAX`, re-mint. `remintPortraitSeed` (L2277)
already exists for `screen_refused`; reuse it. Do the same in
`enqueuePortraitBatch`'s per-candidate seeds if any path copies the frozen seed.

- [x] Seed clamp/re-mint on retry; test: frozen seed `2**31-2` + venice model → renders. — ✅ Session 1 (`a1fbdba1c`, `8689edf38`)

### B13. Aside — the suggestion deal runs at a negative margin *(billing, out of scope)* — ✅ RESOLVED 2026-09-17 (Session 9)

The deal during this audit raised GlitchTip issue 173
`payment-anomaly:negative-margin`: `chargedMicro 2100`, `baseCostMicro 2650`
(`baseCostEstimated: false`), `source: inference`, per suggestion. Each dealt
card loses $0.00055 at the current `priceMicro`. Not a cast-page issue; recorded
because the anomaly fired on the audit's own deal and the price is quoted on this
page ("Free to meet…" / "+ more · est.").

**Resolved — Session 9, 2026-09-17** (`5351d07a3`, merged `4764e62c4`). Cause:
the flat `SUGGESTION_PRICE_MICRO = 2100` was calibrated on 2026-08-12 on a
546-token prompt (688 µ/card). The prompt has since grown to ~2,375 tokens
(4.35×), and unpinned host routing spreads the per-card cost 4.8× (this deal:
Alibaba 2,650/2,347 µ, both under the 2,100 charge; the 4-card deal on Baidu
cost 537–593 µ). Output (113–155 tokens, `stop`) and the model (glm-5.2) were
unchanged, so neither the output cap nor a repin was the cause. Fix: every
dealt card is now charged through `managedChargeMicro` (provider cost × 3). Each
hold and the buttons' "est." come from one `dealCardQuote`
(`src/lib/characters/creator-deal-price.ts`). The flat constants are deleted
and `creator-deal-price.test.ts` guards against their return. Live check: one
card at 2,330+153 tokens on CoreWeave cost 2,141 µ and was charged 6,423 µ
(3.00×), with no new payment-anomaly in local GlitchTip.

---

## 3. UX findings on the cast page (rendered screens, 1280×900 and 390×844)

### 3.1 The character's description is unreachable (owner-reported, confirmed)

The Ready card shows: portrait, name, hook (13 px italic), the first message, and
three doors. Description, personality, scenario, tags, age/pronouns never appear on
the page. The library card (`/characters`) shows a description excerpt and tags;
the idea page shows the suggestion blurb; the sheet shows everything. The one page
whose job is "meet your cast" shows the least. The sheet door was removed from the
Ready card on purpose (build-ready.tsx header comment: "The workbench has NO door
here") — so from the cast page there is no path to the description except
"Edit character" (an editor, not a reader) or Start chat.

**Resolved — Session 3 (`75bbeb534`, `576f141bc`, `2c1ff740b`):** the card shows name · age/pronouns · tags · the description's first paragraph (templated; clamped to 5 lines with "read more" because the builder writes ONE long paragraph) · the opening line. No wire change — every field was already on `creatorBuildDetailWireSchema.character`.

**Follow-up — 2026-09-21 (owner-reported again: "no way to see the detail of the character").** Session 3 left the personality, the story and the full description with no seat anywhere on the page, and the sheet page (which shows every section) had no door since the "NO door" ruling — so an owner who asked for "sexual fetishes" saw a description that only hinted, while the five kinks the builder wrote sat in the personality paragraph, unreachable without Edit. Two fixes: (1) the card's "read more" now opens the REST OF THE SHEET in place — the full description, then "Personality" and "Story & scenario" under the sheet page's own labels (`build-ready-body.tsx`; same `aria-expanded`/`aria-controls` disclosure, `ph-no-capture`, templated), and the name is a link to the member's sheet page (a reader's door; Edit stays the one edit door). (2) `creator_build_profile`'s description spec now says the standing want and the kinks are NAMED in the description at any register above wholesome (`desire.want`/`desire.kinks`) — before, the spec sent them to the personality only ("the kinks and turn-ons as behaviour"), and the model obeyed. Guards: `creator-cast.test.tsx` ("read more opens the rest of the sheet", "the name is the door"), `creator-register.test.ts` ("the profile names the kinks in the DESCRIPTION"). Measured with a paired probe on the explicit chargen fixtures — see the leftover table in the execution-sessions doc for the numbers and the eval-judge caveat. **Same day, second half:** kinks / turn-ons / turn-offs are now CARD data (`data.extensions.desire`, born from the blueprint, editable in the editor) and render as `Into` / `Not into` chip rows on the cast card (always visible, above the opening line) and on the chat room's character sheet, from ONE component (`components/characters/desire-chips.tsx`); the composer states them to the model as a labelled block. Full write-up: `docs/architecture/prompts.md` § "The card's desire block". Note for anyone checking an EXISTING chat: a chat is pinned to the card version it started on, so a character edited after the fact shows the chips only in a NEW chat (the editor's own "Existing chats keep their version" rule).

**2026-09-22 — the idea sentence (§3.6 one vocabulary).** An idea was created whose stored sentence BEGAN with `from “…”`: the cast subtitle's decoration was real text, so copying the line to start a new idea carried it, and the cast page then read `from “from “…””`. Every surface that prints an idea's sentence (index rows, the idea page title, all three breadcrumbs, the cast subtitle) now goes through ONE component, `IdeaSentence` in `creator-states.tsx`: the quotes and the cast page's "from" are CSS pseudo-elements (painted, never in a selection — copy-and-edit is a real workflow and must yield the bare sentence), and `{{user}}` resolves to the persona name (the subtitle and crumbs used to print the placeholder literally). `userName` is a required prop down to each page, resolved server-side like the other creator pages. Stored ideas are untouched (verbatim and permanent by design). Guard: `creator-cast.test.tsx` "prints the idea's sentence templated and bare".

### 3.2 The first message owns the card (owner-reported, confirmed)

Desktop: the message box is the largest element in the card (≈ 610×165 px vs a
25 px name). Phone: it is ≈ 60 % of a 390×844 viewport in a 12.5 px font, in a
bordered box that reads like a textarea. The design rationale ("the make-or-break
artifact") is sound, but as the ONLY content it makes the card a wall of prose
with a name on top. Options that keep the intent: clamp to ~5 lines with "read
the opening", show one description paragraph above it, or a two-tab reader
(About / Opening line) inside the same box.

**Resolved — Session 3 (`75bbeb534`, `576f141bc`, `2c1ff740b`):** the bordered box is gone; the opening is a left-rule quote through `MessageContent`, clamped (~5 lines, max-height + fade) behind a "read the opening" disclosure (`aria-expanded`, no navigation), inside a `ph-no-capture` container.

### 3.3 Three equal-weight doors under the primary action (owner-reported, confirmed)

Studio · Edit character · Lore are equal-width tiles under Start chat
(build-ready.tsx L307–320).
- Lore is a deep link into the editor's lore section; it renders "Lore" with no
  count when the lorebook is empty (QA member: "No lore rows — this character
  travels light"), i.e. a door to nothing.
- Studio wears the generative accent while Edit is plain; nothing explains why one
  content door is violet.
- Studio already exists in the portrait lightbox ("✦ Generate more in the Studio",
  L113–120) — it is on the card twice.
Recommendation: one secondary "Edit" door (lore inside it, with the count as a
badge if > 0) and Studio only where images live (the portrait), so the row under
the CTA disappears and the CTA is alone.

**Resolved — Session 3 (`75bbeb534`, `576f141bc`, `2c1ff740b`):** ONE primary Start chat (a link styled as a button — no Link>Button nesting), then one quiet row: "Edit" with an "N lore" badge only when > 0, and a labelled "Publish…". The Lore and Studio tiles are deleted; Studio lives only in the portrait lightbox.

### 3.4 Portrait pending/draft placeholder is amber mono text in a dashed box (owner-reported, confirmed)

- Draft card: "· draft" in 12 px `text-warning` (creator-cast.tsx L342) — an amber
  literal in a dashed rectangle, with no motion, for however long the render takes.
- Ready card: "⏳ rendering — included, ~15s" in 10.5 px mono warning
  (build-ready.tsx L203). "~15s" is a promise the platform can't keep: memory
  records Runpod cold starts of 200–275 s and the 2026-09-07 incident of 352 s.
- The stage word ("Writing story…") only shows while a TEXT section runs; once
  text is done and only the portrait is pending, the slot shows "· draft" even
  though the description is ready and readable — exactly the owner's case.
  **Filmed on the real build of `abnmi9z7w3zy`** (screenshots
  `desktop-writing-identity-t9s.png`, `desktop-draft-while-portrait-renders-t25s.png`):

  | t (s) | API sections | Cast card shows |
  |---|---|---|
  | 2–13 | identity running, rest pending | spinner "Writing identity…", bar at the half-stage mark, Identity pill amber, caption "Writing their identity… 1 of 6" |
  | 17–21 | identity done; description/personality/story/lore/voice/portrait ALL running (the parallel wave) | "Writing identity…" for one more poll, then "Writing description…"; all five text pills amber with spinners at once (`desktop-parallel-wave-t21s.png`), caption "Writing their description… 2 of 6" — the "N of 6" counter assumes sequential stages and understates a wave where five run together |
  | 25–30 | every text section done, portrait running | **"· draft"** in the slot, all six pills green, bar 100 %, caption "Draft — open the sheet to finish it.", button "open the sheet — watch & edit →" |
  | 33 | ready, portrait done (Venice, 8–12 s) | page still "· draft" until the next 3 s poll, then the Ready card |

  So for the whole portrait render the card tells a user whose character is
  fully written that it is a draft they must go finish. On Runpod
  (`realistic-v2`) the same window was 80 s in this audit and 200–350 s in the
  incidents. Identity itself took 17 s here because the blueprint call's first
  attempt was schema-rejected and retried (dev log: "creator_build_blueprint
  produced no object … SCHEMA REJECTED a 3806-char body — retrying"); the card has
  no way to say that, it just sits on "Writing identity…".
Recommendation: a skeleton (shimmer over the 3:4 slot, the same `animate-pulse`
idiom `ShimmerLines` uses), a plain stage sentence ("Painting the portrait…"),
an elapsed timer that flips to "taking longer than usual — you can start chatting
meanwhile" past ~60 s, and NO duration promise. Honour `prefers-reduced-motion`
(globals.css L244 already has the media block; use `motion-reduce:animate-none`).

**Resolved — Session 4 (`a9dd33d9f`, `eaf8fd63c`):** a draft whose text is all done and whose
portrait is still coming shows a shimmering 3:4 slot saying "Painting the
portrait…", the caption "Written — the portrait is still painting. Read them on
the sheet meanwhile." and a "read their sheet →" door; "· draft" and "Draft —
open the sheet to finish it" now only appear on an abandoned draft. The stage
sentence names what is actually running ("Writing their story…", "Writing
description, story, lore…", "Writing 5 sections…"); the "N of 6" counter is
gone. After 60 s from the portrait section's `at`, the slot and caption say
"Taking longer than usual". The Ready card (a born character, e.g. a portrait
retry) adds "— you can start chatting meanwhile"; a draft cannot be chatted
with, so it only points to the sheet. No duration promise is left anywhere
("~15s" is also gone from the sheet rail). The one timer is cleared on unmount
(unit-tested). The shimmer carries `motion-reduce:animate-none`, and the
compiled `@media (prefers-reduced-motion: reduce)` rule was confirmed in the
live stylesheet (browse cannot emulate the media feature). Evidence:
`s4-desktop-painting-and-slow-ready.png` (draft at ~20 s + Ready at 90 s),
`s4-mobile-draft-painting-slow.png` (draft at 90 s, 390 px).

**Follow-ups — Session 8 (`a34969993`, `35fe48041`, `4c9029240`):** the sheet header's
"writing · ~1 min" duration promise is replaced by a derived label ("writing" /
"written · painting the portrait" / "stopped" / "draft"); the sheet rail says
"Painting the portrait…" (also over existing thumbs) instead of amber "⏳
rendering — included"; `useElapsedPast` now re-arms when the portrait's `at`
arrives already past 60 s (it stayed false forever, so a card could say
"Written — still painting" beside a slot saying "Taking longer than usual");
the "N portraits" chip is hidden when there is no avatar (the lightbox it opens
only exists with one — the S4 leftover).

### 3.5 Every load flashes the writing costume, and the page has no skeleton

`CreatorCast` renders a bare "Loading…" paragraph (creator-cast.tsx L122) until the
idea read lands; then each `CastMemberCard` renders `WritingMemberBody` from the
idea read's copy (L205–228) until its own detail arrives — so a READY member can
wear the draft body ("open the sheet — watch & edit →") for one round trip on
every visit. Measured: after `goto`, 12 consecutive DOM probes (~100 ms apart)
all read "Loading…" with zero cards, then the settled page had 3 Ready cards and
no "watch & edit" text — so the page-level "Loading…" lasts well over a second,
while the per-card flash is shorter than the probe interval (< 100 ms) if it
occurs at all. The user-visible problem is the bare "Loading…" string, not the
flash. Give the page a skeleton matching the card geometry (the idea read
includes `characterRef`/`status`, so the placeholder can pick the Ready
silhouette).

**Resolved — Session 4 (`a9dd33d9f`, `eaf8fd63c`):** the bare "Loading…" is replaced by
`CastPageSkeleton` (header + one Ready-shaped card), which is used by the client
while the idea read loads and by the new route `loading.tsx`. A ready member
whose detail hasn't landed renders `ReadyCardSkeleton` (name + avatar from the
idea read, shimmer for the rest), never the draft body. The page moved to
`cast/(index)/`, and its unknown-idea `notFound()` moved into
`cast/(index)/layout.tsx`, above the skeleton's Suspense boundary. Probed: an
unknown idea is still a real 404, an unknown member 404, signed out 307
(route-guard's loading/404 check passes). The route skeleton was confirmed in
the streamed SSR HTML only: dev does not prefetch, so a soft navigation never
showed it. Evidence: `s4-desktop-page-skeleton.png` (idea read held open),
`s4-desktop-ready-skeleton.png` (member details held open).

### 3.6 Breadcrumbs point the wrong way

- The cast page's only back link is "← New idea" → `/ideas/new`
  (creator-cast.tsx L133) — it LEAVES the idea. There is no link to this idea's
  page (`/ideas/<ref>`, where suggestions/build live) nor to the ideas index.
- The sheet says "← the cast"; the index says "open cast"; the idea page says
  nothing about the cast. Three surfaces, three vocabularies.
Recommendation: `Ideas › “a soft-spoken lighthouse keeper…” › Cast` as a real
breadcrumb, with the idea text linking to the idea page.

**Resolved — Session 10:** one `CreatorCrumbs` (creator-states.tsx) on the cast
page (Ideas › “idea” › Cast) and the sheet (… › Cast › name), all app-urls
links; the idea page links "Cast · N →" when it has members; one vocabulary
("Cast"). The load-failed state offers the idea and the index.

### 3.7 "More suggestions" throws you off the page

`dealMore` (creator-cast.tsx L87–108) deals, then `router.push(creatorIdeaUrl)`.
Verified live: the click posted `…/deal → 202` and the URL became
`/ideas/ibnpzsd92afv` (the idea page) with no confirmation. The most prominent
control on the page (violet pill, top-right, always visible) navigates away
without saying so, and its subtitle "Free to meet, $0.0495 to
bring one to life" (L417) uses different words and a different number from the
index's "+ more · est. $0.0084". Label the destination ("Deal more on the idea
page →") or deal in place.

**Resolved — Session 10 (labelled, not dealt in place):** the button is the ONE
`DealMoreLabel` ("＋ more · est. ✦ X", X = est. × cap) shared with the index and
the idea page (drift-guarded), captioned "N new suggestions, on the idea page ·
✦ build price to build one". "Free to meet" is gone — it was false: the tap
spends. Deal-in-place would duplicate the idea page's pick/Build bar.

### 3.8 Failed states are painted red like destructive actions

The draft card's "open the sheet →" turns red (creator-cast.tsx L372 — the
destructive palette) when a section failed, and the retry is a 12.5 px sentence
beside it. Red should mark the failure text, the way forward should be the
primary/violet affordance (colour law in the design README: red only at
destructive moments).

**Resolved — Session 2 (`46bfac152`):** the failure block's headline is the only
red; Retry is violet, the draft card's "open the sheet →" and the Ready card's
workbench door use the primary palette. Evidence:
`cast-page-ux-audit-2026-09-16/session2-desktop-one-slot.png`.

### 3.9 Portrait controls are hover-only on desktop

The candidate strip rides a scrim that is `opacity-0` until hover
(build-ready.tsx L144, L153); the only always-visible control is the "+2" tile,
which shows "n/a" when the batch price is null. On a mouse nothing invites
"choose a different portrait"; on touch the strip is always on but sits on top of
the artwork. "Change portrait" is a navigation to the sheet
(`onChangePortrait`). Either put a visible "N portraits ▸" chip under the
artwork or move the picker into the lightbox that already pages through them.

**Resolved — Session 3 (`75bbeb534`, `576f141bc`, `2c1ff740b`):** an always-visible "N portraits ›" chip under the artwork opens the lightbox, which is now the picker ("Use this portrait" / "✓ Current portrait" beside the Studio pill). The hover scrim + compact strip are deleted. The "+2" tile is ABSENT when the batch price is null (never "n/a") and no longer promises "~15s". Evidence: `cast-page-ux-audit-2026-09-16/session3-desktop-picker.png`.

**Superseded 2026-09-17 — the chip is now a STRIP (owner report: "the layout of
each card is ugly").** The chip solved discovery and created a layout hole: it
was narrower than the artwork and left-aligned under it, so the portrait column
ended on a ragged edge with **115–159px of empty card below it** (measured
across five members), and its mere presence changed the column's height (337px
with it, 293px without). The picker is now a full-width row of candidate tiles
under the artwork (`PortraitStrip` in `build-ready-portrait.tsx`): up to four
tiles at ONE fixed height, the live one ringed, the tail folded into a `+N`
tile that carries the count the chip used to. A tile opens the lightbox **on
that candidate** (`gallery.index`), so a pick is one tap instead of a tap plus
one "next" per candidate. The portrait column went 220px → 300px in the same
pass, which takes the prose column from ~100 to ~78 characters a line. Dead
space under a member with candidates: **0**. Suites: the three strip tests in
`creator-cast.test.tsx`.

**Follow-up 2026-09-17 — the "+2" wait was dishonest, and the bucket behind it
was mistuned.** Owner report: the same tap sometimes took ~10 s and sometimes
~90 s, with an identical-looking card either way. Measured off
`creator_portrait_batch` before any change: `attempts = 1` batches closed in
8–47 s (most recent: **8.2 s**, two `lustify-v8` renders), every `attempts = 2`
batch took **70–92 s**. The render was never slow; the wall clock was a penalty
box. Three findings, three fixes:

1. **The bucket was sized for single renders, not for a tap that makes two.**
   `CHAR_IMAGE_RATE_PER_MIN` defaulted to 5 and one "+2" is TWO renders, so a
   user got 2.5 taps a minute and the third parked the batch for the rest of the
   minute. Retuned to **20** (ten taps a minute — past anyone comparing
   portraits, nowhere near a script) in `images/generate.ts`,
   `.env.production.example` and `docker-compose.prod.yml`. `PER_DAY` stays 200
   and `CHAR_IMAGE_MAX_CONCURRENT` stays 16: the daily cap is the abuse ceiling
   and the wallet reserve (full price held before the provider is called) is the
   real spend brake. The minute window never was either.
2. **A park now says so.** `creator_portrait_batch.waiting`
   (`rate_limited | busy`, migration `0090`) is written when a pass reschedules
   behind a brake and cleared by the lease that next runs, so `next_attempt_at`
   is a "come back at" time instead of an ambiguous lease expiry. The wire
   (`creatorPortraitBatchWireSchema.waiting = { reason, sec }`) carries a
   server-computed countdown — the sheet already polls a queued batch, so no
   client ticker exists — and `waitingLabel()` in `build-portrait-rail.tsx` is
   the ONE sentence all three surfaces render: the Ready card's strip, the
   sheet rail's in-flight cells and the "+2" tile. Parked tiles stop pulsing and
   the spinner stops spinning; a wait that animates is the same lie as the word
   "rendering". Verified live at `CHAR_IMAGE_RATE_PER_MIN=1`: the tap delivered
   one candidate, then the card read "waiting ~60s — you've hit the per-minute
   render limit", counting down to ~26 s on the poll
   (`cast-page-ux-audit-2026-09-16/parked-batch-waiting.png`).
3. **Waiting no longer spends a `stalled` attempt.** `attempts` counts LEASES,
   and `MAX_BATCH_ATTEMPTS` declares a batch stalled — so four rate-limit parks
   used to kill a batch that had never failed a render. A brake park now gives
   the lease's increment back; `BATCH_STALE_MS` (30 min) is the loop bound.

Re-render scope was already correct and is now pinned by a test: `remaining =
requested − delivered − in-flight` is recomputed from the re-read row on every
lease, so a park re-renders only the blocked candidate and never re-charges the
sibling that landed (measured: 2 renders, 2 debits of $0.03 across a park).

**Not changed: `BATCH_LEASE_MS` (5 min)** and **the build path**. The lease is
crash recovery, not a retry delay — shortening it buys nothing (a park sets its
own short `next_attempt_at`) and risks a double-pay, because
`countLiveRenderTasks` only sees a render once the provider has issued a job id.
What makes it feel like a stall is dev-only: a file save hot-reloads and kills
the floating `runDuePortraitBatches()` the portrait route kicks. Build portraits
are `platformPaid: true`, and the bucket check is `if (!input.platformPaid)`, so
they never touch it; `runDueCreatorBuilds` is a serial `for(;;)`, so dealing and
building 8 characters is not throttled by this limit and never was. Verified by
building 2 characters with the per-minute bucket held saturated: both portraits
landed and the user's `image_generate` bucket recorded zero hits.

Suites: `batch-parked:` in `scripts/creator-build-tests.ts` (park scope, money,
the `waiting` row, the attempt give-back, the wire), the parked-state tests in
`build-portrait-rail.test.tsx`, and the body-supplied-`platformPaid` pin in
`scripts/image-tests.ts`.

### 3.10 Phone layout (`mobile-failed-both-layouts.png`, 390×844)

- Cast page: Start chat is a full screen below the fold on a phone (the message
  box scrolls first); the sheet has a sticky CTA bar, the cast page does not.
- Publish is icon-only (upload icon) at the name's right, with no label or
  tooltip on touch.
- The retry sentence wraps into a four-line column ("free — / the / build / price
  / covers it") next to the pill at 390 px (creator-cast.tsx L364 via
  `SectionFailed`).
- The portrait column is 1/3 width so a 3:4 image is ~110 px tall — smaller
  than the name block beside it.

**Resolved — Session 3 (`75bbeb534`, `576f141bc`, `2c1ff740b`) for the Ready card:** Start chat is a sticky bar above the tab bar (the sheet's idiom), named per card on a phone ("Start chat with Sander →") because two bars can be on screen at a card boundary; Publish has a visible label; the portrait is half the header row (136×182 px at 390) and the prose runs full width under it. The retry-sentence wrap was closed in Session 2. Evidence: `session3-phone-card-sticky-cta.png`, `session3-phone-card-boundary.png`, error path `session3-phone-detail-500.png`.

### 3.11 Cast page polling cost *(code-derived)*

N cards × (detail poll every 3 s + portraits list refetch on every state change)
while anything is pending, plus the idea read. Fine for a cast of 2; a cast of 8
is 8 detail polls every 3 s for the whole build. Not user-visible, but the
redesign should keep one poller per page (the idea read already carries
`sections`/`charge` per member) and fetch a detail only for the card in view or on
expand.

**Resolved — Session 10:** ONE poller. The cast page's idea read
(`ideaWatchApi`, `?watch=1`) drives every draft card and is the watch heartbeat
(`watchIdeaCast` stamps the idea's DRAFT members, owner-scoped; suite-tested incl.
cross-user). `useBuildSheet` has a card mode: a draft card requests no detail, a
ready card reads its detail once and again only when the idea read says it
moved; its only timer is a portrait batch it ordered. Measured live, 5-member
cast: idle 20 s = 2 idea GETs, 0 detail GETs; during a real retry = 1 POST, 4
idea GETs, 3 detail re-reads.

---

## 4. Web Interface Guidelines pass (file:line)

```
## src/app/(app)/ideas/creator-cast.tsx
creator-cast.tsx:314 - <img> without width/height (CLS when the avatar lands)  ✅ S4
creator-cast.tsx:122 - "Loading…" text, no skeleton; page has no loading.tsx  ✅ S4
creator-cast.tsx:372 - destructive palette on a non-destructive navigation ("open the sheet")  ✅ S2
creator-cast.tsx:133 - back link leaves the idea (IDEA_NEW_PATH), no breadcrumb to /ideas/<ref>  ✅ S10

## src/app/(app)/ideas/build-ready.tsx
build-ready.tsx:144,153 - candidate strip hover-only on fine pointers (no visible affordance)  ✅ S3
build-ready.tsx:203 - loading copy promises a duration ("~15s")  ✅ S3
build-ready.tsx:214 - button labelled "try … again" performs navigation (B3)  ✅ S1 (retry in place) + S8 (the workbench door is a real <Link>)
build-ready.tsx:244 - Publish icon-only on phone: aria-label present ✓, no visible label/tooltip  ✅ S3
build-ready.tsx:307 - three equal secondary doors under the primary CTA (hierarchy)  ✅ S3

## src/app/(app)/ideas/build-section-card.tsx
build-section-card.tsx:99-114 - hand-rolled popover for "restore previous": no Escape, no outside-click close, not the repo's Radix ui/dropdown-menu (memory: "the ONE menu")  ✅ S6

## src/app/(app)/ideas/build-portrait-rail.tsx
build-portrait-rail.tsx:34,257 - <img> without width/height  ✅ S6
build-portrait-rail.tsx:183 - unbounded grid (40 thumbs observed); actions below it (L145)  ✅ S6

## src/components/creator/build-stage-strip.tsx
✓ pass (progressbar has aria-*, icons aria-hidden, reduced-motion via global block)
  S8 correction: there is NO global reduced-motion block (globals.css:244 is inside
  `@utility animate-aura`). The spinner/bar transition are unguarded (nit, triaged);
  pill state was colour-only for screen readers — ✅ S8 (sr-only state word)
```

Not failing but worth knowing: the Start chat `<Link>` wraps a `<Button>`
(nested interactive: link > button) in both build-ready.tsx L288 and
creator-build-panel.tsx — works, but assistive tech announces two controls.
**Resolved for build-ready.tsx — Session 3 (`2c1ff740b`):** Start chat is a `<Link>` wearing `buttonVariants`. **Resolved for the sheet's bottom bar — Session 8 (`35fe48041`).**

---

## 5. Recommended shape of the rework (for the plan session)

Ordered by user impact ÷ effort. Items 1–2 are bug fixes and can ship before any
redesign.

1. **Make retry work.** B1 fallback + re-freeze, B12 seed re-mint, B2 reporting,
   B3 one-prop fix, B5 sweep (retry-then-flip). Dev rows are already repaired;
   prod/staging rows need the §6 queries run after deploy.
2. **One failure block, one slot.** B4 + B6: a single component (portrait or text
   section), rendered in the same place on both card states, naming the section,
   with the one retry and a cost sentence derived from `charge`.
3. **Ready card as a character card, not a chat teaser.** Portrait (with the
   visible candidate strip under it — a chip until 2026-09-17, see §3.9) ·
   name, age/pronouns, tags · one description paragraph
   (templated) · the opening line clamped with "read the opening" · ONE primary
   Start chat (sticky on phone) · one "Edit" door (lore inside, count badge) ·
   Publish in the card's ⋯ menu or kept top-right with a label. Studio only on
   the portrait.
4. **Honest waiting.** Skeleton + stage sentence + elapsed threshold, no
   "~15s"; the description is readable while the portrait renders (it is, today
   the copy just says "draft").
5. **Navigation.** Breadcrumb to the idea, "More suggestions" says where it goes
   (or deals in place), B10 on the index, B11 revalidation, one price vocabulary.
6. **Sheet rail cap** (B9) and templating of prose sections (B8) when they surface
   on the card.

Tests to extend: `creator-cast.test.tsx` (failed portrait on both card states →
retry POST, no navigation; ready flash on load), `creator-build-tests.ts`
(retired-model fallback; ready sweep over a settled-portrait draft),
`test:route-guard` unaffected (no new routes).

---

## 6. Re-runnable evidence queries

`psql` is not on the host; run inside the container:
`docker exec char-postgres psql -U char -d char -Atc "<sql>"`.

The third and fourth queries below and the B12 query are scripted as
`npm run ops:cast-sweep` (read-only; `-- --apply` repairs — B5 fix shape).

```sql
-- Every member with a failed portrait or still draft, with the frozen model
select m.short_id, m.status, m.charge, m.portrait_model_id,
       m.sections->'portrait' as portrait, u.email, to_timestamp(m.updated_at/1000)
from creator_cast_member m join "user" u on u.id = m.user_id
where m.sections->'portrait'->>'state' = 'failed' or m.status = 'draft'
order by m.updated_at desc;

-- Which image models are enabled right now (the catalog is one JSON doc)
select x->>'id' as id, x->>'enabled' as enabled
from image_catalog, jsonb_array_elements(data->'catalog') x;

-- Members frozen to a model that is no longer enabled (B1 population)
select m.short_id, m.status, m.portrait_model_id, m.sections->'portrait'->>'state' as portrait
from creator_cast_member m
where m.portrait_model_id is not null
  and m.portrait_model_id not in (
    select x->>'id' from image_catalog, jsonb_array_elements(data->'catalog') x
    where (x->>'enabled')::boolean);

-- Draft rows that satisfy the ready gate (B5 population)
select m.short_id, u.email, m.charge, m.sections->'portrait'->>'state' as portrait
from creator_cast_member m join "user" u on u.id = m.user_id
where m.status = 'draft'
  and (select bool_and(m.sections->s->>'state' = 'done')
       from unnest(array['identity','description','personality','story','lore','voice']) s)
  and m.sections->'portrait'->>'state' in ('done','failed');
```

Results at audit START (2026-09-16, before the §8 repairs):

| Query | Rows |
|---|---|
| failed portrait or draft | `42is2mndt38z` (ready, quick, model_unavailable), `5mmkkahsb4z9` (ready, realistic-v2, generation_failed), `y5mnuzhdqbwv` (draft, quick, generation_failed), `viscastabzzz` (seed fixture, empty) |
| enabled models | `lustify-v8`, `wai-illustrious` (venice), `realistic-v2`, `anime-soft-v2` (runpod) — 4 of 28 |
| frozen to a disabled model | `42is2mndt38z`, `y5mnuzhdqbwv`, `5gn9kuw2naat`, `n73vncrutcjr` (all `quick`) |
| B5 population | `y5mnuzhdqbwv` |

After §8 the first and fourth queries return only `viscastabzzz` and the two QA
`quick` rows (whose portraits are done, so nothing re-renders unless retried).

**Correction (Session 7, 2026-09-17).** The "frozen to a disabled model" row above
undercounted: on dev the query returns **28** rows (26 admin + 2 QA, all `quick`,
created 2026-08-19…08-24), and the B12 query returns **74** rows (58 on
`realistic-v2`). Every one has its portrait `done`, so the sweep reports them as
"portrait done, no action" — they only matter if someone retries or rerolls.

```sql
-- B12 population: frozen seeds the Venice arm cannot send
select short_id, portrait_model_id, portrait_seed
from creator_cast_member where portrait_seed > 999999999;
```

---

## 7. What was NOT verified

- The per-card ready→draft flash (§3.5): not caught at ~100 ms probe resolution;
  treated as sub-perceptual.
- The cold-start portrait wait on the CAST page was not filmed end to end: the
  creator's tier pick lands on `lustify-v8` (Venice, 8–12 s), so the "· draft
  while rendering" window was ~10 s on screen; the 80 s Runpod render
  (`5mmkkahsb4z9`) was observed via the DB only.
- The admin account's own pages were never opened in a browser (2FA-gated
  session not minted); its rows were driven through the worker and read back in
  SQL.
- "↻ 2 more" (user-paid batch) and the avatar-pick tap were not exercised in this
  pass (covered by the 2026-08-19 real-money pass, see memory
  `creator-cast-member-domain`).
- ✅ Session 10 verified live what S8 could not: an ACCEPTED retry that renders
  (`5gn9kuw2naat` seeded to `quick` + seed 1412037747 → one POST 202 → re-frozen
  to `lustify-v8`, seed re-minted, done in 8.3 s) and "＋ more" (a real 4-card
  deal, all `provider_cost` basis, no stranded hold).
- Session 8 (2026-09-17) additionally could not verify: an ACCEPTED retry
  that renders (every live tap was pre-refused with a far `next_attempt_at`, no
  spend); "More suggestions" (a paid deal); a successful restore save (only the
  request); touch sizes and reduced motion under emulation (not on the browse
  CDP allowlist); a live painting window on the real build (the Venice portrait
  landed at 23 s, before the text at 27 s — states were seeded instead).
- The Runpod arm's seed ceiling (`runpod.ts` L180 draws against the shared
  `SEED_MAX` for `-1` only) was not tested with an oversize frozen seed; B12 is
  proven for Venice.

## 8. Changes made to the dev database during the audit (2026-09-16)

Owner's account (`admin@char.chat`) — three stuck rows REPAIRED by re-firing the
portrait through the real worker (each one platform-paid render):

| Row | Before | What was done | After |
|---|---|---|---|
| `5mmkkahsb4z9` | ready, `realistic-v2`, portrait failed `generation_failed` (352 s, 2026-09-07) | portrait → pending + due | ready, portrait **done** in 79.9 s on `realistic-v2` (runpod); avatar applied |
| `y5mnuzhdqbwv` | **draft**, `quick`, portrait failed `generation_failed` (2026-08-23) | `portrait_model_id = NULL`, portrait → pending + due | **ready**, `lustify-v8`, portrait done in 8.0 s; now visible in the library and chattable |
| `42is2mndt38z` | ready, `quick`, seed 1412037747, portrait failed `model_unavailable` | `portrait_model_id = NULL` → failed on Venice seed ceiling (B12) → `portrait_seed = NULL`, re-fired | ready, `lustify-v8`, seed 622193415, portrait done in 11.2 s |

QA account (`nav-qa-step2@local.dev`, idea `ibnpzsd92afv`):
- 2 + 4 suggestions dealt (Rowan Mercier `2qpekbs9rspa` and Irenya Bostwick
  `eyhp4badfqdg` from an API deal with `count: 2`; four more from the
  "More suggestions" click in §3.7, which deals the cap of 4).
- 2 members built and left in place: `jx6ic4ukqfsy` (Rowan Mercier),
  `abnmi9z7w3zy` (Irenya Bostwick) — both ready, portraits on `lustify-v8`.
- `5gn9kuw2naat` / `n73vncrutcjr` were flipped to failure states for
  screenshots and restored to their original `ready` / portrait `done` rows.
- Spend (wallet_ledger): $0.1116 = 6 × $0.0021 suggestions + 2 × $0.0495 builds;
  balance $10.26 → ~$10.15.

GlitchTip (local): issues 173 (`payment-anomaly:negative-margin`, B13) and 174
(`upstream:images.generate status=n/a`, the B12 Venice 400) were created by the
audit's own traffic.

## 9. Browse-pass notes for the next session

- Isolated server: `NEXT_DIST_DIR=.next-cast npx next dev -p 3030`, drive at
  `http://localhost:3030` (not 127.0.0.1); `git checkout tsconfig.json` and
  `rm -rf .next-cast` afterwards.
- Sign-in via curl to `/api/auth/sign-in/email`, then one browse `chain` per
  check: `goto /login` → `cookie char.session_token=…` → `cookie char_consent=1`
  → the real URL. The Discord nudge opens on first paint of the cast page; click
  "Maybe later" before anything else.
- To seed a failure state, write the FULL section object
  (`{"state":…,"error":…,"at":<ms>}`) — omitting `at` triggers B7 and the card
  reads as an abandoned draft. Restore rows from a backup taken with
  `select short_id, status, sections::text …`.
- Retry evidence: `network --clear` → click → wait 6 s → `network`; the runner's
  verdict lands in `sections.portrait` within one worker tick (5 s).
