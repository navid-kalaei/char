# Chat-driven image Studio — program architecture

The Studio (`/studio`) replaces form-driven image generation with a
conversation: the user picks a character and chats with an assistant that
writes generation prompts behind the scenes; each user turn produces N images
that land in the thread AND the per-character library. Golden goal: chatting →
generating with zero settings friction.

Slice 1 shipped 2026-08-10. **2026-08-17: the classic form studio was retired**
— `/characters/[id]/images` is gone (404s; owner call: no legacy redirect), and
every entry point (chat gallery, editor library, creator "tweak the look",
`/start?to=images`, Discover, sidebar) lands here via `studioUrl()`, with
`?prompt=` carrying the cross-page handoff. The compact avatar modal keeps its
own form (`components/images/image-studio.tsx`).

## Program slices

Ready-to-paste `/feature` prompts for slices 2–5 (each self-contained for a
fresh session): [`feature-prompts.md`](../archive/studio/feature-prompts.md).

1. **Slice 1 (SHIPPED)** — `/studio` core: nav/shell (4th shell mount, rail
   variant), per-character sessions, the `studio_turn` assistant task,
   chat-driven generation, canvas/filmstrip/library, the ⚙ settings pill
   (quality tier + images-per-turn, server-persisted), in-thread
   error/moderation states with chips (two-strike rule), low-balance amber +
   one-time aside, the zero-balance queue + in-studio top-up sheet (hosted
   Checkout redirect), studio home + first-run states, mobile one-column.
