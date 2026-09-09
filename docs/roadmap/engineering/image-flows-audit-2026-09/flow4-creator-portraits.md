# Audit — Flows 4 / 4b / 5 / 9 (creator first portrait, portrait retry, portrait batch, creator build loop)

Scope: `src/lib/characters/creator-build.ts` (portrait parts), the five `…/cast/[memberRef]/{portrait,portraits,avatar,look,sections/[key]/retry}` routes + `…/cast` kick, `build-portrait-rail.tsx`, `build-ready.tsx`, `creator-cast.tsx`, `creator-build-panel.tsx`, `use-build-sheet.ts`, `startCreatorBuildLoop`, `creator_cast_member` / `creator_portrait_batch` schema, `images/visual-identity.ts`, the blueprint template, `render-tasks.ts` + `deliver.ts` (read only as the creator's callee), `scripts/creator-build-tests.ts`.
Every claim below was read in code; line numbers are from the working tree on 2026-09-09.

---

## Findings (ranked)

### HIGH

**H1. A handed-off portrait whose late attach throws is stuck `running` forever — no exit exists.**
`render-tasks.ts:331` marks the task `delivered` BEFORE `attachDeliveredBuildPortrait` runs (`:338-343`, wrapped in `.catch → reportError`). Inside `attachDeliveredBuildPortrait` (`creator-build.ts:2984-3008`) `applyImageAsAvatar` calls `updateCharacterCard(...)` (`library.ts:346`) which THROWS `CharacterEditConflict` on a CAS miss (`characters.ts:826`). Nothing catches it in `attachDeliveredBuildPortrait`, so `mergeSection("portrait","done")` and `settleLatePortrait` never run. The task row is already terminal, so the sweeper never retries; the member's `next_attempt_at` is NULL (`quiesce`, `:2060`) so the build loop never re-leases it; `retryBuildSection` refuses anything but `failed` (`:2335`). Result: portrait `running` forever → `buildHasWorkPending` true → the sheet polls every 3 s indefinitely, `buildIsWriting` hides every ✎/↻, and a build with all text done never flips `ready`.
*Failure scenario:* user rerolls `voice` (card write) in the same seconds the sweeper delivers the portrait → CAS conflict → member permanently draft. Unlike the in-pass path, there is no `serialized()` chain and no `finally` demote here.
*Fix shape:* catch in `attachDeliveredBuildPortrait`, land the section `done` regardless (the render exists), or re-read the card and retry the CAS once — and finish the task row AFTER attach.

**H2. Any section retry re-fires a failed FIRST portrait, platform-paid, without the user asking.**
`kickPortrait` (`:1637-1646`) skips only `done | running`; a `failed` portrait is re-rendered on every pass. `retryBuildSection` flips one section (`:2354`) and wakes the pass; the pass then re-runs every non-done runner (`runProfile` `:1747`, `runOpening`, `runVoice`, `runLore` all check only `done`/`running`) AND the portrait. With a deterministic failure (`screen_refused` on a pinned identity — same frozen seed `:2132`, same prompt) every text retry buys another platform render that fails identically. The comment at `:1677` ("its free retry re-runs only its own call(s)") is false for siblings.
*Failure scenario:* portrait refused by the screen; the user retries `story` three times → three more platform-paid renders of the refused image, three more screen calls, zero user cost. Bounded only by `BUILD_RATE_PER_DAY = 150`.

**H3. Portrait retry on a `screen_refused` portrait is a guaranteed waste — same seed, same prompt, no editable input.**
`retryBuildSection(…,"portrait")` accepts any `failed` (`:2335`); `runFirstPortrait` reuses the frozen `portraitSeed` + `portraitModelId` (`:2132-2148`); the look line is 409-locked when `visual` is pinned (`look/route.ts:44-49`); nothing re-mints the seed. The render is byte-deterministic modulo provider nondeterminism, so the refusal repeats. UI copy ("↻ try the portrait again", `build-ready.tsx:217`) invites it. Each tap = one platform render + one screen call, rate-limited to 6/min, 150/day (`:204-205`).
*Fix shape:* on `screen_refused` re-mint the seed, or route the user to the Studio instead of a retry.

### MEDIUM

**M1. Double platform render after a 5-min-old handoff (retention is 25 min).**
Handoff leaves the portrait `running` and `handedOff` is an in-memory Set (`:1512`, `:2175`). A text-section retry after `RUNNING_STALE_MS` (5 min, `:193`) re-leases the build; the dead-runner sweep (`:1591-1595`) sees `running` older than 5 min and resets it to `pending`; `kickPortrait` fires a second platform-paid render while the sweeper's task is still live (`TASK_RETENTION_MS = 25 min`, `render-tasks.ts:44`). Whichever lands second hits the `state === "done"` early-return (`:2991`) — the image row still exists (orphan in the gallery), and the platform paid twice. No DB marker says "a render task owns this section"; `image_render_task` is never consulted by the build.
*Failure scenario:* cold-start render handed off at t=0; user retries `lore` at t=6 min → second render.

**M2. Retry-navigates bug from the 2026-09-04 flaw list is still live on the CAST page.**
`creator-cast.tsx:250` passes `onChangePortrait={() => router.push(sheetHref)}`; `build-ready.tsx:211-217` binds the FAILED-state "↻ try the portrait again" button to that same prop. On `/ideas/<ref>/cast` the button navigates instead of retrying. The sheet page is correct (`creator-build-panel.tsx:274` → `sheet.retrySection("portrait")`). `sheet.retrySection` is available in `creator-cast.tsx` (used at `:221`, `:265`) — the fix is one prop.

**M3. Failed portrait-candidate load renders as "no portraits" (rule 7/13).**
`use-build-sheet.ts:227-229` destructures only `data` from the images query; `images: imageList?.images ?? []` (`:534`). The rail (`build-portrait-rail.tsx:93`) treats `images.length === 0` as the pre-render empty state and shows "⏳ rendering — included" / nothing. A 500 on `GET …/portraits` is indistinguishable from "not rendered yet"; the avatar tap has nothing to tap.

**M4. Avatar-apply 409 is swallowed silently on the sheet.**
`chooseAvatar` (`use-build-sheet.ts:453-458`) drops every 409 with no notice — that includes the route's real `conflict` (`avatar/route.ts:41-46`: card changed in another tab) and `applyImageAsAvatar`'s own `conflict` code. The ring does not move, nothing is said. The house rule from `creator-v2-slice-5-build-sheet` is "never swallow a 409"; the `orderPortraits` swallow is justified in a comment (`:404`), this one is not.

**M5. Member avatar route accepts ANY own image, and the studio then silently loses img2img.**
`avatar/route.ts:36` → `applyImageAsAvatar(userId, imageId, {characterLineageId})` → `findUserImage(userId, ref)` (`library.ts:307`) with no subject check, then `setMemberReferenceImage` (`:353`) points `reference_image_id` at it. Same-user only (not an IDOR), but a persona image or another character's render becomes this member's avatar + canonical reference. `resolveCanonicalReference` (`studio/turns.ts:165-167`) then fails the lineage match and returns null → every studio turn silently drops the default img2img. Product contract says "from the sheet's candidate rail"; the API does not enforce it.

**M6. Partial batch delivered (1 of 2) is reported as `done` with no signal to the user.**
`runPortraitBatch` (`:2794-2803`): `imageIds.length > 0 ? "done" : "failed"` when the second candidate fails with a non-retryable code. The wire (`portraitBatch: {status:"done", requested:2, delivered:1}`) is correct, but no surface reads `delivered < requested` on a `done` batch (`PortraitCandidateGrid` computes `inFlight` only for `queued`, `build-portrait-rail.tsx:151`). The user paid for one, got one, and the button re-arms as if nothing happened. `failure` is set on the row but never reaches the wire (`creatorPortraitBatchWireSchema` carries status/requested/delivered only, `getMemberDetail :2925`).

**M7. Late-delivered first portrait's COGS never reaches the build's settle.**
Documented at `:2978-2981` ("under-reports platform cost by one render"). The build settled at pass end with `money.costMicro` excluding the portrait; the `generated_image` row carries the cost but the ledger debit's `baseCostMicro` does not. Margin analytics for `creator_build` are systematically low by one render for every cold-start build — and cold starts are exactly the case the handoff was built for. Accepted-by-comment, but it is a drift in the money truth (`wallet_ledger is money truth`).

**M8. `updateBuildLook` writes through a plain UPDATE, not the CAS-guarded card path — and the look reaches an in-flight batch.**
`look/route.ts:8-13` documents the deviation (edit lands in the batch that leased before it). Only reachable for pre-visual (legacy) members, where `look` is free text ≤300 chars with NO content vocabulary (`:31`) that then goes verbatim into `portraitPrompt` (`:2262`). The screen is the only gate. Low blast radius today (every new member is pinned); flagged because the code path is still live and untested.

### LOW

**L1. `age_look` / `form` / `name` are untrusted text in the image prompt with no code-side vocabulary check.**
`visualIdentitySchema` (`visual-identity.ts:41-59`) bounds length only. The adult anchor is real: `subjectTag` (`:112-136`) is prepended deterministically and cannot be removed by the LLM. The blueprint template says "ALWAYS an unambiguous adult" (`tasks.ts:1745`, `:1760`) — prompt-only. `identity.age` on the card is free text with no ≥18 floor in code (`character-card.ts:68-71`; `creator-schema.ts:578` is `z.string().max(32)`; the `min(18)` at `:348` is the DEAL concept schema, not the blueprint). Built cards are never `moderateCardText`-screened (grep: no `card_screen` call in creator-build.ts); only publish screens them. Defense in depth is the image screen (`deliver.ts:70-84`, fail-closed, minor-axis refuse survives the downgrade). Recommendation: a cheap lexical guard on `age_look`/`form` (the `NON_BASELINE_BODY_MARKERS` pattern already exists at `:73-81`) to fail before spending a render.

**L2. `portraitGate` and `acquireImageSlot` are per-process.** Documented at `:239-241`. Two replicas double the burst. `numEnv` ✓.

**L3. `withPortraitSlot` is a 500 ms busy-poll with no ceiling** (`:244-255`). With 8 concurrent builds (`BUILD_MAX_CONCURRENT`, `:217`) and gate 2, the last portrait can wait 3 × 150 s before starting, inside a 15-min lease (`:166`) — plus `PORTRAIT_TIMEOUT_RETRIES`. Fits today; no guard says so.

**L4. `retryBuildSection` on a `refunded` build re-reserves the FULL flat price even when only the portrait is retried** (`:1601-1608`, `:2344-2350`). Then `settleOrRelease` (`:2020`) sees no landed TEXT section and refunds again — correct money, but a full-price hold is taken, a platform render fires, and the user is told "Add credit to finish this build" (`:2349`) for a free portrait. Confusing, not wrong.

**L5. In-pass avatar-apply conflict marks the portrait `failed: interrupted` although the render landed.** `runFirstPortrait` → `serialized(applyImageAsAvatar)` (`:2189-2192`); a `CharacterEditConflict` throws out (only `!applied.ok` is handled, `:2193`), the `.catch` at `:1642` swallows it, the `finally` sweep (`:1972-1979`) demotes to `interrupted`. The user sees "the portrait didn't render" (`build-ready.tsx:195`) and a retry buys a second platform render; the first sits in the rail unchosen.

**L6. `attachDeliveredBuildPortrait` / `failBuildPortrait` are not idempotent against each other.** Both early-return only on `done` (`:2991`, `:3017`). A sweeper tick that fails (`expired`) after a prior tick already delivered cannot happen on one row, but M1's second render can: render B lands `done`, then task A expires → `failBuildPortrait` sees `done` → returns. OK. Reverse order (A fails, B lands) → `failed` then `done` — fine. Noting: safe by luck of ordering, not by a version check.

**L7. Batch `busy`/`rate_limited` reschedule is correct (no hold taken — `generate.ts:256-287` rejects BEFORE the reserve at `:291`), but the attempt counter still increments per lease (`:2683`), so three consecutive "busy" answers = `stalled` → `failed` with nothing charged and nothing rendered, and the rail shows a plain failed batch with no retry-after hint.

### NIT

- `creator-build.ts` is 3 029 lines; `runBuild` alone is 509 lines (`:1482-1990`) with eight closures capturing `money`, `sections`, `blueprint`, `chain`, `handedOff`. Portrait, batch, retry, reroll, lore-restore, member-detail and money all share one module. God-module smell; the `serialized`/`mark` closures are why the late-attach path (H1) couldn't reuse the in-pass guarantees.
- `runDuePortraitBatches` leases at most ONE batch per call (`:2821-2826`) while `runDueCreatorBuilds` loops; a burst of batch taps drains at one per 5 s tick (each tap kicks its own, so in practice fine).
- `quiesce` is called with a no-op comment about a fixed bug (`:1573-1577`) — dead explanation.
- `docs/architecture/llm-tasks-and-flows.md:430` still documents `portraitPrompt` with "painterly lighting" — the code removed it (`:2258-2265` has no style words; `:2228` says so).

---

## Done correctly (evidence)

- **Money: one flat price, first portrait included, exactly once.** `platformPaid: true` skips reserve + rate bucket (`generate.ts:256`, `:291`); its COGS is added to `money.costMicro` (`:2185`) and rides the ONE settle (`:2024-2036`). Settle anchors on the first landed section (`:1537-1548`) so a crashed pass is finished by the reconciler. `settleOrRelease` counts only TEXT sections (`:2020`, reasoned) so a face-with-no-words refunds. Test: `creator-build-tests.ts:561-575` asserts one debit, `heldMicro === 0`, COGS ≥ image cost.
- **Batch money: user-paid per image, refund by construction.** Each candidate is an ordinary `generateImage` (`:2762-2779`) with its own reserve/settle; a failed one releases inside `recordRenderFailure` (`deliver.ts:322`). Test `:1358-1401` asserts 2 × price, one-in-flight 409, gallery 1+2, avatar untouched, failed batch refunded with `heldMicro === 0`.
- **Batch never touches the avatar** (`:2731-2734`, test `:1370-1374`). Avatar only via the tap route.
- **One live batch per member = partial unique index** (`creator.ts:407-409`) + `onConflictDoNothing` (`:2666`). Requested count frozen on the row (`:382`).
- **Lease discipline.** Builds: advisory-locked lease + `FOR UPDATE SKIP LOCKED` + per-user concurrency cap in the same statement (`:1405-1447`). Batches: `SKIP LOCKED` (`:2681-2702`). Route kicks + loop double-fire safely (`cast/route.ts:79-81`, `instrumentation-node.ts:401-405`).
- **Isolation.** Every route resolves `(userId, ideaRef, memberRef)` through `resolveCastMember` (`creator-store.ts:597-615`, inner-joined on both short ids). `readBuildRow`, `mergeSection`, `setCharge`, `quiesce`, `updateBuildLook` all filter `userId` (`:2303-2310`, `:960-967`, `:1998-2001`). Batch run re-reads the build under `batch.userId` (`:2737`). `listUserImages` is `userId`-scoped and drops `refuse` rows (`library.ts:65-70`). Tests `:1405-1421` cover detail/retry/reroll/batch/enqueue cross-user.
- **Ready gate = full card.** `flipReadyAndNotify` runs only when every text section is done AND the portrait is settled (`:1946-1951`); guarded `UPDATE … WHERE status='draft'` (`:2073-2084`) so the flip and `ready_at` happen once. A handed-off portrait keeps `running` so the member waits for the real verdict (`:2172-2181`). Test `:811-857`, `:859-944`.
- **Durable handoff is the right shape.** `durable: {origin:"creator_build", originRef: build.id}` (`:2166`), the sweeper delivers through the SAME `deliverRenderedImage` tail (`render-tasks.ts:322`), every non-delivery exit calls `failBuildPortrait` (`:349-356`), and `finally` skips `handedOff` sections (`:1975`). Test `:859-944` covers delivered and failed handoffs.
- **Subject anchoring is deterministic and format-aware.** `renderVisualIdentity` opens on `subjectTag` (`visual-identity.ts:151-156`), the LLM never touches the identity half; booru count tags are withheld from prose checkpoints (`:118-134`). Test `:510-545` asserts the opening tag, pinned hair, `form`, no booru tag on prose, no style tag.
- **Seed + model frozen once** (`:2119-2133`), recorded on the row; test `:552-559`. Batch candidates get fresh seeds deliberately (`:2773`).
- **Screen policy is fail-closed on the minor axis** and the downgrade is applied to the STORED verdict (`deliver.ts:70-84`); a refused portrait is `screen_refused` → section `failed`, never applied (`:2182-2185`). Refused rows never list (`library.ts:70`).
- **Price before spend on the batch button.** `portraitBatchMicro` is `null`, never 0, when unpriceable (`:2932-2940`); the button disarms on `null` and shows "price unavailable" (`build-portrait-rail.tsx:236-241`, `:281-285`).
- **Client cleanup (rule 12).** One `AbortController` set torn down on unmount (`use-build-sheet.ts:141-155`); `setActivity` cleared by an effect destructor (`:188-192`). Exactly ONE detail is polled (`:5-10`, `:160-176`); the poll predicate goes idle on stalled/refunded builds. Retry ALWAYS `mutateDetail()`s after the 202 (`:352-356`).
- **Wire shapes have one declaration** — `creatorBuildDetailWireSchema` is the server return type AND the client parser (`creator-schema.ts:934`, `use-build-sheet.ts:157-161`). Look PATCH body is zod'd with the 300 ceiling (`look/route.ts:31`); avatar body zod'd (`avatar/route.ts:25`). Retry section key validated against the closed list (`retry/route.ts:38`).
- **Env/flags/urls.** `numEnv` everywhere (`:204-217`, `:240`, `instrumentation-node.ts:387`); client paths via `castMemberPartApi`/`castSectionApi` (`use-build-sheet.ts:40`). No `!`, no `any`, no `eslint-disable` in creator-build.ts.
- **Failed-load states on the detail** are distinct (`creator-cast.tsx:210-218`, `creator-build-panel.tsx:78`).
- **Rate brake on free taps** (`buildTapAllowed`, `:1210-1226`) sits in the data layer, so a direct API call is bounded like a click; test `:1430-1470`.

---

## Test coverage — what `scripts/creator-build-tests.ts` asserts vs. not

Asserted: single render; avatar byte-copy; subject tag/visual/form in prompt; seed/model frozen; flat price once + COGS; ready-despite-failed-portrait; durable handoff delivered + failed; timeout-once in-pass retry; burst gate ≤2; batch 2/one-in-flight/refund/never-avatar/terminal row; cross-user for detail/retry/reroll/batch/enqueue; rate brake.

NOT asserted (each maps to a finding): late-attach exception leaving `running` (H1); a text retry re-firing a failed portrait (H2); `screen_refused` portrait + retry (H3 — `FAKE_SCREEN_MINOR` exists in `screen.ts:73` but is never used here); 5-min-stale handoff double render (M1); partial batch 1-of-2 (M6); busy/rate-limited reschedule and the stalled counter (L7); `expireStalePortraitBatches`; foreign-subject image on the member avatar route (M5); pre-visual look PATCH content path (M8); crash-resume double portrait.

---

## Out of scope, noted in passing
- Angle drift on the seed is a `creator-deal.ts` (text) concern, not a portrait one.
- `docs/architecture/llm-tasks-and-flows.md:430` prompt string is stale (see nits).
