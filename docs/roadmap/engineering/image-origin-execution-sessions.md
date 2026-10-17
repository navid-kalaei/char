# Image origin — executing the attribution audit (Sessions 1–3)

Executes `image-flow-attribution-audit.md` (2026-10-16): the one durable
image row, `generated_image`, cannot say whether an image came from the Studio,
a chat, or character generation, and the two readers that infer "Studio" from a
session id (the `first_image` achievement and the `studio_images` spend
category) are wrong for every creator portrait. The fix is ONE closed origin,
required at the generation seam, stamped on the row and derived everywhere
else. **No backfill** (owner call 2026-10-16: no customers, development stage) —
legacy rows read NULL and are shown as "before origin was recorded".

This document is the spec AND the ledger: three **self-contained prompts** to
paste into a clean Claude Code session, in order — two build sessions and one
independent verification. The agent flips its row on the board, marks its
prompt done, and writes what it left behind under its own prompt.

Why two runs and not one: Session 1 is the data model — the union, the column,
the five callers, the two derived predicates, the suites that pin them. Session
2 is what people SEE — the admin chart and the event props — and it must read
the column Session 1 wrote, not infer anything. A failure in 2 must not block 1.

**How to run a session.** Fresh Claude Code session in the repo, `/model` →
the model + effort from the board, paste the prompt. **Mode** says how the
prompt begins: `/feature` loads the definition-of-done skill and builds straight
away; **plan mode → /feature** enters plan mode first and waits for approval.
Rules every prompt bakes in: own dev server (port 3030+, own `NEXT_DIST_DIR`,
`CHAR_FAKE_INFERENCE=1` + `CHAR_FAKE_IMAGE=1` + `CHAR_IMAGE_SCREEN=off`, never
touch a running `next dev`, `rm -rf .next-<session>` after, `git checkout
tsconfig.json` before committing); the gstack headless browser keeps cookies
AND `char.session_data` across runs — clear `session_data` when switching
accounts or the OLD account renders; curl-warm a cold route once before
driving it (a cold Turbopack compile wedges the browser daemon); commits via
the `git-committer` agent on a branch, merge into `main`, push `main` (gh
account `navid-kalaei`); `typecheck`, `lint`, `test:guards` and the named
suites before the report; honest report, never "perfect".

## Status board

| # | Session | Scope | Model | Effort | Mode | Status |
|---|---------|-------|-------|--------|------|--------|
| 1 | Origin at the seam: `ImageOrigin`, required input, `generated_image.origin`, five callers, achievement + spend category derived, the `build:` pseudo session id removed | audit §5 steps 1–3, 6 | Fable 5.1 | high | plan mode → /feature | ⬜ |
| 2 | Origin where people look: `image_generated` props, PostHog job event, `/admin/analytics` images-by-origin, docs | audit §5 steps 4–5 | Fable 5.1 | high | /feature | ⬜ |
| 3 | Independent verification of 1 + 2: every flow stamps its origin, one toast per moment, categories and chart match SQL | all | Opus 5.5 | high | /qa | ⬜ |

Legend: ⬜ not started · 🔄 in progress · ✅ DONE.

---

## Session 1 — Origin at the seam — ⬜

**Model:** Fable 5.1 · **Effort:** high · **Mode:** plan mode → /feature ·
**Skills:** `feature`

