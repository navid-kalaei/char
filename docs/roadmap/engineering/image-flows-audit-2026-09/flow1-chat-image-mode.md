# Audit — Flow 1 (chat image mode) + Flow 6 (raw `POST /api/images`) + shared client hook

Scope: `src/app/chats/[id]/chat-image-mode.tsx` (+ test, incl. uncommitted diff),
`src/components/images/use-image-generation.ts`, `src/components/images/image-settings.tsx`,
`src/app/api/images/route.ts`, `src/app/api/images/tasks/[ref]/route.ts`, the three doors
(composer ✨ / filmstrip ✨ / reply "Visualize"), the `image_prompt_from_scene` wand, the
result card, masking, and the wire schemas. The shared server seam (`generateImage`,
`render.ts`, `render-tasks.ts`, `deliver.ts`, `screen.ts`) is read only to judge how this
flow calls it.

`npx vitest run src/app/chats/[id]/chat-image-mode.test.tsx` → 18/18 pass (with the
uncommitted grid-column change).

---

## Findings (severity-ordered)

### M1 · medium · Per-user rate limit is TOCTOU — the UI's own fan-out bypasses it
`src/lib/rate-limit.ts:125-148` is delete → `SELECT COUNT` → `INSERT`, three statements, no
transaction, no lock. `generate()` in `use-image-generation.ts:252` fires `count` (up to 10)
requests in the same tick; all ten reach `checkRateLimit` at `generate.ts:257` concurrently,
all read `minute < 5`, all insert. `CHAR_IMAGE_RATE_PER_MIN=5` is therefore not enforced
against the one caller that matters (a press of 10), and the 200/day ceiling is equally soft
under a scripted burst. The wallet reserve (`generate.ts:292`) and the global slot
(`generate.ts:275`) still cap money and load, so this is a brake failure, not a money hole —
but the spec (§5 "a click spends money") and `scripts/image-tests.ts:1013-1015` both treat it
as a real gate, and the test only exercises it sequentially.
Failure: 10-image press, PER_MIN=5 → 10 renders in one minute; a scripted client bursts 500
in a second against a 200/day cap. Also: DB error → `ok:true` (`rate-limit.ts:149-151`),
fail-open by design, worth knowing. (Shared lib — flag to the seam auditor; the fix is one
`INSERT … WHERE (SELECT COUNT…) < n` or an advisory lock, not a client change.)

### M2 · medium · Refused renders cost the platform, not the user — and nothing counts them
`generate.ts` header (lines 17-21) + `image-tests.ts:160-172` confirm: an apparent-minor
refusal refunds the user in full, purges bytes, keeps the row. The provider COGS is eaten by
the platform. There is no per-user refusal counter or strike (grep `screen_refused` in
`src/lib` → only routing/mapping sites, no policy). Combined with M1 the daily loss per user
is unbounded; even without M1 it is 200 × COGS/day at zero cost to the abuser, and the
"abuse trail" row is never read by anything automatic. Failure: a user loops
prompts that will be refused; every one is a free provider call for them.

### M3 · medium · `negative` on `POST /api/images` is a steering lever no in-app client uses
`route.ts:61` accepts a 2 000-char user negative; `generate.ts:329` appends it AFTER the
catalog default (`[model.negativeDefault, input.negative]`), so it cannot remove a safety
negative — but a negative steers as hard as a positive, and "adult, mature, woman" in the
negative pushes directly at the ONE refusal axis. Neither the chat bar nor the avatar modal
sends it (grep `negative` under `src/components/images`, `src/app/chats`,
`src/components/studio` → only a test file); the studio has its own route. It exists only
for the raw contract and the HTTP suites. The screen is fail-closed so it is not a bypass,
but it is attack surface with no product behind it. Ponytail: delete the field (and `seed`,
same story) from the public route, or accept it knowingly.

### L1 · low · "Try again" on a short card silently clears the failure when no model is loaded
`chat-image-mode.tsx:464-468`: `onRetryFailed` calls `clearFailed(b.key)` THEN `fire(...)`;
`fire` (line 317) returns early on `!model`. "Another" is gated by `canGenerate`
(line 887) but the `GenerationFailed` retry button is not. Failure: roster still loading /
`rosterError` → user taps Try again → the "1 of 2 didn't arrive" alert vanishes, nothing is
fired, no message. Order the calls (fire first, clear on success) or gate the button.

