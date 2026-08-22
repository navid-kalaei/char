# Prompts: real image generation in the character creator + admin image stats

> **ARCHIVED 2026-08-22 — both prompts executed.** Prompt 1 shipped 2026-07-29
> (creator avatar generation via `AvatarGenerationModal` + the metered image
> pipeline); Prompt 2 shipped as the admin analytics Images tab (`f711b24f2`).

Two self-contained prompts, runnable independently and in either order. Each is
pasted as-is into a fresh agent session. Both assume the Char repo root.

**How to run each prompt:** start in **plan mode** (the prompts contain a real
scope decision the agent must surface before coding). The `/feature` skill
auto-triggers on "implement/wire up" language — let it; it enforces the
definition of done (tests, `test:route-guard`, tsc+lint, `/browse` pass, docs).
You don't need to invoke anything manually beyond pasting the prompt.

**Model & effort per prompt:**

| Prompt | Model | Reasoning effort | Why |
|---|---|---|---|
| 1 — creator wiring | **Opus 5** (or Fable 5 if available) | **high** | Cross-cutting: a provenance/flow design decision, billing-adjacent UI, multipart-contract change, and multi-state error UX. A weaker model will "make it work" by weakening §10.2 or forking the billing path — exactly the failure modes the prompt forbids. |
| 2 — admin images tab | **Sonnet 5** | **high** (or Opus 5 at medium) | Well-patterned work: copy the existing tab/chart/query structure. The only sharp edges are the SQL aggregates + `db:explain` discipline, which high effort covers; frontier capability isn't needed. |

If a run of Prompt 2 comes back with a query it didn't actually execute or a
missing `db:explain` verdict, rerun that part on Opus 5 rather than arguing
with the report.

---

## Prompt 1 — Wire the character creator's avatar generation to the real image pipeline

> **Status: DONE (2026-07-29).** Flow (a) — early-create — was picked. The first
> generation POSTs `/api/characters/create` (no avatar) to mint the lineage the
> generation roots in; the final Create becomes a `PUT` with `baseCardId` (the
> create route now returns `cardId`). The creator mounts `AvatarGenerationModal`
> (seeded via `initialPrompt` = `suggestedAvatarPrompt`, so no metered wand run on
> open); an applied image's bytes are fetched into a `File` and travel the same
> multipart `avatar` field as an upload. `mockGenerateAvatars` + `AVATAR_BATCH`
> deleted; the batch stepper is gone (the API is one image per call — iterate via
> "Generate another"). Tests: `creator-avatar.test.tsx`.

```
Use plan mode first: read the context below, confirm the flow decision with me,
then implement.

GOAL
The character creator at /characters/new still generates placeholder avatars:
src/app/(app)/characters/new/avatar-rail.tsx calls mockGenerateAvatars from
src/lib/characters/creator-mock.ts, which draws gradient PNGs on a canvas.
Replace that with the app's REAL, metered image-generation pipeline so a user
creating a character gets actual AI-generated avatars, paid for at the real
per-image price.

WHAT ALREADY EXISTS — REUSE, DO NOT REBUILD
- POST /api/images/generate → src/lib/images/generate.ts is the single metered
  entry point: kill switch, subject ownership, catalog resolve, rate limit,
  wallet RESERVE of the full per-image price, Novita generation, content-
  addressed blob store, fail-closed content screen (refuse → refund + purge),
  provenance row in generated_image, SETTLE with the real cost (ledger meta
  { kind: "image_generation", imageId, modelId }). Costs are already recorded
  as real spend — do not add a parallel billing path.
- src/components/images/avatar-generation-modal.tsx (AvatarGenerationModal) is
  the inline avatar modal built exactly for "a flow needs a generated avatar":
  Generate tab (ImageStudio in compact mode) + "Pick from existing" tab, and a
  single onApply exit. It was shipped ahead of its callers on purpose.
- POST /api/images/[id]/avatar applies a generated image as a character avatar
  by COPYING its bytes into the avatar store (§10.3 crossover). It accepts
  characterLineageId.

THE ONE REAL DESIGN PROBLEM (surface this in your plan and confirm with me)
generateImage requires the image to root in an EXISTING owned subject — a
character lineage or persona (§10.2 provenance, enforced by zod, by the lib,
and by a DB CHECK). In the creator, the character does not exist yet. Do NOT
weaken the provenance rule (no subject-less generation). Choose between:
  (a) RECOMMENDED: when the user first triggers avatar generation, create the
      character from the current draft via the existing create contract
      (POST /api/characters/create, no avatar), keep the returned id, and root
      all generation in that lineage. The final "Create" button then updates
      the now-existing character (the character-editing/revision path already
      exists) instead of creating. Handle the user abandoning the creator
      after this early create (the character simply exists in their library —
      acceptable; state this in your plan).
  (b) Simpler UX change: move avatar generation AFTER creation — the created
      success screen mounts AvatarGenerationModal with the new character's
      lineage; the in-flow gallery keeps upload-only.
Present both with your recommendation; wait for my pick before coding.

IMPLEMENTATION NOTES
- Prefer mounting AvatarGenerationModal (or ImageStudio) over rewriting the
  avatar-rail gallery UI; delete what the reuse makes dead. The creator's
  AvatarCandidate contract wants a File travelling the multipart "avatar"
  field — either keep that by fetching the generated image bytes from its /img
  URL into a File, or apply via POST /api/images/[id]/avatar and drop the
  multipart avatar for the generated case. Pick whichever is the smaller,
  more honest diff and say which you chose.
- Remove mockGenerateAvatars and the "placeholder images, nothing is charged"
  copy; the UI must now show the real per-image price from the roster
  (GET /api/images/generate) before the user spends money.
- Keep the batch stepper only if the real pipeline supports it sanely (the API
  is one image per call; N images = N sequential calls = N × price — show the
  total, and stop the batch on the first failure so the user isn't charged
  for retries they didn't see).
- Error states are product states, not toasts to swallow (fragility rule 13):
  insufficient_balance (402) must show the required vs available credit and a
  path to top up; rate_limited (429) shows retry-after; screen_refused (422)
  shows the reason and that nothing was charged; feature_disabled and
  model_unavailable render distinctly from "no images yet".
- No new public routes; nothing added to src/proxy.ts. Identity only from the
  session. Any new request body is zod-validated via readJsonBody.

VERIFICATION (required, report honestly what ran)
- npx tsc --noEmit and npm run lint clean; npm run test:guards.
- Extend/add a test suite covering the new wiring's failure paths (at minimum:
  the creator flow when generation returns insufficient_balance and
  screen_refused; cross-user subject rejection stays covered by existing
  image tests — run npm run test:route-guard).
- A /browse pass on /characters/new using CHAR_FAKE_IMAGE (the fake provider
  seam — real billing runs with zero provider spend): generate avatars, pick
  a primary, complete creation, confirm the avatar on the created character.
  ALSO exercise one error path in the browser (e.g. drain/lower balance or
  force screen refusal) — success-only browser testing is not acceptable.
- Confirm in the DB (or test) that a settled generation produced a ledger
  debit with meta.kind = "image_generation" at the catalog price — the cost
  trail is a hard requirement.
- Update docs: the creator doc/comments that say the generator is mocked, and
  creator-mock.ts's header (or delete the avatar part of the mock entirely).
```