```text
/feature

Enter plan mode first and wait for approval before writing code.

Read docs/roadmap/engineering/image-flow-attribution-audit.md (the finding,
§1 the five callers, §2 the stores, §5 the recommendation — do not re-open
§5; the owner decided it 2026-10-16, including NO backfill) and
docs/roadmap/engineering/image-origin-execution-sessions.md (this board).
You are Session 1. Flip your row to 🔄 now, ✅ when done. Branch
feat/image-origin-seam.

THE PROBLEM. generated_image — the one durable row per screened image — has
no flow column, so nothing can count Studio vs chat vs character generation.
Two readers today infer "Studio" from `sessionId` being set, and the creator
build passes a FAKE one (`sessionId: "build:<id>"`, a trace label nobody
parses), so every creator portrait unlocks the Studio achievement
`first_image` (the double toast seen in Session 7 of the moments program)
and is billed into the `studio_images` category.

READ FIRST, all of it: src/lib/images/generate.ts (GenerateImageInput —
`sessionId`, `flowId`/`flowName`, `durable: { origin }`; the flowName default
at ~line 457), src/lib/images/deliver.ts (DeliveryContext; the achievement at
~line 182; the ledger meta at ~246; the image_generated / job event props at
~186–218), src/lib/images/store.ts (insertGeneratedImage),
src/lib/images/render-tasks.ts + src/db/schema/images.ts (generatedImage;
IMAGE_RENDER_TASK_ORIGINS = "images" | "studio_turn" | "creator_build" |
"portrait_batch" — a closed set that already exists for the durable task
row), src/lib/billing/spend-categories.ts (debitCategory ~line 94 and the
header that says creator portraits are `images`), the five callers:
src/lib/studio/turns.ts (~712), src/app/api/images/route.ts (~91: chat image
mode WITH `anchor`, plain composer without), src/lib/images/card-portrait.ts
(~93: the one-click portrait, reached from POST /api/characters/[id]/portrait
— the avatar modal and the cast page's "Make portrait — free"),
src/lib/characters/creator-build.ts (~2415 the first portrait, platform-paid;
~3119 the "↻ more" portrait batch; a third `sessionId: build:` at ~2774).
Also src/lib/achievements/keys.ts (first_image = "Picture this" — a STUDIO
moment by definition), docs/architecture/image-generation-flows.md,
docs/operations/db-migrations.md, docs/features/celebrations.md §Achievements.

THE SHAPE (propose this in your plan; argue if the code says otherwise).
 a. ONE closed set, ONE declaration, derived everywhere (hygiene rule 5):
    `export const IMAGE_ORIGINS = ["studio", "chat", "composer",
    "card_portrait", "creator_portrait", "portrait_batch"] as const` and
    `type ImageOrigin`, in src/lib/images/ next to the catalog or the
    validators — client-safe and pure, because the admin chart (Session 2)
    and the wire types will import it. Decide whether
    IMAGE_RENDER_TASK_ORIGINS folds INTO it (rename "images" → the two
    product origins, "studio_turn" → "studio", "creator_build" →
    "creator_portrait") or stays as the sweeper's dispatch key with a ONE-line
    mapping — prefer folding if the sweeper dispatch reads cleanly on the
    product set; either way there must not be two lists that can drift, and
    a drift guard test must fail if one does.
 b. `origin: ImageOrigin` becomes a REQUIRED field of GenerateImageInput. A
    caller that does not say where the image comes from no longer compiles.
    Five callers, one line each: studio turn → "studio"; /api/images →
    "chat" when `anchor` is present, else "composer"; card-portrait →
    "card_portrait"; creator-build first portrait → "creator_portrait";
    portrait batch → "portrait_batch".
 c. Migration (drizzle-kit generate, reviewed SQL): `generated_image.origin
    text NULL` with a CHECK over IMAGE_ORIGINS built from the SAME constant
    the way `generated_image_verdict` is. No default (a value nobody typed
    is the lie this audit found). Stamp it in deliver.ts beside chat_id, and
    carry it on image_render_task so a late (sweeper) delivery stamps the
    same value — the task row already has `origin`; make the type the one
    union. EXPLAIN a count-by-origin query at scale (`npm run db:explain --
    --table generated_image --rows 200000 …`, rule 14) and decide whether
    the (user_id, created_at) index suffices or an origin index is needed;
    say which in the migration comment.
 d. Derive the two readers from the origin, never from sessionId:
    deliver.ts unlocks `first_image` only when `origin === "studio"` (and
    the verdict is not refuse, as today); the ledger meta carries `origin`
    and spend-categories.ts returns `studio_images` when
    `meta.origin === "studio"` — keep accepting the legacy
    `meta.sessionId` shape for OLD rows only, documented as such, since
    debitCategory is applied at write time and old rows stay as they are.
 e. Remove the three `sessionId: \`build:${…}\`` arguments in
    creator-build.ts. Builds keep `flowId`/`flowName` for traces. Tighten
    the `sessionId` doc comment in generate.ts: "a REAL studio session id
    (`studio:<id>`), only the studio passes it; never a flow label".
    Confirm by grep that nothing parses a `build:` prefix (the audit found
    nothing).
 f. Nothing else moves: no backfill, no UI, no dashboard (Session 2), no
    change to the moments slot or the achievement copy.