### L2 · low · Chat switch leaves phantom "arriving" tiles in the new chat's filmstrip
`reset()` (line 509-515) clears `batches` but not the hook's `pending` map; `pendingTotal`
(line 483) is fed to `GalleryFilmstrip pending=` (`chat-panel.tsx:671`). An in-flight
generation from chat A keeps a skeleton tile in chat B's filmstrip until it settles, then
`onGenerated()` refreshes B's gallery for an image that landed in A's library. The test at
`chat-image-mode.test.tsx:250` covers the CARD half of this (late delivery can't land in the
new card) but not the filmstrip count. Fix: `generate` per-chat tag prefix + drop on reset,
or abort on reset (the server keeps rendering and billing either way — that part is fine and
documented at line 208-209).

### L3 · low · Esc in the lightbox also exits image mode
`chat-image-mode.tsx:396-403` listens for Escape on `document` guarded only by
`!modelOpen`. `ImageLightbox` uses `useDialogChrome` which also listens on `document`
(`use-dialog-chrome.ts:72-75, 93`), no `stopPropagation` either side. Card open + bar active
→ open a tile → Esc → lightbox closes AND the bar flips back to chat. `chat-panel.tsx:425-428`
already solved this for zen mode with a `[role="dialog"]` query; the bar's handler should use
the same guard.

### L4 · low · Two `localStorage` reads skip rule 4
`chat-image-mode.tsx:232-237`: `useLocalStorage<number>(GEN_COUNT_KEY)` and
`<boolean>(COACH_SEEN_KEY)` trust the stored JSON. `image-settings.ts:23-38` does it right
(`clampCount`). A stored `"x"` makes `generations` a string: `>= 3` never true (label never
collapses), `=== 0` never true (coach mark never shows), `n + 1` → `"x1"`. Cosmetic, but it
is exactly the class rule 4 names, three lines from a correct example.

### L5 · low · The 202 poll fabricates fields the type promises
`use-image-generation.ts:66` returns `{ hash: "", explicit: false, verdict: "allow" }` for a
task-delivered image because `ImageTaskResponseSchema` (`validators.ts:451-455`) carries only
`id`+`url`. The chat card reads neither; `image-studio.tsx:71` types `StudioImage` with
`explicit` but never reads it. Nothing breaks today; the next consumer that blurs on
`explicit` will silently show an explicit task-delivered image unblurred. Either make the
task read return the full delivered shape (it has the row — `render-tasks.ts:155-162` already
joins `generated_image`) or narrow the hook's return type to `{id,url}`.

### L6 · low · Request body shape is hand-typed on both ends (rule 11)
`route.ts:44-63` `BodySchema` is the only declaration; the client sends a literal
`{ modelId: model.id, subject, prompt }` (`use-image-generation.ts:166`) and hand-retypes the
subject as `ImageSubject` (`:31`). Nothing derives from the schema; a rename on either side
compiles. The response half IS shared (`GenerateImageResponseSchema`). Move `BodySchema` to
`lib/validators.ts` and `z.infer` the client's argument.

### N1 · nit · Retry-wait listener not removed on the normal path
`use-image-generation.ts:194-204` adds an abort listener per 429/503 wait and never removes
it when the timer fires — the same leak `awaitImageTask` (`:47-61`) was explicitly fixed
for. Bounded (one per retry, controller discarded per generation), so harmless today.

### N2 · nit · Stale comments
- `use-image-generation.ts:37-38` "sweeper runs every few minutes" — it is a 5 s tick now
  (commit 694360a04).
- `route.ts:1-5` file header describes only GET; `route.ts:40-42` the `maxDuration` rationale
  is 18 lines below the declaration it explains (`:22`).

### N3 · nit · "Another" / "Try again" bypass the pre-emptive balance gate
`cantAfford` (line 308-312) only disables the bar's Generate; card actions call `fire`
directly and rely on the server 402 → `onFailed` → red card text "You ran out of credit
before this one." Correct per rule 13 (server re-checks), just inconsistent copy: the bar
says amber "nothing was charged", the card says red "failed".

### N4 · nit · Cards vanish when the thread is emptied
`cardsAfter` (line 478-481) is only invoked from message rows (`chat-panel.tsx:1033`);
with zero messages no row exists, so batches persist in state but render nowhere while
`pending` still counts. Edge case (delete-from-here at index 0).

### N5 · nit · Wand outcome recorded as "accepted" for a card-prompt re-entry
`onRegenerate` (line 470-474) sets `suggestion = null` while the bar stays mounted, so the
wand's `runRef` survives; Generate then records `edited ? "edited" : "accepted"` → "accepted"
(line 674) for a prompt the user replaced wholesale. Analytics only (`recordOutcome` is
guarded by `runRefRef`, `generate-wand.tsx:326-335`).

---

## Verified correct (evidence)

