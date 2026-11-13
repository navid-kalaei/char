# Paid characters — as built

> Built 2026-11-13 on `feat/paid-characters`. Research, the legal reading and
> the original proposal: `docs/roadmap/monetization/paid-characters.md` (its
> design section predates the Privacy Pass and is superseded by this page where
> they differ). Not legal advice.

## What it is

A published character is **free** unless its publication carries a list price.
A paid character must be **unlocked** once — a single debit from the buyer's
PAID wallet balance — before they can chat with it, copy it, remix it, fork one
of its stories, or read its definition. Its published stories and images, its
name, portrait, tags, stats, opening line and a short teaser stay public.

Who may set a price: an active admin (`mayPriceCharacters`). A user marketplace
is not built; see "Marketplace readiness".

## The four single sources (CLAUDE.md rule 26)

| what | where |
| --- | --- |
| the ladder, sale rules, wire shapes, `effectivePrice` | `src/lib/community/character-pricing.ts` (pure, client-safe) |
| the access predicate `canUseCharacter` | `src/lib/community/character-unlocks.ts` |
| the price writer `setCharacterPrice` | same |
| the purchase `unlockCharacter` and its reversal `reverseUnlock` | same |

## Prices

- Ladder (`UNLOCK_PRICE_POINTS_MICRO`): $1.99 / $2.99 / $4.99 / $9.99. A list
  price is any rung; a sale price is any lower rung. A drift test fails on a
  bare copy of a rung elsewhere in `src/`.
- Columns on `published_character`: `price_micro` (NULL = free),
  `sale_price_micro`, `sale_ends_at`, `priced_at`. Sticky across republishes;
  never part of a version.
- `effectivePrice(row, now)` is the only way to ask what something costs. A
  sale applies while `sale_ends_at > now`; nothing sweeps.