TESTS (both paths, rule 4 of the playbook). A vitest unit or the existing
node suite — whichever each seam already uses:
 - origin stamping: one case per caller shape asserting the generated_image
   row (or the DeliveryContext the fake provider receives) carries the
   expected origin — studio, chat (with anchor), composer (no anchor),
   card_portrait, creator_portrait, portrait_batch; and that a sweeper late
   delivery stamps the task row's origin.
 - the union: a drift guard that IMAGE_ORIGINS and the DB CHECK (read the
   migration SQL or the schema) and the render-task origins agree.
 - first_image: a studio delivery unlocks it; a creator_portrait delivery,
   a card_portrait delivery and a refused studio delivery do NOT (extend
   scripts/achievements-tests.ts or the images suite — whichever already
   boots the fake provider).
 - spend category: a studio debit → studio_images; a creator portrait
   batch debit → images; a legacy meta with sessionId and no origin → the
   old answer (so historical rows keep their category).
 - a caller without `origin` is a TYPE error (tsc) — state it in the
   report; no runtime guard needed.
Run: npm run typecheck, npm run lint, npm run test:guards, npm run
test:images, npm run test:studio, npm run test:creator-build, npm run
test:billing, npm run test:achievements, npm run test:db-residue — and
NEVER test:images / test:studio / test:creator-build in parallel (they
collide on booted servers).

VERIFY — on a dev server, by SQL, not by eye. Own server (port 3030+, own
NEXT_DIST_DIR, CHAR_FAKE_INFERENCE=1, CHAR_FAKE_IMAGE=1,
CHAR_IMAGE_SCREEN=off). Curl-warm /studio, /ideas/new, /characters and the
character editor once before driving them. A BRAND-NEW account (sign-up API
with an Origin header → verify-email with a minted token → onboarding →
handle; the moments Session 7 leftovers describe the recipe). Drive each of
the five flows once — a studio render, a chat image ("Visualize this moment"
in a room), a composer render without an anchor if any surface still posts
one (if none does, say so — it may mean "composer" is dead and the union
should lose it: argue, do not guess), a one-click card portrait from the
avatar modal, a creator build (first portrait) and one "↻ 2 more" batch —
then:
 1. `select origin, count(*) from generated_image where user_id = $me group
    by 1` reads exactly the six origins you expected, no NULL for a new row.
 2. `select key from user_achievement where user_id = $me` holds first_image
    ONLY after the studio render — not after the build, not after the card
    portrait. On screen: the cast page shows "Brought to life" alone; the
    studio index shows "Picture this" once (Network: one /api/moments).
 3. `select spend_category, meta->>'origin', count(*) from wallet_ledger
    where user_id = $me and kind='debit' and meta->>'kind'='image_generation'
    group by 1,2`: the studio debit is studio_images; the portrait batch is
    images; the first portrait wrote NO row (platform-paid, as today).
 4. A durable late delivery (force one if the fake provider has a pending
    switch; if not, say it is untested) stamps the task's origin on the row.
Wipe the account through wipeTestFootprint afterwards; test:db-residue clean.

DONE MEANS: the audit's §5 steps 1–3 and 6 each get a "**Shipped** <commit>
(Session 1)" line; docs/architecture/image-generation-flows.md names the
origin per flow and the "required at the seam" rule;
docs/features/celebrations.md §Achievements says first_image is the FIRST
STUDIO image (origin = studio); docs/architecture/payments-billing.md (or
wherever spend categories are documented) says studio_images = origin
studio, with the date the category changed for new rows; this board's row 1
and the heading above are ✅. Commit via git-committer on
feat/image-origin-seam (the union + migration, then the callers, then the
derived predicates + the sessionId removal, then docs), merge into main,
push main. Write "Session 1 leftovers" under your prompt: branch, port, the
six SQL readings, what you could not drive (a real managed-model build; a
real late delivery), whether "composer" has a live caller, and anything you
changed beyond the audit's steps. Report honestly. No "perfect".
```

### Session 1 leftovers

*(the agent writes here)*

---

## Session 2 — Origin where people look — ⬜

**Model:** Fable 5.1 · **Effort:** high · **Mode:** /feature ·
**Skills:** `feature`, `vercel-react-best-practices`, `dataviz`

```text
/feature

Read docs/roadmap/engineering/image-flow-attribution-audit.md (§2 the stores,
§5 steps 4–5) and docs/roadmap/engineering/image-origin-execution-sessions.md
(this board; Session 1 must be ✅ — if it is not, stop and say so). You are
Session 2. Flip your row to 🔄 now, ✅ when done. Branch
feat/image-origin-analytics.

THE PROBLEM. Session 1 made every new generated_image row carry `origin`.
Nobody can see it yet: /admin/analytics counts images with no flow split,
the Postgres `image_generated` event still carries only the trace `flow`
(which lumps chat with card portraits), and the PostHog job event carries a
session id and nothing else.

