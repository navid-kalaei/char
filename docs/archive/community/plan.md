# Community layer — implementation plan & ledger

Status: **program COMPLETE (slices 0–8 all shipped; re-verified 2026-08-22)** —
now a reference ledger, not a work queue. Open remainder: the 2c production ops
gates, the "replied"-notification owner decision (§6b), the unscheduled
`pruneEntityViews` (§6a), and the deliberate residuals each slice lists —
indexed in `docs/BACKLOG.md`. The technical contract all slices conform to:
[`architecture.md`](../../architecture/community.md). Product/UX truth:
[`../../DESIGN-BRIEF-COMMUNITY.md`](../design/design-brief-community.md).
Wireframes: Claude Design project `c180029b-17a7-4723-8a29-1c993d599cef` —
see [Wireframes](#wireframes--where-they-are-and-how-to-pull-them) below for
the verified file map and retrieval instructions.

**How to work a slice** (any agent session picking this up):

0. Ready-made session prompts — one per stage, self-contained, big slices
   pre-split — live in [`feature-prompts.md`](feature-prompts.md); the owner
   pastes one per fresh session. Prefer those over improvising a prompt.
1. Read `architecture.md` in full, then this file's ledger to see what exists.
2. Pull the slice's wireframe file(s) from the Claude Design project.
3. Follow `docs/feature-playbook.md` (the definition of done) — the checklist
   below is the community-specific *addition*, not a replacement.
4. Vertical slice: migration + `src/lib/community/` module code + routes +
   page(s) + tests land together; merge green before the next slice.
5. Update the ledger + graduate shipped design into `docs/architecture/` /
   `docs/features/` per the docs conventions.

## The standing checklist (every slice)

- [ ] Migration conforms to `architecture.md` (additive only; deviations go
      back into that doc first, with rationale)
- [ ] Shared unions/zod schemas extended in `src/lib/community/types.ts` /
      `validators.ts` — never a parallel string list (`assertNever` compiles)
- [ ] Every mutation `withUser`/`withAdmin` + zod; `npm run test:route-guard`
- [ ] Cross-user isolation tests for every new private read/write; public
      reads touch `published_*` tables only
- [ ] New public route: `PUBLIC_PATHS` comment-edit + ConsentGate + gate-matrix
      runtime probes (logged-out / authed-not-onboarded / stored-minor /
      onboarded / admin / admin-no-2FA) — architecture.md §8
- [ ] Irreversibility/tombstone paths tested (publish → delete → stub renders,
      chains intact)
- [ ] Rate limits on new mutations + `emailVerified` gate on publish/comment/
      react/fork/report mutations (favorites exempt — architecture §9)
- [ ] Every publish path runs the `publish_screen` gate (architecture §10.1);
      every image going public passes the provenance check (§10.2)
- [ ] `npx tsc --noEmit` + `npm run lint` clean; `/browse` pass incl. an error
      path
- [ ] Docs updated: auth.md §13 gate matrix rows, this ledger, feature doc

## Slice ledger

| # | slice | epics | wireframe file(s) | status |
| --- | --- | --- | --- | --- |
| 0 | Contract docs (this + architecture.md) | — | all | ✅ done 2026-07-25 |
| 1 | Identity: handle + profile | D | Profile and Handle Wireframes | ✅ done 2026-07-26 (1a handle + 1b `/u/[handle]` / public-page template — see `docs/features/community-profile.md`) |
| 2 | Image generation pipeline + provenance + screen | C2 (partial) | Image Generation Studio Wireframes (**Prompt 8**); build spec via architecture §11.1 | ✅ done (2a storage/provenance + 2b generation/metering/screen 2026-07-26; 2c studio UI 2026-07-27 — see `docs/features/image-studio.md`) |
| 3 | Persona publishing | I | Persona Publishing Wireframes | ✅ done 2026-07-27 (3a publish flow + versions + `/p/[id]` + tombstones + profile avatar — `docs/features/persona-publishing.md`; 3b reactions + reports + priority email + bio UI + use-this-persona + account tombstone — `docs/features/community-social.md`; 3c ToS anonymity disclosure + runbook review) |
| 4 | Chat publish + read page + fork | B, C1 | Chat Publishing Wireframes | ✅ done 2026-07-27 (4a publish flow + `/s/[id]` read page; 4b fork + Continuations + Comments — see `docs/features/community-forks-comments.md`) |
| 5 | Character page + publish + remix + image publish | A, H, C2 | Character Page Wireframes | ✅ done 2026-07-28 (5a publish + versions + `/c/[id]` — `docs/features/character-publishing.md`; 5b remix + H2 gate + lineage/family — `docs/features/character-remix.md`; 5c gallery + lightbox + creator hide + highlights + the §10.4 update offer — `docs/features/character-gallery.md`) |
| 6 | Browse loops: gallery, favorites, inbox, tags | F, G, E | Retention Surfaces Wireframes | ✅ done 2026-07-28 (6a favorites + view counting — `docs/features/community-favorites-and-views.md`; 6b inbox + notification retro-wiring — `docs/features/community-inbox.md`; 6c `/gallery` + `/t/[tag]` + clickable tag chips — `docs/features/community-browse.md`) |
| 7 | Moderation queue + cascades | J | Moderation Queue Wireframes | ✅ done 2026-07-28 (7a the §5 cascade engine, headless — see Stage 7a below; 7b `/admin/moderation` + actions + the report-affordance audit — `docs/features/community-moderation.md`) |
| 8 | Nav integration + OG/share polish + sitemap | cross-cutting 6 | Nav + Retention Surfaces (§5) Wireframes | ✅ done 2026-07-28 (`ShareSheet` on all five public surfaces, the one `/og/[kind]/[id]` card route incl. the blurred-explicit variant, sitemap + robots, slug emission closed with a static guard, `Favorites` in all three `AppNav` mounts — `docs/features/community-share-and-og.md`) |

## Wireframes — where they are and how to pull them

Verified against the live project 2026-07-26. All eight wireframe files sit
at the **root** of Claude Design project
[`c180029b-17a7-4723-8a29-1c993d599cef`](https://claude.ai/design/p/c180029b-17a7-4723-8a29-1c993d599cef).

**Retrieval from an agent session:** use the `claude_design` MCP
(`https://api.anthropic.com/v1/design/mcp`, authenticate via `/design-login`)
— the `DesignSync` tool's `list_files` / `get_file` methods with the project
id above. ⚠ `list_projects` does **NOT** show this project (it is not a
design-system-type project) — go straight to `list_files`/`get_file` with
the id; an empty project listing does not mean the wireframes are gone.

| file (project root) | content | prompt | slice(s) |
| --- | --- | --- | --- |
| `Community Wireframes.dc.html` | ⚠ the **"Community Component Library"** — the shared foundation components (attribution chip, reaction bar, irreversibility modal, tombstones, comments), **not** the browse surfaces, despite the name | 1 | all |
| `Profile and Handle Wireframes.dc.html` | registration handle step + public profile | 2 | 1 |
| `Persona Publishing Wireframes.dc.html` | persona publish flow + persona page | 3 | 3 |
| `Chat Publishing Wireframes.dc.html` | chat publish modal, read-only page, fork | 4 | 4 |
| `Character Page Wireframes.dc.html` | character page, image publish, remix gate | 5 | 5 |
| `Retention Surfaces Wireframes.dc.html` | gallery, favorites, inbox, tag browse, OG/share | 6 | 6 |
| `Moderation Queue Wireframes.dc.html` | admin queue, detail, cascade confirms | 7 | 7 |
| `Nav Wireframes.dc.html` | app nav incl. the community sidebar entries (gallery, favorites) | — | 8 |
| `Image Generation Studio Wireframes.dc.html` | studio (model picker · wand prompt · priced generate), progress/result + money/safety states, private library, inline avatar modal (incl. profile pick-only variant) | 8 | 2, 3a, 5 |

- **Prompt 8's wireframe landed 2026-07-26** (agent-authored v0, pending owner
  review alongside `image-generator.md`) — the slice-2 design gap is closed.
- **Ignore everything else in the project**: `design_handoff_*/` folders are
  earlier, already-shipped features (their embedded `Nav Wireframes.dc.html`
  copies are STALE snapshots — the root one is current), and `refs/` /
  `scraps/` are working material.

The image generator ships **early, as slice 2** (owner call 2026-07-25 —
integrate generation with the platform now): it depends on nothing in the
community layer (task spine + billing + R2 only), is standalone user value
(private generation) from day one, and builds the content inventory the
galleries and provenance-gated publishing (slice 5) need. It starts with a
short generator design pass (architecture §11.1).

## Slice dependencies & activation

Hard prerequisites (a slice needs everything upstream of it — the ledger
order satisfies this; slices 1 and 2 are independent and could run in
parallel):

```mermaid
graph TD
  S1["1 · identity<br/>(handle, profile, public-page template)"]
  S2["2 · image generator<br/>(needs only billing/task spine + R2)"]
  S3["3 · persona publishing"]
  S4["4 · chat publish + fork"]
  S5["5 · character page + remix + image publish"]
  S6["6 · browse loops<br/>(gallery, favorites, inbox, tags)"]
  S7["7 · moderation queue"]
  S8["8 · nav, share/OG, sitemap"]
  S1 -->|attribution, page template| S3
  S2 -->|avatar provenance gate, inline modal| S3
  S3 -->|persona gate| S4
  S4 -->|chat shelves, comments, read patterns| S5
  S2 -->|image publish + provenance| S5
  S5 -->|all content types exist| S6
  S3 -.->|first reports land| S7
  S6 -->|all surfaces exist| S7
  S7 --> S8
```

**Built in one slice, activated in a later one** (deliberate — each slice is
complete and testable at its own boundary, but some product loops only close
downstream):

| built in | piece | becomes active/meaningful in |
| --- | --- | --- |
| 1 | `TrackEntityView` property contract | re-mounted by every public page as it ships (3–6) |
| 1 | `bio`/`bio_link` columns (dormant) | bio UI + report mount — 3 |
| 1+ | slug-accepting routes (`[[...slug]]`) | slug *emission* everywhere — 8 |
| 2 | inline avatar-generation modal | 3 (persona publish + profile-avatar pick), 5 (import/remix publish) |
| 3 | `IrreversibilityModal`, `ReactionBar`, `Tombstone`, `ReportModal` | re-mounted 4, 5, 6 |
| 3 | `content_report` writes | ✅ priority email live since 3b; queue UI — 7 |
| 4 | `Comments` component | ✅ built + mounted on `/s/[id]` in 4b, `/c/[id]` in 5a, the image lightbox in 5c |
| 4–5 | `view_count` columns + "Most viewed" chips | counting logic ships in 6 (read 0 until then — 5a/5c render the chips, never a fake "0 views" stat) |
| 3–5 | publish/react/fork/remix actions | ✅ notification writes retro-wired in 6b (2026-07-28) — react, comment, fork, fork-publish, remix, remix-publish and `character_updated` all emit now |

## Per-slice scope

### Slice 1 — Identity (Epic D)

**Stage 1a — ✅ landed 2026-07-26** (`feat/community-handle-identity`):

- Migration **0024** `user.handle` / `bio` / `bio_link` + a PARTIAL `UNIQUE INDEX
  ON lower(handle) WHERE handle IS NOT NULL` (measured 1248 kB vs 4768 kB at 200k
  rows / 20% claimed — a plain btree indexes the NULLs too, and most users are
  pre-claim), mirrored in `src/db/schema/auth.ts` (bio columns dormant —
  bio UI ships in slice 3 with the report plumbing, §2).
- `src/lib/community/`: `types.ts` (all five §4 unions seeded),
  `validators.ts` (handle schema + reserved denylist + bio/display-name caps +
  the two response schemas), `handles.ts` (`claimHandle` + `takenHandles` — the
  availability question is ONE indexed query covering the typed handle *and* its
  fallback suggestions; querying `lower(handle)` is load-bearing, a bare
  `handle = $1` seq-scans).
- `POST|GET /api/community/handle` (`withUser` + zod): set-once
  `UPDATE … WHERE handle IS NULL`, 409 on taken/already-set, inline availability
  + deterministic suggestions. `handle` is an **`input: false`** Better Auth
  additionalField — readable on `session.user`, unwritable by any client
  (auth.md §13). The route expires the cached-session cookie so the gate opens
  immediately.
- `needsOnboarding()` extended with `!handle`; `/onboarding` became a two-step
  server-driven flow + `handle-form.tsx` (debounced inline check, taken/invalid/
  suggestion states, permanence warning last, prefilled optional display name).
- Also fixed en route: `isUniqueViolation` had two copies and the
  `character-store` one didn't walk drizzle's `DrizzleQueryError.cause`, so a
  racing character edit 500'd instead of raising `CharacterEditConflict`. Now
  one helper in `src/lib/db/errors.ts`.
- Tests: `src/lib/community/validators.test.ts` + `npm run test:onboarding`
  (extended: gate mounts, uniqueness, immutability, isolation, no-Better-Auth-
  write-path, minor 403, cookie-cache).
- Client-side failure posture worth keeping in later slices: a failed availability
  check is its OWN state (`uncheckable`), never rendered as "taken", and it leaves
  Confirm **enabled** — a handle is mandatory to leave `/onboarding`, so a blip
  that disabled the button would strand the user outside the app. The server
  re-validates and the unique index is the authority, so the worst case is a clean
  409. Verified by patching `window.fetch` to reject in a `/browse` pass; the
  booted-server suite structurally can't reach a client-only state.

**Stage 1b — ✅ landed 2026-07-26** (`feat/community-public-profile`; feature
doc: `docs/features/community-profile.md`):

- `/u/[handle]` in the `(public)` group (all four tabs are intentional empty
  states — owner call 2026-07-26: no catalog-derived counts either; the
  `profileCounts()` seam holds the zeros each content slice replaces). Initials
  avatar is the universal state until slice 3a's picker (§10.2). Display-name
  edit (own view) via `POST /api/community/profile` + the same cookie-cache
  expiry as the handle claim. Banned users' profiles 404 (§5).
- **The public-page template** landed as `PublicShell` + the checklist in the
  feature doc: server-rendered content under the root ConsentGate overlay
  (crawlable, no cloaking), sitewide `rating: ["adult", RTA]` self-labels,
  id-canonical `generateMetadata`, decode-then-validate params. ⚠ Learned the
  hard way: **no loading.tsx/Suspense boundary above a public content page** —
  streaming flushes HTTP 200 before `notFound()` sets the status (Discover's
  skeleton moved into `(public)/(discover)/` for this).
- `AttributionChip` (all four variants + no-handle legacy fallback) mounted on
  Discover cards; attribution resolved per-request OUTSIDE the
  `unstable_cache` payload (`listCatalog()` + `attributionUsers()`), banned →
  `deleted` variant.
- `TrackEntityView` + the §9 `entity_viewed` contract
  (`src/lib/community/analytics.ts`) — first mount on the profile; PostHog
  only (the `withUser` analytics sink would 401 logged-out views).
- Tests: `npm run test:profile` (45 booted-server checks: 7-state gate matrix,
  zero-private-data, 404 family, crawlability + self-labels, name-edit,
  Discover chip) + `/browse` pass. auth.md §13 gained the `/u/[handle]` column.
- Ops (owner): **the Cloudflare geo-block (task 2) is now a DEPLOY gate, not a
  merge gate** (owner call 2026-07-26). 1b merged to `main` on 2026-07-26 with
  the block not yet confirmed live — safe because merging ships nothing:
  production deploys are a deliberate act (`workflow_dispatch` /
  deployment.md §0). **The block must be live before the next production
  deploy**, since that is what puts `/u/[handle]` in front of the public. The
  gate is restated where it will actually be read — deployment.md §0's release
  notes — because that runbook is what an agent executes at deploy time.
  Task 0 (`CHAR_TRUST_PROXY_HOPS`) is handled by the owner's deploy session
  per `docs/operations/cloudflare.md` / deployment.md (docs verified accurate).

### Slice 2 — Image generation pipeline & provenance (architecture §10.1–10.2)

- Prereq: the generator design doc — **drafted: `image-generator.md`**
  (architecture §11.1 — economics decided:
  curated hidden-provider model catalog with display name + hint tags,
  metered + markup on the wallet, paid-only, no free tier) — owner-reviewed.
  The generation-UI wireframe (Prompt 8) is in the Claude Design project
  (§Wireframes) as of 2026-07-26, pending the same review.

**Stage 2a — ✅ landed 2026-07-26** (storage & provenance infra; no generation,
no metering, no UI):

- Migration **0025** `generated_image` — subject columns (`character_lineage_id`
  / `persona_id`, DB CHECK enforces exactly one), content hash (indexed; index
  scan verified at 200k rows), explicit flag, screen verdict (CHECK derived from
  `IMAGE_SCREEN_VERDICTS` in `src/lib/community/types.ts`), prompt metadata.
- `src/lib/images/`: `blobs.ts` (the R2 wrapper — `@aws-sdk/client-s3`; named
  `blobs.ts` not `r2.ts` because it also holds the dev fallback), `provenance.ts`
  (`ownsGeneratedHash` / `findOwnedImage` — the §10.2 membership check, excluding
  `refuse`d rows), `purge.ts` (Cloudflare purge-by-URL, never throws, reports),
  `urls.ts` (the one definition of `/img/<hash>` + the sha256 hash validator).
- `/img/[hash]` (`src/app/img/[hash]/route.ts`) — the authorization choke point,
  the first route handler outside `src/app/api` (so `test:route-guard` now scans
  all of `src/app`). Owner-only today; every other case is the SAME 404
  (foreign user, logged-out, stored minor, `refuse` verdict, missing bytes,
  malformed hash). `private, max-age=3600` + `Vary: Cookie`. `PUBLIC_PATHS`
  prefix entry in `src/proxy.ts` with the rationale comment.
- **The public branch is slice 5's** (owner call 2026-07-26): `published_image`
  doesn't exist yet, so there is nothing to key "is this public" off. Slice 5
  adds the published/tombstoned/hidden branch + `public, max-age=86400`. What
  2a proves instead is that a cookie-less request **reaches** the route
  (404, not a 307 to `/login`) — that is the `PUBLIC_PATHS` wiring itself.
- Env contract: `CHAR_R2_ENDPOINT` / `_BUCKET` / `_ACCESS_KEY_ID` /
  `_SECRET_ACCESS_KEY` + `CLOUDFLARE_ZONE_ID` / `CLOUDFLARE_PURGE_TOKEN` in
  `.env.production.example`, the compose `environment:` map, `check:env`
  (all-or-nothing R2 set, `r2.dev` public-bucket refusal, `NEXT_PUBLIC_` mirror
  refusal, purge pair), deployment §0 + §8, backups note (no nightly blob dump).
- **Local dev/test storage is `data/blobs/<hash>` on disk**, used whenever the
  four R2 vars are absent and throwing under `NODE_ENV=production` (owner call
  2026-07-26 — chosen over requiring MinIO so `test:images` needs no Docker).
- Tests: `npm run test:images` (49 checks — blob round-trip + key validation,
  the three DB invariants, provenance incl. foreign bytes / foreign owner /
  refused, purge contract, the whole `/img` 404 family + the logged-out
  reachability proof, and `check:env`'s R2 rules happy-path AND each failure).

**Stage 2b — ✅ landed 2026-07-26** (generation pipeline; no UI):

- **`image_catalog` seam** (migration **0026** + `src/lib/images/image-catalog.ts`):
  a separate `char_catalog`-style singleton doc — zod-validated, secret-box-
  encrypted credentials, `data/image-models.yaml` seed-only
  (`npm run image-catalog:seed [-- --force]`), `updated_at` cross-replica probe,
  boot seed in instrumentation. `getPublicImageCatalog()` is the display-name
  seam: id/name/hintTag/price/explicitCapable only — checkpoint/provider/params
  never serialize. Seed roster: `realistic` (Pony Realism v2.2, $0.02/image).
- **Registry tasks**: `image_prompt_from_character` / `image_prompt_from_persona`
  (ordinary metered wand tasks; format+hint variables ride from the catalog) and
  the **`internal: true`** `image_screen` task — a new TaskDef class the public
  task route REJECTS (400); executed by `src/lib/images/screen.ts` via provider
  structured output (multimodal image part + fenced prompt), model pinned by the
  active prompt row (seed `char-screen`, added to `data/char-models.yaml` —
  pre-2b DBs must add it, deployment §8·5), FAIL-CLOSED, never metered to users.
- **`POST /api/images/generate`** (`withUser` + zod; `src/lib/images/generate.ts`):
  ordered gates — kill switch (`CHAR_IMAGE_GENERATION`), owner-scoped subject
  (foreign/absent = same 404), enabled-model resolve, per-user rate bucket
  `image_generate` (5/min, 200/day knobs), wallet reserve of the full catalog
  price → Novita submit+poll (90 s hard budget) → sha256 → blob put → screen →
  `generated_image` row → anchor-then-settle. Any failure releases the hold
  (user NEVER charged for an undelivered image); screen-refuse refunds, purges
  bytes (`deleteBlobIfUnreferenced` — EXPLAIN'd, index scan @200k), KEEPS the
  row as the abuse trail. `image_generated` analytics event (server-side sink).
- **`CHAR_FAKE_IMAGE`** seam (fakes ONLY the Novita HTTP; triple-contained like
  `CHAR_FAKE_INFERENCE`, check:env denies it) + prompt-marker-driven fake screen
  verdicts, so one booted server exercises allow/flag/refuse/screen-error/
  provider-error per request.
- Tests: `test:images` grew 49 → **123** checks (catalog seam + no-leak
  projection, registry resolution + HTTP wand runs + internal-task rejection,
  and the full money matrix: exact-price debit, refund-on-failure ×3, refusal
  not billed, explicit/flag stamping, isolation, 402/404/400/503 families,
  minor/anon gates). Residual: the route's 429 is asserted at the shared-
  limiter level, not over HTTP (boot env raises the knob so functional tests
  can't trip it).

**Stage 2c (UI) — ✅ landed 2026-07-27** (feature doc: `docs/features/image-studio.md`):

- **Studio** at `/characters/[id]/images` (inside `(app)`, so it inherits that
  layout's gates — no route-group trap). Roster server-rendered through
  `getPublicImageCatalog`; `promptFormat` joined the public projection because the
  derivation task takes it as a variable (it describes how a prompt is written, not
  what routes). Model picker = display name + hint + price, last choice remembered
  via `useLocalStorage`, validated by MEMBERSHIP in the live roster.
- **Prompt derived ON ENTRY** (owner call 2026-07-26, chosen over click-to-suggest
  knowing it costs one metered task per mount). Implemented as three new
  `generate-wand.tsx` props — `autoStart` / `fillOnResult` / `confirmRegenerate` —
  plus a returned `recordOutcome`, so the outcome is patched when the user SPENDS
  (accepted vs. edited), not when the text lands. Every pre-existing wand caller is
  untouched (all three default off).
- **All Prompt-8 states**: insufficient balance (disabled, never hidden; pre-emptive
  only when the balance is known), in-place progress, result (Save / Set as avatar /
  Generate another / Discard), failed and safety-refused (both say "not charged",
  both keep the inputs), 18+ badge on explicit-flagged. **Publish is absent, not
  stubbed** — 5c mounts the real action.
- **Private library strip** on the studio + the character editor (the editor's
  `lorePointer` slot became `belowHistory`), viewer with the source prompt +
  "Reuse this prompt" (which skips the derivation charge), delete, set-as-avatar.
- **Set as avatar = the §10.3 crossover**: bytes COPIED into the avatar store
  (`character_avatar` via a new card snapshot, or `persona.avatar_blob`), so
  deleting the generated image can never break a card version's avatar. The target
  is explicit in the body — the pickers cross subjects.
- **Shared inline avatar modal** built and tested, mounted by nobody yet (slices 3
  and 5); `mode="pick"` is slice 3a's profile picker.
- Four routes, all `withUser` + zod: roster probe `GET /api/images/generate`,
  `GET /api/images`, `DELETE /api/images/[id]`, `POST /api/images/[id]/avatar`.
  `refuse`d rows are excluded from listing, delete AND set-as-avatar.
- Migration **0027** `generated_image_user_created_idx` — the listing seq-scanned
  without it (EXPLAIN'd at 200k rows: 20 ms → 0.03 ms, fragility rule 14).
- Tests: `test:images` 123 → **164** checks; new `npx vitest run
  src/components/images/` (27 DOM checks over every state); `/browse` pass covering
  derivation-on-entry, insufficient balance, a full priced generation with the
  ledger showing exactly one debit, and a safety refusal with NO debit.
- **Engineering leftover (not blocking):** the pipeline has no global concurrency
  cap and holds ~7–9 MiB per in-flight generation; `/img/[hash]` buffers whole
  blobs. Fine at current volume, an incident at a few hundred concurrent —
  `docs/roadmap/engineering/image-pipeline-concurrency-and-memory.md`.
- **Ops still open (owner):** enable Cloudflare CSAM Scanning on the zone
  (deployment §8·4) and fund the Novita credential + `char-screen` catalog entry in
  prod (deployment §8·5).

### Slice 3 — Persona publishing (Epic I)

**Stage 3a — ✅ landed 2026-07-27** (feature doc: `docs/features/persona-publishing.md`):

- Migration **0028**: `published_persona` + `published_persona_version`
  (append-only; also stores the §10.1 `screen_verdict` allow|flag — the slice-7
  queue's trail), `persona.based_on_public_id/seq` (dormant until 3b), and
  `user.avatar_image_hash` (hand-SQL, §10.2 profile avatar POINTER — resolved
  against `generated_image` at read time, no byte copy; deleting the image
  reverts the profile to initials).
- Publish flow: first **`IrreversibilityModal`** mount (shared 4-slot template),
  the **`publish_screen`** internal registry task (image_screen posture:
  platform-paid, `char-screen` pin, FAIL-CLOSED, hard-block categories injected
  from `moderation-policy.yaml` — NOT the BYOK `moderateCardText` path, which a
  user connection could forge), §10.2 avatar gate BEFORE the screen (cheap
  first; explicit `avatarless` publish or the 2c inline modal in persona-rooted
  mode — never a dead-end), version-on-republish (atomic
  `current_seq + 1` append in one tx; a removed publication 409s forever),
  tombstone-on-delete inside `deletePersona` (first **`Tombstone`** mount:
  author/account keep the attribution chip, moderation scrubs it + its avatar).
- `/p/[id]/[[...slug]]` on the 1b public-page template (+ `personaUrl()`/
  `slugify()` in `community/urls.ts`, `/p` in `PUBLIC_PATHS`, `?v=` frozen-
  version views, tombstones render 200 + noindex, `TrackEntityView` mount);
  version avatars served via `/api/public-avatar/persona/[id]/[seq]` (byte copy
  on the version row — author tombstones keep serving for pinned snapshots).
- Profile: the §10.2 **pick-only** avatar picker (2c modal `mode="pick"`,
  `pickScope="all"`), `/img/[hash]` gained its first PUBLIC branch (current
  provenance-verified profile avatars), the profile personas tab + count went
  live. First `emailVerified` gate (§9, `community/guards.ts`) + rate bucket
  `persona_publish` (knobs in `.env.production.example` + compose).
- Tests: `npm run test:persona-publish` (83 booted-server checks: gates,
  immutability, screen fake-marker matrix, avatar-gate matrix incl.
  refused-provenance, isolation, seven-state gate matrix, slug 308s, tombstone
  family, profile-avatar pick/clear + `/img` public branch) + `/browse` pass
  (publish incl. avatar-gate + generate-inline, screen refusal, profile pick,
  tombstoned page). auth.md §13 updated.

**Stage 3b — ✅ landed 2026-07-27** (feature doc:
[`../../features/community-social.md`](../../features/community-social.md)):

- Migration **0029**: `reaction` (PK `(target_kind, target_id, emoji, user_id)`
  — the one-per-emoji-per-user rule IS the primary key; no secondary index, the
  PK's leading columns serve both reads, EXPLAIN'd index-only at 200k) +
  `content_report` (queue index on the target pair; deliberately NO unique
  (reporter, target) — deduping would swallow a re-report under a priority
  reason). Every CHECK is generated from the §4 unions in `types.ts`.
- First `ReactionBar` mount on `/p/[id]` (counts-only, viewer's own picks, the
  `+` picker for zero-count emoji) and first `ReportModal` + ⋯ menu, mounted on
  the persona page AND the profile bio. Reports accept all seven target kinds
  via ONE resolver, `community/targets.ts` — exhaustive over
  `CommunityTargetKind` + `assertNever`, so slice 4/5 mounting a new kind is a
  compile error, never a silent accept.
- **Priority-report email is live**: `underage`/`nonconsensual` fan out to every
  `role='admin'` account immediately (owner call 2026-07-27 — no ops-alias env
  var; the admin list is already the authority on who can action a report and
  can't rot into a dead alias). Runbook:
  [`../../operations/moderation-runbook.md`](../../operations/moderation-runbook.md).
- Bio UI (edit on own profile + public render + report mount); the profile's
  "reactions received" zero became a real count.
- "Use this persona": idempotent by provenance under an advisory lock (a
  concurrent double-tap yields ONE copy), stateful CTA, and the §10.4
  offer-never-push update — one tap for an unedited copy, and a **server-side
  409 that makes overwriting an edited copy impossible without an explicit
  choice**. `based_on_seq` is redefined as "the version this copy is RECONCILED
  with", which is what lets "Keep mine" clear the badge with no new column.
- §5 account-deletion tombstone landed in `retireDeletedUser` (the 3a hand-off):
  Better Auth's cascade removes the private rows, so the app-level delete path
  never ran and pages would have stayed live.
- ToS additions (license grant, remixable-forever, tombstone disclosure) in
  `/terms` §5 + the NCMEC/DSA runbook — both drafted in-house and shipped
  WITHOUT counsel review (owner-accepted, architecture §11).
- New dev/test seam: `CHAR_FAKE_EMAIL_LOG` (mail → a JSONL file, recipient +
  subject only). Without it "sent nothing" and "silently no-oped with no API
  key" are indistinguishable, and the priority email is the whole SLA.
- Tests: `npm run test:community-social` (77 booted-server checks) + a `/browse`
  pass. Two bugs only the browser could find: zod 4's `z.record` over an enum
  key is EXHAUSTIVE (every reaction payload was rejected client-side —
  `partialRecord`), and native `type="url"` validation swallowed the bio link's
  inline error (`noValidate`).

**Stage 3c — ✅ done 2026-07-27** (review-and-finish of the 3b docs, commit-level
scope): verified `moderation-runbook.md` + `/terms` §5 against architecture §11 +
the code (email subject, purge env vars, tombstone columns, SLA numbers,
deployment §8·4, ban → profile-404); fixed one drift (the runbook's manual ban
SQL wrote `removed_kind='moderation'` for the banned user's catalog — §5 decided
ban = `'account'` treatment; only the violating item itself is `'moderation'`);
wrote the missing anonymity-vs-moderation disclosure into `/terms` §5
("anonymous to the public, not to Char" — the 4a toggle's inline copy must match
it, noted in the 4a prompt); runbook §7 owner action items confirmed accurate
(ESP registration + CSAM scanning + admin inboxes + eventual counsel review all
still open and correctly stated).

### Slice 4 — Chat publishing & forking (Epic B + C1 at scale)

**Stage 4a — ✅ landed 2026-07-27** (publish flow + read page; fork/Continuations/
Comments are 4b):

- Migration **0030**: `published_chat` + `published_chat_message` (frozen COPY,
  FK CASCADE, role CHECK derived from `STORED_ROLES`). Additive deltas from
  architecture §3.2, rationale recorded there: `character_name` (frozen),
  `message_count`, `screen_verdict` allow|flag (the §10.1 trail — meta edits
  re-screen and can only WORSEN it). Fork columns on `published_chat` landed
  dormant (`fork_of_published_chat_id`/`fork_point_seq`); the PRIVATE-chat fork
  columns are 4b's migration. Both new list queries EXPLAIN'd at 200k rows
  (index scans on `published_chat_source_idx` / `_persona_idx`).
- `src/lib/community/published-chats.ts`: `publishChat` gate order ownership →
  one-publication-forever (unique source pair; tombstoned → 409 forever) → B1
  character gate (content-addressed `card_id` match against the LIVE catalog —
  a private edit correctly fails) → B1 persona gate (ACTIVE persona must be
  published; pins `(persona_public_id, current_seq)`) → freeze (visible only:
  `hidden` excluded, `content` IS the selected swipe; dense 1-based seqs;
  {{char}}/{{user}} rendered) → CHUNKED §10.1 screen (~16k-char chunks of whole
  messages, 3 in flight, refuse short-circuits, flag sticky, title/description
  ride the first chunk, fail-closed 503). Deliberately acyclic with `chats.ts`
  (reads chat rows via the db handle) so `deleteChat` can call the tombstone
  hook. **Screen budget (post-4a hardening, same day):** at most
  `CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS` (default 12 ≈ 192k chars) chunks per
  publish — past it, or for a single message over the per-call content cap,
  the publish fails FAST with 422 `transcript_too_long` (zero screen spend) and
  the hit is reported to GlitchTip (`community.chat.publish-too-long`, sizes
  only) so demand for longer stories is measurable before raising the knob.
  Operator doc for the whole judgment seam:
  [`../../architecture/publish-screen.md`](../../architecture/publish-screen.md).
- Publish UX (wireframe §01): `publish-chat.tsx` from the chat header ⋯ —
  persona gate step resolves INLINE via the extracted shared
  `PersonaPublishFlow` (`components/community/persona-publish-flow.tsx`, now
  mounted by both the personas page and the chat gate), anonymous toggle in the
  IrreversibilityModal footer `options` slot with the §11 disclosure copy
  matching `/terms` §5 ("hides your identity from the public — not from
  moderation"), title + optional description in the preview slot. Owner side
  (wireframe §04): Published/anon badges + "View public ↗" in the chat history
  list, Manage story modal (edit title/description — re-screened server-side —
  + Delete story → tombstone confirm), delete-chat confirm warns when
  published. Deleting the private chat (or the character, or the account)
  tombstones the publication (`deleteChat`/`deleteChatsForCharacter`/
  `retireDeletedUser` hooks).
- `/s/[id]/[[...slug]]` on the public-page template: read-only ribbon (visually
  NOT the live room), frozen transcript with per-message `ReactionBar`
  (`chat_message`, target id `publicId:seq` via `chatMessageTargetId()` in
  types.ts) + per-message report + page-level report (kind `chat`), persona
  chip linked when attributed / UNLINKED snapshot when anonymous / neutral
  "User" when moderation-scrubbed, character chip with live-catalog avatar +
  frozen name, `TrackEntityView` kind `chat`, tombstone stubs (author/account/
  moderation; anonymous tombstones stay anonymous), `/s` in `PUBLIC_PATHS`.
  Anonymous rows are excluded from the profile chats tab AND the `/p` shelf at
  the QUERY level (`listPublishedChatsForUser` / `listPublishedChatsForPersona`).
  `targets.ts` + `reports.ts` resolve the two new kinds; `readReactionsForTargets`
  batches the whole transcript's reaction state into one query.
- Routes: `POST /api/community/chats`, `PATCH|DELETE /api/community/chats/[id]`
  (`withUser` + zod + `emailVerifiedGate` + rate bucket `chat_publish` — knobs
  in `.env.production.example`, compose, nightly.yml). New env: only the two
  rate knobs.
- Tests: `npm run test:chat-publish` (96 booted-server checks, port 3192;
  registered in `ci-http-suites.mjs`) — freeze/no-leak, hidden+swipe exclusion,
  macro rendering, chunk coverage via marker-in-last-message, anonymity matrix,
  B1 gate refusals, screen refuse/flag/error, meta-edit screening + verdict
  monotonicity, per-message reaction/report targets incl. tombstone-404s,
  isolation, 7-state gate matrix, slug/rename 308s, all three tombstone kinds.
  auth.md §13 updated (`/s/[id]` rows + route notes).
- Residuals (deliberate): profile "reactions received" doesn't count
  chat-message reactions yet (composite target ids need slice-6 counting infra
  — `ponytail:` note at the query); `view_count`/`fork_count` land dormant
  (slice 6 / 4b); stats row shows message/reaction counts only (no fake "0
  views"); the owner's "Published" badge is on the chat-history list + ⋯ menu
  (the wireframe's list mock), not the in-room header.

**Stage 4b — ✅ landed 2026-07-27** (feature doc:
[`../../features/community-forks-comments.md`](../../features/community-forks-comments.md)):

- Migration **0031**: `chat.forked_from_published_chat_id/seq` (written ONCE by
  the fork path; `writeChatMeta`'s upsert omits both from its `set:` list so no
  ordinary chat write can clear them), the `comment` table (polymorphic over the
  new `COMMENT_TARGET_KINDS` = character/chat/image — 4b mounts `chat`, slice 5
  mounts the other two by passing a different kind), and the partial
  `published_chat_fork_idx`. 0030's dormant `fork_of_*` columns are what 4b
  finally stamps. All three new reads EXPLAIN'd at 200k rows (rule 14).
- **One fork flow, two entry points** (`src/lib/community/forks.ts`): the primary
  "Fork & continue" (branch at the end) and a message's quiet "Branch from here"
  differ only in the branch point, so there is ONE route and ONE confirm modal.
  Gate order: live source (a tombstoned story can't be forked) → catalog identity
  (`character_public_id`, NOT the card — see below) → branch point in range (400,
  never a silent clamp) → copy the frozen slice → lineage/pointer at the PINNED
  card → `createForkedChat` → `fork_count`. The confirm is a plain `Modal`, not
  the `IrreversibilityModal`: a fork is private and deletable, and the
  agree-checkbox ritual is reserved for what can't be undone.
- **Version pinning is the load-bearing bit** (decision 4): the chat pins
  `published_chat.character_card_id` — the exact snapshot the story was written
  against — while the gate only requires the CHARACTER to still be public. A
  later character update cannot reach into a fork. The forker gets a real
  entitlement to those bytes (pointer + lineage at the pinned card, the same
  reuse-or-create rule `clonePublicCharacter` uses for `/start/[id]`), because
  chat resolves cards from the caller's own account.
- `createForkedChat` in `chats.ts`, sharing the extracted
  `insertChatWithMessages` with `createImportedChat` (both materialise a whole
  chat at once; `persistChatTx` loops per message and stomps `updatedAt`).
  Memory pointers follow the import posture — the carried history must not drag
  through the metered summariser/extractor on the forker's first reply, while the
  free local vector index starts at 0.
- **Provenance + Continuations**: a persistent "Forked from … · @handle" banner
  on the private chat (a `userId`-scoped read — another account's chat id
  resolves to nothing), and a Continuations shelf listing the PUBLISHED forks
  with branch point + added count. Private forks are counted (`fork_count`) and
  never listed. **Anonymous forks stay in the shelf without a handle** — unlike
  the profile/persona shelves (identity joins), this is a content chain and §1.3
  requires chains to keep their trail.
- **The shared `Comments` component** — a SERVER component (comment text is the
  long-tail indexable content §8.1 says to publish; a client-fetched thread would
  be invisible to crawlers), so the Top/New tab is a plain `?c=` link and only
  the composer, reply and delete are client islands (`comment-forms.tsx`). One
  level of threading, enforced **server-side** (a CHECK can't express "my
  parent's parent is null", and a third level would live in the table while never
  rendering); removed comments keep their slot as a placeholder with the body
  projected out of the read entirely. Not screened (§10.1). Reportable via the
  `comment` target kind, resolved THROUGH its parent in `targets.ts`.
- Routes: `POST /api/community/chats/[id]/fork`, `POST /api/community/comments`,
  `DELETE /api/community/comments/[id]` — all `withUser` + zod + rate bucket, the
  first two behind `emailVerifiedGate` (§9); the comment DELETE deliberately is
  NOT (removing your own content must never need verification). New env: the four
  `CHAR_FORK_*` / `CHAR_COMMENT_*` rate knobs. Account deletion tombstones
  comments too (`tombstoneUserComments`, beside the persona/chat hooks).
- Tests: `npm run test:chat-fork` (71 booted-server checks, port 3191, in
  `ci-http-suites.mjs`) + a `/browse` pass covering both fork entry points, the
  landings, comment + reply, the Continuations shelf, and the unverified-account
  error path on BOTH mutations. auth.md §13 updated.
- Residuals (deliberate, detailed in the feature doc): a fork of a story whose
  character has since been updated can't be **published** (4a's B1 gate matches
  the catalog's CURRENT card — slice 5's version table fixes it for every stale
  chat at once); comment "Top" ranks by reply count (no reactions on comments in
  v1); the root list caps at 100 threads with the cap disclosed; no `Change`
  persona control in the fork confirm (the room's picker is one tap away); no
  notification rows yet (retro-wired in slice 6).

### Slice 5 — Character page, publish & remix (Epics A + H + C2)

**Stage 5a — ✅ landed 2026-07-27** (feature doc:
[`../../features/character-publishing.md`](../../features/character-publishing.md)):

- Migration **0032**: `published_character` gains `current_seq` (an additive
  delta vs. §3.1 — the atomic `current_seq + 1` UPDATE is what makes concurrent
  republishes race-safe, exactly as on `published_persona`; MAX(seq) races and
  `card_id` can't stand in because a revert republishes bytes the character
  already had), `featured_at`, `chat_started_count`, `view_count` and
  `removed_*`; plus `published_character_version` (append-only, indexed on
  `card_id` for the widened gate) and the **idempotent seq-1 backfill** of the
  whole legacy catalog. Backfilled rows carry a NULL `screen_verdict` — honest
  about being curated, never machine-screened (§10.2 grandfathering).
- **One publish core** (`community/published-characters.ts`) behind TWO doors:
  the user-facing `POST /api/community/characters/[id]/publish` and the admin's
  existing `POST /api/admin/publish/[id]`. They differ in exactly one gate —
  the admin waives §10.2 provenance (grandfathered curation; without it the
  §11.3 manual cold-start runbook couldn't import a character) and in nothing
  else, so the §10.1 screen and the version rows can't be skipped by taking the
  other door. Gate order: ownership → tombstoned-forever → already-public-
  unchanged (owner call 2026-07-27: an unmodified clone of someone else's public
  character is refused and pointed at remix) → §10.2 avatar (no avatar-less
  escape, unlike personas) → the **MULTIMODAL** screen (card text + avatar in one
  call; the rider text lives in `prompts/tasks.ts`, NOT the stored template,
  because the seed is absent-only).
- **`/c/[id]/[[...slug]]`** on the 1b public-page template: hero + Start chat +
  ReactionBar + report ⋯, curated About behind a native `<details>` (zero JS,
  still crawlable), the public-chats shelf with Top / Most viewed / New (Top
  ranks by FORKS — a story has no reactions of its own, §4 — and views read 0
  until slice 6), the version timeline with every version chattable via
  `/start/[id]?v=N`, and the Comments component's third mount. Zero stats are
  dropped and an all-zero row disappears (wireframe §03: a new page must read
  intentional, not broken).
- **Archived ≠ tombstoned at the page**: an admin-archived row 404s (the retired
  unpublish action predates the tombstone contract and was never announced),
  while a removed one renders a 200 stub + noindex. One `liveOnly()` helper
  carries both halves of the predicate.
- **The 4b carry-over is done**: the B1 chat-publish gate now asks "is this card
  ANY published version of a live character", single-sourced as
  `publishedCharacterForCard()` and shared by THREE call sites that each spelled
  their own WHERE (the gate, its UX twin, and the public-avatar gate — old
  versions stay chattable, so that one had to widen too). The deliberate refusal
  survives: a never-published card still 422s. A `published_character` row with
  no version row is now an invalid state, so the 4a/4b fixtures were fixed.
- Tests: `npm run test:character-publish` (97 booted-server checks, port 3190, in
  `ci-http-suites.mjs`) + `/browse` (publish incl. the §10.2 error path, the page
  logged-out and as owner). Both new queries EXPLAIN'd at 200k rows. auth.md §13
  gained the `/c/[id]` column. New env: the two `CHAR_CHARACTER_PUBLISH_RATE_*`
  knobs.
- **Residuals (deliberate)**: "Top" ranks by forks until slice 6's counting infra;
  `view_count`/`featured_at` land dormant; `chat_started_count` has no
  per-visitor dedupe; no notification rows and no "update available" offer yet;
  the publish entry point is the library ⋯ menu only. One tension recorded in the
  feature doc §6: account deletion now tombstones an admin's curated catalog rows
  too (§5 privacy consistency wins; the row survives, so an operator can clear
  `removed_at`).

**Stage 5b — ✅ landed 2026-07-27** (feature doc:
[`../../features/character-remix.md`](../../features/character-remix.md)):

- Migration **0033**: `character_remix (lineage_id PK, source_public_id,
  source_version_seq, at)` — FK-less on purpose (it outlives both the source's
  tombstone and the remixer deleting their copy) — plus
  `published_character_source_lineage_idx`, without which EVERY provenance read
  seq-scans the catalog (the unique index starts with `source_user_id`, so it
  cannot serve a lineage-only join; EXPLAIN'd at 200k rows).
- `POST /api/community/remix` (`withUser` + zod + `emailVerifiedGate` + the new
  `character_remix` rate bucket, knobs in `.env.production.example`/compose/
  nightly) mints a NEW lineage at the pinned version's card and stamps the row —
  never reusing an existing clone, since reuse would retro-stamp a copy made for
  some other reason. `POST /api/characters/[id]/rename` is the one-tap fix (an
  ordinary edit under the hood; the modal knows a name and nothing else, and the
  full editor endpoint takes a whole multipart card).
- **The H2 distinctness gate lives in the ONE publish core**, so both doors
  inherit it. Two gate-order deltas it forced, both recorded in architecture
  §3.1: a remix **inherits its pinned source version's avatar** for §10.2 (those
  bytes are platform-generated and were screened when the original published
  them — without it the wireframe's whole duplication case is unreachable), and
  5a's `already_public` refusal is **skipped for a remix of its own source** (it
  fired first and told the user to "edit it and remix", which is what they just
  did). The refusal carries the material to resolve it (original + suggestion) —
  `ApiError` now keeps the raw body for that, safeParsed by the modal.
- `/c/[id]`: hero badge, the secondary Remix CTA, and the **Lineage & remixes**
  section (chain with collapsed middle, shelf ranked by chats, family stats).
  `familyStats` is ONE bounded recursive CTE seeded with N ids, so the profile's
  H5 aggregate costs one query regardless of family size. Only PUBLISHED
  descendants count — no private-remix counter, nothing leaked.
- Discover: the corner-glyph badge + **"+N variants" stacking** (`stackFamilies`,
  pure and unit-tested). The family root is the highest ancestor PRESENT in the
  grid, which is what makes it co-ranking rather than lineage; order is preserved,
  so a remix that outranks its original keeps the slot (H5).
- The profile's Characters count + tab went live with the H5 aggregate (a real
  count over an empty tab reads as broken).
- Tests: `npm run test:character-remix` (53 booted-server checks, port 3189, in
  `ci-http-suites.mjs`) + 7 `stackFamilies` unit cases + a `/browse` pass through
  remix → edit → publish → duplication hit → one-tap rename → published.
- Residuals (deliberate, detailed in the feature doc): no notification rows (6),
  no "remix this version" entry point, the shelf caps at 6 with the cap
  disclosed, and no idempotency on the action (H1 says multiple remixes are
  legitimate).

**Stage 5c — ✅ landed 2026-07-28** (feature doc:
[`../../features/character-gallery.md`](../../features/character-gallery.md)) —
**slice 5 is complete**:

- Migration **0034** `published_image`, with four additive deltas recorded in
  architecture §3.3: `publisher_user_id` NOT NULL (images are always attributed
  in v1 and account deletion tombstones like every other `published_*` table),
  plus a stored `hash`, `screen_verdict` and `source_character_lineage_id` —
  serving/purging must not need the private row the publisher may delete, the
  §10.1 trail must survive for slice 7, and the studio shows per-image published
  state without joining the catalog. All four reads EXPLAIN'd at 200k rows.
- **The shortest publish on the platform: it runs NO screen.** Images are
  screened at generation (§10.1), so publishing copies that verdict, and §10.2
  provenance is *inherent* — the only publishable thing is a `generated_image`
  row the caller owns, which IS the registry. The gate that took thought is
  "which public character does this land on": the publisher's own live
  publication, else `publishedCharacterForCard(currentCardId)` — which is what
  lets a HOLDER publish to someone else's page (wireframe §04's "published by
  @…") while an edited-but-unpublished copy honestly resolves to nothing.
- **The lightbox is a VIEW of `/c/[id]`** (`?img=<id>`), not a route: one
  shareable URL with its own canonical, crawlable comments (§8.1), no focus trap
  needed, and it inherits the page's gates/tombstone/slug-308 with no new public
  path. Comments' 4th mount; ReactionBar on the `image` kind; `targets.ts`
  resolves it (a HIDDEN image stays a valid target — hide is page curation, not
  removal).
- **Hide ≠ delete** (decision 19): character-creator only, page-only, reversible,
  and the creator's own view keeps hidden tiles muted — that IS the wireframe's
  "Manage gallery" screen, merged into the page instead of built twice.
- Delete → tombstone + CDN purge + `deleteBlobIfUnreferenced` extended to count
  live `published_image` rows. **Avatars are deliberately absent from that
  check**: the §10.3 crossover copied those bytes, so no version's avatar ever
  depended on the object (asserted). Deleting the PRIVATE image tombstones its
  publication from the other end. Cascades: character delete (in `characters.ts`,
  the ONE delete path — 5a's never-called helper was deleted rather than left as
  a second door) and account deletion.
- **Message highlights** rank by an index-only aggregate over the reaction PK
  (driving from the scarce table, not from the messages), each offering "Read in
  context" + 4b's Branch-from-here; a tombstoned story's highlights vanish BY
  QUERY, so §5 needs no cascade.
- **The §10.4 update offer is computed, never stored** — no column, no fan-out,
  so a publish writes nothing into anyone's chat. Taking it starts a NEW chat on
  the new version (owner call 2026-07-28); the existing chat and library copy are
  never written to. It never stacks with the local "use latest" banner.
- The profile's images tab + count went live (hidden images INCLUDED — a
  character creator's page curation must not reach into a publisher's profile).
- Tests: `npm run test:community-images` (77 booted-server checks, port 3188, in
  `ci-http-suites.mjs`) + a `/browse` pass through publish → gallery → lightbox →
  hide → delete → the republish-refused error path. New env: the two
  `CHAR_IMAGE_PUBLISH_RATE_*` knobs.
- Residuals (deliberate, detailed in the feature doc): no notification rows (6b),
  `view_count` dormant, the gallery caps at 24 with the cap disclosed, no
  arrow-key/backdrop dismissal on the lightbox, and the highlights aggregate
  scales with platform-wide message reactions (the `ponytail:` note names the
  index that fixes it).

### Slice 6 — Browse & retention (Epics F, G, E + tags)

Cold start is decided (architecture §11.3): the owner imports/curates
characters manually — build NO seed tooling. The two launch-gating questions
§11.3 left open were answered at 6c (owner, 2026-07-28): **only `/gallery` is
env-flag-gated** (`CHAR_GALLERY`, default OFF — `/t/[tag]` ships live because
tag chips link to it from every surface), the sidebar entry additionally needs
**24 live published images**, and the nav label is **"Gallery"** (not the
wireframe's "Stills" — `/c/[id]` already says "Gallery").

**Stage 6a — ✅ landed 2026-07-28** (feature doc:
[`../../features/community-favorites-and-views.md`](../../features/community-favorites-and-views.md)):

- Migration **0035**: `favorite` (PK `(user_id, target_kind, target_id)` —
  leading with the USER, unlike `reaction`, so the "how many favorited X" query
  Epic G forbids is the one that would have to scan) + `entity_view`, the §4
  dedupe table. Both new reads EXPLAIN'd at 200k rows.
- **The privacy promise is structural, in four places**: the PK's column order,
  the absence of any count function in `favorites.ts`, the `{ favorited }`-only
  response schema, and a star that renders no digit even in its `aria-label`.
- **The one community mutation with NO `emailVerifiedGate`** (§9 exempts it —
  a favorite exposes no count, notifies nobody, feeds no ranking), so the new
  `favorite` rate bucket is its only brake.
- `FavoriteStar` (square · outline · silent, always at the opposite end of a
  surface from the round counted heart — wireframe §2a) mounted on the character
  hero, the story header and the image lightbox; `/favorites` in the `(app)`
  group (that layout IS the access story), three `?tab=` server links, live
  targets only so a tombstone drops out with no cascade, teaching empty state.
- **View counting records during the public page's own render** — no client
  beacon, so no new public mutation endpoint, no `PUBLIC_PATHS` edit, and views
  count with JS off. One statement (`ON CONFLICT DO UPDATE … WHERE at < cutoff
  RETURNING`) decides "is this a new view", so there is no read-then-write race;
  `u:<userId>` / `ip:<salted hash>` viewer keys, author self-views excluded,
  announced crawlers skipped by UA (kept SHORT — an earlier draft matched
  `headlesschrome` and discarded every headless-browser view).
- Wired the dormant counters into the UI: the character stats row, the story
  meta line, the lightbox, the "Most viewed" chip and the highlights `viewed`
  sort — all reading 0 since slices 4a/5a.
- Tests: `npm run test:community-favorites` (50 booted-server checks, port 3187,
  in `ci-http-suites.mjs`) + a `/browse` pass. auth.md §13 updated. New env: the
  two `CHAR_FAVORITE_RATE_*` knobs.
- Residuals (deliberate, detailed in the feature doc): no `/favorites` nav entry
  (slice 8), no star on Discover cards or gallery tiles, `pruneEntityViews` is
  written but unscheduled, and the tab counts are capped list lengths.

**Stage 6b — ✅ landed 2026-07-28** (feature doc:
[`../../features/community-inbox.md`](../../features/community-inbox.md)):

- Migration **0036**: `notification`, whose aggregation rule IS its index —
  `notification_open_idx` unique on `(user_id, kind, target_kind, target_id)`
  **partial on `read_at IS NULL`**, so there is one open row per (recipient,
  kind, target), a repeat event can only bump `count`/`last_actor_at`, and
  reading drops the row out of the index so the next event opens a fresh one. One
  additive delta recorded in architecture §4 — `last_actor_user_id` (nullable;
  NULL for `reacted` per decision 17 and for an anonymous publisher, both decided
  inside `notify()` rather than at the call sites). Plus
  `character_lineage_current_card_idx`, without which the §10.4 fan-out
  seq-scans every lineage on the platform (EXPLAIN'd at 200k rows: 11.7 ms →
  0.03 ms). Both notification reads EXPLAIN'd too (index scan / index-ONLY scan).
- **The retro-wiring**, inside the existing action functions rather than their
  routes (so a second caller inherits it): `reacted` (adds only), `commented`,
  `forked`, `fork_published` (pointing at the NEW publication, anonymous
  publishers unnamed), `remixed`, `remix_published` (first publish only), and
  the §10.4 `character_updated` fan-out — ONE multi-row upsert to every holder of
  an older published version, which is the same "unedited clone" predicate the
  per-chat offer uses, and touches no chat. `content_removed`'s path is ready and
  its rendering tested; slice 7 calls `notify()` and is done, with nothing dead
  left behind for it.
- Two questions answered once instead of seven times: **`targetOwner()`** joins
  `publicTargetExists` in `targets.ts` (exhaustive + `assertNever`, so a new kind
  is a compile error, never a silently un-notified surface), and the actor is
  always PASSED (it is what suppresses self-notifications) but not always
  STORED. `notify()` never throws — a comment must not fail because its
  notification did.
- **`/inbox`** in the `(app)` group (that layout IS the access story) and the
  bell in the app chrome — defined once in `AppNav`, so all THREE mounts get it,
  each passing `countUnread()`. **Opening the page marks everything read, in its
  own render** (6a's view-counter posture): no mutation endpoint, no
  `PUBLIC_PATHS` edit, works with JS off — hence no "Mark all read" button
  (deviation from wireframe §3b: it would be a no-op) and `prefetch={false}` on
  the bell. Copy deviation: "3 new reactions", never the wireframe's "3 people",
  since with no actor ids there is nobody to de-duplicate by.
- Tests: `npm run test:community-notifications` (54 booted-server checks, port
  3186, in `ci-http-suites.mjs`) driving the REAL flows end to end + a `/browse`
  pass. auth.md §13 and the app-shell doc updated. **No new env, no new API
  route, no new public path.**
- Residuals (deliberate, detailed in the feature doc): a notification ARRIVING
  mid-session doesn't light the bell until the next full render of the shell
  (measured; the reverse direction — the badge still claiming unread items you
  just read — is fixed by the `RefreshBadge` island); **no "replied"
  notification, now tracked as an open owner decision in architecture §11
  item 6** — it is the one genuine product hole this slice left; no decrement on
  un-react (decision 17's cost: with no actor ids there is nothing to
  de-duplicate by); 50 entries with the cap disclosed; push stays post-program
  (§11.5).

**Stage 6c — ✅ landed 2026-07-28** (feature doc:
[`../../features/community-browse.md`](../../features/community-browse.md)) —
**slice 6 is complete**:

- **Pure reads.** No new API route, no new mutation, no new table, no new rate
  knob — every gate that mattered already existed, and 6c pointed them at content
  that already exists. The only schema change is migration **0037**
  `published_image_live_recent_idx` (`published_at` partial on `removed_at IS
  NULL`): every other index on the table leads with a scoping column, so the
  global feed could use none of them and seq-scanned + sorted the whole table.
- **`/gallery`** on the 1b public-page template: masonry (CSS `columns` — the 5c
  square crop is right for a shelf, wrong where the art IS the page), Top/New as
  plain `?sort=` links, Discover's server-rendered + progressively-revealed
  "infinite scroll" (no cursor endpoint, first screen works with JS off). The
  content rule that is easy to get backwards: a creator-HIDDEN image is still
  here (decision 19 hide = page curation; the global gallery is the publisher's
  shelf), only `removed_at` excludes.
- **Liveness is a JOIN, not a post-filter.** The lightbox IS the character page,
  so an image whose character left the live catalog is a tile leading to a 404.
  Removal cascades (§5) but an admin ARCHIVE does not — the feed INNER JOINs the
  catalog. The first cut filtered against the cached Discover payload and would
  have inherited its 5-minute staleness on a browse surface.
- **Sorts EXPLAIN'd at 200k/100k live**: New is an index scan stopping at the cap
  (0.06 ms); Top adds a top-N heapsort of the live set (~30 ms) because no index
  can order by a count in another table. Deliberately uncached so a publisher
  sees their image immediately; the `ponytail:` note names the fix (denormalize
  `reaction_count`, never cache).
- **`/t/[tag]`: a tag has NO TABLE** — it is a string on a published card, so the
  page filters the already-cached catalog (no query, no index, no write path) and
  `community/tags.ts` is a PURE client-safe leaf, unit-tested without a DB.
  Images carry no tags: an image is under a tag because its CHARACTER is.
  Identity is `tagKey()` (lowercase, alphanumerics), so every spelling is one
  page and any other spelling 308s — §7.1's posture applied to tags. Mixed
  interleaved grid (§4a: a tag reads as a place, not two lists), All/Characters/
  Images segments that dim-but-stay-clickable when empty, the §4b sparse block
  with co-occurring related tags, `noindex` under 3 items (§8.1's ONE legitimate
  use).
- **Tag chips became doorways**: one `TagChip`, mounted on the character hero and
  the Discover peek sheet. `tagKey` + the tag stoplist were single-sourced out of
  three copies (character store, URL builder, Discover page) — three normalizers
  is three ways to disagree about whether two tags are the same tag. The peek
  sheet now carries traits and tags SEPARATELY (merging them would either make
  traits dead links or leave tags unclickable).
- `ENTITY_KINDS` gained `gallery` (entity_id = the sort) and `tag` (entity_id =
  the key), so "Top vs New" and "which doorways get used" are answerable.
- Tests: `npm run test:community-browse` (**59** booted-server checks, port 3185,
  in `ci-http-suites.mjs`) — content rules, both sorts, tag filtering across
  spellings, segments, sparse + empty tags, the 308/404 family, tag chips, the
  **six-state gate matrix for BOTH pages**, the sidebar gate both ways, and the
  launch flag's OFF side via a SECOND server boot (the flag is environment, so
  that is the only honest proof) — plus 17 `tags.test.ts` unit cases and a
  `/browse` pass (desktop + mobile). auth.md §13 updated. New env: `CHAR_GALLERY`
  only.
- Residuals (deliberate, detailed in the feature doc): no sort control on the tag
  page; no ☆ follow-a-tag (it would amend the §4 favorite union); Gallery is in
  the More sheet on mobile rather than a 5th bottom tab (slice 8's nav work); the
  lightbox's "Back to gallery" still points at the character page's section; flat
  caps (240 / 60+60) with the cap disclosed; no search box.

### Slice 7 — Moderation (Epic J)

- Migration: `moderation_action`. ✅ 7a
- `/admin/moderation` queue (grouped per item) + detail + dismiss/remove/ban;
  the `removal.ts` cascade helper (architecture.md §5 matrix) + auto-flagging;
  author notifications with reason; audit log; report affordance audit across
  every UGC surface.
- SLA wiring (architecture §10.4): priority sort in the queue (the immediate
  admin email on `underage`/`nonconsensual` reports already ships with
  slice 3).
- Tests: each cascade row of the §5 matrix, auto-resolve on already-deleted,
  ban tombstones everything, admin-only access (`withAdmin`), audit
  completeness.

**Stage 7a — ✅ landed 2026-07-28** (the removal/cascade engine, headless — the
queue UI and its feature doc are 7b):

- Migration **0038**: `moderation_action` (the J audit log — CHECKs generated
  from the new `MODERATION_ACTIONS` / `MODERATION_TARGET_KINDS` unions in
  `types.ts`; `target_kind` adds `account` because a ban's target is a user,
  recorded in architecture §4) + `notification.reason` (nullable, CHECK over
  `REPORT_REASONS` — the §5 "reason category", chosen as a column over a
  read-time jsonb join; also §4). `cascade` jsonb is zod `CascadeAuditSchema`
  (`validators.ts`): `{removed, scrubbed, flagged, purgedUrls}`.
- **`src/lib/community/removal.ts`** — the ONE §5 matrix executor. Per-type
  cascades (image / chat / character / persona at the two J3 depths), the
  `moderationRemove` door (tombstone → auto-flag derived content through
  `createReport` with note exactly `parent removed` → ONE audit row with the
  full cascade → ONE `content_removed` notify to the ROOT owner, reason
  attached, actor never stored), `tombstoneAllUserContent` (the account sweep,
  now shared by `retireDeletedUser` AND `banUser`), and `banUser` (lock first —
  `banned` + `banReason` + session-row deletion — then the `account` sweep, then
  the ban audit row). Flag/audit/notify fire on MODERATION removals only;
  cascaded rows inherit the root's kind; full decision record in
  architecture §5's *Built 7a* block.
- **The author character-delete path gained the missing §5 half**:
  `deleteCharacterCard` now cascades featuring published chats too (5c had only
  images) via the shared `cascadeRemovedCharacter` (dynamic import — a static
  one closes an import cycle through notifications). `retireDeletedUser`'s five
  per-type blocks collapsed into the one sweep, which also made account
  deletion transitive (a deleted user's character takes OTHER users' featuring
  stories with it, kind `account`) — previously only images cascaded.
- **`liveOnly()` per table** (§5's enforcement bullet): exported from
  `published-catalog` / `published-chats` / `published-images` /
  `published-personas`, swapped into every ad-hoc `removed_at IS NULL` list
  read and tombstone write (targets.ts, forks.ts, remix.ts, gallery.ts
  included).
- The persona "scrub" is confirmed read-time: every surface already keys the
  flatten off `removed_kind = 'moderation'` (chip → "User", version avatar
  404s, page → stub) — the engine writes the kind, no version rows rewritten.
- **Same-day follow-up (owner ask): the 7a gaps closed.** `moderationRemove`
  now covers **all seven** report target kinds (`comment` = own tombstone;
  `bio` = column scrub — no tombstone shape, violating text not retained;
  `chat_message` = resolves to its story, audit + notification keep the
  message-level target). `moderationDismiss` landed (audit row + closes the
  target's open reports, no liveness check — dismissing an already-deleted
  target IS J2's auto-resolve). Every remove/ban closes the open
  `content_report` rows across its whole cascade (incl. a removed chat's
  per-message reports) and records them in `cascade.resolvedReports`. And the
  ban became **immediate**: `getSession()` re-reads `user.banned` per identity
  resolution (one PK lookup), so the ≤5-min cookie cache can no longer keep a
  banned account signed in — the same read kills sessions of deleted user rows
  mid-cache.
- Tests: `npm run test:community-removal` (**119** checks, port 3184, in
  `ci-http-suites.mjs`; runs under `ts-register` so it drives the headless
  engine directly while a booted server proves the pages) — one block per §5
  matrix row asserting removed/scrubbed/flagged sets EXACTLY, purge receipts,
  audit completeness (incl. no-second-row on re-remove), report resolution on
  remove/dismiss/ban, the comment/bio/chat_message families, notification +
  reason rendering, retained-but-unreachable reactions/comments, stub +
  chain-row rendering, browse-query vanish, account deletion over the real
  `/api/auth/delete-user`, and the ban family incl. the cache-warm
  immediate-401. Cascade UPDATE predicates EXPLAIN'd at 200k rows (index
  scans). No new route, no new env, no `PUBLIC_PATHS` edit.
- Residuals (deliberate): account deletion leaves its content's open reports
  UNRESOLVED (no admin acted — the queue's J2 auto-resolve state handles them);
  the per-request ban read is a deliberate +1 PK lookup on every authenticated
  request (measured against handlers that already run many queries).

**Stage 7b — ✅ landed 2026-07-28** (the queue UI over 7a's engine — full detail:
`docs/features/community-moderation.md`):

- **`/admin/moderation`** (queue) + **`/admin/moderation/item?kind=&id=`**
  (detail) + **`POST /api/admin/moderation`** (the one action door). No
  migration, no env var, no `PUBLIC_PATHS` edit — it lives inside the already
  admin+2FA-gated `/admin` subtree, `requireAdmin` on both pages and `withAdmin`
  on the route.
- **`src/lib/community/moderation-queue.ts` is READ-ONLY** — it contains no
  `update`. J2's "one row per reported item" is a SQL group by
  `(target_kind, target_id, reason)` folded in JS into count / worst reason
  (`+N`) / oldest-open / status; resolution state comes from
  `content_report.resolved_*`, which 7a writes across an action's whole cascade.
  Two answers to "is this handled" is exactly the drift this avoids.
- **The §10.4 priority sort is the default**: `underage`/`nonconsensual` first,
  then oldest-waiting. The wireframe's "Most reported" chip swaps only the
  SECOND key — one priority report still outranks nine spam ones.
- **Blast radius, stated twice from two sources**: the confirm shows per-kind
  copy read off the §5 matrix (`REMOVAL_BLAST`, a `Record` over the union), the
  result panel shows the real `CascadeAudit` the engine returned. No dry-run
  exists, and an honest pre-count would mean executing the cascade.
- **`already_removed` IS J2's auto-resolve**: the route answers a remove against
  an author-deleted target with `moderationDismiss` and
  `outcome: "auto_resolved"` ("already deleted by its author, reports
  dismissed") — the author's own tombstone kind is never rewritten. The persona
  depth picker is REQUIRED (400 without it): defaulting it would silently decide
  whether other people's stories survive.
- **Report-affordance audit: nothing was missing** — all seven kinds already
  mount `ReportMenu` (`/c/[id]` header + lightbox, `/s/[id]` header +
  per-message, `/p/[id]`, `/u/[handle]`, `comments.tsx`). One fix fell out:
  `publicTargetPath("image", …)` still returned `null` from before 5c, so the
  §10.4 priority email for a reported image linked nowhere.
- Two small shared-code moves rather than copies: the inbox's `resolveTargets`
  (batched polymorphic preview) is now exported and reused, and the target-kind
  noun list moved into `types.ts` as `TARGET_KIND_LABELS` (the inbox keeps one
  documented override).
- Tests: `npm run test:moderation-queue` (**82** checks, port 3183, in
  `ci-http-suites.mjs`, under `ts-register`) — access across four user states,
  grouping, priority order, filters, each action reaching its 7a door (asserted
  through the audit row + closed reports; cascade *semantics* stay
  `test:community-removal`'s 119 checks), the auto-resolve path, the auto-flag
  badge, the detail bundle, and route validation. Regressions green:
  `test:2fa` 44, `test:route-guard` 113, `test:community-removal` 119,
  `test:community-notifications` 54, `test:community-social` 77. Queries
  EXPLAIN'd at 200k rows. `/browse` pass as admin: report → queue → remove →
  public tombstone → Resolved, the ban confirm, and the admin-without-2FA bounce.
- Residuals (deliberate, detailed in the feature doc): no global audit-log
  browser (the trail is surfaced scoped, per item and per author); no "Reopen on
  author" escalation; flat 100-item cap, disclosed; the grouping is a full scan
  of a human-scale table; `comment.user_id` unindexed; a stale detail URL
  renders its own non-actionable "Not in the queue" state instead of throwing
  `notFound()` (the `/admin` `loading.tsx` Suspense shell flushes first, so a
  404 would arrive as a 200 anyway — auth.md §13); desktop-only, per the
  wireframe.

### Slice 8 — Nav, share & growth surface

**✅ landed 2026-07-28** (feature doc:
[`../../features/community-share-and-og.md`](../../features/community-share-and-og.md))
— **slice 8 is complete, and with it the community program**:

- **ONE OG route, not five files.** `/og/[kind]/[id]` over `c`·`s`·`p`·`u`·`i`,
  because the image lightbox is a VIEW of `/c/[id]` (`?img=`) and Next's
  `opengraph-image.tsx` convention cannot vary a card by search param — a
  hand-built route was needed anyway, and five copies of the template would be
  five places for the blur rule to rot. Pages pull in `ogMetadata(kind, id)`,
  which emits `openGraph` AND `twitter` together (setting one alone unfurls the
  site default on half the platforms).
- **The decision-16 blur is decided from STORED classification, never the
  request**, and the caller cannot pass it in. An image has its own `explicit`
  column; every avatar-fronted surface reuses the §10.3 crossover — the avatar's
  bytes were COPIED from a generation, so `sha256(avatar) IS` the generation's
  hash, and one indexed lookup answers for character/story/persona/profile with
  no new column anywhere. Unclassified legacy art answers `false` (§10.2 already
  grandfathers it; blurring it would assert "explicit" about art nobody judged).
  Satori supports `filter: blur()`, so no image library was needed.
- **A removed subject has NO card**: `resolveOgCard` → `null` → 404, so a
  tombstone unfurls the site default rather than a preview of what was taken
  down. The pages' tombstone branches emit no `og:image` override at all.
- **`ShareSheet`, five mounts.** It previews the exact card that will unfurl
  (the wireframe's reason for the blur: see it before you paste it), builds its
  URL from `window.location.origin` + a canonical path (no env var on the
  client), and keys PRESENTATION to the viewport (`sm`, where `Modal` already
  stops being a sheet) while keying the OS handoff to the POINTER. Two recorded
  deviations from §5e: Share is its own button beside the ⋯ (the ⋯ is hidden on
  your own content, and sharing your own work is the likeliest share), and there
  is no Discord destination (no web share-intent URL exists).
- **Slug emission closed, with teeth.** §7.1's "one builder module" rule had no
  check and had accumulated **four bypasses** across 3a–6c (a persona link, the
  catalog's `url` field, and two `/start/` paths) — every one emitting a BARE id
  where the builder emits the slugged canonical, i.e. a needless 308 on a hot
  link. All four fixed; `npm run test:community-urls` (in `test:guards`) fails
  the build if a fifth appears.
- **Sitemap + robots**: live public pages only (tombstones/archived excluded at
  the query via `liveOnly()`, banned profiles excluded, `/gallery` only while
  `CHAR_GALLERY` is on — a 404 in a sitemap is a crawl-budget bug), slugged from
  the subject's current name, `revalidate = 3600`. Two of four queries are honest
  seq scans at 200k rows, recorded with the index that fixes each.
- **Nav**: `Favorites` joins the primary list, unconditional, in all three
  mounts. Two structural fixes fell out — Gallery+Favorites became ONE
  `browseItems` array (6c's sheet entry was missing from `moreActive`, so
  `/gallery` on a phone lit no tab at all), and `bg-popover` was found to resolve
  to TRANSPARENT (`--popover` is undefined in `globals.css`), which had been
  making the reaction picker and the report ⋯ see-through since 3b.
- Also folded, rather than triplicated: the compact-count formatter. `fmtNum`
  and `fmtTokens` were character-identical and the OG stat line would have been
  the third copy — all three now share `compactCount` in `lib/utils.ts`, and the
  µUSD drift guard's allowlist shrank from three entries to one.
- Tests: `npm run test:community-share` (**63** checks, port 3182, in
  `ci-http-suites.mjs`, under `ts-register`) — the blur decision asserted at the
  seam that owns it (a PNG's bytes can't be read back into "which variant"), the
  route asserted over HTTP incl. the cookie-less reachability proof, the 404
  family, canonical/`og:image`/`twitter:card` on all five surfaces, nav parity
  across all three mounts, and the sitemap's in/out rules — plus a `/browse` pass
  (desktop + mobile) that found the copy-clipboard failure state and the mobile
  presentation key. No migration, no new env var; three new `PUBLIC_PATHS`
  prefixes (`/og/`, `/sitemap.xml`, `/robots.txt`).
- **Same-session follow-up (owner ask): the four named residuals closed.**
  `/gallery` and `/t/[tag]` gained cards (7 kinds now; both BROWSE cards prefer a
  SAFE lead, and `/og/g/*` is gated on `CHAR_GALLERY` so a card never advertises a
  404 page); `entity_shared` fires on every share with the SAME §9 entity contract
  `entity_viewed` uses plus a `share_channel`, counting successes only; `check:env`
  now validates the RESOLVED public origin and says out loud that `APP_URL`
  silently wins over `BETTER_AUTH_URL` (the previous checks only looked at the
  latter, so an `APP_URL` typo passed clean); and the fixtures became real
  400×600/800×800 art plus 60+ char name/title cases — satori lays art out from
  its INTRINSIC size, so a 1×1 fixture can never overflow a box and proved nothing
  about layout. Suite 63 → **82** checks. The visual pass that realistic art made
  possible immediately found one: the tag card had no safe-lead preference, so a
  tag containing a single flagged character blurred the whole tag.
- Residuals still open (deliberate, detailed in the feature doc): cards render per
  request behind a 1 h cache; the profile stat reads capped lists; the sitemap is
  a flat 5000-per-type file with no index; a tag card can lag its page by the
  catalog cache TTL (they are always consistent with each other); and
  `entity_shared` is PostHog-only, so there is no server-side share count.
