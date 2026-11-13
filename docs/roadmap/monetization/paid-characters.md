# Paid (admin-priced) characters — findings and recommended design

> **Status: research + proposal, 2026-10-13. BUILT 2026-11-13 — the as-built
> reference is `docs/features/paid-characters.md`, which supersedes §4–§5 and §8
> here where they differ** (paid-money-only through the Privacy Pass's
> `withPaidOnlyDebit`, price set at publish, timed sales, overdraft reversal
> instead of §5.7, per-turn revocation deferred). The research, risks and legal
> reading below still stand. The ask: the
> admin marks some published characters as paid, each with its own one-time
> price; a user who has not paid must not be able to chat with, copy, remix or
> read the definition of that character; the character's **published stories
> and published images stay public**. This document records what the codebase
> does today (verified against source, `file:line`), what comparable products
> do (web research, sources in §10), the risks the owner has not asked about,
> and a recommended design with the decisions the owner must make before a
> `/feature` build starts. Not legal advice.

**Naming.** The planned subscription ladder already reserves the word
*Premium* (`pricing.md`, `tier-subscription-planning.md`). Code, UI and docs for
this feature should say **paid character / unlock**, so the day both exist
"Premium" does not mean two things.

---

## 0. Executive summary

1. **Today one copy unlocks everything.** Every way to use a public character
   (start a chat, open in Studio, make a copy, remix, fork a story) is the same
   operation: write a `character_lineage` + `character_pointer` pair into the
   viewer's account (`clonePublicCharacter`, `src/lib/characters/public-library.ts:128-170`).
   After that, chat, Studio, editor and image generation never consult the
   catalog again. There is no purchase, unlock or per-character access concept
   anywhere in `src/` or `migrations/`. **Good news:** that means the gate has
   exactly four server doors to guard (§4.2), not forty.
2. **Billing already has what an unlock needs** — a µUSD wallet with an
   idempotent, append-only ledger, an atomic lock, promo-first consumption,
   refund and chargeback clawback webhooks, an admin grant/deduct form and a
   top-up sheet that can open mid-flow. What it lacks is a non-metered
   "purchase" debit (every debit today is per-token or per-image) and any
   entitlement table.
3. **No AI character-chat peer sells per-character access.** Character.AI,
   JanitorAI, Chub, SpicyChat, CrushOn, Candy, Replika, Talkie, Polybuzz all
   gate *model quality, memory, speed and volume* with subscriptions; the
   character itself is always free to see and usually free to chat with. The
   working precedents for a one-time per-item price are **asset marketplaces**
   (Unity Asset Store, Roblox, Bethesda Creation Club) and the one famous
   failure (Steam paid mods, 2015). Their lessons are concrete and are folded
   into §5.
4. **Three pre-existing code gaps become paywall bypasses the day a price
   exists** (§3.4): an imported character's avatar PNG carries the **entire
   card** in a `chara` text chunk and is served to guests; the signed-in avatar
   route has no ownership or catalog check; the copy route has no email gate
   or rate limit. The first is a P0 prerequisite — the admin-published catalog
   is exactly the imported set.
5. **Recommended shape** (§5): a nullable `price_micro` on
   `published_character`, a `character_unlock` row per user × character paid
   from the wallet in one locked transaction, ONE predicate consulted by the
   four copy doors and by the character page's projection, a lineage stamp so
   a revoked unlock locks the user's copy, and refunds/chargebacks that revoke.
   Wallet-funded on purpose: Stripe keeps seeing only "Char credit top-up", the
   crypto rail works for free, and there is no second dispute surface.
6. **Legal items that ride along** (§6): the EU/UK 14-day withdrawal right for
   digital content needs an explicit consent + acknowledgement at the unlock and
   a durable confirmation email; California AB 2426 forbids saying "buy" for
   revocable digital goods without an acknowledgement — say **Unlock**; the
   refund-on-request iron rule in `stripe-survival-plan.md` §2 must extend to
   unlocks (refund + revoke); the adult-content processor risk is unchanged by
   this feature only because the unlock happens inside the wallet.
7. **A second pass found 22 more items** (§10): no trial, ranking that buries
   paid characters, no "off sale" state, a buyer who deletes their copy cannot
   re-clone it (pre-existing bug), lorebooks don't travel with a copy, the
   pay-twice message, unscreened legacy versions, no price audit, a
   price-change race, and the seller being a personal admin account. Five of
   them are owner decisions (D13–D17).

---

## 1. What the request implies (restated)

| requirement | reading used in this doc |
| --- | --- |
| "mark some characters as paid" | an admin action on a **published** character (`published_character`), not on a private lineage; the price is catalog metadata like `featured_at`, not part of a version |
| "each a different price" | a per-row integer price in µUSD, chosen from a fixed list of price points (§5.6) |
| "pay to be able to chat" | a one-time, permanent (non-recurring) unlock per user × character; covers every version, past and future |
| "not accessible to the ones that haven't paid" | the **definition** (description, personality, scenario, example dialogue, creator notes, greetings, system prompt) and every **use** (chat, copy, remix, fork, Studio) are withheld server-side; a public preview remains (§5.4) |
| "stories and images must be accessible" | `/s/[id]`, `/i/[id]`, the galleries, the story shelf on `/c/[id]`, OG cards and the sitemap stay public and indexable; **reading** a story is free, **forking** it is a use and is gated |

---

## 2. What exists today (verified)

### 2.1 The catalog and versions