2. **In-page payments (SHIPPED 2026-08-11)** — `@stripe/stripe-js` +
   `@stripe/react-stripe-js`, the `POST /api/billing/topups/intent` route
   (PaymentIntent create + one-tap saved-card confirm), the card Payment
   Element in the sheet, `GET /api/billing/payment-methods` (brand/last4/exp
   only), `payment_intent.succeeded`/`.payment_failed` webhook cases. Rails
   stay Stripe + NOWPayments only (NO Apple/Google Pay — no wallet merchant
   setup exists; wallets pinned `never` on the Element); crypto remains the
   hosted invoice redirect, linked from the sheet. Key mechanics:
   - **The payment_topup row keyed by the PI id is BOTH the hourly
     card-testing-cap counter AND the webhook's "is this PI ours?" gate** — a
     hosted-Checkout payment also emits `payment_intent.succeeded`, but its
     row is keyed by the SESSION id, so the PI credit path ignores it (the
     ledger's (source, ref_id) dedupe canNOT catch that pair: two event ids).
   - The cooldown + hourly cap live in ONE gate (`topupCreateGate`,
     payment-watch.ts) shared by topup/create and topup/intent.
   - `setup_future_usage: "off_session"` saves the entered card;
     `saved_payment_method_options` on hosted Checkout accumulates the same
     list. One-tap = server-side confirm with the pm id (Stripe enforces the
     pm belongs to the session user's customer → foreign/unknown pm 402s).
   - No publishable key baked in (`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`,
     BUILD-TIME) → the sheet falls back to the hosted-Checkout redirect.
   - The webhook endpoint must subscribe to `payment_intent.succeeded` +
     `payment_intent.payment_failed` (deployment.md §payments hardening).
   - Wallet credited ONLY by the webhook: the sheet shows a confirming state
     and polls the shared balance SWR key until the credit lands.
   - Live-fire: `npm run test:studio:livefire` now also drives the PI rail
     (intent route → real test-mode confirm → real signed delivery → credit).
3. **Referencing (↪ Ref) (SHIPPED 2026-08-11)** — Novita img2img
   (`/v3/async/img2img`, base64 init + fixed `IMG2IMG_STRENGTH = 0.65` — a
   constant in `images/render.ts` — it rides ON the render request, deliberately
   NOT a per-model catalog knob) + the
   single-ref chip flow (studio-internal images only — never uploads; hard
   product line). Key mechanics:
   - **`referenceImageId` is the ONLY new client-sent field** (turn POST body,
     uuid). Ownership resolves through `findUserImage` (id-keyed, refuse-
     excluded) at turn create (foreign/refused/absent → the same
     `reference_not_found` 404) AND again inside `generateImage` (no FK by
     design — a reference deleted in between fails as `generation_failed`
     BEFORE rate-limit/reserve, so nothing is ever charged; the blob loads
     late inside the try so a missing object refunds normally).
   - **The reference must be an image OF THE SESSION'S CHARACTER** (product
     rule: the studio generates around ONE character). A same-user image of
     another character — or a persona-rooted image (null lineage) — is the
     SAME 404/`generation_failed` as a deleted one, enforced by lineage
     equality at both resolution points. The zero-balance queue runner
     pre-checks reference liveness before its image loop, so a reference
     deleted while a turn sat queued records ONE failure instead of burning
     the per-slot retries. `image_generated`/`image_generation_failed`
     analytics events carry `reference: boolean` (adoption signal without
     jsonb SQL); the dead-reference early return deliberately records NO
     failure event — it's user-caused, and must not feed the failure-spike
     alert that watches for provider/screen outages.
   - **Orientation is moot under img2img**: Novita requires explicit dims and
     resizes the init image to them, so render dims come from the reference
     row's recorded `params.width/height` (fallback: model dims +
     orientation). The template tells the assistant to emit `orientation:
     null` with a reference; the server ignores it regardless.
   - **Prompt-only reference (2026-10-11) — the no-img2img bypass.** Venice,
     the primary txt2img row since 2026-09-11, has no img2img (catalog
     `capabilities: []`), so until this every ↪ tap on a studio-made image met
     generate.ts §2.5's refusal, which the client renders as a generic
     "failed on my end" + Retry. Now the capability decides the MODE, not
     whether it renders: a reference turn always picks the reference's OWN
     model (`turns.ts` — only a DISABLED model falls through to the tier pick),
     and when that model can't img2img, `generateImage` sends NO init bytes and
     instead replays the reference's orientation (the model's own dims — the
     recorded dims are Venice's 1.5× OUTPUT, which it refuses as a request) and
     recorded `seed` (+ the image's
     index in the turn via `variant`, so N images differ) — the assistant's
     prompt is already rewritten FROM the reference's stored prompt
     (`{{reference}}`), so same checkpoint + seed + near-identical prompt
     reproduces the composition from noise. To make that possible the seed is
     now MINTED in `generateImage` (`randomInt(0, SEED_MAX]`) for EVERY render
     and recorded on the row; legacy `-1` rows (provider-random, never read
     back) replay as a fresh random seed. Provenance distinguishes the modes:
     `referenceImageId` + `strength` = img2img, `referenceImageId` alone =
     prompt-only. The canonical-avatar DEFAULT (below) stays img2img-only.
   - Provenance: the generated row's `params` gains optional
     `referenceImageId` + `strength`; the turn row gains server-only
     `reference_image_id` (migration 0045). The wire carries ONLY a derived
     `reference: {id,url} | null` (both already client-known; a deleted
     reference silently drops, like `images`).
   - The `studio_turn` task gained a fenced UNTRUSTED `reference` variable
     (the reference image's stored prompt, `"(none)"` sentinel + zod default
     for pre-slice rows) — instructions stay static in the template ("write
     imagePrompt as a CHANGE to it"). Template changes ship themselves: boot
     `syncPrompts()` propagates code seeds to deployed envs automatically; a
     task whose active version is admin-authored is HELD as a draft (decide
     in `/admin/prompts`), never clobbered.
   - UI: single nullable `refImage` slot in the room (swap-never-stack by
     construction) → ONE composer chip (thumb + ✕, placeholder → "What
     should change?"); ↪ pill always-visible on the canvas (remix violet on
     glass), hover-revealed on thread/filmstrip/grid thumbs, and the
     `ImageLightbox` `action` slot is the mobile/no-hover path. Resend of a
     failed turn re-sends `turn.reference?.id`.
4. **Community characters** — ✅ SHIPPED (2026-08-11).
   `allow_image_generation` opt-in on the `published_character` CATALOG row
   (migration 0046; survives republish by construction). Creator toggle =
   a checkbox on the publish flow's confirm step, STICKY over the wire: the
   publish body's optional `allowImageGeneration` means "keep current" when
   absent, and a same-bytes republish with a differing flag is a successful
   flag-only flip (handled in `publishCharacter`'s short-circuit — no version
   row, no §10.1 re-screen, NOT a 409 `no_changes`).
   Browse surfaces: `studioCommunityPage()` (`studio/studio-community.ts`,
   deliberately UNCACHED — liveness+flag live in the query, never a cached
   post-filter; since 2026-10-12 on Discover's search core, see below) →
   `StudioCommunityCharacter` rows → the picker's FROM THE COMMUNITY section
   + browse modal (`studio-community-browse.tsx`) + the studio-home finder and
   community grid (`studio-home.tsx`, hi-fi v3 §04 — hides when empty, the
   launch-empty reality; cards carry `@creatorHandle · popularity`).
   Picking one
   SILENTLY CLONES via the existing `POST /api/characters/[id]/clone`
   (idempotent; the flag gates DISCOVERY, not cloneability) and lands on
   `studioUrl(clone.shortId)` — generation stays ownership-rooted, no DB
   CHECK changes, no new routes.
   Since 2026-08-12 the flag ALSO gates a holder's image *publications* onto
   the creator's gallery (`publishImage` → 403 `images_not_allowed`; the
   creator is never gated; private studios on existing clones keep working) —
   so un-flipping it means "stop advertising me AND stop new public image
   accumulation", not just de-listing. The publish flow pre-checks the box on
   a FIRST publish (stored default stays false; a republish mirrors the
   catalog).
5. **Polish** — ✅ SHIPPED (2026-08-12). Migration 0047.
   - **Free first generation**: a new `studio_first_free` promo campaign kind
     (`src/lib/billing/promo/studio-free-grant.ts`) — a singleton campaign,
     auto-provisioned on first need (no admin setup step), rides the SAME
     promo_redemption/`consumePromoRemaining` FIFO as every other promo grant.
     Grant amount is `tierPriceMicro("standard")` **plus the assistant task's own
     hold**, not the bare image price — the `studio_turn` task is user-metered and
     reserves before the image is ever generated, so a bare-price grant would
     usually queue the "free" turn instead of running it live. Since audit F4
     (session 6) the headroom is DERIVED from the very hold the executor takes —
     since 2026-10-11 `managedReserveMicro` (the cost-plus ceiling hold) on the
     task's ACTIVE pin and a prompt estimate at the measured p95 (3,500 tokens);
     the old hand-measured 5,000µ was sized against a flat 600-token cap and
     silently stopped covering the turn the day the cap learned to stretch for
     reasoning, and the bare `reserveMicro` + 1,200-token estimate that replaced it
     stopped covering the ×1.5 cost-plus hold the executor moved to on 2026-09-06
     (real prompts run 2,200 median / 3,400 p95) — every grant-only first turn
     QUEUED until test:studio caught it. It moves on its own with a repin
     (~$0.10 on char-concept at the p95 estimate; the realized charge is ~$0.01).
     `ensureStudioFreeGrant(userId)` is idempotent (one redemption per person,
     dedupe_key = the verified-email promo identity, `promo-identity.ts`, so a
     re-created account doesn't get a second one) and fails closed (paused/ended campaign, no
     standard-tier model) — the first-run
     CTA (`StudioThread`) only shows the gradient "✦ Make {Name}'s portrait —
     free" copy when `freeFirstImage` (from `loadStudioRoom`) is true; the
     character's name is used possessively (never a guessed pronoun — cards
     carry no gender field). `createStudioTurn` also clamps `imagesRequested`
     to what the turn's own balance snapshot can actually afford
     (`Math.max(1, Math.floor(availableMicro / priceMicro))`), a general
     correctness fix independent of the grant.
   - **LLM lore-hook opener**: a new task `studio_opener` (`src/lib/prompts/
     tasks.ts`), platform-paid like `image_screen`/`publish_screen` — NOT
     routed through `runTask` (never metered to the user), called directly via
     `src/lib/studio/opener.ts` (`renderTemplate` + `structuredGenerateWithModel`,
     usage logged via `recordInternalTaskUsage`, generalized from
     `recordScreenUsage` to take an explicit `kind: "screen" | "task"`).
     Generated once per session, lazily: the room renders instantly with the
     original deterministic text, and the client fires a background
     `POST /api/studio/sessions/[ref]/opener` after mount when the thread is
     empty; on success the text is persisted to `studio_session.opener_text`
     and swapped in; on any failure the deterministic fallback stays and the
     column is left null so a later visit retries.
   - **Best-image session thumbs**: `studio_session.last_selected_image_id`
     (no FK, like `image_ids`) — the canvas persists the user's last
     deliberate selection via `PATCH /api/studio/sessions/[ref]`;
     `listStudioSessions` prefers its resolved hash over the prior "latest
     imaged turn" heuristic, falling back cleanly when the id is
     deleted/refused/foreign (the same userId-scoped `imageHashMap` lookup
     every other image resolution already uses).
   - **Next.js prefetch race — fixed 2026-08-12**: a soft client-side
     `<Link>` navigation into a session right after `freeFirstImage`/
     `openerText` change could render stale (Next's client Router Cache
     serving an eagerly-prefetched RSC payload from before the server-side
     grant/opener write) even though the DB was already correct. Fixed by
     `prefetch={false}` on the two `<Link>`s that route into a possibly-fresh
     studio session — the studio home's cast cards (`studio-home.tsx`, a
     first-time visitor's literal first click) and `StudioCharacterPicker`'s in-room
     switcher (switching to another of your characters for the first time).
     `prefetch` is a per-`<Link>` prop, so this has no effect on any other
     link in the app — the only trade-off is a slightly slower transition
     (the destination now fetches at click time instead of ahead of it, which
     `loadStudioRoom`'s several async reads/writes were never truly "instant"
     under anyway). Re-verified via `/browse`: a fresh user's very first
     click landed with the correct gradient "— free" CTA on the FIRST render,
     no reload needed.