READ FIRST: src/lib/images/deliver.ts (the image_generated /
image_generation_failed props at ~186–218 and ~340–360; the emitJobEvent
call), src/lib/analytics/analytics-events.ts (the two image event schemas —
ONE declaration of the props, rule 11), src/lib/analytics/job-events.ts,
src/lib/analytics/admin-analytics.ts (§ "Image generation": imageGenerationStats,
imageDailySeries, imageModelCounts, topImageCharacters — note rangeMsSql and
the bigint created_at rule in its comment), src/app/(app)/admin/analytics/
page.tsx + charts.tsx + ui.tsx (how a section renders; the dependency-free
SVG convention), docs/features/analytics-dashboard.md, and the ImageOrigin
union Session 1 declared. Read the `dataviz` skill before drawing anything.

THE SHAPE.
 a. Events: add `origin` (the union, zod-enumerated) to BOTH image event
    schemas and emit it from deliver.ts; keep `flow` (the trace name) as is.
    Put `origin` on the PostHog job event too (job-events.ts schema). Props
    stay metadata-only: never the prompt, never user text.
 b. Admin analytics, images section: ONE new read, images by origin per day
    over the range (all verdicts — demand), from generated_image, with NULL
    origin grouped as "before origin was recorded" (legacy rows; the label
    is a constant beside the union, not a string typed in the chart), and a
    totals row per origin for the range. The chart follows the dataviz
    skill (stacked bars or small multiples — pick what reads at six
    series; name the choice), the dashboard's existing dependency-free SVG
    convention, dark-only tokens, and the page's `<Page>`/section shells.
    A failed read is its own state, never an empty chart (rule 7/13).
    EXPLAIN the query at 200k rows (rule 14) and say the verdict.
 c. Nothing else: no change to the row, the seam, the achievement, the
    categories (Session 1 owns those); no new setting; no new library.

