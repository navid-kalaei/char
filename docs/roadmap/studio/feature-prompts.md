# Studio program — copy-pastable `/feature` prompts (slices 2–5)

One prompt per remaining slice, each **self-contained** for a fresh session
(the community program's `feature-prompts.md` pattern). Paste the whole block
after `/feature`.

**Which command:** use **`/feature` for every slice** — it enforces the house
definition of done, and for sizable work it enters plan mode by itself so you
approve the approach before code. Slices 2 and 3 are the big ones: expect (and
insist on) a plan-mode proposal first. Slices 4 and 5 are medium; a stated
plan in the first reply is enough.

Shared design language for all slices (on-disk, no Figma): the mock packs in
`docs/design_handoff_image_studio/` (`Image Generation Studio Hi-Fi v2.dc.html`
is the layout of record; its `README.md` is the token/behavior spec) and the
color semantics in `docs/design_handoff_hifi/README.md` — BLUE = user actions,
VIOLET (`--remix`) = AI actions, GREEN = money-good ("never charged", prices),
AMBER = warnings, RED = destructive. There is no "Hi-Fi v3" file in the repo;
the prompts below carry the v3 behavioral spec inline.

---

## Slice 2 — In-page payments (Payment Element + Apple/Google Pay + saved cards)

```
## Context

Char's chat-driven image Studio (/studio) shipped slice 1 — read
docs/roadmap/studio/architecture.md first; it is the program's source of truth.
Today the studio's top-up sheet (src/components/studio/top-up-sheet.tsx) shows
dollar packs ($5 / $12 preselected / $30 + custom, min $2, image-yield
estimates) but the PAY step is a full-page redirect: it POSTs
/api/billing/topup/create { amountUsd, provider: "stripe", returnPath } and
sends the browser to hosted Stripe Checkout. This slice makes payment happen
IN the sheet — card, Apple Pay, Google Pay, saved cards — with no redirect.

## Current state (verified facts, don't rediscover)

- Server-side Stripe only: `stripe` npm pkg, apiVersion "2026-05-27.dahlia",
  in src/lib/billing/stripe.ts. NO @stripe/stripe-js anywhere yet.
- A Stripe Customer already exists per user: payment_customer table +
  getOrCreateStripeCustomer(userId, email) in stripe.ts.
- POLICY (comment at top of stripe.ts): the wallet is credited ONLY by the
  webhook, never from client-side "succeeded" state. The webhook route is
  src/app/api/billing/webhook/stripe/route.ts → dispatchStripeEvent; after a
  credit it runs applyTopupBonus (promo) and kickQueuedStudioTurns (fires the
  studio's zero-balance queued turns). Any new payment path MUST land its
  credit through this webhook with the same (source, ref_id) ledger
  idempotency and MUST keep those two follow-ups firing.
- Amount limits live in src/lib/billing/payment-providers.ts
  (stripe min $2 / max $500, drift-guarded by payment-providers.test.ts).
  The topup route has a double-click cooldown + hourly card-testing cap
  (CHAR_TOPUP_MAX_PER_HOUR, payment-watch.ts).
- returnPath on createTopupCheckout is sanitized with safeNextPath at the
  route boundary — keep that discipline for any new route input.
- After payment the studio polls (SWR mutate of balance + session detail);
  the queued turn fires server-side via the webhook kick + the
  startStudioQueueLoop runner. That machinery is DONE — do not rebuild it.

## Scope

1. Add @stripe/stripe-js (and @stripe/react-stripe-js if it earns its keep).
   NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY must be wired as a Dockerfile ARG +
   docker-compose build arg or it is silently empty in prod — update
   .env.production.example + docs/operations/deployment.md and run
   npm run check:env (this repo has an env-contract test that fails on
   undocumented env reads).
2. A PaymentIntent-creating route (withUser, readJsonBody+zod): server-
   authoritative amount validated against payment-providers limits, the same
   cooldown + hourly cap as topup/create, metadata.userId from the session,
   setup_future_usage for saving the card, customer attached. Do NOT pass
   payment_method_types (Stripe best practice — dynamic payment methods).
3. In the sheet: Payment Element + Express Checkout Element (Apple Pay /
   Google Pay) over the dimmed thread — never a checkout page. Saved cards:
   list the customer's payment methods at sheet-open for one-tap reuse.
   CTA stays "Pay $N — generate now" when a queued turn is waiting.
   On client-side success: show a quiet confirming state and POLL (the
   billing-form.tsx pattern) until the webhook credit lands — never credit
   client-side. Keep the hosted-Checkout redirect as the fallback path when
   the publishable key is absent.
4. Webhook: add payment_intent.succeeded / payment_intent.payment_failed
   handling in dispatchStripeEvent — credit exactly once per event id (the
   ledger's (source, ref_id) unique key), call applyTopupBonus AND
   kickQueuedStudioTurns on the credit, keep charge.refunded / dispute /
   radar EFW clawbacks working for PaymentIntent-originated charges.
5. Apple Pay needs domain verification on the Stripe account — document the
   operator step in docs/operations/deployment.md §8.
6. Out of scope: subscriptions ("go monthly" stays absent — none exist),
   crypto rail changes, any studio UI beyond the sheet.

## Design

Bottom sheet over the dimmed thread (src/components/ui/modal.tsx is already a
mobile bottom sheet). Money-good copy in GREEN ("Failed generations are never
charged."). Pack bonus copy ("+$1 free") may ONLY come from live promo offers
(GET /api/promo/offers, see settings/billing/topup-offers.tsx) — never
hardcode a bonus that promo config doesn't back. Mock pack for tone:
docs/design_handoff_image_studio/ + color semantics in
docs/design_handoff_hifi/README.md.

## Definition of done, specific to this slice

- Read the stripe-best-practices skill BEFORE writing any Stripe code.
- Live-fire webhook pass with the Stripe CLI (listen + trigger) per
  docs/architecture/billing-reserve-and-reasoning.md §7; named test tokens
  only, never raw card numbers.
- Extend the billing/webhook tests: PaymentIntent credit idempotency (event
  replay is a no-op), failed payment credits nothing, queued studio turn
  fires on a PaymentIntent credit (test:studio has the constructed-event
  pattern to copy). payment-providers.test.ts must stay green.
- tsc, lint, test:guards, test:billing, test:studio all green; /browse pass
  of the sheet including one failed-payment path.
```

---

## Slice 3 — Referencing (↪ Ref, img2img)

```
## Context

Char's chat-driven image Studio (/studio) shipped slice 1 — read
docs/roadmap/studio/architecture.md first. This slice adds the ↪ Reference
flow: pick any studio-made image as the single reference for the next
generation (image-to-image), entirely inside the studio — no uploads, ever
(deepfake / upload-moderation exposure is the reason; this is a hard product
line).

## Current state (verified facts)

- The provider client is txt2img-only: src/lib/images/novita.ts
  (novitaTxt2Img → /v3/async/txt2img, poll /v3/async/task-result, 90s wall
  clock, image_num 1). NovitaRender has no image input field.
- generateImage(userId, input) in src/lib/images/generate.ts is the ONE
  enforcement boundary (ownership → catalog → rate limit → reserve →
  generate → screen → record → settle; failures release the reserve). It
  already takes an optional `orientation`. Every studio image goes through
  generateStudioTurnImage (src/lib/studio/turns.ts), which reads the
  persisted prompt/model from the studio_turn row — the client sends only
  the turn id.
- Image bytes are content-addressed in R2/dev-disk via src/lib/images/blobs.ts
  (getBlob(hash)); ownership is provable via findOwnedImage(userId, hash) in
  src/lib/images/provenance.ts (refused rows excluded).
- The studio invariants that MUST survive: the derived prompt / model /
  orientation never serialize to the client (wire schemas in
  src/lib/studio/studio-schema.ts omit them; test:studio asserts raw JSON);
  failures never charge; foreign anything ≡ absent (404).
- Surfaces to grow the ↪ action: canvas pills in
  src/components/studio/studio-canvas.tsx (GLASS_PILL, exported from
  components/images/image-studio.tsx), thread thumbs in studio-thread.tsx,
  filmstrip (components/images/image-library.tsx ImageFilmstrip), the
  expanded library modal, and ImageLightbox's `action` slot for mobile.
  Composer: src/components/studio/studio-composer.tsx.
- The assistant task is `studio_turn` in src/lib/prompts/tasks.ts — all
  variables are server-assembled; the client can never inject template vars.

## Scope

1. Provider: add img2img to novita.ts (Novita's async img2img endpoint;
   same 90s wall clock and polling). Extend the catalog's imageBackendSchema
   params only if a knob is genuinely needed (denoising strength with a sane
   fixed default beats a per-model field — decide in the plan). The catalog
   YAML is gitignored; schema defaults must keep existing docs parsing.
2. generateImage gains an optional reference: server-side it resolves the
   reference IMAGE ID → findOwnedImage under the SAME user (foreign/refused
   → the same "not found" as absent), loads bytes via getBlob, and renders
   img2img instead of txt2img. Record the reference image id in the
   generated_image params for provenance.
3. studio_turn table row gains a server-only reference column (nullable);
   the turn POST body gains `referenceImageId` (an id the user owns — this
   is the ONLY new client-sent field; zod-validate it). The assistant task
   template learns "a reference image is attached — acknowledge in words and
   write the prompt as a CHANGE to it"; per-image generation reads the
   persisted reference exactly like it reads the prompt. Drizzle migration +
   down migration + checksum; add nothing to the wire that leaks it beyond
   the id/thumb the client already knows.
4. UI (the v3 behavioral spec, inline since no v3 mock file exists):
   - Every studio-made image carries a VIOLET "↪ Ref" action: ALWAYS visible
     (dimmed, GLASS_PILL) on the canvas; hover-revealed on thread/filmstrip/
     library thumbs; on mobile via long-press or the lightbox action slot.
     Hover accelerates, never gates — every action must have a no-hover path.
   - Tapping ↪ loads that image as ONE chip above the composer (thumbnail +
     name + ✕ to clear); the composer placeholder becomes "What should
     change?". Tapping ↪ on another image REPLACES the chip — swap, never
     stack; there is no multi-reference.
   - The sent user message renders the reference inline in the thread; the
     assistant's reply acknowledges it in words.
5. Out of scope: uploads as references (never), multi-reference, and the
   pinned canonical reference set for character consistency (that is
   roadmap item GEN-1, a character-edit-page feature — do not block on it).

## Definition of done, specific to this slice

- Cross-user test: user B's image id as user A's referenceImageId → the same
  404-shaped rejection as an unknown id; a `refuse`-verdict image can never
  be a reference. Extend scripts/studio-tests.ts (CHAR_FAKE_IMAGE seam —
  note the fake provider must fake img2img too).
- test:studio, test:images, tsc, lint, test:guards green; vitest DOM tests
  for the chip (swap-never-stack, ✕ clears, placeholder change); /browse
  pass incl. mobile long-press path.
- One REAL provider pass before calling it shipped (fake seams hide payload
  shape — the repo has been burned by this; budget one live img2img render).
```

---

## Slice 4 — Community characters (generable flag + silent clone)

```
## Context

Char's chat-driven image Studio (/studio) shipped slice 1 — read
docs/roadmap/studio/architecture.md first. Today the studio is own-characters
only. This slice opens it to community characters — WITHOUT changing the
ownership model: generation stays rooted in a lineage the user owns.

The approved mechanic (owner decision, 2026-08-10): an opt-in
"allow image generation" flag on published characters, and picking a
generable community character SILENTLY CLONES it into the user's library
(the existing Discover tap-to-chat pattern), then routes to the clone's
studio. No DB CHECK changes, no cross-user generation path.

## Current state (verified facts)

- generateImage's gate 1 resolves the lineage UNDER the calling user; the
  generated_image table has a DB CHECK rooting every image in one owned
  subject. Do not touch either.
- Cloning a public character into the user's library already exists — find
  the Discover flow's clonePublicCharacter (src/lib/characters/, used when
  a visitor starts a chat from /c/[id]) and reuse it verbatim.
- Published-character reads: src/lib/characters/published-catalog.ts
  (CatalogEntry, listCatalog(), liveOnly() — liveness is ALWAYS a JOIN,
  never a cached post-filter) and published-cards.ts (publishedCardColumns).
  Popularity/tags for browse UIs: src/lib/discover/discover-rank.ts
  (sortComparator), discover-popularity.ts (getCharacterPopularityMap),
  src/lib/community/tags.ts (popularTags, tagKey — the ONE normalizer).
- The studio picker is src/components/studio/studio-character-picker.tsx +
  the pure section builder studio-picker-sections.ts (MY CHARACTERS · n /
  RECENT / FAVORITES, ~5 rows each + "view all", search auto-focused). The
  community foot link was deliberately omitted in slice 1. The studio home
  (no last session) is src/app/studio/page.tsx — MY CHARACTERS cards only.
- Publish flow (where the flag's toggle belongs): character publishing runs
  through ONE publish core (src/lib/community/ / characters/published-*;
  see docs/roadmap/community/architecture.md). Adding a column to a
  published_* table is a Drizzle migration + down migration + checksum.

## Scope

1. Schema: `allow_image_generation` (opt-in, default FALSE) on the published-
   character row — decide in the plan whether it lives on the catalog entry
   or the version row (it must survive republish sensibly). Creator-facing
   toggle in the character publish/settings flow; expose the flag through
   the catalog read used below.
2. Browse surfaces (design spec inline, since the mocks don't cover it —
   match the picker/discover visual language and the
   docs/design_handoff_hifi/README.md color semantics):
   - Picker foot: "Browse all community characters →" opens a modal overlay:
     auto-focused search, tag chips ("All / Mine · n / Fantasy / …" — reuse
     popularTags), popularity sort (sortComparator), grid of avatar cards.
     ONLY characters whose creators allow image generation appear. Mobile:
     full-screen sheet, 2-up grid (the modal primitive
     src/components/ui/modal.tsx is already a bottom sheet <sm).
   - Studio home (src/app/studio/page.tsx): add a "FROM THE COMMUNITY" shelf
     (generable-only, popularity-ranked) + the browse-all entry.
3. Pick → clone → land: choosing a community character calls a withUser
   endpoint that clones it into the user's library (reuse the Discover clone
   path; idempotent — picking the same character twice must not create two
   clones; resolve to the existing clone) and router-pushes to
   studioUrl(<clone's shortId>). Everything downstream (sessions, library,
   generation) already works because the clone is owned.
4. Out of scope: cross-user generation, attribution UI on generated images,
   revenue share, and any change to chat-side cloning.

## Definition of done, specific to this slice

- Tests (extend scripts/studio-tests.ts + a community suite): a character
  WITHOUT the flag never appears in the browse read (assert at the API/read
  level, not just UI); flag flips respect liveness (unpublished/tombstoned
  characters drop out — liveness is a JOIN); the clone endpoint is
  idempotent and cross-user safe; test:route-guard green (new routes are
  withUser).
- The picker's pure section builder gets its community section tested in
  studio-picker-sections.test.ts style (no React needed).
- tsc, lint, test:guards, test:studio green; /browse pass: browse modal on
  desktop + the full-screen sheet on a 375px viewport, pick → land in the
  clone's studio, and the flag-off character absent.
```

---

## Slice 5 — Polish (free first generation, LLM lore opener, best-image thumbs)

```
## Context

Char's chat-driven image Studio (/studio) shipped slice 1 — read
docs/roadmap/studio/architecture.md first. This slice is three independent
polish items; propose the order, ship all three.

## Current state (verified facts)

- First-run thread (src/components/studio/studio-thread.tsx): a DETERMINISTIC
  client-composed opener ("I can put {name} anywhere…") + a violet
  "✦ Make a portrait" chip that just seeds the composer. The original design
  calls for a lore-specific hook and a gradient CTA reading
  "✦ Make {his/her} portrait — free" backed by ONE genuinely free first
  generation.
- Promo engine: src/lib/billing/promo/promo.ts — campaigns, expiring grants
  consumed promo-first by applyLedger's FIFO, clawbacks, sweepPromoGrants.
  Money invariants: every studio image is reserved+settled through
  generateImage; "free" must be a real wallet grant the settle consumes —
  never a bypass of the reserve gate.
- The assistant task is `studio_turn` (src/lib/prompts/tasks.ts), internal,
  user-metered via runTask; templates are seeded absent-only and tuned in
  /admin/prompts.
- Session-list thumbnails: listStudioSessions in src/lib/studio/sessions.ts
  picks the LATEST image of the latest imaged turn (DISTINCT ON over
  (session_id, seq)).
- Studio UI copy rules that must survive: no balance figures anywhere in the
  studio; money-good copy in GREEN; VIOLET marks AI actions
  (docs/design_handoff_hifi/README.md).

## Scope

1. Free first generation: grant new-to-studio users ONE free image (sized to
   the standard tier's price) through the promo machinery — decide in the
   plan: a signup-time campaign grant vs a lazily-issued grant on first
   studio visit (idempotent either way; a user must never get it twice, and
   an expired grant must not resurrect). The first-run CTA becomes the
   gradient "✦ Make her/his/their portrait — free" chip ONLY while the
   entitlement actually exists — the UI must never promise free when the
   grant is spent/absent (derive server-side, pass as a prop). Sending it
   runs a normal turn; the grant funds it through the existing ledger FIFO.
2. LLM lore-hook opener: replace the deterministic opener with an assistant-
   written one ("I can put {name} anywhere — his cluttered lab? …").
   Decide in the plan: a variant of studio_turn vs a small new task; it runs
   ONCE per session (persist it — e.g. as a seq-0 assistant-only turn or a
   session field), must be cheap (small output cap), and must fall back to
   the current deterministic opener on any failure (the empty thread must
   never block on an LLM). Cost posture: platform-paid vs user-metered is an
   owner decision — surface it in the plan with a recommendation.
3. Best-image session thumbs: today "latest image" stands in for "best".
   Implement a simple deliberate rule (e.g. the image the user most recently
   SELECTED on the canvas, else latest) — propose the rule in the plan;
   avoid anything requiring new heavy state.
4. Out of scope: subscriptions, referencing, community characters, any
   settings-surface growth.

## Definition of done, specific to this slice

- Tests: grant idempotency (two claims → one grant; replay-safe), the free
  turn settles against the grant (ledger rows prove it), CTA entitlement
  derivation (no-grant → no "free" copy), opener fallback on task failure,
  thumb rule unit-tested. Extend scripts/studio-tests.ts + the promo suite
  (test:billing:promo) where the grant lands.
- tsc, lint, test:guards, test:studio, test:billing green; /browse pass of
  the first-run screen with and without the free entitlement.
```