---

## Prompt 2 — Admin analytics: image-generation stats (per-character demand, real cost)

```
Use plan mode first: propose the tab's metric list and layout, confirm, then
implement.

GOAL
/admin/analytics has tabs (overview, engagement, characters, models, prompts —
src/app/(app)/admin/analytics/page.tsx) but nothing about image generation.
Add an "Images" tab so an admin can see image-generation demand and real cost:
- Which CHARACTERS get the most image-generation requests (top-N by count in
  the selected range, with character name — resolve via the character lineage
  the generated_image row roots in; personas grouped separately or as one
  "personas" bucket, your call in the plan).
- Volume over time (generations per day for the range).
- Per-model breakdown: count, share, spend.
- REAL cost, not list-price math where they differ: the ledger debit rows with
  meta.kind = "image_generation" are the source of truth for what was actually
  charged (src/lib/images/generate.ts settles the reserve at the catalog
  price; refusals/failures are refunded and must NOT count as spend).
- Screen-refusal rate and failure signal (refused rows exist in
  generated_image with verdict "refuse"; the image_generated analytics event
  carries verdict + latency_ms — use whichever source is honest and cheap,
  and say which).

CONSTRAINTS
- Match the existing dashboard exactly: same Range handling, same AdminTabs /
  sub-tab pattern, same dependency-free SVG chart helpers in charts.tsx, data
  functions in src/lib/analytics/admin-analytics.ts alongside the existing
  ones. No new chart library.
- Admin surface: the page is already requireAdmin-gated — keep all new data
  access inside it; any new API route (avoid one if the server component can
  query directly, which is the existing pattern) must use withAdmin and pass
  npm run test:route-guard.
- Every new aggregate query gets an EXPLAIN pass at realistic scale before it
  ships: npm run db:explain -- --table generated_image --rows 200000 ... (and
  the ledger query likewise). The dev DB seq-scans everything; a dev plan
  proves nothing. If a needed index is missing, add it via a Drizzle
  migration per docs/operations/db-migrations.md.
- A failed load must render as an error, not as zeros (fragility rule 7).
- This tab reads across ALL users by design (admin analytics) — that is the
  one sanctioned exception to per-user scoping; keep it read-only.

VERIFICATION (required, report honestly what ran)
- npx tsc --noEmit, npm run lint, npm run test:guards clean.
- Run each new SQL aggregate once against the dev DB (raw SQL is only
  verified by execution — rule 15) and include the db:explain verdicts in
  your report.
- Seed a handful of generated_image rows + matching ledger debits (or
  generate via CHAR_FAKE_IMAGE) so the tab shows real numbers, then a /browse
  pass as an admin: open /admin/analytics?tab=images, switch ranges, and
  verify the top-characters table matches the seeded data. Also verify the
  error path: with the DB query forced to fail (or an empty range), the tab
  distinguishes "no data" from "couldn't load".
- Verify a non-admin cannot reach the tab (existing gate — confirm, don't
  assume).
- Update docs if you add an index/migration or any env knob.
```

---

## Notes

- Run Prompt 1 first if you only run one — Prompt 2's numbers are more
  interesting once real generations exist, but it works today against the
  image-studio traffic already in generated_image.
- Costs need no new plumbing: settlement at the real catalog price with a
  ledger trail already ships in slice 2b. Both prompts treat that as the
  source of truth and only verify/read it.
