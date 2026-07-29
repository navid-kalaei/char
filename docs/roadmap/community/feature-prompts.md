# Community layer — `/feature` implementation prompts

Status: **the program is complete (20/20 stages, 2026-07-25 → 2026-07-28) — this
file is now a RECORD, not a queue.** Every prompt below has run. What is still
worth reading is the **"Delivered" block** under each one: those are the durable
hand-off notes (what the prompt got wrong, what the stage found, which port and
harness it left behind). New community work starts from `docs/features/` and
plan.md's ledger, not from a prompt here.

One copy-pastable prompt per implementation stage. Each is **self-contained**:
it was run in a **fresh session**, in order (stages within a slice are
sequential; the slice 1 and slice 2 tracks were independent of each other). Big
slices were pre-broken into stages sized for one session each.

Conventions every prompt assumes (stated here once, but each prompt is safe
alone because it re-points the session at the canonical docs):

- **Source of truth**: `docs/roadmap/community/plan.md` (ledger, standing
  checklist, wireframe retrieval) + `docs/roadmap/community/architecture.md`
  (the contract). Prompts cite the exact sections that apply.
- **Wireframes are NOT in the repo.** They live in Claude Design project
  `c180029b-17a7-4723-8a29-1c993d599cef`
  (https://claude.ai/design/p/c180029b-17a7-4723-8a29-1c993d599cef). Fetch
  them with the `claude_design` MCP (`https://api.anthropic.com/v1/design/mcp`,
  authenticate via `/design-login`): DesignSync `get_file` with that project
  id. ⚠ `list_projects` does NOT show this project — an empty listing does
  not mean the files are gone; go straight to `get_file`/`list_files` with
  the id. Full file map: plan.md §Wireframes.
- **Preconditions**: each prompt names what must already be landed. The
  session verifies against the plan.md ledger — if a precondition isn't
  landed, it stops and reports instead of building on air.
- **Branch & merge**: work on a feature branch; merge to main only when the
  stage's verification is green. A stage that exposes a public surface wires
  its gates in the same stage — never merged half-gated.
- **Tests ship with the code, not after**: every stage writes its unit +
  isolation tests alongside the code; any stage that adds a route adds
  booted-server (e2e-style) coverage for it; any stage that adds UI ends
  with a `/browse` pass that includes an error path. Extend or add `test:*`
  scripts per the repo's existing pattern.
- **Model · effort in each title**: every stage title ends with the
  recommended model + `/effort` tier — set both (`/model`, `/effort`) in the
  fresh session BEFORE pasting the prompt. Rationale: the stage table at the
  end of this file.
- **Anti-abuse baseline** (architecture §9): every community mutation a
  stage adds — publish, comment, react, fork, report — is rate-limited AND
  `emailVerified`-gated (favorites exempt); the stage's tests cover the
  unverified-email 403 path.
- **Done** = verification green (`npx tsc --noEmit`, `npm run lint`,
  `npm run test:route-guard`, the stage's suites, `/browse` where UI) +
  plan.md ledger updated (mark the stage, e.g. "🟡 3a landed") + affected
  docs updated + committed via the git-committer agent.
- ⚠ **Dev server: use `npx next dev --webpack`.** Turbopack currently garbles
  the `env(safe-area-inset-*)` arbitrary classes into `globals.css` and then
  **500s every route, including API routes** — so a `/browse` pass or a booted
  test server fails in a way that looks like a backend bug (JSON endpoints
  return the HTML error page). Reproduces on a clean `main`; `rm -rf .next`
  does NOT fix it. Verified clean under `--webpack` (2026-07-27).
- **Prompt edits need a second step.** Seeding from `TASK_DEFS` is absent-only,
  so changing a template in code reaches FRESH databases only — an already-seeded
  environment keeps its `llm_prompt` row until the same text is saved + activated
  in `/admin/prompts`. See `docs/architecture/prompts.md`.

---

## Slice 1 — Identity (Epic D) · 2 stages

### 1a · Handle foundation (no public surface yet) — Opus 5 · high — ✅ landed + merged to main 2026-07-26

/feature Community layer, slice 1a — identity foundation. Read
`docs/roadmap/community/plan.md` (ledger + standing checklist + §Wireframes)
and `docs/roadmap/community/architecture.md` §2 in full before planning;
wireframe file "Profile and Handle Wireframes.dc.html" — NOT in the repo,
it lives in the Claude Design project (fetch per plan.md §Wireframes:
claude_design MCP, auth `/design-login`, DesignSync `get_file` with the
project id — `list_projects` won't show it). No preconditions — this is
the first slice. Work on a branch; plan first.

Scope: the `user.handle`/`bio`/`bio_link` migration (plain SQL, 0001-style;
`lower(handle)` unique index) + `src/db/schema/auth.ts` mirror;
`src/lib/community/` bootstrap — `types.ts` (seed the §4 unions) and
`validators.ts` (handle schema `^[a-z0-9_]{3,20}$`, reserved-word denylist
incl. all §7 route names, bio caps); the handle-claim API route (atomic
`UPDATE … WHERE handle IS NULL`, `withUser` + zod); the registration/
onboarding handle step UI (inline availability check, taken/invalid/
suggestion states, "cannot be changed" warning, optional skippable
display-name field) wired via the
`needsOnboarding()` extension so it inherits all four gate mounts.

Out of scope: the public profile page, AttributionChip, anything under
`/u/` (stage 1b).

Tests (same session): handle schema unit tests (valid/invalid/reserved),
claim-route booted-server tests — uniqueness, immutability (second write
fails), unauthenticated 401; onboarding gate probes for handle-missing
across user states; cross-user isolation (user A cannot set B's handle).
`/browse` the onboarding step incl. the taken-handle error path.

Done: verification green, plan.md ledger marks 1a, `docs/architecture/auth.md`
§13 updated for the extended onboarding predicate, commit via git-committer.

### 1b · Public profile + the public-page template — Fable 5 · xhigh — ✅ landed + merged to main 2026-07-26 (geo-block is now a DEPLOY gate, deployment.md §0)

/feature Community layer, slice 1b — public profile `/u/[handle]`. Read
`docs/roadmap/community/plan.md` (ledger + §Wireframes) and
`docs/roadmap/community/architecture.md` §2, §7, §8, §8.1, §9, §10.2-scope
first; wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Profile and Handle Wireframes.dc.html" + "Community Wireframes.dc.html"
(the component-library sheet — the AttributionChip design). Precondition:
1a landed (check the ledger).

Scope: the `/u/[handle]` public page in the `(public)` route group — this
stage sets THE public-page template for every later public page:
server-rendered content with ConsentGate as a crawlable client overlay,
adult self-labels (`rating` meta + RTA label), canonical metadata
(architecture §8.1). `PUBLIC_PATHS` comment-edit for `/u`. Tabs render
intentional empty states (no content types exist yet). Header per wireframe;
public profile avatar renders ONLY a provenance-passing generated image,
else the neutral/initials variant (§10.2 scope — the generator may not
exist yet, so initials is the universal state for now). `AttributionChip`
component (`src/components/community/`, all four variants + the no-handle
legacy fallback — display name only, architecture §3.1) + mount it on
Discover cards (cross-cutting 3). `TrackEntityView` helper + the
`entity_viewed` property contract (§9), first mount here. Display-name
edit affordance in own-profile view. Bio is NOT rendered or edited in this
stage — bio UI ships in 3b with the report plumbing, so public bios are
never unreportable (architecture §2; decided 2026-07-26).

Out of scope: reactions, reports, share button, OG cards (later slices).

Ops (coordinate with me, the owner — do not skip silently): Cloudflare
geo-block rules for the UK + US age-verification states must be live
before this merges (architecture §11 decided log).

Tests (same session): profile page booted-server tests — shows ZERO
private data (assert against a seeded user with private chats/characters),
unknown handle 404; gate-matrix runtime probes for `/u/[handle]` across
all six user states (logged-out / authed-not-onboarded / stored-minor /
onboarded / admin / admin-no-2FA); crawlability check (page HTML contains
content without executing the consent overlay). `/browse` pass: visitor
view, own view, empty tabs, 404 path.

Done: verification green, ledger marks slice 1 ✅, auth.md §13 gate matrix
rows added, commit via git-committer.

---

## Slice 2 — Image generation (architecture §10.1–10.2, §11.1) · prep + 3 stages

### 2.0 · Prep (NOT /feature — do these before 2a–2c) — design-doc session: Fable 5 · xhigh — ✅ done 2026-07-26, owner-approved

1. **Owner decisions** (me): the curated model roster (display names + hint
   tags) and per-image pricing/markup. — ✅ decided via interview, captured
   in `image-generator.md` §1 (Pony Realism v2.2 only; per-model pricing;
   $0.02/image seed).
2. **Design-doc session** (plain prompt, no /feature): *"Write
   `docs/roadmap/community/image-generator.md` — the build spec from
   `docs/roadmap/community/architecture.md` §11.1 + §3.3 + §10.1–10.3.
   Interview me for the model roster and pricing. Cover: catalog seam
   (mirror `char_catalog`), metering/refund on the wallet spine, the
   `image_prompt_from_character` + `image_prompt_from_persona` tasks,
   screen-at-generation, R2 storage contract."* — I review before 2a.
   — ✅ written 2026-07-26 (`79aeb6f90`); **owner review is the remaining
   gate for 2a** (checklist at the doc's end).
3. **Prompt 8 wireframes**: run `docs/DESIGN-PROMPTS-COMMUNITY.md` Prompt 8
   in the Claude Design project; save the output file into project
   `c180029b-17a7-4723-8a29-1c993d599cef` and add it to plan.md §Wireframes.
   — ✅ uploaded 2026-07-26 ("Image Generation Studio Wireframes.dc.html",
   agent-authored v0; review alongside the doc unblocks 2c's wireframe
   precondition).

### 2a · Storage + serving + provenance infra (no UI) — Opus 5 · high — ✅ landed + merged to main 2026-07-26

/feature Community layer, slice 2a — image storage & provenance infra.
Read `docs/roadmap/community/plan.md`, `docs/roadmap/community/architecture.md`
§3.3 (storage) + §10.2, and `docs/roadmap/community/image-generator.md`
first. Preconditions: the design doc exists and is owner-approved; slice 1
not required (this track is independent).

Scope: Cloudflare R2 wiring — env contract entries (`check:env`,
`.env.production.example`, deployment doc §0/§8), MinIO or dev-bucket for
local dev; the `generated_image` migration (user_id; subject columns
character_lineage_id + persona_id — both nullable, exactly one set, §3.3;
content hash = R2 key, explicit flag, screen verdict, prompt metadata);
the authorizing `/img/[hash]` route (owner-only for private, public for
published, 404 on removed/hidden, long cache headers with bounded ~24h
TTL) + its `PUBLIC_PATHS` comment-edit — the route self-authorizes per
image and must serve logged-out visitors and OG scrapers; the Cloudflare
cache-purge helper; the provenance membership-check
helper (`generated_image.hash` lookup); backups-doc note (no nightly blob
dump — R2 durability + DB index is the recovery story).

Out of scope: generation calls, metering, any UI (2b/2c).

Tests (same session): `/img/[hash]` booted-server tests — owner sees own
private image, other user 404s (isolation), public/removed/hidden
behaviors; a cookie-less (logged-out) request reaches a published-state
image (`PUBLIC_PATHS` wired); provenance helper refuses foreign bytes
(hash not in table);
`npm run check:env` passes with the new vars.

Done: verification green, ledger marks 2a, deployment + backups docs
updated, commit via git-committer.

### 2b · Generation pipeline (metered, screened — still headless) — Fable 5 · xhigh — ✅ landed + merged to main 2026-07-26 (delivery record: plan.md §Slice 2 "Stage 2b")

/feature Community layer, slice 2b — generation pipeline. Read
`docs/roadmap/community/plan.md`, `docs/roadmap/community/architecture.md`
§10.1 + §11.1, and `docs/roadmap/community/image-generator.md` first.
Precondition: 2a landed (check the ledger).

Scope: the model-catalog seam (owner-curated, display name + hint tag +
price; provider/model routing hidden — mirror the `char_catalog` pattern);
the metered generation flow on the prepaid-wallet spine (reserve → call →
settle; refund on failure — user NOT charged); screen-at-generation
(multimodal `publish_screen`-family task; verdict + explicit flag stored
on `generated_image`; fail-closed on apparent-minor and real-person/NCII
axes); the `image_prompt_from_character` and `image_prompt_from_persona`
prompt-registry tasks (`llm_prompt` store, owner-tunable in /admin/prompts);
bytes to R2 via the 2a contract. Add a fake-provider seam for tests
(pattern: `CHAR_FAKE_INFERENCE`).

Out of scope: all UI (2c).

Tests (same session): metering — happy path debits, failure refunds,
refusal stores verdict and is not billed; explicit flag stamped; prompt
tasks resolve from the registry; provenance rows written; isolation
(user A cannot read B's generated images). Booted-server tests for any
route added.

Done: verification green, ledger marks 2b, prompts/architecture docs
updated per conventions, commit via git-committer.

### 2c · Studio UI + inline avatar modal — Sonnet 5 · medium — ✅ landed + merged to main 2026-07-27 (slice 2 ✅ complete; feature doc: `docs/features/image-studio.md`)

/feature Community layer, slice 2c — the image generation studio. Read
`docs/roadmap/community/plan.md` (§Wireframes — Prompt 8's wireframe file),
`docs/roadmap/community/architecture.md` §11.1, and
`docs/roadmap/community/image-generator.md` first. Preconditions: 2a + 2b
landed; Prompt 8 wireframes exist in the design project.

Scope: the studio screen (character-rooted; model picker with display
name + hint + price, remembers last choice; prompt field via the existing
`generate-wand.tsx` Accept/Regenerate/Edit pattern; generate action with
price + insufficient-balance top-up nudge); progress + result states
(save / set-as-avatar / publish / generate-another / discard — publish is
a STUB this stage, hidden or disabled: `published_image` + the image
publish flow ship in 5c, which wires it); the character's private image
library strip (viewer shows the
prompt, "reuse this prompt"); ALL Prompt-8 states — insufficient balance,
failed (not charged — say so), safety-refused (calm copy, prompt kept),
explicit-flagged badge; the INLINE avatar-generation modal as a shared
component (compact studio: collapsed model default, pre-filled prompt,
in-modal progress, pick-from-existing; character-rooted AND persona-rooted
variants) — mounted later by slices 3 and 5. Set-as-avatar copies bytes
into the avatar `bytea` store (§10.3 crossover rule).

Ops (coordinate with me): enable the Cloudflare CSAM Scanning Tool.

Tests (same session): component/route tests for every state above;
`/browse` pass — full generate flow with the fake seam, PLUS the
insufficient-balance and safety-refusal error paths.

Done: verification green, ledger marks slice 2 ✅, feature doc written
(`docs/features/`), commit via git-committer.

**Delivered — what 3a can rely on** (deltas from the prompt above, all
deliberate; full record in plan.md §Slice 2 "Stage 2c"):

- **The prompt field derives ON ENTRY**, not on click (owner call — it costs one
  metered task per mount). It rides three new opt-in props on
  `generate-wand.tsx` (`autoStart` / `fillOnResult` / `confirmRegenerate`) plus a
  returned `recordOutcome`; every pre-existing wand caller is unchanged.
- **Publish is ABSENT from the result actions, not a disabled stub.** 5c mounts
  the real action — there is nothing to un-hide.
- The shared modal is `src/components/images/avatar-generation-modal.tsx`:
  - persona-rooted → the `PersonaAvatarModal` wrapper
    (`open`/`onClose`/`personaId`/`name`/`description`/`reason`/`onApplied`); it
    already POSTs the avatar apply, so 3a only mounts it.
  - profile picker → `<AvatarGenerationModal mode="pick" pickScope="all" …>`.
- ~~⚠ 3a must add the profile-avatar TARGET~~ — **resolved differently in 3a**:
  profile avatars are a POINTER (`user.avatar_image_hash`, re-verified at read),
  not a §10.3 byte copy, so 3a added a dedicated
  `POST /api/community/profile/avatar` instead of extending `AvatarTarget`.
  `AvatarTarget` remains `characterLineageId | personaId` — correct as-is.
- The picker is provenance-safe by construction: `GET /api/images?scope=all`
  already returns only the viewer's own non-`refuse`d rows, which IS the §10.2
  membership set — no extra filtering needed for "offers only
  provenance-passing images".
- Next migration number is **0028** (0027 = the `generated_image` listing index).
- Open, not blocking: the pipeline has no global concurrency cap —
  `docs/roadmap/engineering/image-pipeline-concurrency-and-memory.md`.

---

## Slice 3 — Persona publishing (Epic I) · 2 stages + 1 docs deliverable

### 3a · Publish flow + persona page — Fable 5 · xhigh — ✅ landed + merged to main 2026-07-27 (delivery record: plan.md §Slice 3 "Stage 3a" + `docs/features/persona-publishing.md`; open items: `slice-3a-followups.md`)

/feature Community layer, slice 3a — persona publishing. Read
`docs/roadmap/community/plan.md` (ledger + §Wireframes) and
`docs/roadmap/community/architecture.md` §3.4, §7, §8, §10.1, §10.2 first;
wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Persona Publishing Wireframes.dc.html". Preconditions: slice 1
AND slice 2 landed (attribution/page template + avatar gate/inline modal).

Scope: migrations `published_persona` + `published_persona_version` +
`persona.based_on_public_id/seq`; the publish flow — first
`IrreversibilityModal` mount (build it as the shared template component),
`publish_screen` on persona text (reuse the fail-closed card-moderation
policy), the §10.2 avatar gate (generated avatar via the 2c inline modal
in persona-rooted mode, or publish avatar-less → neutral chip — never a
dead-end); version-on-republish (append, never a new identity); the
`/p/[id]` public page on the 1b template (+ `[[...slug]]` acceptance +
`personaUrl()` in `src/lib/community/urls.ts`), `PUBLIC_PATHS` edit;
tombstone-on-delete — first `Tombstone` component mount. Also: the
profile-avatar picker in the own-profile view (pick-from-existing mode of
the 2c inline modal, scoped to all the user's generated images — §10.2 is
pick-only for profile avatars) and the `TrackEntityView` mount on the new
page (§9).

Out of scope: reactions, reports, bio UI, use-this-persona (3b).

Tests (same session): version immutability (republish appends; published
rows never mutate), publish-screen refusal path, avatar-gate refusal of
non-generated bytes, tombstoned persona still renders pinned snapshots,
cross-user isolation, gate-matrix probes for `/p/[id]` (all six states),
slug canonical redirect, the profile-avatar picker offers only
provenance-passing images. `/browse`: publish incl. the avatar-gate path,
a screen-refusal error path, a profile-avatar pick; tombstoned page.

Done: verification green, ledger marks 3a, auth.md §13 rows, commit via
git-committer.

**Delivered — what 3b can rely on** (deltas from the prompt above, all
deliberate; full record in plan.md §Slice 3 "Stage 3a" +
`slice-3a-followups.md`):

- ⚠ **Deploy gate: 3b's reports + priority email must land before any
  PRODUCTION deploy that includes 3a** — 3a created the first user-published
  public UGC and it currently has no report path
  (`slice-3a-followups.md` §1). Merging 3a to main is fine; deploying is not.
- **`publish_screen` is an INTERNAL registry task**, not the BYOK
  `moderateCardText` path (a user connection could forge that): platform-paid,
  pinned `char-screen`, FAIL-CLOSED, policy categories injected from
  `moderation-policy.yaml`. Its `kind` enum is already
  `persona | character | chat` — 4a/5a reuse it by passing their kind, no new
  task. Executor to copy: `src/lib/community/publish-screen.ts`; in tests the
  verdict is driven by `FAKE_SCREEN_REFUSE/FLAG/ERROR` markers in the content
  under `CHAR_FAKE_INFERENCE`. Real-provider verified (live refusals on both
  fail-closed axes — see the feature doc).
- **Shared components live and tested**: `IrreversibilityModal`
  (4-slot template; the footer `options` slot is where 4a's anonymous toggle
  mounts) and `Tombstone` in `src/components/community/`. The persona flow
  deliberately shipped WITHOUT an anonymous toggle — §3.4 has no column;
  anonymity is chats-only (decision 1) unless the contract changes.
- **§9 plumbing exists**: `emailVerifiedGate()` in
  `src/lib/community/guards.ts` (3b's react/report mutations call it) and the
  `RateBucket` pattern (`persona_publish` knobs in `.env.production.example` +
  compose — copy that pairing for new buckets). `ApiError` now carries the
  server's `{code}` — clients branch on `err.code`, never message text.
- **3b needs migrations only for `reaction` + `content_report`** — the
  `persona.based_on_public_id/seq` columns landed dormant in 0028. Next
  migration number: **0029**.
- **Read helpers for the persona page/CTA**: `getPublishedPersona`,
  `getVersionContent`, `listVersionMeta`, `publishedStateForPersona`,
  `livePublishedBySource` (`src/lib/community/published-personas.ts`) +
  `personaUrl()`/`slugify()`. The `/p` page has NO ⋯ menu yet — 3b adds it
  (first consumer: "Report persona"); the ReactionBar mounts in the CTA row
  per wireframe §02.
- **Also assigned to 3b** (from `slice-3a-followups.md` §2): the §5
  account-deletion tombstone — `retireDeletedUser`
  (`src/lib/auth/account-cleanup.ts`) must set
  `removed_at`/`removed_kind='account'` on the user's live `published_persona`
  rows (~6 lines; mirror `tombstoneOwnPersona`; the `account` tombstone
  variant already renders and is tested).
- **Test harness**: extend `scripts/persona-publish-tests.mjs`
  (`npm run test:persona-publish`, port **3194** + a pre-boot port-squat guard
  — copy that guard into any new suite; a stale server on a shared port
  silently absorbs the run with the wrong env).

### 3b · Reactions + reports (+ the SLA email) + use-this-persona — Opus 5 · high — ✅ landed + merged to main 2026-07-27 (delivery record: plan.md §Slice 3 "Stage 3b"; feature doc: `docs/features/community-social.md`)

/feature Community layer, slice 3b — first social mounts. Read
`docs/roadmap/community/plan.md` and `docs/roadmap/community/architecture.md`
§4, §9, §10.4 (SLA) first; wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Persona Publishing Wireframes.dc.html"
+ "Community Wireframes.dc.html" (the component library sheet).
Precondition: 3a landed.

Scope: the `reaction` table + `ReactionBar` component (pinned emoji union
❤️ 🔥 😂 😭 😳 👀, counts-only reads, one-per-emoji-per-user) mounted on
the persona page; bio UI — edit affordance (own profile) + render on
`/u/[handle]` (columns landed in 1a; deferred here so public bios ship
WITH the report plumbing, architecture §2); the `content_report` table +
`ReportModal` (closed
reason union) mounted on persona + bio — **including the immediate admin
email on `underage`/`nonconsensual` report creation** (existing email
infra; pulled forward from slice 7 — until the queue UI exists this email
is the only visibility on reports); "Use this persona" idempotent copy
(provenance dedup, stateful CTA) + upstream update offer (one-tap /
ask-when-edited); rate limits + `emailVerified` gate on react/report per
§9 (401-prompts sign-in in place for logged-out — the gate helper is
`emailVerifiedGate()` in `src/lib/community/guards.ts`, built in 3a).
Also: the §5 account-deletion tombstone for published personas —
`retireDeletedUser` (`src/lib/auth/account-cleanup.ts`) sets
`removed_at`/`removed_kind='account'` on the user's live
`published_persona` rows (handed off from 3a, see
`slice-3a-followups.md` §2; mirror `tombstoneOwnPersona` — the `account`
tombstone variant already renders).

Tests (same session): reaction one-per-emoji-per-user + counts-only read
shape + viewer-own-rows, unverified-email 403, rate-limit path, priority
email fires on the two reasons and NOT on others, copy idempotency
(second tap opens, never duplicates), update-offer never clobbers an
edited copy, bio caps/link validation + the bio report path, account
deletion tombstones the user's published personas (kind `account`, chip
flattens to "deleted user"), isolation on
every new table. `/browse`: react, report, bio edit,
use-persona flows incl. the signed-out prompt path.

Done: verification green, ledger marks slice 3 code ✅, commit via
git-committer.

### 3c · ToS + safety runbook (plain docs session, no /feature) — Fable 5 · xhigh — ✅ done 2026-07-27 (delivery record: plan.md §Slice 3 "Stage 3c")

⚠ **Most of this already exists** — the 3b session wrote it unprompted
(commit `1118367cc`). This is a REVIEW-and-finish session, not a drafting
one. Do not rewrite what is there unless it is wrong.

Already written, in scope for your review:
`docs/operations/moderation-runbook.md` (SLA, triage, NCMEC §3, DSA §6,
removal-until-slice-7, owner action items) and `src/app/terms/page.tsx` §5
(license grant, remixable-forever, "Deletion leaves a record" =
the tombstone disclosure).

The one genuine gap: **the anonymity-vs-moderation disclosure is absent**
from the ToS. Anonymous publishing itself does not ship until 4a, so write
the ToS paragraph now — publishing anonymously hides identity from the
public, NOT from moderation or from a legal request — and note in the 4a
prompt that the toggle's inline copy must match it.

Also do: read the two artifacts against
`docs/roadmap/community/architecture.md` §11 decided log + plan.md slice 3
and fix anything that drifted; confirm the runbook's §7 owner action items
are still accurate. Drafted in-house throughout — owner-accepted, ships
without counsel review.

---

## Slice 4 — Chat publishing & forking (Epic B) · 2 stages

### 4a · Publish flow + read-only page — Fable 5 · xhigh — ✅ landed + merged to main 2026-07-27 (delivery record: plan.md §Slice 4 "Stage 4a")

/feature Community layer, slice 4a — chat publishing + the read page.
Read `docs/roadmap/community/plan.md` (ledger + §Wireframes) and
`docs/roadmap/community/architecture.md` §3.2, §7, §8, §10.1 first;
wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Chat Publishing Wireframes.dc.html". Precondition: slice 3
landed (persona gate + shared components exist).

Scope: migrations `published_chat` + `published_chat_message`; the publish
flow from the chat header ⋯ menu — IrreversibilityModal instance, the
persona gate (persona not published → inline publish step, never a
dead-end), anonymous toggle (mounts in the shared IrreversibilityModal's
footer `options` slot, built for exactly this in 3a; carries the "hides
your identity from the public — not from moderation" disclosure, and its
inline copy must match the `/terms` §5 anonymity paragraph written in 3c),
title + optional description,
`publish_screen` on the transcript (chunked for long chats,
allow/refuse/allow-and-flag); transcript freeze = visible messages only
(hidden + non-selected swipes excluded); the `/s/[id]` read-only page on
the public template (+ slug + `publishedChatUrl()`), visually distinct
from the live room, per-message ReactionBar + report affordance, a
page-level report affordance (reports accept kind `chat`), persona chip
(unlinked snapshot when anonymous), the `TrackEntityView` mount (§9),
`PUBLIC_PATHS` edit; owner-side
"Published ✓" badge + editable title/description; delete → tombstone.

Out of scope: forking, Continuations, Comments (4b).

Tests (same session): transcript freeze (edit source after publish — no
leak), hidden/swipe exclusion, anonymous rows absent from profile and
unlinked persona chip, publish-gate refusals (character not public /
persona not published), screen refusal + allow-and-flag rows, per-message
reaction target ids, isolation, gate probes for `/s/[id]`, slug redirect.
`/browse`: publish (attributed + anonymous + persona-gate variants) and
an error path; read page logged-out.

Done: verification green, ledger marks 4a, auth.md §13 rows, commit via
git-committer.

**Delivered — what 4b can rely on** (deltas all deliberate; full record in
plan.md §Slice 4 "Stage 4a"):

- **`published_chat.fork_of_published_chat_id`/`fork_point_seq` landed DORMANT
  in 0030** — 4b's migration only adds the PRIVATE-chat columns
  (`chat.forked_from_published_chat_id/seq`) + the `comment` table. Next
  migration number: **0031**.
- Read helpers in `src/lib/community/published-chats.ts`:
  `getPublishedChat`, `listPublishedChatMessages` (frozen transcript —
  fork-copy source), `publishedStateForChat`, `livePublishedChatsBySource`,
  `listPublishedChatsForUser/ForPersona` (both EXCLUDE anonymous — keep that
  posture for Continuations: private forks only count, published forks list).
  `fork_count` column exists, unread; bump it in the fork write.
- The composite message target id has ONE builder/parser —
  `chatMessageTargetId()`/`parseChatMessageTargetId()` in `community/types.ts`;
  "Branch from here" should address messages by the same public seq.
- `/s` page: `src/app/(public)/s/[id]/[[...slug]]/page.tsx` — per-message
  `id="msg-N"` anchors exist (report email deep-links); mount Continuations +
  Comments below the transcript; the fork CTA bar goes above them (wireframe
  §02). The owner-side modals live in `src/app/chat/[id]/publish-chat.tsx`.
- Comments accept kinds `character|chat|image` (§4) — extend `targets.ts`'s
  `chat` case is already live; `comment` kind still returns false until 4b.
- Test harness: `scripts/chat-publish-tests.mjs`, port **3192** (+ squat
  guard); extend it or take 3191 for a new suite. `nightly.yml` already raises
  `CHAR_CHAT_PUBLISH_RATE_*`.

### 4b · Fork + Continuations + Comments — Opus 5 · high — ✅ landed + merged to main 2026-07-27 (slice 4 ✅ complete; delivery record: plan.md §Slice 4 "Stage 4b"; feature doc: `docs/features/community-forks-comments.md`)

/feature Community layer, slice 4b — forking + comments. Read
`docs/roadmap/community/plan.md` and `docs/roadmap/community/architecture.md`
§3.2 (fork) + §4 (comment) first; wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Chat Publishing Wireframes.dc.html" + "Community Wireframes.dc.html"
(the component-library sheet — the Comments design). Precondition: 4a
landed.

Scope: `chat.forked_from_published_chat_id/seq` columns; the fork flow —
one flow for fork-from-end and branch-from-any-message (brief confirm
showing the branch point, then straight into a live chat), copies
published messages up to the branch point, pins the published chat's
`character_card_id`, bumps `fork_count`; "forked from …" provenance link
on the private chat; Continuations section on `/s/[id]` (published forks
only; private forks only count); the shared `Comments` component (one
level of replies, top/new sort, report per comment, removed placeholder)
+ `comment` table, mounted below the transcript; rate limits +
`emailVerified` on comment/fork mutations.

Tests (same session): fork pins the version (later character updates
don't reach it), fork-copy stops at branch point, private fork increments
count but absent from Continuations, later publish of a fork lands in
Continuations with `fork_of_*` stamped, comment one-level-max enforced
server-side, comment removed-placeholder, isolation, signed-out fork
prompts sign-in. `/browse`: fork from end + mid-message, comment incl.
an error path.

Done: verification green, ledger marks slice 4 ✅, feature doc, commit via
git-committer.

---

## Slice 5 — Character page, publish & remix (Epics A + H + C2) · 3 stages

### 5a · Character publish + page core — Opus 5 · high — ✅ landed + merged to main 2026-07-27 (delivery record: plan.md §Slice 5 "Stage 5a"; feature doc: `docs/features/character-publishing.md`)

/feature Community layer, slice 5a — character publishing + `/c/[id]`
core. Read `docs/roadmap/community/plan.md` (ledger + §Wireframes) and
`docs/roadmap/community/architecture.md` §3.1, §7, §8, §10.1, §10.2 first;
wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Character Page Wireframes.dc.html". Precondition: slice 4
landed.

Scope: migration — `published_character` new columns (removed_*,
featured_at, counters) + `published_character_version` + the seq-1
backfill for existing catalog rows (idempotent; legacy avatars
grandfathered per §10.2); user-facing publish flow (remixable-forever
notice, multimodal `publish_screen`, §10.2 avatar provenance gate —
import-publish mounts the 2c inline picker); the `/c/[id]` page on the
public template (+ slug + `characterUrl()`): hero (Start chat CTA,
stats, tags), curated About with expand, version timeline (every version
chattable, current marked; new-version publish appends), public-chats
shelf (Top / Most viewed / New chips — views read 0 until slice 6),
Comments mount, the character ReactionBar mount (characters are reactable,
C1/§4 — ⚠ absent from the Character Page wireframe; place it per the
persona-page pattern), a character-level report affordance, the
`TrackEntityView` mount (§9); `PUBLIC_PATHS` edit; `archived_at` honored
in reads.

**Also in scope — widen the B1 chat-publish gate to the version table
(carried over from 4b; do NOT defer this).** `publishChat`'s character
gate (and its UX twin `isCharacterCardPublic`) currently match the chat's
pinned `card_id` against `published_character.card_id`, i.e. against the
CURRENT snapshot only. THIS SLICE is what makes that card move on every
new version, so leaving the gate as-is turns a rare failure into a
routine one: every fork (its pinned card is the story's, by decision 4)
and every chat that lags a version becomes unpublishable with a
misleading "character isn't public". Replace the equality with "is this
card ANY published version of a live character" —
`published_character_version v JOIN published_character c ON
c.public_id = v.public_id WHERE v.card_id = $1 AND c.archived_at IS NULL
AND c.removed_at IS NULL` — which is the honest reading of B1, since
decision 18 makes every published version publicly chattable. Single-
source the predicate (the two call sites spell the WHERE separately
today — fragility rule 3) and keep the deliberate refusal intact: a card
that was NEVER published (a private edit, an unpublished remix) must
still fail. Test both: a fork of a story whose character has since been
versioned publishes; a privately-edited card still 422s.

Out of scope: remix (5b), image gallery/highlights/updates (5c).

Tests (same session): backfill idempotent (run twice), version
chattability incl. old versions, publish refusals (screen, avatar gate),
catalog reads exclude archived+removed, character reaction write +
counts-only read, isolation, gate probes for
`/c/[id]`, slug redirect. `/browse`: publish incl. an error path, page
logged-out + as owner.

Done: verification green, ledger marks 5a, auth.md §13 rows, commit via
git-committer.

**Delivered — what 5b can rely on** (deltas all deliberate; full record in
plan.md §Slice 5 "Stage 5a" + `docs/features/character-publishing.md`):

- **A `published_character` row with no `published_character_version` row is now
  an invalid state.** Every publish appends one and migration 0032 backfilled
  the legacy catalog — so any fixture or hand-written SQL that seeds a catalog
  row must seed its version row too, or the character is invisible to the B1
  gate and its avatar stops serving. This broke the 4a/4b test fixtures on day
  one. Next migration number: **0033**.
- **ONE publish core, two doors**: `publishCharacter(userId, lineageId, { avatarGate })`
  in `src/lib/community/published-characters.ts`, called by the user route AND
  the admin's `POST /api/admin/publish/[id]`. **5b's H2 distinctness gate slots
  into that gate order** (documented in the module header) — put it beside the
  §10.2 avatar gate so both doors inherit it. The inline resolution modal reuses
  the same 2c picker the avatar gate already mounts
  (`components/community/character-publish-flow.tsx` is the pattern).
- **The B1 predicate is `publishedCharacterForCard()`** — in
  `characters/published-catalog.ts`, NOT `community/`, to keep
  `published-chats.ts` import-acyclic. Three call sites share it (chat-publish
  gate, its UX twin, the public-avatar gate). A remix pins a source VERSION, so
  read `listCharacterVersions()` / `getVersionCardId()` from the same module.
- ⚠ **Discover was restructured right after 5a** (not a community slice; see
  `docs/features/discover-page.md` #9–#11) and 5b's H3 "+N variants" stacking
  lands in exactly those files. Two things changed under you: sorts are now a
  registry in `discover-rank.ts` (label AND comparator per `SortKey`), and every
  global signal keys by the catalog `public_id` rather than the snapshot
  `card_id`. `DiscoverCardData` gained `reactions?`; add the remix badge beside
  it, not instead of it.
- **`featured_at` is live** as the Staff-picks / spotlight signal, toggled by
  `PATCH /api/admin/publish/[id]` (takes the PUBLIC id — POST/DELETE take the
  lineage id). It replaced the card-level `favorite` flag.
- Test harness: `scripts/character-publish-tests.mjs` (`npm run
  test:character-publish`, port **3190** + the squat guard), registered in
  `ci-http-suites.mjs`. The catalog-mechanics suite is
  `test:public-library-native` (DB-only) — the version-bump ranking regression
  lives there.
- Residual 5b may want to close: the daily spotlight is still pinned first in
  the Discover grid even under an explicit sort.

### 5b · Remix + lineage — Opus 5 · high — ✅ landed + merged to main 2026-07-27 (delivery record: plan.md §Slice 5 "Stage 5b"; feature doc: `docs/features/character-remix.md`)

/feature Community layer, slice 5b — remix. Read
`docs/roadmap/community/plan.md` and `docs/roadmap/community/architecture.md`
§3.1 (remix) first; wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Character Page Wireframes.dc.html".
Precondition: 5a landed.

Scope: `character_remix` table (stamped at remix time, permanent, pins
source version); the Remix action (copy into own editable characters,
open editor); the H2 distinctness gate at publish (server check: not same
name AND avatar; inline resolution modal — name suggestion one-tap,
avatar via the 2c inline picker, generate or pick-existing, progress
in-modal, never a detour); lineage section ("remix of Parent v3 ←
origin", deep chains collapse), Remixes shelf + family stats on the
original + the origin creator's profile headline counts including the
downstream family aggregate (H5); the remix badge (full + corner-glyph
variants) on cards and hero + the "+N variants" stacking affordance when
an original and its remixes co-rank in a grid (H3 — Discover); remix
notifications deferred to slice 6 (write no notification rows yet).

Tests (same session): remix provenance permanence (source edits never
reach the remix; row survives source tombstone), distinctness gate — both
hit and clean paths, family stats aggregation incl. the profile headline
aggregate, co-ranked family rows stack to one card ("+N variants"),
isolation. `/browse`:
remix → edit → publish incl. the duplication-hit resolution path.

Done: verification green, ledger marks 5b, commit via git-committer.

**Delivered — what 5c can rely on** (full record in plan.md §Slice 5 "Stage 5b" +
`docs/features/character-remix.md`):

- **Next migration number: 0034.** 0033 added `character_remix` +
  `published_character_source_lineage_idx`.
- **The publish core's gate order moved**, and 5c's image-publish gate should
  read it before adding anything: a remix now (a) inherits its pinned source
  version's avatar through the §10.2 provenance check, and (b) skips 5a's
  `already_public` refusal when the card is live under its OWN source. Both are
  recorded as contract in architecture §3.1.
- **`ApiError` now carries the raw error body** (`err.body`, `unknown` — the
  caller safeParses it). That is how the H2 refusal ships the material its modal
  needs; the image-publish refusals can use the same seam instead of parsing
  message text.
- **`published-cards.ts`** is the ONE resolver for "a list of published
  characters" (catalog rows → name/url/avatar card). It lives outside
  `published-catalog.ts` deliberately: resolving a name pulls in `characters.ts`,
  which imports the catalog, and the cycle would only ever show up as an
  undefined at module-eval time.
- **The `/c/[id]` page now has five sections + Lineage**; 5c's gallery and
  message highlights slot between About and Public chats per the wireframe's
  reading order.
- Test harness: `scripts/character-remix-tests.mjs` (`npm run
  test:character-remix`, port **3189** + the squat guard), in `ci-http-suites.mjs`.

### 5c · Image publish + gallery + highlights + version updates — Opus 5 · high — ✅ landed + merged to main 2026-07-28 (slice 5 ✅ complete; delivery record: plan.md §Slice 5 "Stage 5c"; feature doc: `docs/features/character-gallery.md`)

/feature Community layer, slice 5c — images on the character page +
version-update offers. Read `docs/roadmap/community/plan.md` and
`docs/roadmap/community/architecture.md` §3.3 (published_image), §10.3,
§10.4 first; wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Character Page Wireframes.dc.html".
Precondition: 5b landed.

Scope: `published_image` migration; the image publish flow (from studio
result + character gallery; IrreversibilityModal short-copy instance;
§10.2 provenance; character must be public); the character-page gallery
grid + lightbox (ReactionBar + Comments + a report affordance inside,
publisher attribution);
creator hide (`hidden_by_character_creator` — page-only, quiet hidden
state in the creator's management view); image delete → tombstone, R2
bytes purged only if unreferenced + CDN purge (§5); message highlights
section (most-reacted messages across public chats, Most-viewed filter,
read-in-context + Branch-from-here); the "update available" offer on
affected chats, computed from the chat's pinned version vs the latest
(offer-never-push — pinned chats never mutate). The `character_updated`
NOTIFICATION write is deferred to 6b with the `notification` table —
write no notification rows yet (same as 5b's remix deferral).

Tests (same session): gallery-image delete keeps referenced avatar blobs
+ purges unreferenced, hide affects page only (survives in profile),
highlight ranking, update offer never mutates a pinned chat, explicit
flag propagates to `published_image`, isolation, lightbox comment/react
paths. `/browse`: image publish, hide, delete-tombstone, an error path.

Done: verification green, ledger marks slice 5 ✅, feature doc, commit
via git-committer.

---

## Slice 6 — Browse & retention (Epics F, G, E) · 3 stages

### 6a · Favorites + view counting — Sonnet 5 · medium — ✅ landed + merged to main 2026-07-28 (delivery record: plan.md §Slice 6 "Stage 6a"; feature doc: `docs/features/community-favorites-and-views.md`)

/feature Community layer, slice 6a — favorites + views. Read
`docs/roadmap/community/plan.md` and `docs/roadmap/community/architecture.md`
§4 (favorite, view counting) first; wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Retention Surfaces Wireframes.dc.html". Precondition: slice 5 landed.

Scope: `favorite` table + `FavoriteStar` (visually distinct + physically
separated from the reaction heart) mounted on characters, published chats,
images; `/favorites` page (signed-in; tab per type, recently-saved order,
teaching empty state); the view-count dedupe table + rolled-up counters
per the §4 definition (24h viewer-hash window, salted IP for logged-out,
author self-views excluded, dedupe rows prunable) — wire real counts into
the Most-viewed chips and stats that have been reading 0 since slices 4–5.
Favorites are exempt from the `emailVerified` gate (§9) but stay
rate-limited.

Tests (same session): favorite privacy — no counts exposed on ANY surface
or API shape, absent from profiles, no notification written; view dedupe
(same viewer 24h = 1), self-view excluded, logged-out hash path;
isolation; `/favorites` requires a session (logged-out redirected).
`/browse`: star/unstar, favorites page, empty state.

Done: verification green, ledger marks 6a, commit via git-committer.

### 6b · Notifications inbox (retro-wiring) — Opus 5 · high — ✅ landed + merged to main 2026-07-28 (delivery record: plan.md §Slice 6 "Stage 6b"; feature doc: `docs/features/community-inbox.md`)

/feature Community layer, slice 6b — the inbox. Read
`docs/roadmap/community/plan.md` and `docs/roadmap/community/architecture.md`
§4 (notification) first; wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Retention Surfaces Wireframes.dc.html".
Precondition: 6a landed.

Scope: `notification` table (aggregated: unique open row per
(user, kind, target), repeat events bump count/last_actor_at; no actor ids
on `reacted`); retro-wire writes into the existing slice 3–5 actions —
`reacted`, `commented`, `forked`, `fork_published`, `remixed`,
`remix_published`, `content_removed` (write path ready for slice 7),
`character_updated` (write it here on version publish — 5c deliberately
shipped only the update-available offer); the bell + unread
badge in the app chrome (all three `AppNav` mounts — check
`docs/architecture/app-shell-and-navigation.md`) + `/inbox` page
(reverse-chron, aggregated entries, read/unread, empty state, every entry
links to its target).

Tests (same session): aggregation (3 reacts = one row count 3), read
clears, per-kind write fires from each source action, no notification on
favorites or self-actions, isolation; `/inbox` requires a session.
`/browse`: badge increments, inbox
populated + empty, entry navigation.

Done: verification green, ledger marks 6b, commit via git-committer.

**Delivered — what 6c (and 7a) can rely on** (deltas all deliberate; full record
in plan.md §Slice 6 "Stage 6b" + `docs/features/community-inbox.md`):

- **Next migration number: 0037.** 0036 added `notification` +
  `character_lineage_current_card_idx` — the §10.4 fan-out asks "who holds this
  CARD" across all users, which the user-leading lineage index cannot serve
  (EXPLAIN'd at 200k rows: 11.7 ms seq scan → 0.03 ms).
- **6b added NO env var, NO API route and NO public path.** Reading is a side
  effect of `/inbox`'s own render (`markAllRead` AFTER the list read — 6a's
  view-counter posture), so there is nothing new to rate-limit or allowlist. If
  you reuse that pattern it costs exactly one trap: any `<Link>` to such a page
  needs `prefetch={false}`, or a hover-prefetch performs the side effect.
- **The bell is deliberately NOT a `NavItem`.** `PRIMARY`/`WORKSHOP`/tail still
  drive every other row (and `moreActive` derives from them), but the badge
  forced a bespoke `BellRow` in `app-nav.tsx`. 6c's gallery entry is an ordinary
  `NavItem` behind the §11.3 gate; slice 8 does the full nav-wireframe pass.
- ⚠ **All three `AppNav` mounts now pass `unreadNotifications`**
  (`(app)/layout.tsx`, `PublicShell`, `chat/layout.tsx`). A prop added to one
  mount and not the others is the documented shell trap — if 6c gives its gallery
  entry a prop, it belongs in all three.
- **Badge freshness is a solved trap worth knowing**: a layout prop is only as
  fresh as the last render of that layout, and Next reuses a layout across a soft
  navigation that doesn't change it (measured: stale within one layout; fresh
  across route groups and on hard load). `/inbox` ships `RefreshBadge` —
  `router.refresh()` once, only when the visit actually cleared something. Any
  later COUNTED nav entry inherits the same problem.
- **`targetOwner()` now sits beside `publicTargetExists`** in
  `community/targets.ts`, both exhaustive over `CommunityTargetKind` +
  `assertNever` — a new target kind is a compile error in two places now.
- **For 7a — the `content_removed` seam**: one call,
  `notify({ userId, kind: "content_removed", targetKind, targetId })`; it never
  throws, so a cascade cannot fail because its notification did. ⚠ **There is no
  reason column.** §5 says the notification carries a "reason category" and 6b
  shipped none on purpose (nothing dead left behind for a slice that hadn't run)
  — 7a decides: join its own `moderation_action` row at read time, or add the
  column in its own migration. The inbox already renders the entry, its icon and
  a "Content rules" link.
- **Open decision raised by 6b, parked in architecture §11 item 6**: a reply
  notifies the CONTENT's owner, not the person being replied to. Closing it
  amends the §4 union (a `replied` kind, or a `comment` target that resolves to
  a page). Blocks nothing; trigger is comments getting real traffic.
- Test harness: `scripts/community-notifications-tests.mjs` (`npm run
  test:community-notifications`, port **3186** + the squat guard), registered in
  `ci-http-suites.mjs`. Next free port below it: **3185**.

### 6c · Gallery + tags (+ the launch-gating decision) — Sonnet 5 · medium — ✅ landed + merged to main 2026-07-28 (slice 6 ✅ complete; delivery record: plan.md §Slice 6 "Stage 6c"; feature doc: `docs/features/community-browse.md`)

/feature Community layer, slice 6c — gallery + tag browse. Read
`docs/roadmap/community/plan.md` and `docs/roadmap/community/architecture.md`
§7, §8, §11.3 first; wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Retention Surfaces Wireframes.dc.html".
Precondition: 6b landed. FIRST: ask me the open §11.3 decisions — which
browse surfaces launch env-flag-gated, and the gallery-sidebar volume
threshold — before building the gating.

Scope: `/gallery` (public; masonry/infinite scroll, Top/New chips;
lightbox adds character chip + Start-chat CTA; sidebar entry behind the
decided env-flag/volume gate via `env-flags.ts`); `/t/[tag]` (public;
characters + images, sparse-tag empty state); clickable tag chips on
every surface that shows tags; `TrackEntityView` mounts on both pages
(§9); `PUBLIC_PATHS` edits for both.

Tests (same session): gallery excludes removed/hidden-per-context rules
(§4/§5 — hidden-by-creator still IN the global gallery), tag view
filters, gate probes for `/gallery` + `/t/[tag]` (all six states),
sidebar gate on/off. `/browse`: gallery scroll + lightbox funnel,
tag navigation, empty tag.

Done: verification green, ledger marks slice 6 ✅, feature doc, commit
via git-committer.

**Delivered — what 7a (and 8) can rely on** (deltas all deliberate; full record
in plan.md + `docs/features/community-browse.md`):

- **The §11.3 launch decisions are made** (owner, 2026-07-28) and recorded in
  architecture §11 item 3: only `/gallery` is env-gated (`CHAR_GALLERY`, default
  OFF → the page 404s), `/t/[tag]` ships live, the sidebar entry needs the flag
  AND 24 live images, label "Gallery". **No further launch-gating questions are
  open** — 7a and 8 do not need to ask.
- **Next migration number is 0038.** 0037 is one partial index
  (`published_image_live_recent_idx`), no new table.
- **No new API route, no new mutation, no new rate knob.** The only new env var
  on the whole slice is `CHAR_GALLERY` (documented in `.env.production.example`,
  forwarded by compose, warned about by `check:env`). Two new `PUBLIC_PATHS`
  prefixes: `/gallery` and `/t`.
- **For 7a — every browse read 6c added already honours removal**, so a cascade
  needs no new call site here: the global feed filters `removed_at IS NULL` AND
  INNER JOINs `published_character` on `archived_at IS NULL AND removed_at IS
  NULL`, and `/t/[tag]` reads through the cached live catalog. ⚠ The one rule to
  preserve when writing the cascade: a creator-HIDDEN image is NOT removed — it
  stays in the global gallery and on the publisher's profile (decision 19). If a
  7a cascade ever sets `hidden_by_character_creator` it is doing the wrong thing;
  removal is `removed_at`/`removed_kind`, always.
- **CDN purge already has its shared entry point**: `purgeRemovedImages(hashes)`
  in `published-images.ts` (purge + `deleteBlobIfUnreferenced`, never throws).
  7a's cascade should call THAT, not `purgeImageCache` directly, or the
  unreferenced-blob drop silently stops happening.
- **`tagKey()` (types.ts) is now the ONE tag normalizer** and the tag stoplist
  lives in `community/tags.ts`. Anything in 7b/8 that renders or matches a tag
  goes through `TagChip` / `tagUrl`, never a hand-built `/t/...`.
- **For 8 — the nav work is half-done and deliberately so**: `AppNav` carries a
  conditional `showGallery` prop resolved per mount by `galleryNavVisible()`
  (same pattern as 6b's `unreadNotifications`). Slice 8 owns the mobile BOTTOM
  TAB bar (Gallery is currently only in the More sheet) and the `/favorites`
  entry. `GALLERY_PATH` + `tagUrl` are in `community/urls.ts` for the sitemap.
- Test harness: `scripts/community-browse-tests.mjs`, port **3185** (next free
  below it: 3184), in `ci-http-suites.mjs`; nightly's server sets
  `CHAR_GALLERY: "on"`. It boots TWO servers — the flag's OFF side cannot be
  proven any other way, and that pattern is reusable for any later env-gated
  surface.

---

## Slice 7 — Moderation (Epic J) · 2 stages

### 7a · The removal/cascade engine (headless) — Fable 5 · xhigh — ✅ landed + merged to main 2026-07-28 (delivery record: plan.md §Slice 7 "Stage 7a")

/feature Community layer, slice 7a — removal cascades. Read
`docs/roadmap/community/plan.md` and `docs/roadmap/community/architecture.md`
§5 (the cascade matrix — implement it EXACTLY) first. Precondition:
slice 6 landed.

Scope: `moderation_action` migration; `src/lib/community/removal.ts` —
the ONE shared helper executing every removal kind: author-delete,
moderation-remove per type (image / chat / character / persona
scrub-only / persona scrub+cascade), account-deletion tombstone-all
(hook the existing account-cleanup path), ban (= account treatment +
lock); auto-flagging of derived content (published forks "parent
removed", remixes) into `content_report`; one audit row per cascade with
the full `cascade` id list; the `content_removed` notification via 6b's write
path — one `notify({ userId, kind: "content_removed", targetKind, targetId })`
per cascade (it never throws, so a cascade cannot fail because its notification
did); ⚠ `notification` has NO reason column, so decide HERE whether the "reason
category" §5 asks for is joined from your `moderation_action` row at read time
or added as a column in this slice's migration; CDN purge for affected `/img/[hash]`
URLs inside the cascade; the shared `liveOnly()` read helpers if any
list read still filters ad-hoc.

Tests (same session): ONE test per row of the §5 matrix (assert removed
set, scrubbed set, auto-flagged set exactly), tombstone stubs render at
direct URLs + chain rows while vanishing from all browse queries,
reactions/comments unreachable-not-deleted, account deletion flattens
attribution, purge called with the right URLs, audit completeness,
notification fired.

Done: verification green, ledger marks 7a, commit via git-committer.

**Delivered — what 7b can rely on** (deltas all deliberate; full record in
plan.md §Slice 7 "Stage 7a" + architecture §4/§5 *Built 7a* notes):

- **Next migration number: 0039.** 0038 added `moderation_action` +
  `notification.reason` (the §5 reason category became a COLUMN — the queue
  never needs a jsonb join to say why something was removed).
- **The engine's whole surface** (`src/lib/community/removal.ts`):
  `moderationRemove({ adminUserId, targetKind, targetId, reason, depth? })`
  covering **all seven report target kinds** (depth only for `persona`:
  `"scrub" | "cascade"` — `PERSONA_REMOVAL_DEPTHS` in types.ts is the picker's
  list; `comment` tombstones the comment; `bio` scrubs the columns;
  `chat_message` removes the STORY while the audit row + notification keep the
  message-level target), `moderationDismiss({ adminUserId, targetKind,
  targetId, reason })`, `banUser({ adminUserId, userId, reason })`, and the
  result codes 7b's confirms need: `not_found` vs **`already_removed`** (J2's
  auto-resolve-with-note state) and `already_banned`. Remove/ban return the
  full `CascadeAudit` — the confirm dialog's "blast radius" list is
  `cascade.removed`/`flagged`/`purgedUrls`, no extra query.
- **Report resolution is the ENGINE's job, not the queue's**: every
  remove/dismiss/ban closes the open `content_report` rows on its whole
  cascade (a removed chat's per-message reports included) and records the ids
  in `cascade.resolvedReports` — 7b renders resolution state, it never writes
  `resolved_*` itself. `dismiss` needs no live target (dismissing reports on
  an already-author-deleted item IS the J2 auto-resolve — add the note copy in
  the UI).
- **Reason is the closed `REPORT_REASONS` union**, CHECK-pinned on both new
  columns. The admin email/queue labels are `REPORT_REASON_LABELS`.
- **Auto-flags are ordinary `content_report` rows**: reporter = the acting
  admin, reason `other`, note EXACTLY `parent removed` (the exported
  `AUTO_FLAG_NOTE`) — the queue can badge them distinctly by matching it.
- **Ban is immediate**: `getSession()` re-reads `user.banned` per identity
  resolution, so the ≤5-min cookie cache no longer keeps a banned account
  signed in. The confirm copy may honestly say the account is locked and
  signed out. On a later sign-in attempt Better Auth shows its own refusal —
  "You have been banned from this application. Please contact support if you
  believe this is an error." — so the queue's ban confirm shouldn't promise
  different wording.
- **A full browser pass verified every §5 surface end-to-end** (2026-07-28,
  screenshots in the session record): stubs at direct URLs for all three
  removal kinds, gallery/shelf/profile vanish, the persona chip flattening to
  "AS User" (desktop + mobile), the comment placeholder, the inbox reason
  label + Content-rules link, the warm-cookie ban bounce on the very next
  click, and account deletion driven through the real Settings
  type-to-confirm flow. 7b's `/browse` pass can therefore focus on the QUEUE
  (list, detail, confirms, blast radius), not re-proving the cascades. One
  fix fell out: **inbox thumbnails now use the RELATIVE `imagePath()`** — the
  absolute `imageUrl()` builds on the CONFIGURED app origin and 404s whenever
  it differs from the serving origin. Any queue preview that renders
  `/img/<hash>` must use `imagePath()` too; `imageUrl()` is for CDN purge and
  OG tags only.
- Test harness: `scripts/community-removal-tests.mjs` (`npm run
  test:community-removal`, port **3184** + squat guard, in
  `ci-http-suites.mjs`) — runs under `ts-register` (`--import`), so it calls
  the engine directly; 7b should EXTEND it (or add its own harness on the next
  free port, **3183**) with the queue's HTTP layer: admin-only access, queue
  grouping, priority sort, auto-resolve, dismiss.

### 7b · Admin queue UI — Opus 5 · high — ✅ landed + merged to main 2026-07-28 (slice 7 ✅ complete; delivery record: plan.md §Slice 7 "Stage 7b"; feature doc: `docs/features/community-moderation.md`)

/feature Community layer, slice 7b — the moderation queue. Read
`docs/roadmap/community/plan.md`, `docs/roadmap/community/architecture.md`
§4 (content_report), §5 (incl. the *Built 7a* notes), §10.4 (SLA), and the
7a "Delivered" block directly above this prompt first; wireframe — NOT in
the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Moderation Queue Wireframes.dc.html". Precondition: 7a landed.

Scope: `/admin/moderation` — `requireAdmin`/`withAdmin` ONLY (2FA
enforced): queue grouped one row per reported item (preview, type, count,
top reason, oldest-report age; priority sort puts `underage`/
`nonconsensual` first, then oldest-waiting; filters type/reason/status —
resolution state comes from `content_report.resolved_*`, which the 7a
engine writes; the queue RENDERS it, never writes it), detail view
(content as users see it, all reports, author moderation history from
`moderation_action`, live link), and the action wiring — this is UI over
the finished engine, do NOT re-implement removal semantics:
dismiss → `moderationDismiss`; remove → `moderationRemove` (all seven
target kinds are supported; persona takes the two-depth picker via
`PERSONA_REMOVAL_DEPTHS`); ban → `banUser` (immediate — the confirm copy
may say the account is locked and signed out). Each confirm lists its
blast radius from the returned `CascadeAudit`
(`removed`/`flagged`/`purgedUrls`); an `already_removed` result IS the
J2 auto-resolve state — surface it as "already deleted by its author,
reports dismissed" and close the reports with `moderationDismiss`.
Auto-flagged rows (`content_report.note === AUTO_FLAG_NOTE`) get their
"parent removed" badge. Also: the report-affordance audit across every
UGC surface (add any missing ReportModal mount).

Tests (same session): admin-only access (user 403, admin-no-2FA blocked —
run `npm run test:2fa` + `test:route-guard`), queue grouping, priority
sort order, the auto-resolve path, each action calling the matching 7a
engine door (assert via its audit row + resolved reports — the cascade
semantics themselves are already covered by test:community-removal's 119
checks, don't duplicate them). `/browse` as admin: full report → queue →
remove → tombstone round-trip, plus the ban confirm; verify an
admin-no-2FA session is blocked.

Done: verification green, ledger marks slice 7 ✅, feature doc, commit
via git-committer.

**Delivered — what slice 8 can rely on** (full record in plan.md §Slice 7
"Stage 7b" + `docs/features/community-moderation.md`):

- **Next migration number is still 0039** — 7b added no migration, no env var
  and no `PUBLIC_PATHS` edit. `/admin/moderation` lives inside the already
  admin+2FA-gated `/admin` subtree.
- **`TARGET_KIND_LABELS` (types.ts) is now the ONE noun list** for the seven
  target kinds ("character / story / image / persona / message / comment /
  bio"). Slice 8's ShareSheet copy, OG titles and any sitemap grouping must
  import it, not re-type nouns. The inbox keeps exactly one documented override
  (`chat_message` → "story", because its sentence names the page it links to).
- **`resolveTargets` + `targetDisplayKey` are exported from
  `notifications.ts`** — the batched polymorphic resolver returning
  `{label, href, imageUrl}` for a mixed set of targets, ONE query per kind
  present. That is exactly the shape an OG route or a ShareSheet needs; the
  inbox and the queue already share it, and a third hand-rolled copy is the
  drift this prevents. It deliberately does NOT filter liveness (a removed
  story still has a title) — an OG route must apply its own tombstone rule.
- **`publicTargetPath` is exported from `reports.ts`** — per-item and
  DEEP-ANCHORED (`#msg-`, `#comment-`). ⚠ It is not the share-URL builder:
  the five share surfaces are `urls.ts`'s canonical builders (slug-carrying,
  308-free). Use `publicTargetPath` only when you need the anchor.
- **`imagePath()` vs `imageUrl()`, restated because slice 8 is where the second
  one is finally CORRECT**: in-page `<img>` stays relative (`imagePath`, the 7a
  fix), but an **OG `og:image` must be ABSOLUTE** — `imageUrl()` builds on the
  configured app origin, which is what a crawler needs and what the CDN purge
  already uses.
- **⚠ `/admin` has a `loading.tsx`, so `notFound()` anywhere under it resolves
  with HTTP 200** (the Suspense shell flushes before the status can change —
  the same trap as a public page with a boundary above its lookup, auth.md
  §13). The convention adopted here: an admin page whose lookup can miss
  renders its OWN empty state instead of throwing
  (`/admin/moderation/item` → "Not in the queue"). Slice 8 adds public routes
  (sitemap, OG) where the PUBLIC half of this rule is what matters — those must
  keep their real 404s, so keep every boundary below the data lookup.
- **Report affordances are complete** — all seven kinds mount `ReportMenu`
  (`/c/[id]` header + lightbox, `/s/[id]` header + per-message, `/p/[id]`,
  `/u/[handle]`, `comments.tsx`). The wireframe puts **Share above Report in
  the same ⋯ menu**, which is why `ReportMenu` is a menu rather than a bare
  flag button: slice 8 adds the ShareSheet item INTO that component, it does
  not mount a second affordance beside it.
- Test harness: `scripts/moderation-queue-tests.mjs`
  (`npm run test:moderation-queue`, port **3183** + squat guard, in
  `ci-http-suites.mjs`, under `ts-register`). **Next free port for slice 8 is
  3182.** It also carries a `CHARMQ_KEEP=1` mode that leaves the server and its
  seeded rows up and prints the admin credentials + TOTP secret — the cheapest
  way to get a signed-in admin session for a `/browse` pass. ⚠ Two gotchas it
  paid for: `CHAR_FAKE_EMAIL_LOG` is a FILE PATH, not a flag (setting it to
  `"1"` writes a file called `1` into the repo root), and booting a server with
  `NEXT_DIST_DIR` makes Next append that dist dir's globs to `tsconfig.json` —
  check `git status` after a suite run and revert it.

---

## Slice 8 — Nav, share & growth surface · 1 stage

### 8 · Nav + ShareSheet + OG + sitemap + slugs — Sonnet 5 · medium (ran on Opus 5 · high) — ✅ landed 2026-07-28 (slice 8 ✅ complete — **the community program is feature-complete**; delivery record: plan.md §Slice 8; feature doc: `docs/features/community-share-and-og.md`)

/feature Community layer, slice 8 — nav integration + share/OG polish.
Read `docs/roadmap/community/plan.md` (ledger + §Wireframes) and
`docs/roadmap/community/architecture.md` §6, §7.1, §8 (OG) first;
wireframe — NOT in the repo, it lives in the Claude Design project
(fetch per plan.md §Wireframes: claude_design MCP, auth `/design-login`,
DesignSync `get_file` with the project id — `list_projects` won't show it):
"Nav Wireframes.dc.html" (project ROOT file — the copies in
design_handoff_*/ folders are stale) + "Retention Surfaces
Wireframes.dc.html" — the ShareSheet + OG card designs live there.
Precondition: slice 7 landed.

Scope: sidebar/nav entries — gallery (when its gate is on) and favorites; the
**inbox bell already shipped in 6b** across all three mounts, so audit it for
parity rather than rebuilding it (its badge is a `countUnread()` prop per mount,
and it is deliberately not a `NavItem` — see 6b's delivered block). Keep all
three `AppNav` mounts consistent (see
`docs/architecture/app-shell-and-navigation.md` — divergence here is the
known shell trap); `ShareSheet` (Copy link + copied state, X, Reddit,
Web Share API on touch; desktop popover / mobile bottom sheet) on the
FIVE public surfaces (character, published chat, image lightbox, persona,
profile); OG `ImageResponse` route per surface incl. the blurred-explicit
variant (explicit imagery NEVER in a card; OG routes public alongside
their pages); sitemap for public pages (live, non-removed only; tombstones
noindex per §8.1); slug EMISSION everywhere via `src/lib/community/urls.ts`
— every internal link, share URL, OG url, and sitemap entry goes through
the builders, no hand-built paths.

Tests (same session): OG explicit-blur (flagged image → blurred variant;
safe → real), share URLs are canonical slugged URLs, nav parity test
across the three mounts, sitemap excludes removed/gated pages, grep-style
test that no community link bypasses `urls.ts`. `/browse`: share sheet on
all five surfaces (desktop + mobile viewport), copy-link state, nav
entries in all shells.

Done: verification green, ledger marks slice 8 ✅ — the program is
feature-complete: update `docs/README.md`, graduate shipped sections of
architecture.md into `docs/architecture/` + `docs/features/` per the
plan's graduation rule, commit via git-committer.

**Delivered (8):** the full scope above, plus the four residuals it first
shipped with — closed in the same session on the owner's ask. Full detail:
`docs/features/community-share-and-og.md`. What a future session should know:

- **ONE OG route, `/og/[kind]/[id]`, not one `opengraph-image.tsx` per surface.**
  The prompt said "route per surface"; the image lightbox is a `?img=` VIEW of
  `/c/[id]` and Next's file convention **cannot vary a card by search param**, so
  a hand-built route was required regardless — and N copies of the template would
  be N places for the blur rule to rot. Seven kinds: `c s p u i g t` (`g` = the
  gallery, id is the SORT; `t` = a tag, id is the `tagKey()`).
- **The decision-16 blur needed no new column on four of the five surfaces.** The
  §10.3 crossover COPIES a generated image's bytes into the avatar store, so an
  avatar's sha256 **IS** its generation's hash — one indexed
  `isExplicitGeneratedHash()` answers "is this portrait explicit" for
  character/story/persona/profile. Unclassified legacy art answers `false` (§10.2
  already grandfathers it). Satori supports `filter: blur()`, so no image library.
  Both BROWSE cards additionally prefer a SAFE lead: one flagged member must not
  blur a whole shelf.
- ⚠ **DEVIATION from 7b's hand-off note.** 7b said slice 8 would add Share as an
  item INSIDE `ReportMenu`'s ⋯. It did not: `ReportMenu` is hidden on your OWN
  content (you cannot report yourself), and sharing your own work is the single
  most likely share on the platform — so Share is its own button beside the ⋯.
  Recorded in the component header and the feature doc.
- **The §7.1 "one URL builder" rule had four live bypasses** accumulated across
  3a–6c, each emitting a BARE id where the builder emits the slugged canonical —
  a needless 308 on a hot link every time. `npm run test:community-urls`
  (`scripts/community-url-guard.mjs`, now in `test:guards`) is the check that
  keeps it true.
- **Two bugs the slice inherited, fixed at the root**: `bg-popover` resolves to
  **transparent** (`--popover` is undefined in `globals.css`), so the reaction
  picker and the report ⋯ had rendered see-through since 3b — elevated surfaces
  use `bg-card text-card-foreground`; and 6c's Gallery entry was in the mobile
  More sheet but missing from `moreActive`, so standing on `/gallery` on a phone
  lit no tab at all. Gallery + Favorites are now ONE `browseItems` array that the
  sidebar, the sheet and `moreActive` all read.
- **OG fixtures must be REAL SIZES.** Satori lays art out from its INTRINSIC
  dimensions, so a 1×1 PNG stretches to fill any box and can never overflow one —
  it proves decode + blur and *nothing* about layout. Fixtures are 400×600
  portraits / 800×800 gallery art plus 60+ char name and title cases. The visual
  pass that made possible immediately found a real bug no assertion had: the tag
  card blurred an entire tag because its lead character happened to be flagged.
- **`APP_URL` silently WINS over `BETTER_AUTH_URL`** in `resolveAppUrl()` and
  stamps every OG card + sitemap URL. `check:env` had only ever validated
  `BETTER_AUTH_URL`, so an `APP_URL` typo passed clean while pointing every shared
  preview at the wrong host; it now validates the RESOLVED origin.
- Test harness: `scripts/community-share-tests.mjs`
  (`npm run test:community-share`, **82** checks, port **3182** + squat guard, in
  `ci-http-suites.mjs`, under `ts-register` so the blur DECISION is asserted at
  the seam that owns it — a PNG's bytes cannot be read back into "which variant
  is this"). It carries the same `CHARSHARE_KEEP=1` mode 7b introduced. ⚠ Two
  things it paid for: an env-owned assertion (a launch flag, the server's own
  environment) must be skipped under `CHAR_BASE`, not failed; and a tag card vs.
  tag page comparison must be **server-to-server** — the in-process resolver has
  its own uncached view of the catalog, so asking it compares two different
  caches and fails for a reason that is not a bug.

---

## Stage dependency map & tracking

Per-stage status lives in the **plan.md §Slice ledger** and, in prose, on each
stage heading above. This table is deliberately static — dependencies don't
change, so it carries no marks of its own; a third copy of "what's done" is a
third thing to forget to update. Read it against the ledger:

- **Done** = stages whose mark is in the ledger.
- **Left** = every stage below without a mark.
- **Unlocked** = every unmarked stage whose *needs* column is fully landed.

**Where we are (2026-07-28): the program is FEATURE-COMPLETE — 20 of 20 stages.**
Slices 1–7 landed and merged to `main` (5a + 5b + 5c together in
`feat/community-character-remix-5b`; 6a favorites + view counting, 6b the inbox +
the slice 3–5 notification retro-wiring, and 6c the gallery + tag browse each on
their own branch; 7a the cascade engine in `feat/community-removal-7a` with its
same-day gap-closure follow-up, then 7b the queue UI in
`feat/community-moderation-queue-7b`). Stage 8 landed on
`feat/community-share-og-8` — nav, `ShareSheet`, the OG card route, the sitemap
and the slug-emission guard — and carried the graduation: `docs/README.md`
updated, and `architecture.md` marked **BUILT** with a §0 map from every section
to the current-truth doc it graduated into.

**Nothing here is unlocked; there is no next stage.** This file is now a
RECORD, not a queue — the per-stage "Delivered" blocks are the durable hand-off
notes. New community work starts from the feature docs and `plan.md`'s ledger,
not from a prompt below.

| stage | needs (must be landed first) | unlocks | model · effort |
| --- | --- | --- | --- |
| 1a | — (nothing; first slice) | 1b | Opus 5 · high |
| 1b | 1a; geo-block ops live before the first public DEPLOY | 3a (together with 2c) | **Fable 5 · xhigh** |
| 2.0 prep | owner: model roster + pricing (no code) | 2a (design doc approved); its Prompt 8 wireframes → 2c | **Fable 5 · xhigh** |
| 2a | 2.0 design doc owner-approved | 2b | Opus 5 · high |
| 2b | 2a | 2c | **Fable 5 · xhigh** |
| 2c | 2b; Prompt 8 wireframes in the design project | 3a (together with 1b) | Sonnet 5 · medium |
| 3a | 1b AND 2c | 3b | **Fable 5 · xhigh** |
| 3b | 3a | 4a (3c may overlap) | Opus 5 · high |
| 3c | nothing (docs-only; reads the §11 decided log) | slice 3 fully ✅ (does not block 4a) | **Fable 5 · xhigh** |
| 4a | 3b | 4b | **Fable 5 · xhigh** |
| 4b | 4a | 5a | Opus 5 · high |
| 5a | 4b | 5b | Opus 5 · high |
| 5b | 5a | 5c | Opus 5 · high |
| 5c | 5b | 6a | Opus 5 · high |
| 6a | 5c | 6b | Sonnet 5 · medium |
| 6b | 6a | 6c | Opus 5 · high |
| 6c | 6b; owner §11.3 gating decisions (the session asks first) | 7a | Sonnet 5 · medium |
| 7a | 6c | 7b | **Fable 5 · xhigh** |
| 7b | 7a | 8 | Opus 5 · high |
| 8 | 7b | program complete (graduation + `docs/README.md`) | Sonnet 5 · medium |

**Model & effort rationale.** The sessions write their own tests, so the
safety net is only as strong as the model — never below Sonnet 5; Haiku
nowhere. **Fable 5 at `/effort` xhigh** goes where a mistake is invisible
to tests: template-setting first mounts (1b public-page template, 3a
IrreversibilityModal/Tombstone + version immutability), money + fail-closed
screening (2b), privacy/anonymity + transcript-freeze semantics (4a), the
moderation cascade matrix (7a), and the two no-test-net writing sessions
(2.0 design doc, 3c legal). **Opus 5 at high** for engineering with
subtle-but-testable invariants — fast mode is fine on these. **Sonnet 5 at
medium** for UI assembly where the prompt enumerates every state and the
verification bar (tsc, lint, route-guard, `/browse`) catches the rest.

*Retrospective, stage 8 (the one tier that was wrong):* the table says
**Sonnet 5 · medium** — "UI assembly where the prompt enumerates every state".
It ran on **Opus 5 · high**, and the reasoning above turned out not to fit. The
prompt did enumerate the surfaces, but the stage's real work was in four things
it could not name: the OG file convention being unable to express the image
lightbox (forcing a different route shape than the prompt described), an existing
rule with four accumulated violations, two inherited bugs in code the stage merely
touched (a transparent colour token, a missing `moreActive` entry), and a testing
blind spot where the fixtures were structurally incapable of proving what they
appeared to prove. None was a state to assemble; each was a "the premise here is
wrong" call. Read the tier heuristic as *how much of the work is outside the
prompt*, not *how much UI is in it* — a "polish" stage that touches every surface
built so far is where the accumulated drift surfaces.

*Retrospective on the one judgment call that was flagged here:* 5a carried a
"bump to Fable if the live-catalog backfill makes you nervous" note. It ran on
**Opus 5 · high** and the backfill was the easy part — it is idempotent by
primary key and was verified by re-executing the migration's own statement. The
expensive parts were elsewhere, and neither was visible in the prompt: the
`published_character` row that now REQUIRES a version row (it invalidated the
4a/4b fixtures immediately), and an archived-publication restore path that
silently no-oped. Both were caught by tests, which is the bar Opus is chosen
against — so the tier held. Read the same way for 5b/5c: the risk is in the
invariants a stage changes underneath existing code, not in its migration.

Parallelism (now historical): the **slice-1 track (1a→1b)** and **slice-2 track
(2.0→2a→2b→2c)** were the only concurrent CODE tracks, and both are complete —
from 3a onward it has been, and remains, strictly one stage at a time. Non-code
sessions (the 2.0 design-doc interview, Prompt 8 wireframes, 3c) overlapped
freely with any code stage. ⚠ Kept for the day a track is forked again:
concurrent tracks both generate Drizzle migrations and both edit the plan.md
ledger — merge whichever finishes first, then rebase the other and regenerate
its migration number; the ledger conflict is trivial.