6. **Home & first-run hi-fi v3 conformance (SHIPPED 2026-08-12)** — the two
   §04 screens rebuilt to the approved design (Claude Design "Image Generation
   Studio Hi-Fi v3", wireframes 5a/5b):
   - `/studio` home is now `studio-home.tsx` (client): centered hero +
     search, ONE 4-card cast row (3 most-recently-used + dashed "+ New
     character") with a mono `N images · 2h ago` meta line — image counts
     come from a new per-lineage `generated_image` count in
     `loadPickerCharacters` (`imageCount` on `StudioPickerCharacter`) — and
     the community grid (42px avatars, `@creatorHandle · likes`,
     Popular/Trending/Fantasy/Anime chips, last cell "browse all →" → the
     existing browse modal). `creatorHandle` is resolved in
     `studioCommunityPage` (one batched `user.handle` read per page);
     `StudioCommunityShelf` was deleted.
     **2026-09-15:** the row's meta line and section labels moved from the
     mockup's 10px mono onto the app sans scale (`text-xs`), and the separate
     "Jump back in" banner (one row spent on the newest studio session) was
     removed: the cast row now sorts by **studio** recency first
     (`studioUsedAt` on `StudioPickerCharacter`, chat recency as tiebreak),
     so its first card IS the resume door and reads `Continue · <when>`.
     `getLastStudioPointer` went with the banner. "View all" no longer expands
     the row in place (39 characters = ten rows of cards): it opens a
     searchable, scrolling roster modal (`MyCharactersModal`, same `Modal`,
     width and search style as "Browse all"); inline search shows at most two
     rows and a "N more" door into the same modal.
     **2026-09-16 (the home was 40% blank on a desktop):** three additions,
     no new routes or tables. (a) **"Try with <name>" prompt starters** under
     the search — `sampleStarterPrompts()` (suggestion-chips.ts, the `opener`
     subset of the composer's chip pool, sampled server-side; two of them) as ONE
     line of plain dotted-underline text links (pill chips wrapped to three
     rows and outweighed the search; on a phone it wraps to short lines) to
     `studioUrl(top.ref)` + `?prompt=`; the room's existing deep link SEEDS
     the composer, it never sends, so a tap can't fire a paid generation. The
     row names the cast row's first (resume) character and hides while
     searching or with no character. (b) **"Recent work"** — the viewer's
     `RECENT_WORK_COUNT` (6) newest images across every subject via
     `loadRecentImages` (`listUserImages(userId, {kind:"all"}, limit)` — the
     lister grew a bounded `limit`), one six-wide row of `tileUrl` thumbs each
     linking to the private viewer (`myImageUrl`), "View all" → My images. Rule
     13: `null` (read failed) renders the section with an inline error + link,
     `[]` hides it; `ph-no-capture` on the section. (c) The community section
     renders only from `COMMUNITY_SECTION_MIN` (4, ~a phone row) generable
     characters — below that the finder's Community scope is the door — its
     filter chips only from `COMMUNITY_CHIPS_MIN` (6, one full row), and the dashed "Browse all" cell only when more than
     `GRID_CAP` exist — one card + four chips + a door to the same card read as
     broken. Suites: `studio-home.test.tsx` (states), `suggestion-chips.test.ts`,
     and `test:studio` (owner's tiles on `/studio`, foreign user sees none,
     starter link shape).
     **2026-09-16 — the FINDER (`studio-finder.tsx` + pure `studio-finder-rows.ts`).**
     The hero search used to silently filter the sections beneath it, and the
     page had three searches (that filter, the "View all" roster modal, the
     "Browse all" community modal), each scoped differently — nothing said what
     the box searched. It is now ONE ARIA combobox: focus/type opens a listbox
     under the input with grouped, counted results — "My characters · N" (name
     prefix hits, then name-contains, then card-text-only hits; the resume door
     leading an unqueried list), "From the community · M", and a "Create a new character" row that
     is always last so a miss hands over the next step. ↑/↓ + Enter, Tab
     leaves, Escape/outside click close through `usePopoverDismiss` (dialog-
     stack owns Escape); the listbox swallows mousedown so a row click can't
     blur-close the list first; `aria-activedescendant` + a polite live region
     announce the active row and the counts. The finder's state lives in the
     page via `useStudioFinder()` so "View all" / "Browse all" open it
     pre-scoped (`openWith("mine" | "community")`; scope chips inside the list
     widen it again; closing resets to `all`). Rule 13: `community === null`
     renders an alert row inside the list. The page NEVER reshapes under a
     query any more; `MyCharactersModal` is gone and the home no longer mounts
     `StudioCommunityBrowseModal` (the in-room picker still does). Suites:
     `studio-finder.test.tsx`, `studio-finder-rows.test.ts`, `studio-home.test.tsx`.
     **2026-10-11 — one match rule for all three studio searches** (the
     finder, the in-room picker, the "Community characters" modal). Each row
     ships a lower-cased `searchText` built ON THE SERVER by
     `characterSearchText` (`characters/search-text.ts`: the same
     `characterSearchFields` as `/characters` and Discover — name,
     description, personality, scenario, hook, tags, kinks/turn-ons/turn-offs;
     community rows add the creator's `@handle`) in `loadPickerCharacters` /
     the publish core (`published_character.search_text`). Both halves are
     SQL now and no row ships a `searchText`: the community rows since
     2026-10-12 (next entry), the own-library rows since the entry after it.
     Greetings, example dialogue, system prompt and creator notes never ship.
     `{{char}}`/`{{user}}` are NOT templated here (unlike Discover).
     Both modals, the cast row
     and the community shelf render the ONE `StudioTile` (`studio-tile.tsx`:
     circle avatar · name · meta) — a "view all" is the row it expands,
     continued, never a second shape (the community modal used to switch to
     portrait cards).
     **2026-10-12 — the community browse is a server request** (server-side-
     search migration, Prompt 4). The opted-in set grows with the platform, so
     no page loads it whole any more. `studioCommunityPage()` runs
     `searchPublicCharacterIds` (Discover's core, `discover-search.ts`) with
     `imagesAllowed: true` (and `ownerUserId` for the Mine chip): q + chip +
     page are ONE request, the count runs over the same predicate, the order is
     Discover's `popular` sort (`chats` for the home's Trending chip) ending in
     the public id. `GET /api/studio/community?q=&chip=all|mine|tag:<tagKey>&
     sort=&offset=` (`withUser`, zod, `LIST_PAGE_SIZE`, rate bucket
     `studio_community_search`) serves it; page 0 also carries `mineCount`
     (a server count, independent of q/chip) and the popular tags
     (`popularTags` over the top `TAG_SAMPLE_SIZE` opted-in characters by
     popularity — a bounded top-ranked slice, never the page). The pages
     render with `loadCommunityCharacters` → the first
     `STUDIO_COMMUNITY_HOME_ROWS` (24) rows + the whole set's `total`
     (`StudioCommunityList`). Consumers: the **modal** fetches through
     `usePagedQuery` (debounced q, "Show more", a failed first page = "Couldn't
     load" + Try again, a failed later page = ShowMore's retry; no more
     `community` prop); the home **finder**'s community group is the same
     endpoint per settled query (the page's rows stand in until its first page
     lands; a "Show more" / "Try again" ROW keeps paging reachable by keyboard);
     the home **grid**'s Trending / Fantasy / Anime chips ask the endpoint
     (Popular is the page's rows), and its section / chip / "Browse all"
     thresholds read the server `total`; the in-room picker's section shows the
     first `SECTION_CAP` of the page's rows. `listGenerableCharacters` /
     `listGenerableCatalog` are gone. Suites: `test:studio-community-search`,
     `studio-finder*.test`, `studio-home.test.tsx`.
     **2026-10-12 — the own-library picker is a server request too**
     (server-side-search migration, Prompt 5). The pages no longer receive
     every character the user owns. `loadFirstOwnCharacters` (home) /
     `loadPickerCharacters` (room: + the first favourites) render the first
     `SECTION_CAP` rows in the **studio order** (last studio session → last
     real chat → name → id) + the library COUNT ("My characters · n").
     Everything else is `GET /api/characters?shape=studio&q=&sort=&offset=`
     — the SAME route and the SAME `pageLineageIds` (one WHERE, one order,
     one count) as the /characters cards, returning `StudioPickerCharacter`
     rows (`studio-picker.ts`; zod `StudioPickerPageSchema`, one declaration).
     `sort=studio` is the shape's default and is not on the /characters
     menu; the menu's sorts work too. A search leads its ORDER BY with the
     name rank the picker used to compute in the browser — whole query as a
     name prefix (0), in the name (1), only in the card text (2) — then the
     sort, then the id; /characters' search gets the same rank. Client:
     `useStudioMine` (`usePagedQuery`, debounced q, page 0 restarts on a new
     q, a failed first page = alert + "Try again", never "No matches") feeds
     the in-room picker (Results section; MY CHARACTERS' "view all" pages the
     endpoint, "Show more" after it) and the home finder's own group (a
     query, the "View all" door's `mine` scope, or its "Show more" row reach
     the endpoint; unsearched it shows the page's rows). Recent is the first
     rows' used prefix (the studio order puts every used character first);
     Recent and Favorites have no "view all" — owner call, 2026-10-12 — what
     lies past them is in MY CHARACTERS' "view all" and the search.
     Favorites = the card's `fav` flag, matched in SQL as JSON `true`/`"true"`.
     `searchText` and `sortByStudioRecency` are gone. Suites:
     `test:list-paging` (ranking, shape parity, bounds, isolation),
     `test:studio` (card-text search over HTTP, 400/401),
     `studio-character-picker.test.tsx`, `studio-finder*.test`,
     `studio-picker-sections.test.ts`, `studio-home.test.tsx`.
   - Room chrome matches the v3 anatomy: ← back + identity + "· Image studio"
     in the top header; the ≡ session + ⚙ pills moved into the RAIL's own
     header row. First run: canvas = ghosted dashed avatar + "Nothing here
     yet" + mono caption (failed-load copy stays distinct, rule 13);
     filmstrip zero state = faded "Library · 0" + 3 ghost tiles, no chevron;
     the suggestion stack (gradient violet→blue free-portrait chip + two
     plain "in their world"/"story" chips) sits UNDER the opener bubble; the
     composer hides its default chips until the first turn exists.
7. **Room UX polish (SHIPPED 2026-08-13, owner-driven)** — a ↗ Chat pill in
   the identity header (surface switch to `chatUrl(ref)`; header = character
   level, rail = session level, canvas = image level); the canvas pills as ONE
   uniform h-8 row (`GLASS_PILL` pins the height; Download icon-only) with
   Delete EXILED to a quiet dimmed bottom-left glyph (red only on hover) and
   both studio delete confirms on `ConfirmDialog` (published images get a
   "also comes down from the gallery" warning; the canvas shows "Published ✓"
   in the Publish seat); the reference flow reworded to "More like this"
   (composer chip replaces the suggestion chips while armed) with a one-tap
   "Another take" — an armed reference ENABLES the otherwise-unchanged send
   button and an empty send posts the literal text "Another take" (button-only;
   Enter on empty stays a no-op); both composers' send button is the icon-only
   paper plane (`SendHorizontal`, chat + studio identical); downloads are
   named `{slug(name)}-{hash8}.png` via `imageDownloadName()`
   (`lib/images/urls.ts` — content-hash prefix as the machine-derived dedup
   trait), used by the canvas, batch download, and chat gallery menu.

## Guest entry (2026-10-01) — sign in at the first send, not at the door

Every studio door a logged-out visitor can reach (`/c/[id]`'s "Generate an
image", `/i/[id]`'s "Open in Studio") is `/start/<publicId>?to=images`. It used
to bounce straight to `/login`; now, for a LIVE catalog id, it renders the
**guest studio** in place (`components/studio/guest-studio.tsx`, mounted by
`app/start/[id]/page.tsx` under `PublicShell`): the public card, the character's
public gallery as "what you'd get", and the real `StudioComposer` (reused
unchanged — the guest sees exactly the surface they are signing up for). A send
never generates: it navigates to `/login?next=/start/<id>?to=images&prompt=<draft>`.
The draft rides `next` through `/login` and `/onboarding` (both already carry
it), `/start` clones as before and lands on `studioUrl(ref)?prompt=…`, and the
session composer seeds from `?prompt=` — never auto-sent (a paid generation
must not fire off a redirect). The draft is clamped to `STUDIO_TURN_TEXT_MAX`
(`studio-schema.ts`, also the turns route's zod `max`) on both ends. Posture:
no clone, no generation, no user row for a guest; an unknown/private id gets
the historical `/login` bounce, never a page that says the id exists; the page
is `noindex` (an action URL, not the character's canonical home). The chat
door (`/start/<id>` without `to=images`) is unchanged. Analytics:
`guest_prompt_submitted` (character id only). Suite: `test:community-images`
"guest studio"; component: `guest-studio.test.tsx`. Visual crawl row
`start-images-guest` (guest state only — signed-in, a visit clones).

## Data model (`src/db/schema/studio.ts`, migration 0044)

- `studio_session` — per-character conversation: `short_id` (humane URL ref),
  `title` + `title_locked` (auto-title = first user message; a manual rename
  locks it forever), `low_balance_warned_at` (the one-time aside gate), and
  `visual_override` JSONB (migration 0079 — a `VisualIdentity` PATCH the user
  asked for in THIS session, layered over the character's pinned look at prompt
  time; never written to the character).
- `studio_turn` — one user message + everything derived from it:
  `status ∈ queued|ready|declined|failed` (DB CHECK), `assistant` JSONB
  (reply/chips/decline/lowBalanceAside), **`image_prompt` + `model_id` +
  `orientation` + `reference_image_id` (SERVER-ONLY — never serialized to a
  client; the reference column is migration 0045)**. `image_prompt` is also
  what the turn's images store as `generated_image.prompt`, which is why the
  image wire serves `user_prompt` (= this turn's `user_text`) instead
  (migration 0094, VT-100), `image_ids`
  JSONB with **deliberately no FK** to `generated_image`, `failures` JSONB,
  and the queue fields (`attempts`, `next_attempt_at` + a partial lease index
  on `status='queued'`, and `leased_until` — migration 0085 — the runner's
  lease stamp: a payment kick skips a row whose lease is live, and the wire's
  `filling` flag on a short `ready` turn is derived from it plus a live
  `image_render_task`).
- `studio_active` — per-character resume pointer (chat_active's twin).

### Invariants

- **The prompt never reaches the client.** The assistant's derived prompt,
  the resolved model and the orientation live on the turn row; the per-image
  endpoint (`POST /api/studio/turns/[id]/images`) takes an EMPTY body and
  reads them server-side. The wire schemas in
  `src/lib/studio/studio-schema.ts` structurally omit them; `test:studio`
  asserts the raw JSON.
- **The reply streams; the contract doesn't change.** With `?stream=1` (the
  browser client's only shape) `POST …/turns` answers 200 immediately and
  streams on the chat wire protocol (`src/lib/inference/protocol.ts`): the
  reply string's DECODED text delta-by-delta (extracted live from the task's
  JSON output by `src/lib/studio/reply-stream.ts`), then `FINAL_MARKER` + the
  SAME `{turn, queued}` JSON; failures ride `ERROR_MARKER` as `code␀message`.
  The deltas come from an `onDelta` tap on `runTask` → `partsToJsonResponse`
  (the provider call always streamed internally — the tap just relays it);
  billing, output-contract validation, and persistence are byte-identical to
  the plain-JSON shape, which the queue runner, livefire script, and most of
  `test:studio` still use. If a fallback model retries after the first model
  emitted text, delta forwarding stops for good (`deltasBroken`) — the FINAL
  payload corrects the display. A client disconnect never stops the pipeline:
  the turn still persists.
- **Images outlive sessions.** Deleting a session cascades turns only; the
  library keeps every image (no FK from turns to images, by design). Deleting
  the CHARACTER cascades both sessions and images — the subject is gone.
- **The turn row IS the zero-balance queue.** No job table: a broke send
  persists `status='queued'`; the payment webhooks call
  `kickQueuedStudioTurns(userId)` (never throws, idempotent), the runner
  (`startStudioQueueLoop`, `FOR UPDATE SKIP LOCKED`, no fleet lock needed)
  re-checks the balance and runs the same pipeline as the HTTP route; a
  periodic balance re-check makes ANY credit rail fire it within ~2 min even
  without a kick; >24h queued → `failed`/`payment_timeout` (the reaper rides
  the same loop). The runner clamps `imagesRequested` at run time to what the
  balance affords, renders `{ durable: true }` like the HTTP route, and a 402
  mid-loop (either path) is recorded as an `insufficient_balance` failure
  entry — never a silent short delivery (audit ST-F3/ST-F4/ST-F5).
- **Failures never charge** — inherited by construction: every image goes
  through `generateImage()` (reserve → generate → screen → settle/release)
  unchanged.
- **All assistant-task inputs are server-assembled** (history, character
  sheet, strike count, style roster) — the task is `internal: true`, so the
  public `/api/tasks/generations` rejects it and nothing is client-forgeable.
  The two-strike rule derives from persisted declined turns.
- **The assistant sees what it previously rendered, and what the character looks
  like** (audit ST1/ST2, session 7). `formatHistory` appends each assistant turn's
  stored `imagePrompt` to its line as `  [rendered: …]`, and the character sheet
  carries `Identity:` (the card's age + pronouns) and `Look:` (the build's look
  line) above the description when the character has them. Without those two the
  template's "when the user asks for a variation, keep everything they didn't ask
  to change" was unanswerable — the model had never been shown the thing it was
  meant to keep. Both are server-side only; the client is sent no history at all.
- **The character's look is pinned; the Studio explores it, never edits it**
  (visual consistency, 2026-09-06). A creator-built character carries a
  structured `VisualIdentity` on `creator_cast_member.visual` (form, age look,
  hair, eyes, skin, build, marks, default outfit — `src/lib/images/visual-identity.ts`;
  `form` is the optional "what KIND of being are they" trait — futanari, winged
  angel, anthro fox — rendered in SLOT 2, immediately after the subject anchor,
  because the anchor's own vocabulary is closed to `1girl`/`1boy`/`1person`)
  plus `reference_image_id`, the generated image whose bytes are the CURRENT
  avatar (recorded by `applyImageAsAvatar`, the one avatar-apply core). On a
  studio turn for such a character:
  - the assistant is shown the traits as the `pinned_look` variable (and NO prose
    `Look:` line) and told to write only the SCENE half — framing, pose,
    expression, outfit, setting, lighting;
  - the SERVER composes the final `image_prompt` = `renderVisualIdentity(...)` in
    the picked model's `promptFormat` + the assistant's scene
    (`composeImagePrompt`). The identity half never passes through the LLM
    again — that is what keeps a face stable across turns AND across booru/prose
    checkpoints;
  - **default img2img from the canonical avatar** when: no explicit ↪ reference
    (an explicit pick always wins), the assistant returned `useReference: true`,
    no session override is active, the turn's model id equals the reference's
    `model_id` (img2img across checkpoints carries no identity), the model's
    catalog `capabilities` include `img2img`, and the shot is portrait-shaped
    (orientation null/portrait). The canonical reference resolves silently to
    "none" when the image is gone or the avatar was replaced by other bytes
    (`hash !== avatarHash`) — a DEFAULT never fails a turn;
  - a `traitChange` in the assistant's output ("give her silver hair") is merged
    into `studio_session.visual_override` — this session's later turns render the
    changed trait and skip the avatar reference; `creator_cast_member.visual`
    is never written, a new session starts from the pinned record, and the cast
    page's look editor is read-only (`PATCH …/look` → 409 `visual_pinned`).
  Hand-made/imported characters (no cast member) and pre-2026-09-06 builds
  (no `visual`) keep the old behaviour end to end. Suite: `test:studio`
  "Visual consistency"; eval: `npm run eval:images` identity fixtures
  (`identity_match`).
- **No balance figure anywhere in the studio.** Money speaks through the ⚙
  pill's amber tint, ONE dashed aside per session (server-stamped, fixed
  copy), and the send button's ✦ Top up morph — the composer never locks.

## Quality tiers

`imageModelSchema` gained `tier: "standard" | "ultra"` (default `ultra`, so
only fast-draft models — currently `quick` — opt into `standard` in the YAML).
The user picks a TIER in settings (`studioQuality`/`studioImagesPerTurn` in
`AppSettingsSchema`, read server-side per turn); the assistant emits a style
hint from the tier's roster; `pickStudioModel` (src/lib/studio/models.ts)
resolves both to one model. `tierPriceMicro` = the tier's max price — the
affordability gate can never pass a price the resolved model exceeds.
**An empty tier falls back to every enabled model** — the ONE rule is
`modelsForTier` in `src/lib/studio/tier.ts` (pure, client-safe), shared by the
server seam and the studio room's price mirror. Added 2026-09-03 after the
Runpod roster (all rows default `ultra`) left `standard` — every user's default
— with no model: `pickStudioModel` returned null and the creator's first
portrait failed `model_unavailable` ("open the sheet — retry"). A tier is a
preference, never a lockout; null now means "nothing is enabled at all".
`PublicImageModel` now carries `tier` (not routing-sensitive); checkpoint /
provider / params still never serialize.

Orientation ("make it landscape") is the assistant's to choose:
`generateImage` accepts `orientation` and swaps/averages the model's
configured dims (832×1216 → 1216×832 / 1024²).

## Code map

- Domain: `src/lib/studio/` — `studio-schema.ts` (pure wire shapes),
  `sessions.ts` (CRUD under `withChatTx` advisory locks), `turns.ts`
  (`createStudioTurn` / `deriveAssistant` / `generateStudioTurnImage`),
  `queue.ts` (kick / lease / run / reap), `models.ts` (tier resolution).
- Task: `studio_turn` in `src/lib/prompts/tasks.ts` (+
  `studioTurnResultSchema`); prompt text tunable in `/admin/prompts`.
- Routes: `src/app/api/studio/**` (all `withUser`; foreign ≡ absent, 404).
- Pages: `src/app/studio/**` — `layout.tsx` carries the gates for the whole
  tree; the shells are split the `/chats` way: `(index)/layout.tsx` mounts the
  full `AppShell` for the home (a tab-bar destination), `[characterRef]/layout.tsx`
  the forced `RailShell` for sessions; `load-studio.ts` is the RSC assembler;
  `/studio` always renders the home (resume is the cast row, not a redirect).
- Client: `src/components/studio/` — `studio-room.tsx` (the one client
  boundary), `use-studio-thread.ts` (send/poll/per-turn image loop with
  silent ×2 retry + 429 wait), canvas/thread/composer/pills/sheets.
- Loop registration: `startStudioQueueLoop()` in `src/instrumentation-node.ts`
  (`CHAR_STUDIO_QUEUE_INTERVAL_MS`, default 5000, 0=off).
- Stripe: `createTopupCheckout` gained a sanitized `returnPath` (the sheet
  returns the browser to the studio; `safeNextPath` at the route boundary);
  Stripe min top-up lowered $10 → **$2** for the dollar packs
  (`payment-providers.ts`, drift-guarded in `payment-providers.test.ts`).

## Deploy notes (slice 1)

**`tier: standard` on the `quick` model — RESOLVED for every existing
catalog** (2026-08-11 audit): local dev is reseeded and
`data/image-models.staging.enc.yaml` has carried the field since `cfc859e0b`
(the slice-1 tier commit); the deploy's catalog sync applies it. No production
catalog file exists yet — prod bringup (environment-replay-book.md) creates it
from the current sources, which carry the field. The original risk, for the
record: the schema defaults every model to `ultra`, so a catalog WITHOUT the
field leaves the STANDARD tier empty and (since `studioQuality` defaults to
`standard`) every studio turn 503s `tier_unavailable` — if a future env's
catalog is authored from scratch, keep the field.

**Slice 3 deploy note:** migration 0045 applies at boot; the changed
`studio_turn` template now ships itself too — `syncPrompts()` (2026-08-11,
`docs/architecture/prompts.md` §sync) propagates code-seed changes at boot on
every environment (staging/prod are un-edited → auto-synced; an admin-edited
env would warn `held` and keep the admin version). After the template lands,
re-run `npm run probe:studio-turn` once (13✓ 1⚠ on 2026-08-11 — the known
chips-drift warning, clamped server-side). No new env vars or catalog fields.

Everything else deploys clean: migration 0044 applies at boot, `studio_turn`
seeds absent-only at boot, and every new env knob
(`CHAR_STUDIO_QUEUE_INTERVAL_MS`, `CHAR_IMAGE_FAILURE_ALERT_THRESHOLD`,
`CHAR_IMAGE_MAX_CONCURRENT`) has a compose default.

## Tests

`npm run test:studio` (scripts/studio-tests.ts, wired into
`scripts/ci-http-suites.mjs`): cross-user isolation on every route, the
prompt-never-serialized seam, turn + per-image flow + 409 over-count,
decline/strike derivation, the full zero-balance → webhook-credit → runner →
delivered path with replay idempotency, thread-only delete, the reaper, the
settings round-trip, never-charge on provider failure, and the ↪ Reference
block (foreign/refused/unknown reference → same 404, wire carries only
`reference:{id,url}`, params provenance + reference-dims, deleted-reference →
clean `generation_failed` with zero charge). DOM: colocated vitest under
`src/components/studio/` (composer morph + reference chip, two-strike chip
swap, queued ghosts, top-up sheet math, picker sections, thread reference
badge). Slice 5 additions: best-image thumb selection + fallback, the
free-grant's idempotency/fail-closed/FIFO-funded-turn path (also covered at
the config-schema level in `promo-config.test.ts` and the campaign/admin level
in `npm run test:billing:promo`), and the opener's idempotency/no-backfill/
fail-silent/HTTP paths.

## Known gaps / watchpoints

- **Live-fire (closed 2026-08-10):** `npm run test:studio:livefire`
  (scripts/studio-livefire.mjs) proves the whole money chain with REAL Stripe
  test-mode delivery — queued turn → `stripe trigger` fixture →
  listen-forwarded signed webhook → credit + kick → the real background
  runner delivers. Not in CI (external dep); run before billing/studio prod
  deploys, like `test:billing:livefire`.
- **Real-model validation (closed 2026-08-10):** `npm run probe:studio-turn`
  runs the real pinned model over five scenarios (plain / variation+history /
  small talk / real-person decline / two-strike). First pass: 13✓ 1⚠ — valid
  JSON every time, good prompts, correct declines; the model drifted to 3
  chips at strike 2, so `deriveAssistant` CLAMPS chips to 2 — on EVERY path since
  audit ST4 (session 7), not only the two-strike decline it started on (covered in
  test:studio). The template still tunes in
  `/admin/prompts`; re-run the probe after edits. Spends a few cents.
- **Real end-to-end pass (closed 2026-08-10):** `npm run probe:studio-e2e`
  runs ONE genuine turn — real assistant → real Novita render → real
  image_screen on the real bytes → settle — asking for LANDSCAPE, so the
  orientation dim-swap is proven against the live API (recorded 1216×832).
  First pass 7/7, $0.0054 total, PNG left at /tmp/studio-e2e-probe.png.
  Slice 3 extended it with a REFERENCE turn — one real img2img render
  (base64 init + strength on the wire), asserting params provenance and that
  output dims follow the reference (first pass 15/15, ~$0.009 total,
  /tmp/studio-e2e-probe-ref.png visually confirmed same composition with the
  asked-for change). Spends a few cents.
- **Failure-spike alert (closed 2026-08-10):**
  `src/lib/images/failure-watch.ts` — ≥ `CHAR_IMAGE_FAILURE_ALERT_THRESHOLD`
  (default 5) `image_generation_failed` events per 15 min alerts GlitchTip
  once an hour, riding the reconcile loop. Users are auto-refunded on
  failures, so only this notices a screen outage burning provider COGS.
- **Concurrency hardening (closed 2026-08-10):** the global generation
  semaphore, streamed `/img/[hash]`, and `maxDuration` shipped —
  `image-pipeline-concurrency-and-memory.md` §3.1–§3.3 (only §3.4, the job
  table, remains future). Load-shaped proof: `npm run test:image-concurrency`.
- **Pre-existing React warning — fixed 2026-08-12:** tapping a chip that seeds
  the composer used to log "Cannot update a component (`StudioRoom`) while
  rendering a different component (`StudioComposer`)" — `StudioComposer`'s
  render-time seed adoption called the PARENT's setter (`onSeedConsumed` →
  `setComposerSeed(undefined)`) synchronously during its own render. The
  child's own render-time state adoption (`setDraft(seed)`) is the sanctioned
  React pattern and stayed; the parent notification moved into a `useEffect`
  (ref-guarded so it still fires exactly once per distinct seed regardless of
  `onSeedConsumed`'s identity churning across renders). Re-verified via
  `/browse`: three chip taps in a row (the free-CTA, then two default chips),
  zero console warnings.