- `published_character` (`src/db/schema/character.ts:331-407`): `public_id`,
  `card_id` (current version's card), `source_user_id`, `source_lineage_id`,
  `current_seq`, `archived_at` (retired admin unpublish, 404s the page),
  `removed_at`/`removed_kind` (tombstone: `author | moderation | account`),
  `featured_at` (the only admin editorial lever), `chat_started_count`,
  `view_count`, `allow_image_generation`, `origin_idea_text`, `search_text`,
  `tags_override`. Live = `archived_at IS NULL AND removed_at IS NULL`,
  single-sourced as `liveOnly()` (`published-catalog.ts:67`).
- `published_character_version` (`character.ts:421-446`): append-only
  `(public_id, seq) → card_id`. A version copies nothing — `character_card`
  rows are immutable and content-addressed and shared across users.
- **A chat pins a card, never a version or a public id.** `chat.character_id`
  is the card, `chat.lineage_id` the viewer's own lineage
  (`src/db/schema/chat.ts:29,37`). There is **no column on `chat` or
  `character_lineage` that names the published character** it came from. The
  link is recoverable by card match (`publishedCharacterForCard`,
  `published-catalog.ts:165-185`, live rows only), by `character_remix`
  (`lineage_id → source_public_id, source_version_seq`), and for forks by
  `chat.forked_from_published_chat_id → published_chat.character_public_id`.
- **Edits move the card.** Once a holder edits their copy, `current_card_id`
  no longer matches any published version; only `character_lineage_history`
  seq 1 and old chats still point at the published card. Any design that
  identifies "a copy of paid character X" by card match is defeated by one
  edit — identify it by a **stamp on the lineage** instead (§5.3).
- **Upstream updates are offered, never pushed** (`upstreamCharacterUpdate`,
  `published-characters.ts:509-540`); taking the offer is a new `/start` clone.

### 2.2 The doors (every way a non-owner obtains or uses a character)

Read-only exposure, no copy made:

| # | door | exposes | who |
| --- | --- | --- | --- |
| A1 | `/c/[id]` + the Discover overlay (`character-profile.tsx`) | name, tagline, avatar, tags, stats, **About = description, personality, scenario, example dialogue, creator notes** (`:306-315`, in the HTML inside `<details>` at `:705-720`), **the greeting as "Opening line"** (`:324, :678`), origin idea (`:695-704`), version timeline, lineage, gallery, stories, comments. Not shown: system prompt, post-history, alternate greetings, lorebook | guest |
| A2 | `/api/public-avatars/[cardId]` | avatar bytes of any published version (`isCardPublished → publishedCharacterForCard`) | guest |
| A3 | `/api/avatars/[cardId]` | avatar bytes of **any card id** — `withUser` only, no ownership/catalog check (`route.ts:8-13`, `fetchAvatar` `characters.ts:1084-1090`) | any signed-in user |
| A4 | `/og/[kind]/[id]` | name, 2 tags, handle, chat count, avatar | guest |
| A5 | Discover grid + `/api/discover/search` (public) | name, avatar, blurb, tags, gallery (`discover-search-row.ts:27`) | guest |
| A6 | `/api/studio/community` | name, avatar, tags, handle for `allow_image_generation` characters | signed-in |
| A7 | guest Studio `/start/[id]?to=images` logged out | name, tags, tagline, avatar, public gallery; sending redirects to login | guest |
| A8 | `/s/[id]` | frozen `character_name` + avatar + the transcript; CTAs Fork / Branch / "Start your own chat" → `/start/[id]` (`:444, :542, :557-565`) | guest reads, fork needs sign-in |
| A9 | `/i/[id]` | name, tags, avatar; "Start chat" and "Open in Studio" → `/start/[id]` (`:446-455`) | guest |
| A10 | `/u/[handle]`, `/t/[tag]`, `/c` index, sitemap | name, avatar, blurb | guest |
| A11 | "Start from this idea" | copies only the origin sentence into the viewer's Spark | signed-in |

Doors that make a usable copy — **all end in `addPointer` + `createLineage`
with `source = "public"`** (`character-store.ts:235, :355`):

| # | door | server function | gates today |
| --- | --- | --- | --- |
| D1 | `/start/[id]` (`?version=N` pins an old version; `?to=images` goes to Studio) (`start/[id]/page.tsx:40-96`) | `clonePublicCharacter` (`public-library.ts:128-170`), reuses an existing public-sourced lineage on the same card; then `bumpChatStarted` | signed-in, adult, onboarded; catalog live |
| D2 | the author's own start | same, returns their source lineage (`:143-146`) | owner |
| D3 | `POST /api/community/characters/[id]/clone` ("Make a copy", Discover peek `character-peek.tsx:89`, Studio picker `studio-community-browse.tsx:61`) | `clonePublicCharacter` | `withUser` only — **no `emailVerifiedGate`, no rate bucket**; ignores `allow_image_generation` |
| D4 | `POST /api/community/characters/[id]/remix` | `remixCharacter` (`remix.ts:144-198`), stamps `character_remix` | signed-in, verified, 10/min 100/day, owner refused |
| D5 | `POST /api/community/chats/[id]/fork` (Fork & continue / Branch from here on `/s/[id]`) | `forkPublishedChat` (`forks.ts:76-224`), gives the forker a lineage + pointer on `published_chat.character_card_id` (`:167-177`) and copies the transcript | signed-in, verified, rate-limited; checks **only `archivedAt`**, not `removedAt` (`:107-116`) |
| D6 | upstream-update offer "Chat with vN →" (`chat-panel.tsx:940-960`) | → D1 | holder |
| D7 | version timeline "Chat with this version" (`character-profile.tsx:1068`) | → D1 `?version=N` | signed-in |

Once a copy exists, everything resolves through the viewer's **own** rows with
owner checks only — the editor (`(app)/characters/[id]/page.tsx:41-120`, full
card including system prompt to the client), chat (`chat-room.tsx`,
`prepare-chat-turn.ts:302` → `getCharacterSnapshot`), Studio
(`api/studio/sessions/route.ts:29,40`), image generation
(`api/images/route.ts:94`), chat export (transcript + name only, never the
card). **There is no card export (JSON/PNG) feature**, and a copy cannot be
republished until its `body_hash` differs from every live version
(`cardPublishedElsewhere`, `published-catalog.ts:616`).

### 2.3 Removal, deletion and what survives

- Removal (`removal.ts:7-14`, `cascadeRemovedCharacter` `:248-266`) tombstones
  the catalog row plus every published image and story featuring it (other
  users' included) and auto-flags live remixes; it **never touches
  `character_lineage`, `character_pointer`, `character_card`, `character_avatar`
  or `chat`**. Admin archive (`archivePublishedByPublicId`, `:701`) sets only
  `archived_at`, no cascade. **Consequence: every existing copy and chat keeps
  working forever; only new copies, the public avatar, the upstream offer and
  new publications stop.** That is the behaviour a buyer wants after a
  purchase, and it is already the case.
- Account deletion keeps every money row in full (`account-erasure.ts:105-113`:
  `wallet`, `wallet_ledger`, `wallet_reserve`, `payment_*`, `promo_redemption`,
  `usage_event`) and only scrubs webhook/provider payloads. A `character_unlock`
  table belongs in that kept set. The legal hold (`legal-hold.ts`) gates
  destructive content doors and deletion; it has no interaction with money rows.
- Refund-on-delete (`billing/refund-policy.ts`): only purchased Stripe credit,
  180-day window, $1 floor; promo, admin comps and crypto are not refundable;
  refunds are manual in the Stripe dashboard and `charge.refunded` claws the
  wallet back. An unlock is *consumed* credit — not covered by this policy;
  the ToS must say so (§6.3).

### 2.4 Billing primitives an unlock can reuse

- Wallet in integer µUSD (`MICRO_PER_USD`, `usage-pricing.ts:155`);
  `wallet_ledger.kind ∈ credit | debit | refund | chargeback | adjustment`
  (`billing.ts:48`); `spend_category ∈ chat | images | studio_chat |
  studio_images | character` — a **closed CHECK set**, so a new category is a
  migration (`spend-categories.ts`, `check-lists.ts`).
- `withWalletLock` (`wallet.ts:176`, `SELECT … FOR UPDATE`) + `applyLedger`
  (`:229`, the ONE insert chokepoint; stamps `spend_category`, consumes promo
  grants first, fires `wallet-went-negative` / `negative-margin` alerts).
  Idempotency is the partial unique index on `(source, ref_id)`
  (`0000_baseline.sql:334`); a replay returns `applied: false`.
- Reserve-less debit exists: `debit()` (`wallet.ts:755`), used by summaries and
  extraction. Every debit needs a `DebitCogs` (`measured | estimated |
  none{reason}`, `:90`) — an unlock is `none`.
- `adjust()` (`:836`) writes `adjustment | refund | chargeback`;
  `clawbackForCharge` (`:870`) claws back the delta of a cumulative refund or
  dispute per `meta.chargeId`. **There is no "reverse a debit" primitive** — a
  refund of an unlock is an `adjustment` credit plus an entitlement revoke.
- **The promo/paid funding split of a debit is not recorded** (the comment at
  `wallet.ts:202-203` promises a stamp; `applyLedger` `:279` discards the
  value). Nothing today stops promo credit from buying anything.
- Insufficient funds: chat returns 402 `insufficient_credit` with
  `requiredUsd`/`availableUsd` (`api/chats/[id]/messages/route.ts:405-431`);
  Studio persists a `queued` turn, kicks it from the payment webhook and the
  in-sheet top-up (`studio/queue.ts`, `components/studio/top-up-sheet.tsx`).
  Stripe min top-up is $2 (card) and $15 (crypto) — the docs' "$10 minimum"
  is stale.
- Admin: `POST /api/admin/users/[id]/billing` `{amountUsd, note}` → `adjust`
  (the only grant/deduct API); risk review + `clawback_review`
  (`/admin/billing`). **No admin refund API** — refunds are dashboard actions.
- "Creator deal" and `commissionPercent` are **not** creator economics: the
  deal is the Character Creator's card hand (`creator-deal.ts:1-26`) and
  `commissionPercent` is a dead admin knob no charge path reads
  (`settings-schema.ts:241`; every quote passes a literal). **There are no
  creator earnings, payout or revenue-share tables.**

### 2.5 Admin surfaces that touch the catalog

- There is **no admin page that lists the published catalog.** Publish,
  feature, unpublish and tag edits live in the admin's **own library ⋯ menu**
  (`components/character-actions.tsx:153-197, 350-356`), gated by
  `isActiveAdmin` and built only for the admin's own lineages
  (`library-page.ts:413-456`).
- `PATCH /api/admin/community/characters/[id]` → `setCatalogFeatured`
  (`FeatureSchema {featured: boolean}`); `DELETE` → archive;
  `PATCH /api/admin/characters/[id]/metadata` → tags. Every mutation calls
  `revalidateTag(PUBLIC_LIBRARY_TAG)`.
- Discover reads `CatalogEntry` (`published-catalog.ts:71-89`) → card rows
  `DiscoverCardData` + its wire twin `DiscoverCardDataSchema`
  (`discover-card.tsx:62-89`, `discover-search-row.ts:27-43`); the per-viewer
  `saved` flag is the precedent for per-viewer data on a cached grid. The
  character page is `force-dynamic` and reads `PublishedCharacterRow`
  (`published-catalog.ts:420-440`).

---

## 3. Risks and things the request did not mention

### 3.1 Product risks

- **The "previously free, now paid" trap** is what killed Steam paid mods in
  four days (2015): free and paid in one feed, previously-free content
  re-listed at a price, stolen content sold, no IP policy, a 25% creator share.
  Bethesda's second attempt (Creation Club, then the Verified Creator Program)
  did the opposite — curated, commissioned, fixed price points, and **free
  stays free**. For Char: (a) pricing a character that users already hold is
  harmless by construction (their copies survive, §2.3) but should be
  announced honestly ("you already have this"); (b) **v1 should price only
  characters the admin published** — pricing a user's character means taking
  money for their work with no payout mechanism, which is the Steam story;
  (c) never un-price silently into "free" if buyers exist without a stated
  policy (Unity refunds a removed asset within six months).
- **Reading a story reveals the character.** The transcripts on `/s/[id]` are
  the character's own replies — voice, mannerisms, kinks. That is the point
  of keeping stories public (marketing), but the owner should know the
  definition is "withheld", not secret: anyone can reverse-engineer a card
  from enough public stories. The product promise is the *authored card and
  the ability to chat*, not confidentiality.
- **Discover search is an oracle.** `search_text` is built from the card
  (`publishedSearchText`); a query that matches a paid character's description
  confirms that word is in it. Low risk, not worth closing; mention in ToS
  framing above.
- **Nobody in the category sells characters.** Users compare to Character.AI
  ("characters are free"). Expect the first reaction to be "why would I pay
  for a bot". The precedent that works is Candy/Replika's *lifetime* SKUs and
  Bethesda's *curated, visibly higher-quality* paid content. Paid characters
  need to be visibly different (art, depth, exclusivity) or the feature
  reads as a paywall on the basic product.

### 3.2 Money risks

- **Promo laundering.** Promo credit (`source='promo'`) is consumed first by
  every debit and the split is not recorded (§2.4). Today an unlock funded by
  promo credit costs the platform nothing (zero COGS, admin-owned content), so
  it is safe to allow — but it becomes **cash out** the moment creators are
  paid a share. Record the promo portion on every unlock from day one; switch
  unlocks to cash-only before any payout exists.
- **Chargeback on the top-up that funded an unlock.** Today `charge.dispute.created`
  claws back the wallet; a negative balance blocks every *metered* action —
  but **BYOK users never touch the wallet**, so a BYOK user who charges back
  keeps chatting with the unlocked character. Revocation must be an explicit
  state on the entitlement, not a side-effect of balance (§5.3). Steam's rule:
  purchases associated with the chargeback are restricted until the dispute is
  reversed, then restored.
- **Refund-on-request iron rule** (`stripe-survival-plan.md` §2: anyone who
  asks gets a refund, instantly — a dispute costs more than any refund and
  counts toward the ~1% ratio that ends adult-adjacent merchants). It must
  extend to unlocks: refund = credit back + revoke. Without revoke, "refund"
  means "free character". Needs an admin action that does both in one
  transaction (§5.7).
- **Revenue recognition.** Wallet balance is unearned revenue; an unlock is
  earned at grant (point in time). The ledger `kind`/`meta.kind`/category
  already make this reportable if the unlock debit is distinguishable — do
  not reuse `spend_category='character'` ("Character creation").
- **Stored-value law.** A closed-loop wallet redeemable only for the issuer's
  goods is not money transmission (California DFPI opinion); an unlock keeps
  it closed-loop. Breakage accounting (ASC 606) — no reliable source found,
  ask the accountant (already flagged in `tier-subscription-planning.md` §14).
- **VAT.** EU OSS for digital services to consumers has a zero threshold; UK
  has no threshold for non-established sellers. Nothing changes for the
  unlock specifically because tax (if any) is already a top-up question — but
  whether the wallet is a single-purpose or multi-purpose voucher decides
  *when* tax is due and is still unanswered in the tier doc.

### 3.3 Legal and compliance (details in §6)

- EU Consumer Rights Directive Art. 16(m) as amended by 2019/2161: for paid
  digital content the 14-day withdrawal right is lost only with (i) prior
  express consent to immediate performance, (ii) acknowledgement of the loss,
  (iii) a confirmation on a durable medium. Missing any one → "the consumer
  bears no cost". UK CCR 2013 reg. 37 is the same shape. Korea Art. 17(2)(5)
  and (6) add "provide a free sample" — the greeting preview is that sample.
- California AB 2426 (eff. 2025-01-01): if a "purchased" digital good can be
  revoked, you may not say "buy" without an affirmative acknowledgement that
  it is a licence, or a clear pre-checkout disclosure + link. Say **Unlock**
  and get the acknowledgement.
- Adult-content processors: Stripe's prohibited list already covers written
  erotic roleplay and AI-generated adult content (`content-policy-legal-reference.md`
  §4.1). A Stripe **product per character** would put "character" line items
  in front of Stripe's reviewers; a wallet-funded unlock keeps Stripe seeing
  only "Char credit top-up" and works on the NOWPayments rail unchanged. That
  is the strongest argument for wallet-funded (§5.1). Mastercard AN 5196's
  "credentials to view content behind a paywall" clause applies to a paid
  character exactly as it applies to private chats today.

### 3.4 Code gaps that become paywall bypasses (fix before pricing anything)

1. **P0 — the avatar carries the whole card.** `sanitizeCardPng` returns
   re-encoded pixels **plus one rebuilt `chara` tEXt chunk holding the full
   sanitized card** — system prompt, post-history, alternate greetings,
   `character_book` included (`card-sanitizer.ts:604-609`), and
   `import.ts:210` stores those bytes as the avatar (`putAvatar(sanitized.bytes)`).
   A2 serves that blob to **guests** and A3 to any signed-in user. User
   publishing is protected by the §10.2 generated-avatar gate, but the admin
   door waives it (`avatarGate: false`, `public-library.ts:194`) and the
   admin-curated catalog is imported — i.e. the exact set that would be priced.
   A non-buyer could download the full definition of a paid character for
   free, and re-import it as a card. **Fix at serve time**: strip every text
   chunk in ONE helper used by both `fetchAvatar` and `fetchPublicAvatar`
   (keeps `avatar_hash`/`card_id` content addresses intact; a storage-time fix
   would re-hash every imported card). Add a guard test that fetches an
   imported character's avatar through both routes and asserts no `chara`
   chunk. Also decide whether the owner's own editor download should keep the
   chunk (there is no card export feature today — do not create one by
   accident).
2. **`/api/avatars/[cardId]` has no ownership or catalog check** (A3). Card ids
   are hashes and only leak through public-avatar URLs of published versions,
   so alone this is low risk; with (1) it is the bypass. Scope it to
   `character_pointer` ownership OR `isCardPublished`, matching how everything
   else resolves cards.
3. **The copy route (D3) has no `emailVerifiedGate` and no rate bucket**,
   unlike remix and fork. Add both; a paid door with no throttle is a
   brute-force surface for whatever idempotency bug ships next.
4. **Three readers check `archivedAt` but not `removedAt`** (fork `forks.ts:107-116`,
   `/s/[id]` `:155-163`, `/i/[id]` `resolveContext` `:129`). Harmless while the
   removal cascade is consistent; worth closing with `liveOnly()` while in
   there.

---

## 4. Where the gate goes — the chokepoints

### 4.1 One predicate

```
canUseCharacter(userId | null, publicId) →
  { ok: true, reason: "free" | "owner" | "unlocked" | "admin" }
  | { ok: false, reason: "locked", priceMicro }
```

`free` = `price_micro IS NULL`; `owner` = `source_user_id = userId`;
`unlocked` = a live `character_unlock` row (`revoked_at IS NULL`). Declared
once in `src/lib/community/character-unlocks.ts`, imported everywhere
(fragility rule 3). Never re-spelled as a WHERE clause.

### 4.2 The four copy doors (the primary gate)

`clonePublicCharacter` covers D1, D2, D3, D6, D7 by itself; `remixCharacter`
(D4) and `forkPublishedChat` (D5) are the other two. All three already take
`userId` and resolve the catalog row; each gets one call to the predicate
before `addPointer`. A locked result is `402 character_locked { publicId,
priceMicro, unlockUrl }` (402 so the client treats it like `insufficient_credit`
— a money state, not a permission error). `/start/[id]` redirects a locked
visitor to `/c/[id]?unlock=1` (the character page with the unlock sheet open)
instead of into a room — ONE purchase surface.

### 4.3 The character page projection (the preview)

`/c/[id]` resolves the viewer and projects `PublishedCharacterRow` into either
the **full** or the **preview** shape **on the server**; the preview never
carries description / personality / scenario / example dialogue / creator notes
/ origin idea into the HTML, RSC payload or the overlay route. The page is
already `force-dynamic`; it must also send `Cache-Control: private` (Cloudflare
does not honour `Vary: Cookie`). Published stories, the gallery, comments,
reactions, the lineage section and the version timeline stay (the timeline's
"Chat with this version" link goes through D1 and is gated there).

### 4.4 The usage seams (make revocation real)

Because a revoked user still holds a lineage + pointer, the three places that
*use* a lineage check the stamp: the chat turn (`prepare-chat-turn.ts` beside
`getCharacterSnapshot`, before `reserveTurn`), Studio session/turn start
(`api/studio/sessions`), and image generation (`api/images`). ONE helper
`assertLineageUsable(lineage)`: if `lineage.unlock_id` is set, the unlock must
be live, else `403 character_locked`. The editor and library deliberately do
**not** gate — the user should see the entry with a "locked — refunded" badge,
not have it vanish. Cost: one PK lookup, only for stamped lineages.

### 4.5 The publish seam (stop redistribution)

The fifth place the stamp is read is `publishCharacter` (§5.5): a lineage with
`unlock_id` set is refused with `paid_source` on both publish doors and the
combined chat-publish door, so a buyer cannot turn their copy, remix or fork
into a free public entry. Story publishing is unaffected (a transcript is not
the card).

### 4.6 The leak surfaces that are already fine

OG cards (name/tags/avatar), Discover rows (name/blurb/tags), `/s` and `/i`
(name + avatar + transcript/image), chat export (transcript only), Studio
browse (name/avatar/tags). None of these carry the definition. The avatar
routes are fine **after** §3.4 (1).

---

## 5. Recommended design

### 5.1 Why wallet-funded, not a Stripe product per character

- One checkout seam already exists (card + crypto); the top-up sheet already
  opens mid-flow (Studio slice 2) and the payment webhook already has
  post-credit hooks (`applyTopupBonus`, `kickQueuedStudioTurns`).
- Stripe keeps seeing only "Char credit top-up" (content-policy §1.6). A
  per-character Stripe Price would advertise adult "digital content" line items
  to the processor most likely to terminate the account.
- Crypto buyers get unlocks for free; no second dispute surface; prices in
  µUSD are exact (no Stripe minimum per charge; Stripe's $2 top-up minimum
  still applies to funding).
- Cost: receipts are ours to send (Stripe receipts fire only for the top-up);
  a top-up chargeback has to be traced to the unlocks it funded (§5.7).

### 5.2 Schema (one migration)

- `published_character.price_micro bigint NULL` (NULL = free; CHECK `> 0` when
  set) + `priced_at bigint NULL`. Catalog metadata like `featured_at`: sticky
  across republishes, not part of a version. `CatalogEntry`,
  `PublishedCharacterRow` and the Discover row schema gain `priceMicro`
  (rule 11: derive the client type, never retype).
- `character_unlock`: `id uuid PK`, `user_id`, `public_id` (FK
  `published_character`), `card_id` + `version_seq` (what was current at
  purchase — record only, the unlock covers every version), `price_micro`,
  `promo_micro` (the promo-funded part, computed from `activePromoGrants`
  under the wallet lock), `ledger_id` (FK `wallet_ledger`, NULL for an admin
  grant), `grant_kind` CHECK `purchase | admin`, `created_at`, `revoked_at`,
  `revoked_reason` CHECK `refund | chargeback | admin | removed`. Partial
  UNIQUE `(user_id, public_id) WHERE revoked_at IS NULL` (a re-purchase after
  a refund is a new row; history kept). Index `(user_id)`.
- `character_lineage.unlock_id uuid NULL` (FK `character_unlock`) — stamped by
  the three copy doors when the source is paid; survives every edit because
  the lineage is the identity (§2.1).
- `spend_category` gains `character_unlock` (label "Character unlocks") —
  CHECK list + `SPEND_CATEGORIES` + the billing dashboard's ONE category map.
- `scripts/lib/test-cleanup.mjs` `wipeTestFootprint()` gains `character_unlock`;
  `account-erasure.ts` lists it in the kept money set.
- EXPLAIN at 200k rows (rule 14): the partial unique index serves the predicate;
  the per-turn stamp check is a PK lookup.

### 5.3 The unlock transaction

```
POST /api/community/characters/[id]/unlock   withUser + zod {attemptKey: uuid}
  + emailVerifiedGate + rate bucket `character_unlock`
  1. catalog row live and priced, else 404 / 409 `not_paid`
  2. withWalletLock(userId):
       available = balance − held;  if available < price → 402 insufficient_credit
         {requiredUsd, availableUsd}   (same shape as chat; client opens the top-up sheet, retries)
       existing live unlock → 200 {already: true}   (idempotent, no debit)
       insert character_unlock (promo_micro from activePromoGrants)
       debit({ source: "unlock", refId: unlock.id, amount: price,
               meta: { kind: "character_unlock", publicId, versionSeq, attemptKey },
               cogs: none{ reason: "no_cogs" } })
       → ledger idempotency on (source, ref_id) is the second belt
  3. revalidateTag(PUBLIC_LIBRARY_TAG) is NOT needed (per-viewer state), the
     page re-reads the unlock row
  4. send the receipt email (the Art. 8(7) durable confirmation, §6.1)
  5. PostHog `character_unlock_succeeded` {publicId, priceMicro} (metadata only)
```

Then the client calls the normal `/start/[id]` door, which now passes. No
queue: an unlock is instant or it is a 402 with the top-up sheet; the Studio's
24-hour queued-turn machinery is for streams, not purchases.

### 5.4 What a non-buyer sees

- **Discover card / search row / Studio browse / story and image pages:** a
  price chip ("$4.99") where "Chat" was; an **Unlocked ✓** chip for buyers
  (derived in the same query that builds the card, like `saved`). Guests see
  the price too.
- **`/c/[id]` preview:** name, avatar, tagline, tags, creator, stats,
  **the opening line** (the "free sample" — owner decision D1), stories shelf,
  gallery, comments, reactions, lineage. About, Original idea, Remix and
  "Chat with this version" are replaced by the unlock CTA. Mark the gated block
  with `isAccessibleForFree: false` + `hasPart`/`cssSelector` paywall
  structured data so indexing is not cloaking; the page stays indexable (§8.1
  posture, no `noindex`).
- **The unlock sheet** (one component, mounted from `/c` and the Discover
  overlay): price in $, wallet balance, the two legal lines (§6.1), the
  **Unlock for $X** button that states the payment obligation, the refund rule
  in one sentence, and the insufficient-balance branch that opens the existing
  top-up sheet in place.
- **Guest:** price chip and CTA → sign in → back to `/c/[id]?unlock=1`
  (`safeNextPath`).

### 5.5 What a buyer gets

- Every copy door passes; the copy is stamped; all past and future versions,
  the upstream-update offer, Studio (subject to `allow_image_generation` as
  today), remixing and editing **for private use**, forking its stories.
- **No republishing of anything that descends from a paid character** (owner
  decision D5). The ONE publish core (`publishCharacter`, both doors, and the
  combined chat-publish door) refuses a lineage whose `unlock_id` is set with a
  new code `paid_source` — before the screen, beside `already_public`. The H2
  body-hash gate is not a protection here: it refuses only a byte-identical
  copy, so "remix, change one word, publish" would mint a free public
  near-copy of the paid product through the platform's own pipeline — the
  Steam paid-mods failure in reverse, and a redistribution the licence (§6.3)
  forbids. A plain clone would fail §10.2 today anyway (the avatar is not the
  buyer's generation) but passes with a new portrait, and a remix inherits the
  source's avatar for §10.2 — so the stamp check, not either of those, is the
  gate. Residual: a hand-retyped card is a fresh lineage with no stamp; that is
  an ordinary report (the reason list has no "copied character" value — add one
  if it recurs).
- "Your unlocks" list under `/billing` (the ledger already shows the debit;
  a filtered view is enough) — the "library of purchases / restore" pattern.
- Price changes never touch existing unlocks (price paid is on the row).
- The character being removed or archived later: the buyer's copy and chats
  keep working by construction (§2.3). Policy to state: platform-initiated
  removal within 180 days → refund on request (mirrors `refund-policy.ts`'s
  window); moderation removal for illegal content → no refund, licence revoked
  (the Unity rule).

### 5.6 Admin

- `PATCH /api/admin/community/characters/[id]` schema becomes
  `{ featured?: boolean; priceMicro?: number | null }` — `priceMicro` validated
  against a fixed list `UNLOCK_PRICE_POINTS_MICRO` in `src/lib/billing/`
  (owner decision D3; e.g. $0.99 / $1.99 / $2.99 / $4.99 / $9.99 / $19.99).
  Fixed points keep card layouts, rounding and later VAT sane (Bethesda,
  Roblox, Apple all do this). **Refused unless `source_user_id` is an admin
  account** in v1 (owner decision D2). Writes `priced_at`, revalidates the tag.
- UI: a "Set price…" item in the admin's own library ⋯ menu beside Feature
  (same gating as today); shows "N unlocked · $X earned" from the unlock table.
  A catalog listing page is still absent (§2.5) — not required for v1.
- Admin **grant**: `POST /api/admin/users/[id]/unlocks` `{publicId}` →
  `grant_kind='admin'`, no ledger row (comps, support).
- Admin **refund & revoke**: `POST /api/admin/users/[id]/unlocks/[unlockId]/refund`
  → one transaction: `adjust({kind: "adjustment", source: "admin", meta: {kind:
  "unlock_refund", unlockId}})` credit of `price_micro − promo_micro` (promo is
  not refunded, matching `refund-policy.ts`) + `revoked_at/reason='refund'`.
  Listed on the admin user billing page beside the existing grant form.

### 5.7 Chargebacks and revocation

- In `dispatchStripeEvent`'s `charge.dispute.created` branch (`stripe.ts`),
  after `clawbackForCharge`: revoke every live `purchase` unlock of that user
  created **after** the disputed top-up's `created_at` with
  `revoked_reason='chargeback'`, and record the ids on the `clawback_review`
  row so the existing risk-review surface can restore them if the dispute is
  won (Steam's restore rule). `charge.refunded` (a refund *we* issued from the
  dashboard) should **not** auto-revoke — the admin refund action is the
  explicit door; a dashboard refund of a top-up that funded unlocks surfaces in
  risk review for a human to decide.
- Revocation is effective through the lineage stamp (§4.4). Residual, stated
  honestly: a user who edited their copy keeps an edited copy with a 403 on
  every use; a determined user who copied the text out by hand keeps the text.
  The ban door covers the rest.

### 5.8 Analytics, errors, docs

- PostHog: `character_unlock_viewed / started / insufficient / succeeded`,
  props = `publicId`, `priceMicro`, `fundingPromoMicro` — metadata only. The
  unlock sheet renders no user content; no `ph-no-capture` needed beyond the
  page's existing wrappers.
- Failures through `report-error.ts`; the ledger invariant checks
  (`verifyBalanceInvariant`) need no change — an unlock is an ordinary debit.
- No new secrets or env → no `check:env` change. Docs to update:
  `community.md` §3.1 (new columns + the predicate), `payments-billing.md`
  (the unlock debit), `content-policy-legal-reference.md` §1.6 (what the
  processor sees), `ui-url-inventory.md` (`?unlock=1`), this file → shipped.

---

## 6. Legal text the build must ship with

### 6.1 At the unlock (EU/UK withdrawal right, AB 2426)

- An **unticked** checkbox: *"I request immediate access to {name} and
  acknowledge that I thereby lose my 14-day right of withdrawal."* (CRD Art.
  16(m) as amended; UK CCR reg. 37.) Verify the verbatim amended Art. 16(m)
  against EUR-Lex before shipping — EUR-Lex refused every fetch during this
  research and the wording below is reconstructed from Directive 2019/2161 via
  secondary sources.
- A second line or the same checkbox: *"Unlocking grants a personal,
  non-transferable licence to use this character on Char; it is not a sale."*
  with a link to the ToS section (AB 2426: either genuinely non-revocable, or
  say "unlock" + get the acknowledgement; we revoke on refund/chargeback, so
  the acknowledgement is required).
- The button text states the obligation: **"Unlock for $4.99"** (Art. 8(2)
  "order with obligation to pay" or an unambiguous equivalent).
- The refund rule in one sentence (§5.5), and the price in USD; the wallet is
  USD so there is no currency question.

### 6.2 After the unlock

- A **receipt email** on a durable medium restating the consent, the price,
  the character name + version, the date (Art. 8(7)). Stripe will not send one
  for a wallet-funded unlock; use the existing email seam
  (`src/lib/email/send.ts`, the `sendDeletionReceipt` precedent).
- Log purchase, grant, revoke and **denied** access attempts with user id, IP
  (`client-ip.ts`), character id and version (OWASP: log authorization
  failures and payment events). These are also the Stripe dispute-evidence
  fields (`access_activity_log`, `customer_purchase_ip`, `receipt`).

### 6.3 ToS / policy additions

- Licence terms: personal, non-transferable, non-exclusive, revocable on
  refund or chargeback; no redistribution of the definition; the definition
  stays Char's (or the creator's) property.
- Refund policy: on request within the processor's dispute window (iron rule),
  refund = credit returned to the wallet (not to the card — card refunds
  remain the top-up path) + access removed; platform removal → refund on
  request within 180 days; illegal-content removal → no refund.
- Account deletion: unlocks are consumed credit and are not part of the
  unspent-balance refund (`refund-policy.ts`); a deleted account forfeits them
  (the pointer/lineage rows are erased with the account anyway).
- Korea: the greeting preview serves as the "free sample" Art. 17(6) asks for.
  Japan: no cooling-off for mail-order sales; state the no-return rule in the
  terms (Art. 15-2).

---

## 7. Owner decisions (answer before the build)

| # | decision | recommendation |
| --- | --- | --- |
| D1 | preview scope on `/c/[id]` for a non-buyer | show name, avatar, tagline, tags, stats, **opening line**, stories, gallery; hide About (description/personality/scenario/example dialogue/creator notes) and Original idea |
| D2 | who can be priced | v1: only characters whose `source_user_id` is an admin (or the platform publisher, D17) account, and never a lineage with a `character_remix` row (§10.1-7); user-published characters wait for the creator-payout phase (§9) |
| D3 | price points | a fixed list in code; the lowest point should not sit far below the $2 Stripe top-up minimum or the first purchase forces an awkward top-up (e.g. $0.99 unlock, $2 top-up, $1.01 stranded) — start at $1.99 or pair with the top-up presets |
| D4 | promo credit may fund an unlock | yes in v1 (zero COGS, admin content); record `promo_micro`; switch to cash-only before any creator payout |
| D5 | remixing a paid character | remix and edit allowed for the buyer's **private** use; **republishing refused** in the publish core via the lineage stamp (`paid_source`). H2 only catches a byte-identical copy, so without this a one-word edit publishes a free near-copy. A paid-remix marketplace (derivatives sold with a split) belongs to the creator-payout phase (§9) |
| D6 | forking a paid character's story | gated (it hands the forker the card); reading stays free |
| D7 | chargeback handling | revoke unlocks funded after the disputed top-up, restorable from risk review (§5.7) |
| D8 | old versions | the unlock covers every version; `?version=N` passes for buyers |
| D9 | existing holders when a free character becomes paid | grandfathered by construction (their copies survive); say so in the admin "Set price" confirm |
| D10 | wording | "Unlock", never "Buy" (AB 2426) |
| D11 | Studio for non-buyers | the Studio browse shows the price chip; "Open in Studio" is gated by the same clone door; existing generated images stay |
| D12 | guest visibility | price chip and CTA visible logged-out; sign-in round-trips back to the unlock sheet |
| D13 | free trial messages | none in v1 (greeting preview only); measure the sheet's view→unlock rate, add a metered trial if poor (§10.1-1) |
| D14 | ranking | count unlocks as the chat signal, or a dedicated paid shelf; otherwise paid characters sink (§10.1-2) |
| D15 | taking a character off sale | a new **unlisted** state (hidden, reachable, no new unlocks, buyers keep re-clone); never archive a paid character (§10.1-3) |
| D16 | future subscription tier | unlocks stay separate purchases; a tier may discount, never include (§10.1-8) |
| D17 | seller account | a dedicated platform publisher account; brings the admin catalog page into Phase 1 (§10.1-9) |

---

## 8. Phased plan

**Phase 0 — prerequisites (no product change)**
1. Strip text chunks from served avatars in ONE helper for both avatar routes
   + guard test (§3.4-1). Scope `/api/avatars/[cardId]` (§3.4-2).
2. `emailVerifiedGate` + rate bucket on the clone route (§3.4-3); `liveOnly()`
   in the three `archivedAt`-only readers (§3.4-4).
3. ToS text (§6.3) drafted; the amended Art. 16(m) wording verified on EUR-Lex.
4. Owner answers D1–D12.

**Phase 1 — the feature (one `/feature` slice)**
5. Migration (§5.2) + schema types + `wipeTestFootprint` + erasure kept-set.
6. `character-unlocks.ts`: the predicate, `unlockCharacter` (§5.3),
   `assertLineageUsable`, admin grant/refund. Wire the four copy doors, the
   three usage seams, the `/c` projection, `Cache-Control: private`.
7. Admin PATCH schema + library menu item; Discover/search/Studio row field +
   chips; the unlock sheet with the §6.1 lines; the receipt email; the
   `/billing` unlocks view; PostHog events.
8. Chargeback revoke in the dispute branch + risk-review listing.
9. Tests (§8.1), `npm run prompt:ab` not needed (nothing sent to the model
   changes), visual-crawl rows for the locked page and the sheet, `/browse`
   pass including the insufficient-balance and the locked-after-refund paths.

**Phase 2 — hygiene**
10. Admin catalog listing page (§2.5 gap) with price/earned columns.
11. Store the promo/paid split on every debit (the `wallet.ts:202` promise),
    not only on unlocks.

**Phase 3 — creator-priced characters (deferred, §9).**

### 8.1 Test plan (`npm run test:character-unlock`, booted server, CI http list)

- Admin price set: `withAdmin` + 2FA (401 / 403 unverified-2FA / 403 user),
  zod rejects a non-listed price, refused on a user-owned publication (D2),
  `priced_at` + tag revalidation, un-pricing keeps existing unlocks.
- Non-buyer: `/start` → redirect to `/c?unlock=1`; clone/remix/fork → 402
  `character_locked`; `/c` HTML contains the opening line and **no**
  description/personality/scenario/example-dialogue/origin-idea strings;
  `/api/public-avatars` still 200 with no `chara` chunk; `/s/[id]` and
  `/i/[id]` 200 for a guest; search still lists the character; OG 200.
- Buyer: unlock debits exactly `price_micro` once (double POST with the same
  and a different `attemptKey` → one ledger row, one unlock row,
  `already: true`); the four doors pass; lineage stamped; chat turn, Studio
  session and image generation pass; `/billing` lists it; receipt email in the
  dev mail sink.
- Money: 402 `insufficient_credit` with `requiredUsd`/`availableUsd` when
  short; promo-funded unlock records `promo_micro`; balance invariant holds
  (`verifyBalanceInvariant`); `spend_category='character_unlock'` stamped;
  admin refund credits `price − promo` and revokes in one transaction; a
  dispute webhook (test-mode fixture, `scripts/billing-tests.mjs` pattern)
  revokes unlocks after the top-up and lists them on `clawback_review`.
- Redistribution: a buyer's edited clone, remix and fork each get 422
  `paid_source` from both publish doors and the combined chat-publish door,
  with nothing written; publishing a **story** of the paid character still
  succeeds.
- Revocation: a revoked buyer gets 403 `character_locked` on a turn, a Studio
  turn and an image, while the editor and library still render the entry; an
  edited copy is also locked (stamp survives edits).
- Cross-user isolation: A's unlock never opens B's doors; A cannot read B's
  unlocks; the admin refund route 404s on a foreign `unlockId`.
- Grandfathering: a holder who cloned before the price was set keeps chatting;
  a pre-price chat keeps sending.
- Removal after purchase: tombstone/archive the character → buyer's copy and
  chat still work; new clones 404.
- Static: `test:route-guard` (new routes), `test:db-residue`, `db:explain` on
  the predicate and the per-turn lookup, the avatar-chunk guard, visual
  baselines.

---

## 9. Later: creator-priced characters (why it is a separate program)

Observed creator shares: Roblox 30→70% progressive, VRChat ~50%, Unity 70%,
Fanvue 80%, Patreon/itch/Gumroad ~90% minus processing; Steam's 25% is the one
that died. Payout floors: Roblox 30,000 *earned* Robux (~$105; purchased Robux
never cash out), VRChat 30,000 credits + 1.5%. What it needs that does not
exist: a creator earnings ledger separate from the wallet, cash-only funding of
payable unlocks (D4 flips), per-creator written agreements (Mastercard AN 5196),
KYC + W-9/W-8 (Stripe Connect's hosted tax onboarding is in preview and
**Connect is unavailable to an adult platform** — a payout rail would have to be
crypto or an adult-friendly processor), 1099-K thresholds (federal back to
$20k/200 after 2025; many states lower), refund/chargeback clawbacks against
creator balances, and the IP/previously-free policy Steam lacked. Bethesda's
sequence — curated and commissioned first, royalties to vetted creators years
later — is the cautious path, and it is why §5.6 restricts v1 to admin-owned
publications.

---

## 10. Gaps found on self-review (2026-10-13)

Things the first pass did not consider. Each names where it folds in.

### 10.1 Product

1. **Try-before-you-buy is only the opening line.** Every peer that sells an
   experience converts with a metered trial (Candy ~10–20 messages, CrushOn,
   Talkie gems). A trial needs a stamped *trial* copy plus a turn counter at
   the per-turn seam (§4.4), so it is not free. Decision D13: ship v1 with the
   greeting preview, measure the sheet's view→unlock rate, add a trial if it
   is poor.
2. **Discover ranking penalises a paid character.** The signals are chats
   started, usage events and reactions (§2.5); a paid character gets fewer of
   each and sinks, so it sells less. Either count unlocks as the chat signal
   or give paid characters a dedicated shelf / featured placement. D14.
3. **There is no "stop selling" state.** Today's only states are archived
   (page 404s, no cascade) and removed (tombstone + cascade). Taking a paid
   character off sale must not 404 a buyer's "Your unlocks" link or block a
   buyer's re-clone. Add an **unlisted / not-for-sale** state: hidden from
   browse and search, page reachable, no new unlocks, holders of a live unlock
   still pass the clone door (which today requires a live row). D15.
4. **A buyer who deletes their copy cannot get it back.**
   `findLineagesByCurrentCard` (`character-store.ts:487-497`) does not filter
   `deleted_at`, unlike the other lineage reads (`:399, :414, :447`), so the
   clone door's reuse lookup hands back the tombstoned lineage. Pre-existing
   for free characters; for a buyer it reads as "I paid and lost it". Fix in
   Phase 0 (Unity's rule: buyers can always re-download).
5. **Lorebooks do not travel.** Clone, remix and fork copy the card only; the
   publisher's bound lorebooks (`lorebook_character`) stay on their account,
   and only a file import carries an embedded `character_book`. A paid
   character whose behaviour depends on the admin's lorebook is sold
   incomplete. v1 rule: a paid character must be self-contained in the card
   (lore baked into the text or depth prompt) — an item on the admin pre-price
   checklist; publishing lorebooks is a feature of its own.
6. **The buyer pays twice, and must be told.** The unlock is one-time; every
   message still costs credits (or the user's own key for BYOK). The sheet says
   "Unlock once; messages cost as usual · works with your own key", or the
   first "why am I still charged" dispute arrives within a week.
7. **The admin could sell a remix of a user's free character.** H2 allows it,
   and the hero would read "remix of X by @user — $4.99". Refuse pricing a
   lineage that has a `character_remix` row (fold into D2).
8. **Subscription inclusion.** When the Premium tier ships (`pricing.md`),
   does it include paid characters? Decide now so the unlock table is the ONE
   ownership source the future entitlements layer reads, rather than a second
   grant path. Recommendation: unlocks stay separate purchases; a tier may
   discount, never include. D16.
9. **The seller is a person's account.** `source_user_id` is whoever pressed
   Publish; account deletion tombstones *all* of that user's publications
   (`character-publishing.md` §6), admin 2FA lockout freezes curation, and the
   byline shows a personal handle. Use a dedicated platform publisher account
   for paid characters. Consequence: the library ⋯ menu only prices the
   signed-in admin's own lineages, so the admin catalog page moves from Phase 2
   into Phase 1. D17.
10. **The guest Studio funnel paywalls after the prompt.** `/start/[id]?to=images`
    lets a guest write a prompt, sign in, and then meet the unlock sheet. Show
    the price before the composer, or route paid characters to `/c` instead.

### 10.2 Compliance and legal

11. **Screen verdict before sale.** Backfilled seq-1 versions carry
    `screen_verdict NULL` (curated, never machine-screened — migration 0032)
    and user versions may be `flag`. Selling unscreened or flagged adult
    content is exactly what a card-network monitor and AN 5196 look for. Rule:
    pricing requires the current version's verdict to be `allow`; run the
    publish screen on legacy rows first.
12. **Price changes have no audit row.** `priced_at` records when, not who or
    from what. Write an audit row (the `moderation_action` shape: actor,
    old→new price) — the legal-resilience plan's admin-audit item, and dispute
    evidence.
13. **"As described" conformity.** UK CRA 2015 ss.42–45 and the EU Digital
    Content Directive 2019/770 give remedies when digital content does not
    conform to its description. A character's behaviour depends on the model
    and settings the buyer picks (and on their own key for BYOK). Describe the
    product as *the card and the ability to chat with it on Char*, never a
    guaranteed experience; a model-specific promise is a conformity claim.
    Fold into §6.3.
14. **Receipt content.** The company's legal name and address (a Canadian
    corporation, `content-policy-legal-reference.md` §1.6), the price, and a tax
    line if any. Keep the template beside the deletion receipt.
15. **Purchase history is personal data.** No data-export feature exists in
    the app today; when one is built, unlocks belong in it. Until then the
    `/billing` list is the user's own view.
16. **Commercial adult-content classification.** Selling adult characters
    makes the commercial element explicit under UK OSA / Texas-style
    age-verification regimes. Not a new risk for the platform, but the sale
    strengthens the classification; noted, no action beyond the existing legal
    plan.

### 10.3 Engineering and operations

17. **Ledger labels.** `ledger-labels.ts` needs labels for
    `meta.kind = character_unlock` and `unlock_refund`, or the user's ledger
    shows an unlabeled row.
18. **Price-change race.** The unlock transaction reads `price_micro` under
    the wallet lock, but the admin PATCH takes no lock: a price raised between
    the sheet render and the click charges the new price silently. The client
    sends `expectedPriceMicro`; the server answers 409 `price_changed` on
    mismatch and the sheet re-renders.
19. **Chargeback revocation over-revokes.** "Every unlock after the disputed
    top-up" also catches unlocks a later, undisputed top-up funded. Acceptable
    for v1 (restorable from risk review); the exact rule needs the per-debit
    funding split that Phase 2 item 11 adds.
20. **Prices have no git source of truth.** Unlike the model catalog (encrypted
    YAML force-imported on deploy), `price_micro` lives only in Postgres; a
    backup restore is the only recovery. Acceptable; note it in
    `operations/backups.md`.
21. **The chunk strip must not break an internal reader.** Serve-time
    stripping leaves stored bytes untouched, so importers and re-encoders are
    safe; verify nothing reads the `chara` chunk from a *served* avatar. Any
    later "download my character" feature decides explicitly whether it ships
    the chunk.
22. **Visual fixtures.** `seed:visual` must seed a paid character, a buyer and
    a non-buyer; baselines are x86-only (a Mac cannot regenerate them), so the
    new rows are generated in CI.

## 11. Sources

Codebase: every `file:line` above was read on 2026-10-13 on `main`
(`4a9826958`). Platform and legal sources (fetched 2026-10-13; third-party
pricing sites are marked as such — official pages for Chub, SpicyChat, CrushOn,
Candy and Polybuzz were not retrievable):

- Character.AI c.ai+ — https://character.ai/plus · JanitorAI Janitor+ (third-party) — https://dreamgen.com/blog/articles/janitor-plus-explained · Replika lifetime SKU (third-party) — https://usagepricing.com/blueprint/replika · Talkie gems — https://www.talkie-ai.com/faq
- Steam paid mods 2015 — https://content2.uesp.net/wiki/Skyrim_Mod:Paid_Mods · https://studentbriefs.law.gwu.edu/gwipel/?p=1962 · https://www.techspot.com/community/topics/valve-kills-steams-paid-mods-feature-after-receiving-strong-criticism.212467/ · Creation Club / Verified Creators — https://en.uesp.net/wiki/Skyrim_Mod:Verified_Creations
- Unity Asset Store terms (licence, "all sales are final", deprecated assets) — https://unity.com/legal/as_terms · https://support.unity.com/hc/en-us/articles/4538645853460-Asset-Store-refund-policy · https://support.unity.com/hc/en-us/articles/205578109
- Roblox fees, DevEx (earned vs purchased Robux) — https://create.roblox.com/docs/marketplace/marketplace-fees-and-commissions · https://create.roblox.com/docs/production/monetization/developer-exchange · VRChat payouts — https://creators.vrchat.com/economy/payout
- Steam gifting and chargeback restriction — https://help.steampowered.com/faqs/view/2C02-3563-B72F-F117 · https://help.steampowered.com/en/faqs/view/783F-5E0F-9834-22D2 · bundles — https://partner.steamgames.com/doc/store/application/bundles
- Stripe: fulfilment via webhooks — https://docs.stripe.com/checkout/fulfillment · idempotency — https://docs.stripe.com/api/idempotent_requests · entitlements — https://docs.stripe.com/billing/entitlements · dispute evidence — https://docs.stripe.com/api/disputes/evidence_object · dispute best practices — https://docs.stripe.com/disputes/best-practices · receipts — https://docs.stripe.com/receipts · restricted businesses — https://stripe.com/legal/restricted-businesses · Connect W-8/W-9 preview — https://docs.stripe.com/connect/connect-w8-w9-onboarding · 1099-K — https://docs.stripe.com/connect/1099-K.md
- Google paywalled-content structured data — https://developers.google.com/search/docs/appearance/structured-data/paywalled-content · Cloudflare cache and cookies — https://developers.cloudflare.com/cache/troubleshooting/investigating-uncached-responses/ · OWASP logging — https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html
- EU CRD 2011/83 Art. 16(m), 8(2), 8(7), 14(4) — https://www.legislation.gov.uk/eudr/2011/83/article/16 · https://www.legislation.gov.uk/eudr/2011/83/article/8 · Omnibus 2019/2161 changes — https://www.fieldfisher.com/en/insights/changes-to-eu-consumer-law-omnibus-directive · https://www.taylorwessing.com/en/interface/2022/the-year-ahead-i/omnibuses-and-cancellation-buttons-consumer-protection-e-commerce
- UK CCR 2013 reg. 37 — https://www.legislation.gov.uk/uksi/2013/3134/regulation/37 · CRA 2015 digital content remedies — https://www.legislation.gov.uk/ukpga/2015/15/part/1/chapter/3
- California AB 2426 — https://www.greenbergglusker.com/publications/new-california-law-ab-2426-licensing-disclosures-for-digital-goods · https://www.cooley.com/news/insight/2024/2024-10-01-new-california-law-requires-disclosures-for-selling-online-digital-goods · DFPI closed-loop stored value — https://dfpi.ca.gov/rules-enforcement/laws-and-regulations/opinion-letters-by-law-subject/video-game-digital-assets/
- Japan SCTA — https://www.japaneselawtranslation.go.jp/ja/laws/view/2065/en · https://stripe.com/resources/more/specified-commercial-transactions-act-japan · Korea E-Commerce Act Art. 17 — https://elaw.klri.re.kr/kor_service/lawViewMultiContent.do?hseq=38513
- EU OSS — https://vat-one-stop-shop.ec.europa.eu/index_en · UK non-established VAT (secondary) — https://quaderno.io/guides/united-kingdom/vat/registration/
- Adult processing: Visa VIRP — https://ccbill.com/doc/visa-integrity-risk-program-virp · Mastercard AN 5196 — https://adultbizlaw.com/2021/04/27/mastercards-new-rules-the-details-for-paysite-and-platform-owners-operators/ · NOWPayments adult — https://nowpayments.io/blog/adult-industry-anonymous · promo abuse — https://www.chargeback.io/blog/promo-abuse
- Internal: `docs/operations/content-policy-legal-reference.md` §1.6, §4; `docs/operations/stripe-survival-plan.md` §2, §9; `docs/roadmap/monetization/tier-subscription-planning.md` §13–14; `docs/features/character-publishing.md`; `docs/features/character-remix.md`; `docs/features/community-forks-comments.md`; `docs/architecture/community.md` §3.1, §5, §8, §10.4.

**Low-confidence / unverified:** the verbatim amended Art. 16(m); whether
CCBill/Segpay/Epoch/Verotel underwrite AI-companion chat; ASC 606 breakage
treatment; Roblox off-sale item behaviour; every third-party pricing figure.
