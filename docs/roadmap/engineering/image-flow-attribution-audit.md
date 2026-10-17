# Image flow attribution — audit (2026-10-16)

**Question from the owner:** how many images were made through which flow —
the Studio, in chat, or character generation? Those numbers are important.

**Answer today: the durable image table cannot say.** `generated_image` — the
one row per screened image, the row every dashboard counts from — has no
flow column. It can tell a CHAT image (`chat_id`) and a PERSONA avatar
(`persona_id`) apart from everything else; a Studio render, a creator's
portrait and a one-click card portrait are the same row shape. The flow is
recorded only in side tables that are each incomplete or wrong for the
purpose, detailed below. No code was changed by this audit.

## 1. The flows that make an image (five callers of `generateImage`)

| # | Product flow | Caller | What it stamps on the request |
|---|---|---|---|
| 1 | **Studio** turn | `lib/studio/turns.ts` | `sessionId: studio:<session>`, `flowName: studio_turn`, durable origin `studio_turn` |
| 2 | **Chat** image mode ("Visualize this moment", the composer ✨) | `POST /api/images` (`app/api/images/route.ts`) with `anchor` | `chatId` + `anchorIndex` on the row; NO sessionId; `flowName` defaults to `image_generation`; durable origin `images` |
| 3 | **Creator** first portrait (birth) | `lib/characters/creator-build.ts:2415` | `sessionId: build:<build>` (**the lie**, see §3), `flowName: creator_build`, platform-paid (no wallet hold), durable origin `creator_build` |
| 4 | **Creator** "↻ 2 more" portrait batch | `creator-build.ts:3119` | `sessionId: build:<build>` (same lie), `flowName: portrait_batch`, user-paid, durable origin `portrait_batch` |
| 5 | **Card portrait** — the avatar modal's one-click create, the cast page's "Make portrait — free" | `POST /api/characters/[id]/portrait` → `lib/images/card-portrait.ts` | nothing: no sessionId, no flow → `flowName` defaults to `image_generation`, indistinguishable from #2 |
| 2b | Any other `POST /api/images` without an anchor (`use-image-generation.ts` is mounted by chat image mode and the avatar modal's `<ImageStudio compact>`) | same route as #2 | same as #2 minus `chatId` → also `image_generation` |

## 2. Where each flow is recorded, and what each record can honestly answer

| Store | Per image? | Durable? | Flow discriminator | Verdict for the owner's question |
|---|---|---|---|---|
| `generated_image` | yes, every screened image (3 196 on dev) | **yes — the truth** | `chat_id` (chat), `persona_id` (persona avatar). Nothing else. | **Cannot split Studio / creator / card portrait.** This is the gap. |
| `analytics_event` `image_generated` (Postgres sink) | yes, incl. refusals | best-effort by contract (`recordEvent` must never throw); on dev the per-day counts match `generated_image` exactly | `props.flow` since 2026-09-03: `studio_turn`, `creator_build`, `portrait_batch`, `image_generation`; NULL before (249 rows, 2026-07-29 → 08-24) | Usable from 2026-09-03, but `image_generation` lumps chat (#2) with card portraits (#5), and the event carries NO image id, so it cannot be joined to the row that knows `chat_id`. |
| `image_render_task` | only renders that went durable (140 of 3 196 on dev) | yes | `origin` ∈ `images \| studio_turn \| creator_build \| portrait_batch` — a proper closed set | Right shape, wrong coverage: a fast render never writes a task row. |
| `wallet_ledger` (`spend_category`, `meta.sessionId`) | only user-paid images with a settled charge | yes | `studio_images` when `meta.sessionId` is set, else `images` | **Wrong and incomplete:** builds pass `build:<id>` as a sessionId, so on dev 102 of 169 "Studio images" debits are creator portraits; platform-paid first portraits write no ledger row at all; 101 legacy debits have no category. |
| `studio_turn.image_ids`, `creator_portrait_batch.image_ids` | only their own flow | yes | implicit (the owning row) | Studio and "↻ more" batches are recoverable by join; the creator's FIRST portrait is linked to nothing (it becomes the avatar: `character_avatar.hash = generated_image.hash`). |
| PostHog `job_*` (`kind: "image"`) | yes | PostHog only, `pg: false` | `session_id` only (no flow prop) | Same `build:` lie; not a census. |
| Langfuse / `llm_task_run` traces | per run | yes (prod) | `flowName` per run | Trace grouping, not a per-image count; builds' renders currently sit under a pseudo session `build:<id>`. |

## 3. Findings, ranked

1. **No flow on the durable row.** Every image count in `/admin/analytics`
   (`imageGenerationStats`, `imageDailySeries`, `imageModelCounts`,
   `topImageCharacters` in `lib/analytics/admin-analytics.ts`) reads
   `generated_image`, so none of them can split by flow, and nothing can be
   built on that table today without a schema change.
2. **The `sessionId` lie.** `creator-build.ts` passes `sessionId: build:<id>`
   for its portraits. The field's own doc (`images/generate.ts`) says it is a
   trace grouping label, but two readers treat "sessionId present" as "Studio":
   `images/deliver.ts` (the `first_image` achievement — the double toast seen in
   Session 7) and `billing/spend-categories.ts` (the `studio_images` category,
   whose header says creator portraits are `images`). Builds already carry
   `flowId`/`flowName: creator_build`; the pseudo session id has no consumer that
   needs it.
3. **Chat vs card portrait share one name.** Both reach the seam without a
   flow, so the seam mints `image_generation` for both. Only the row's `chat_id`
   tells them apart, and that column is not on the event.
4. **Before 2026-09-03 there is no flow anywhere** (the `flow` prop did not
   exist). Those images can only be classed by the joins in §2.
5. **The analytics event is the only census-grade flow record and it is
   best-effort by design.** On dev it is complete; the contract does not
   promise that.

## 4. What the numbers look like on the dev database (illustrative only)

| Measure | Value |
|---|---|
| `generated_image` rows | 3 196 (allow 3 045 · flag 132 · refuse 19) |
| …with `chat_id` (chat) | 2 |
| …with `persona_id` (persona avatar) | 1 |
| …linked from `studio_turn.image_ids` | 101 |
| …linked from `image_render_task.image_id` | 130 (origins: studio_turn 53 · images 45 · creator_build 30 · portrait_batch 2) |
| …linked from `creator_portrait_batch.image_ids` | 98 |
| …whose bytes became a character avatar (`character_avatar.hash`) | 2 876 — creator first portraits and one-click card portraits, not separable by this join alone |
| `image_generated` events by `flow` | creator_build 2 766 · NULL 249 · image_generation 103 · portrait_batch 88 · studio_turn 67 |
| Ledger `studio_images` debits | 169, of which 102 carry `build:` ids (creator portraits) |
| Ledger image debits with no category | 101 (pre-category rows) |

Production proportions will differ; the structural facts (which column exists,
which join is possible) do not.

## 5. Recommendation — fix the root once, at the seam

**One closed set, stamped on the one durable row, required at compile time.**

1. `ImageOrigin = "studio" | "chat" | "creator_portrait" | "portrait_batch" |
   "card_portrait" | "composer"` in `lib/images/...` (one declaration; derive
   everything else from it — hygiene rule 5). Make `origin: ImageOrigin`
   **required** on `GenerateImageInput`: a caller that does not say where the
   image comes from no longer compiles. Five callers, one line each.
2. New nullable column `generated_image.origin` with a DB CHECK over the set
   (migration), written by `images/deliver.ts` beside `chat_id`. The render-task
   row already has `origin`; make its type the same union (rename the values or
   map once) so the sweeper's late delivery stamps the same thing.
3. Derive the two existing readers from it instead of from `sessionId`:
   `first_image` unlocks on `origin === "studio"`; `spend_category` becomes
   `studio_images` on `origin === "studio"` (store `origin` in the ledger meta
   alongside the real studio session id). Remove the `build:` pseudo session id
   from the three build call sites; keep `flowId`/`flowName` for traces.
4. Put the same `origin` on the `image_generated` / `image_generation_failed`
   props (keep `flow` for the trace name) and on the PostHog job event, so the
   three sinks agree on one vocabulary.
5. `/admin/analytics` images section: one new query, images by origin per
   day, from `generated_image` — the first per-flow count the dashboard has
   ever had. Guards: a `generate.test` case per caller asserting the stamped
   origin; a spend-categories case that a creator portrait lands in `images`;
   `achievements` case that a build unlocks nothing.
6. **No backfill** (owner call, 2026-10-16: the platform has no customers and
   is in development). The column is added nullable; every row written from
   the fix onward carries an origin because the seam requires one; legacy rows
   stay NULL and the dashboard shows them as "before origin was recorded",
   never as a guessed flow. A default on the column is deliberately NOT used —
   a value nobody typed is the same class of lie this audit found. If the dev
   and staging image tables are ever reset, the column can become NOT NULL in
   a follow-up migration with nothing else to change.

**Size.** One union, one additive migration, five one-line call-site edits,
two derived predicates (the achievement and the spend category), one dashboard
query, tests. It is not a refactor of the image pipeline; the seam already
exists, it is just not told the origin.

**What I would not do.** Keep inferring the flow from `sessionId` or from
`flowName` defaults: both are labels meant for traces, and this audit is what
happens when a label is read as a fact.

**Execution:** `image-origin-execution-sessions.md` — three paste-able session
prompts (seam → analytics → independent verification) with a status board.

## 6. Not changed by this audit

Nothing. Session 7's `refetchMoments()` work is unrelated to the data model and
stays as shipped. The double toast reported after Session 7 is finding #2 and
goes away with step 3.