TESTS. analytics-events.test (or the schema's existing test): the two image
events accept `origin` from the union and reject a stranger; job-events.test
likewise. admin-analytics: a unit over the SQL shape or an integration case
in the analytics suite that seeds rows with three origins + one NULL and
asserts the per-day series and the totals, NULL labelled. Page test: the
section renders a load-failure state. Keep `npm run test:route-guard` and
`npm run test:guards` green.

VERIFY — on screen at 1280×900 and 390×844 (admin is desktop-first; it must
not break on a phone): own dev server, the admin browse account (memory
"dev-browser-pass-account": 2FA-satisfied cookie minted by script; clear
`char.session_data` when switching). Seed the dev DB through the real flows
if Session 1's accounts were wiped (a studio render, a chat image, a build),
then: the images section shows the six origins + the legacy bucket with
counts that EQUAL `select origin, count(*) from generated_image where
created_at >= $from group by 1` for the same range — paste both. Dark
tokens only; no horizontal scroll at 390; the legend readable; a forced
read failure (patch fetch, or rename the column in a throwaway transaction
and roll back) shows the failure state, not zeros. PostHog: one
image_generated event in the dev project carries `origin` (screenshot or the
event JSON).

DONE MEANS: the audit's §5 steps 4–5 get "**Shipped** <commit> (Session 2)";
docs/features/analytics-dashboard.md documents the images-by-origin section
and the legacy bucket; this board's row 2 and the heading above are ✅.
Commit via git-committer on feat/image-origin-analytics (events, then the
chart, then docs), merge into main, push main. Write "Session 2 leftovers"
under your prompt: branch, port, the SQL-vs-chart numbers, screenshots,
what you could not test, anything you changed beyond steps 4–5. Report
honestly. No "perfect".
```

### Session 2 leftovers

*(the agent writes here)*

---

## Session 3 — Independent verification of 1 + 2 — ⬜

**Model:** Opus 5.5 (a different model from the one that built it) ·
**Effort:** high · **Mode:** /qa ·
**Skills:** `qa`, `browse`, `investigate`

```text
/qa

Read docs/roadmap/engineering/image-flow-attribution-audit.md and
docs/roadmap/engineering/image-origin-execution-sessions.md (this board —
Sessions 1 and 2 claim ✅; if either is not, stop and say so). You are
Session 3. Flip your row to 🔄 now, ✅ when done. Do NOT trust Sessions 1–2's
reports; re-run everything yourself from main. Your question: can the
database now answer "how many images came from the Studio, from chat, from
character generation" — exactly, for every new row — and does each flow
still behave as a product (one toast per moment, the right category, the
chart equal to SQL)? Fix what fails at the root (the union, the seam, the
one query — never a per-flow patch); recommend what is a product call.

Read the code first: the ImageOrigin union and its CHECK, src/lib/images/
generate.ts + deliver.ts, the five callers (src/lib/studio/turns.ts,
src/app/api/images/route.ts, src/lib/images/card-portrait.ts,
src/lib/characters/creator-build.ts ×2), src/lib/billing/spend-categories.ts,
src/lib/analytics/admin-analytics.ts (images section). Write down, per flow,
the origin, the achievement effect and the spend category it SHOULD produce
BEFORE you open a browser; then go measure.

SETUP. Own dev server (port 3030+, own NEXT_DIST_DIR, CHAR_FAKE_INFERENCE=1,
CHAR_FAKE_IMAGE=1, CHAR_IMAGE_SCREEN=off; never touch a running next dev;
rm -rf the dist dir after; git checkout tsconfig.json before committing).
Curl-warm every route once. gstack headless browser, ONE chain per check,
≤ 8 steps; clear `char.session_data` on every account switch. A BRAND-NEW
account for the flows (so first_image is genuinely first); the admin
browse account for /admin/analytics. Screenshots under
.gstack/design-reports/screenshots/image-origin-s3/.

THE STORYBOARD, in this order, one brand-new user:
 1. Creator: /ideas/new → "Create directly" with 4 → cast page. SQL: four
    generated_image rows origin creator_portrait; user_achievement has
    first_character and NOT first_image; the slot shows "Brought to life"
    once and nothing else (Network: /api/moments count). Then "↻ 2 more" on
    one Ready card → two rows origin portrait_batch; the two debits are
    spend_category images with meta.origin portrait_batch; still no
    first_image.
 2. Card portrait: library → a character with an uploaded/no portrait (make
    one via POST /api/characters if needed) → the avatar modal's one-click
    create → one row origin card_portrait; no first_image; the debit (if
    user-paid) is images.
 3. Chat: a room → "Visualize this moment" → one row origin chat with
    chat_id + anchor_index set; the debit is images; no first_image.
 4. Studio: session → one render → one row origin studio; the debit is
    studio_images with meta.origin studio; first_image unlocked; Back to the
    index → "Picture this" once, within 0.5 s.
 5. Composer without an anchor: find any surface that still POSTs
    /api/images without `anchor` (Session 1's leftovers say whether one
    exists). If one does, drive it → origin composer. If none, confirm the
    union still lists it and report it as dead weight for the owner.
 6. Totals: `select origin, count(*) from generated_image where user_id=$me
    group by 1` equals your tally; `select count(*) from generated_image
    where origin is null and created_at > $sessionStart` is 0.
 7. Admin: /admin/analytics images section at 1280 and 390 — the per-origin
    counts for "today" equal the SQL; the legacy bucket equals
    `select count(*) from generated_image where origin is null`; a forced
    read failure shows a failure state, not zeros; no horizontal scroll at
    390; dark tokens only.
 8. Late delivery: if the fake provider can be made to go `pending` (a
    prompt token or env), force one studio render durable and let the
    sweeper deliver it → the row's origin is studio and the turn gains the
    tile in ITS place in the thread (not at the bottom). If it cannot, say
    so plainly.
 9. Negative: a direct `POST /api/images` with a stranger's chatRef in
    `anchor` → 404 chat_not_found and NO row; a body without modelId → 400.
    `npm run test:route-guard` clean.

SUITES: npm run typecheck, lint, test:guards, test:images, test:studio,
test:creator-build (never these three in parallel), test:billing,
test:achievements, test:moments, test:db-residue; npx vitest run
src/lib/analytics src/lib/images src/lib/billing.

FIX every defect at the root; a product judgment (the chart's form, the
legacy label's wording, whether "composer" should exist) goes in an "Owner
findings" table with current value, what you saw, what you recommend.
Re-verify what you fixed. Commit via git-committer on branch
fix/image-origin-verify, merge into main, push main. Mark every Session 1
and 2 leftover ✅ fixed (with commit) or leave it listed with a reason. Flip
this board's row 3 and the heading above to ✅.

REPORT as a table — flow, expected origin / achievement / category, measured,
pass/fail, what you changed or recommend — plus the SQL readings verbatim
and the screenshot paths, under "Session 3 leftovers", including what you
could not test (a real managed-model build, a real late delivery, a real
PostHog project). No "perfect".
```

### Session 3 leftovers

*(the agent writes here)*