- **Free → paid** is allowed only when all hold (`becomingPaidRefusal`): the
  version on sale has `screen_verdict = 'allow'`; the publication is not a
  remix; no other user holds a copy taken from the catalog; no served portrait
  still carries a PNG text chunk (an old import's avatar embeds its whole card).
  In practice: price a character when you first publish it.
- **Sales**: a sale can start only when the list price has been unchanged, and
  no sale has run, for 30 days (`SALE_REFERENCE_WINDOW_DAYS`) — the crossed-out
  price must be the real recent price. A sale lasts at most 30 days. A running
  sale can be ended, not edited. Changing the list price clears the sale and
  restarts the clock.
- Every change appends a `character_price_change` row (actor, new values).

Where a price is set:

- **At publish**: the publish flow shows a Price select to a viewer who may
  price, on the confirm step and on the portrait gate (the admin waiver path).
  `PublishCharacterOptions.priceMicro` is sticky (`undefined` = keep). A new
  publication is born with its price (`upsertPublished.initialPriceMicro`).
- **Afterwards**: library ⋯ menu → "Price & sale…" →
  `PATCH /api/admin/community/characters/[id]` `{ priceMicro?, sale? }`.

## The gate

`canUseCharacter(userId | null, publication)` → `free | owner | unlocked |
locked{price}`. Asked by:

- `clonePublicCharacter` (covers `/start/[id]`, "Make a copy", the Studio
  browse, the version timeline and the upstream-update offer),
  `remixCharacter`, `forkPublishedChat`. A locked caller gets nothing written;
  the routes answer **402 `character_locked`** `{ price, unlockUrl }` and
  `/start` redirects to the character page with `?unlock=1`.
- The character page (`character-profile.tsx`): a locked viewer's render never
  includes the About sections, the original idea, Remix or the version-start
  links, and the meta description never falls back to the full description.

**The teaser.** The app has no separate tagline field: the public blurb on every
card and page is the first ≤240 characters of the description
(`parseCardSummary`). A locked viewer sees that teaser and nothing beyond it.

A copy made under an unlock is stamped (`character_lineage.unlock_id`). The
publish core refuses a stamped lineage (`paid_source`), so a buyer's copy,
remix or fork can never be published, edited or not.

## Buying

`POST /api/community/characters/[id]/unlock` `{ consent: true, attemptKey,
expectedPriceMicro }` — `withUser`, verified email, rate bucket
`character_unlock`.

- Paid money only: `withPaidOnlyDebit` (promo and welcome credit cannot buy an
  unlock). The `character_unlock` row and its debit commit together; ledger
  `source = meta.kind = 'character_unlock'`, `ref_id` = the unlock id,
  `spend_category = 'character_unlock'`, `meta.consentAt`.
- Idempotent: one live unlock per (user, character), checked under the wallet
  lock. A second POST answers `already` and charges nothing.
- `expectedPriceMicro` ≠ the current effective price → 409 `price_changed`,
  nothing charged.
- Short on paid balance → 402 `insufficient_credit`; the dialog's confirm
  becomes "Add funds" and opens the top-up sheet in place.
- A receipt email is sent after commit (`characterUnlockEmail`).
- An unlock covers every version, past and future.

UI: `components/community/character-unlock-dialog.tsx`, mounted by the character
page and opened by `?unlock=1`.

## Where the price shows

A paid character must never read as free until someone opens it, so every
surface that lists one carries the price, always visible (never hover-only):

| surface | what shows | who sees it |
| --- | --- | --- |
| Discover grid and search (`discover-card.tsx`) | the action pill shows the price (crossed-out list price during a sale) and opens the unlock dialog | anyone who would have to pay |
| character page | "Unlock for $X", the sale line, "Unlocked ✓" for a buyer | per viewer |
| creator profile grid, tag page | `PriceTag` on the tile (`components/community/price-tag.tsx`) | everyone |
| favorites | the price leads the tile's one text line | everyone |
| Studio community shelf, browse and finder | "$X to unlock" leads the meta line (`communityMeta`) | anyone who would have to pay |
| story page, image page | the chat button reads "Unlock … for $X" and opens the unlock dialog | anyone who would have to pay |

A new surface that lists published characters uses `PriceTag` (or
`effectivePrice` for text) — `PublishedCharacterCard.price` already carries it
for anything built on `toPublishedCards`.

## Refunds and clawbacks

- `reverseUnlock`: credit the price paid back to the wallet (an `adjustment`,
  source `character_unlock_refund`, idempotent on the unlock id), then revoke.
- Admin: `/admin/billing` → the user → "Character unlocks" → "Refund & revoke"
  (`POST /api/admin/users/[id]/unlocks/[unlockId]/refund`). It is wallet credit;
  a card refund stays a Stripe-dashboard action on the top-up.
- `reverseUnlocksIfOverdrawn` runs beside `endPassIfOverdrawn` (before it) at
  its three call sites: when a refund, dispute or negative admin adjustment
  leaves PAID balance below zero, the newest unlocks are reversed until it is
  not.
- **What revocation does in v1**: the buyer loses new copies and new versions
  (the doors lock again). A copy they already made keeps working. A per-turn
  check is deliberately not built; if it is added, resolve it through "does this
  user hold a live unlock for the stamp's character", not the exact stamped row
  (a re-purchase re-stamps only the copy the clone door reuses).
- A re-purchase after a refund is a new row; history is kept.
- No automatic restore on a won dispute (the app has no dispute-closed handler).

## Marketplace readiness

Nothing of a marketplace is built. What keeps it cheap later:

- the price flows through the one publish core users already use — widening
  `mayPriceCharacters` is the switch;
- every unlock records `seller_user_id` and the cash price, and unlocks are
  cash-only, so an earnings ledger is a derivation over existing rows;
- the price lives on the publication, not on the immutable card.

Still to build then: earnings ledger, commission, payouts, KYC and tax forms,
derivative rules, a seller dashboard (roadmap doc §9).

## Tests

- `npm run test:character-unlock` (booted, :3187): pricing rules, the locked
  preview with a free-character control, the doors, purchase idempotency and
  paid-only funding, stamps and the publish refusal, isolation, refund,
  overdraft reversal. Its header lists what it does not cover.
- `character-pricing.test.ts`: `effectivePrice`, the sale rule, the drift guard.

## Known gaps

- Fork of a paid character's story is gated by the same predicate but has no
  HTTP assertion.
- The Stripe webhook call sites of the overdraft hook are not driven by a test
  (the admin-adjustment site is).
- No visual-regression fixtures yet for the locked page, the unlock dialog or
  the price dialog.
- Paid characters get fewer chat starts, so Discover ranking will rank them
  lower; no compensation is built.
- The guest Studio door (`/start/[id]?to=images`) lets a guest draft a prompt
  before meeting the unlock dialog after sign-in.
- A paid character whose behaviour depends on a lorebook is sold incomplete:
  copies carry the card only.