- **Identity + isolation.** Route is `withUser` (`route.ts:84`); subject resolved by
  `userId`-scoped `resolveLineageRef`/`resolvePersonaRef` (`:91-96`) and re-checked at
  `generate.ts:196-203`; foreign/unknown = same 404 (`image-tests.ts:203-206`). Task poll
  is `userId`-scoped (`render-tasks.ts:145`), foreign ref = 404, anon ≠ 200
  (`image-tests.ts:1339-1340`). No `userId` from the body anywhere.
- **zod at the boundary.** `readJsonBody` + `BodySchema` with exactly-one-subject refine
  (`route.ts:51-59`); `modelId` validated against the ENABLED catalog
  (`image-catalog.ts:384-388`; disabled model → 503, `image-tests.ts:213`). Client parses
  every response through a schema (`GenerateImageResponseSchema`, `ImageTaskResponseSchema`,
  `RateLimitedBodySchema.safeParse(err.body)`, `ImageRosterResponseSchema`).
- **No screen bypass.** The raw POST and the chat bar both go through `generateImage` →
  `deliverRenderedImage` step 7 (`deliver.ts:74`), fail-closed; `explicit`/`verdict` are
  classifier-stamped, never client-supplied (`image-tests.ts:118-122`). The 202 sweeper
  path delivers through the SAME tail. Scene text enters the wand only inside
  `fenceUntrusted` as a user-turn data block with instructions in system
  (`task-executor.ts:372, 915-920`; `tasks.ts:943` marks name/description/scene untrusted).
- **Money.** Reserve before render, settle after, release on every failure; refuse refunds;
  pending keeps the hold; failed/expired task releases it — all asserted with balance,
  debit-count and held-amount checks (`image-tests.ts:59-64, 160-162, 178-180, 186-188,
  1337, 1375, 1383`). The client refetches balance after every outcome (`:236`).
- **Rule 12 teardown.** Every request has its own controller; the unmount effect aborts the
  whole set (`use-image-generation.ts:146-150`); the poll loop's abort listener is removed on
  the normal path (`:51-61`); coach-mark `pointerdown` is `{once:true}` AND removed
  (`chat-image-mode.tsx:245-249`); Esc listener removed (`:396-403`); snooze via
  `useSyncExternalStore` (`:350`), no effect-set-state.
- **Rules 7/13.** Roster: `rosterError` is its own state (`:270-273, 680-689`); unknown
  balance never disables Generate (`:306-312`); a short batch says how many never arrived,
  on the card, after the bar closes (`:868-874`, tests `:288-360`).
- **Batch identity.** Monotonic `useId()`-prefixed counter (`:250-262`), so two presses in
  one React batch and a chat-switch race both get distinct keys (tests `:226, :250`).
- **Masking.** The whole room is `ph-no-capture` (`chat-panel.tsx:657`); the lightbox
  portal escapes it but PostHog is configured `blockSelector: "img, video, canvas"` +
  `maskTextSelector: "*"` (`posthog-provider.tsx:70-71`), so the portaled `<img>` is
  dropped wholesale; no user text in `alt`/`aria-label` on the tiles (`alt=""`).
- **Conventions.** `disabledEnv`/`numEnv` for flags (`generate.ts:62-63, 189`);
  `STATUS: Record<GenerateImageErrorCode, number>` is exhaustive by type (`route.ts:65-77`);
  URLs via `IMAGE_MODELS_API`/`imageTaskApi`/`BILLING_BALANCE_API`; `BILLING_PATH` exists in
  `app-urls.ts:154` (image-states' literal `/settings/billing` is the other auditor's file
  but note it doesn't import it). No `!`, no `any`, no named entities in JSX (`’`).
- **Intent match** vs `design_handoff_image_entry_points/README.md`: ladder (label → icon
  after typing or 3 gens → tooltip → mobile coach mark), nudge (2-cue-family heuristic,
  ~10-turn throttle, session snooze), three doors converge on `visualize`/`setActive`
  (`chat-panel.tsx:674, 1010-1012`; `:410-419`), pre-emptive balance gate — all present.

## Test coverage gaps
`chat-image-mode.test.tsx` covers `sceneFrom`, `isSceneSetting`, batch identity, short-batch
notice/retry, grid columns. Not covered on the client: unmount abort, the 202 poll path, the
429/503 wait-and-resume, roster error state, nudge throttle/snooze, the Esc handler, L1–L3
above. `scripts/image-tests.ts` covers the server contract thoroughly (billing matrix,
isolation, screen verdict matrix, 202 tasks, catalog gates) but exercises the rate limiter
only at unit level and sequentially (M1), and never sends `negative`/`seed` (M3 has no test
either way).
