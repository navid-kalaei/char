# Community layer — technical architecture (the contract)

Status: **BUILT — the whole program shipped (slices 0–8, 2026-07-25 → 2026-07-28).**
This file stays as the cross-cutting *contract* and the decision record behind
it; **for how any shipped piece actually works, read its graduated doc**
(§0 below is the map). Keep it accurate when a later change amends a decision —
it is where the "why" lives — but do not treat it as the description of the
running system. The execution order and per-slice checklists live in [`plan.md`](../archive/community/plan.md).
Product scope and UX truth: [`../../DESIGN-BRIEF-COMMUNITY.md`](../archive/design/design-brief-community.md)
(epics A–J + resolved product decisions 1–20). Wireframes: Claude Design project
`c180029b-17a7-4723-8a29-1c993d599cef` (eight `* Wireframes.dc.html` files at
the project root — verified file map + retrieval instructions in
[`plan.md`](../archive/community/plan.md) §Wireframes; note `list_projects` won't show the project,
use `get_file` with the id).

When a slice ships, its portion of this doc graduates into `docs/architecture/`
and `docs/features/`. Every section has now graduated:

## 0. Where each section lives now (graduation map)

| This doc's § | Shipped in | Current-truth doc |
| --- | --- | --- |
| §2 identity, handles | 1a | [`../../features/community-profile.md`](../features/community-profile.md) |
| §7 public-page template, `/u/[handle]` | 1b | [`../../features/community-profile.md`](../features/community-profile.md) |
| §3.3 image storage, §10.2 provenance, §11.1 generator | 2a–2c | [`../../features/image-studio.md`](../features/image-studio.md) · [`image-generator.md`](../archive/community/image-generator.md) |
| §3.4 personas, §10.1 screen, §10.2 avatar gate | 3a | [`../../features/persona-publishing.md`](../features/persona-publishing.md) · [`../../architecture/publish-screen.md`](./publish-screen.md) |
| §4 shared social tables, §9 anti-abuse | 3b | [`../../features/community-social.md`](../features/community-social.md) |
| §3.2 chats, §10.1 chunked screen | 4a | [`../../architecture/publish-screen.md`](./publish-screen.md) |
| forks + `Comments` | 4b | [`../../features/community-forks-comments.md`](../features/community-forks-comments.md) |
| §3.1 characters, versions | 5a | [`../../features/character-publishing.md`](../features/character-publishing.md) |
| §3.1 remix + the H2 gate | 5b | [`../../features/character-remix.md`](../features/character-remix.md) |
| §3.3 image publishing, §10.3, §10.4 offer | 5c | [`../../features/character-gallery.md`](../features/character-gallery.md) |
| §4 favorites + `entity_view` | 6a | [`../../features/community-favorites-and-views.md`](../features/community-favorites-and-views.md) |
| §4 notifications | 6b | [`../../features/community-inbox.md`](../features/community-inbox.md) |
| browse surfaces, tags | 6c | [`../../features/community-browse.md`](../features/community-browse.md) |
| §5 removal & cascade matrix, §10.4 SLA | 7a–7b | [`../../features/community-moderation.md`](../features/community-moderation.md) · [`../../operations/moderation-runbook.md`](../operations/moderation-runbook.md) |
| §6 `ShareSheet`, §7.1 slug emission, §8 OG + sitemap | 8 | [`../../features/community-share-and-og.md`](../features/community-share-and-og.md) |
| §8 gate matrix (runtime-verified rows) | all | [`../../architecture/auth.md`](./auth.md) §13 |
| the shell / nav mounts | 6b–8 | [`../../architecture/app-shell-and-navigation.md`](./app-shell-and-navigation.md) |

---

## 1. Principles (why the schema looks like this)

1. **Publishing is the one sanctioned crossing of per-user isolation.** All
   public visibility flows through `published_*` tables — a snapshot-copy at
   publish time, never a flag on private rows. Private tables stay strictly
   `userId`-scoped; public tables are readable by anyone (including logged-out)
   and writable only by their publisher/admin paths. No query ever joins a
   visitor into another user's private tables.
2. **Published content is immutable; presentation is editable.** Transcripts,
   character versions, persona versions freeze at publish. Title/description/
   tags stay editable (brief decision 20). This reuses the codebase's existing
   snapshot idiom: `character_card` is already content-addressed + immutable,
   and `published_character` already survives its publisher's deletion.
3. **Deletion = tombstone, never row deletion.** Every `published_*` table has
   `removed_at` + `removed_kind`; rows are never physically deleted (chains —
   forks, remixes, continuations, lineage — must keep their trail). Attribution
   flattens to "deleted user" when the publisher's account is gone.
4. **Closed sets are discriminated unions** (fragility rule 5). Target kinds,
   removal kinds, report reasons, notification kinds, reaction emoji — each is
   ONE union in `src/lib/community/types.ts` with `assertNever` switches, so a
   later slice adding a variant surfaces every touchpoint as a compile error.
5. **Instant publish, report-driven moderation** (decision 10). No approval
   queue. The report/tombstone plumbing therefore ships *with the first public
   UGC*, even though the admin queue UI (Epic J) ships last.

## 2. Identity — permanent @handle + display name (Epic D)

The `user` table is Better-Auth-owned; app columns are added by plain SQL
migration (precedent: `0001_user_stat_columns.sql`) and kept in sync by hand in
the `src/db/schema/auth.ts` type mirror.

New app columns on `user`:

| column | type | notes |
| --- | --- | --- |
| `handle` | `text` nullable | permanent once set; `NULL` = not yet chosen |
| `bio` | `text` nullable | ~160 chars, zod-capped |
| `bio_link` | `text` nullable | one URL, zod-validated |

- Unique index on `lower(handle)`. Handle syntax: one zod schema in
  `src/lib/community/validators.ts` (client-safe seam, rule 11) — proposal:
  `^[a-z0-9_]{3,20}$`, lowercase-normalized, reserved-word denylist (`admin`,
  `anonymous`, `deleted`, route names…).
- **Display name = the existing `user.name`** (Better Auth, already changeable).
  No new column. Attribution always renders the pair "*name* @handle".
- **Immutability**: handle is written by exactly one route whose UPDATE has
  `WHERE handle IS NULL` (atomic set-once; same posture as the birthdate
  immutability hook). No rename path exists, anywhere, including admin.
- **Existing users**: handle-missing joins the onboarding gate —
  `needsOnboarding()` extends to `handle IS NULL`, so enforcement inherits the
  existing four gate mounts (no new gate plumbing; see §8).
- **Profile page** `/u/[handle]` shows only `published_*` content. Bio is
  reportable UGC (target kind `bio`, target id = userId). **Bio UI ships in
  slice 3 with the report plumbing** (decided 2026-07-26) — the columns land
  dormant with the slice-1 migration, but a public bio must never exist
  before it is reportable (§1.5).

## 3. Content model — the four publishable types

### 3.1 Characters (Epic A + H; extends the existing catalog)

`published_character` already exists (Discover catalog: `public_id`, `card_id`,
`source_user_id`, `source_lineage_id`, `tags_override`, `archived_at`). It
becomes the user-facing publish target too:

- **New columns**: `removed_at bigint` + `removed_kind text` (tombstone),
  `featured_at bigint` (admin curation becomes the *Featured* editorial layer,
  decision 10), denormalized counters `chat_started_count`, `view_count`.
- **New table `published_character_version`** — append-only:
  `(public_id, seq, card_id, published_at)`, PK `(public_id, seq)`.
  `published_character.card_id` stays = the latest version's `card_id`.
  Every version is chattable (decision 18); stats aggregate at character level.
  *Built 5a — three additive deltas, recorded here because they are contract:*
  `published_character.current_seq` (the atomic `current_seq + 1` UPDATE is what
  serializes concurrent republishes — the `published_persona` pattern; MAX(seq)
  races, and `card_id` can't stand in because a revert republishes bytes the
  character already had); `published_character_version.screen_verdict` allow|flag,
  NULLABLE only for the backfilled seq-1 rows (curated, never machine-screened —
  §10.2 grandfathering, said honestly instead of claiming an "allow" nobody
  produced); and an index on `card_id`, because the gate below asks its question
  by card, not by public id.
- **The B1 predicate lives here** (§3.2's "character must be public"): "is this
  card ANY published version of a live character", i.e. join
  `published_character_version` → `published_character` on
  `archived_at IS NULL AND removed_at IS NULL`. 5a single-sourced it as
  `publishedCharacterForCard()`; THREE call sites share it (the chat-publish
  gate, its UX twin, and the public-avatar gate — old versions stay chattable and
  the timeline renders their avatars, so that one widened too). Matching the
  CURRENT `card_id` instead is wrong the moment versions exist: a fork pins the
  card its story was written against (decision 4), and any chat one version
  behind pins an older card. The refusal that must survive: a card that was NEVER
  published still fails.
- **A parent row with no version row is an invalid state** the app never
  produces — every publish appends one, and the 5a migration backfilled the
  legacy catalog. Anything seeding a `published_character` row (fixtures, manual
  SQL) must write its version row too, or the gate above cannot see it.
  Version bytes are the existing immutable `character_card` rows — publishing a
  version copies nothing, it pins a `card_id`.
- **`allow_image_generation` (studio slice 4, migration 0046)** — creator
  opt-in "anyone may generate images of this character in the Studio", a
  boolean on the CATALOG row (default false; survives republish; gates the
  studio's browse surfaces AND — since 2026-08-12 — a **holder's image
  publications** onto the character's gallery: `publishImage` refuses
  `images_not_allowed` (403) when the publisher landed via the card-match hop
  and the flag is off; the creator's own publications are never gated, and
  private generation on existing clones is untouched. The two-hop landing +
  the per-hop `imagesAllowed` live in `publicCharacterForLineage`
  (`published-images.ts`) — never a second hand-rolled check. Gates
  cloneability never. Contract change to the
  publish body: `CharacterPublishSchema` carries the one client-authored
  field, optional `allowImageGeneration` — **sticky** (absent = keep the
  current value, so the admin door and idempotent syncs never reset it), and
  a same-bytes republish with a DIFFERING flag is a successful flag-only
  flip inside `publishCharacter`'s short-circuit (no version row, no §10.1
  re-screen), not a 409 `no_changes`. See
  [`../studio/architecture.md`](./studio.md) for the browse
  surfaces + silent-clone mechanic.
- **Migration story for existing rows** (brief engineering note): each existing
  catalog row gets `published_character_version` seq 1 = its current `card_id`;
  creator attribution = `source_user_id` (already recorded). Rows whose source
  user lacks a handle render attribution from display name until the user picks
  one. `archived_at` (admin unpublish) is **retired as an action** (decided
  2026-07-25): user-published characters are irreversible; admin removal goes
  through moderation (`removed_*`); already-archived rows stay hidden forever.
  Keep `archived_at` honored in reads (`live = archived_at IS NULL AND removed_at IS NULL`).
- **Remix (Epic H)**: new table `character_remix` —
  `(lineage_id PK, source_public_id, source_version_seq, at)` — stamped at
  remix time on the remixer's private lineage, permanent, pins the source
  version. When the remix is published, the published row exposes provenance by
  joining through this table (no copy). Lineage display (H4) and family stats
  (H5) are recursive reads over `character_remix` × `published_character`.
  Distinctness gate (H2, revised 2026-09-15: the card's `body_hash` — content +
  portrait, name stripped — must not match ANY live published version; a hit on
  the remix's own source is `remix_not_distinct`, otherwise `already_public`) is
  a publish-time server check, not a constraint. The name is not an axis. An
  untouched remix is reused rather than minted twice; a self-remix is refused.
  *Built 5b — three deltas the implementation forced, recorded here because they
  are contract:* (a) the join `published_character.source_lineage_id =
  character_remix.lineage_id` needs its own index — the catalog's unique index
  leads with `source_user_id` and cannot serve a lineage-only lookup, so without
  it every badge/shelf/family read seq-scans the catalog. (b) **A remix INHERITS
  its pinned source version's avatar for the §10.2 gate**: those bytes are in the
  platform-generated set and were screened when the original published them, and
  the `character_remix` row is the entitlement. Owner-scoping still applies to
  every other avatar — that check, not set membership, is what refuses a
  re-uploaded download — but without the inheritance a remixer is told their
  avatar "wasn't generated on Char" (untrue) and the H2 duplication case is
  unreachable for exactly the remixes it was designed for. (c) 5a's
  already-public refusal is **skipped when the card is live under the remix's OWN
  source**: it fired before H2 and told the user to "edit it and remix", which is
  what they just did — H2 is that state's refusal, and unlike the other it can be
  resolved inline. Family stats count only LIVE PUBLISHED descendants (no private
  remix counter — unlike `fork_count`, nothing leaks about private work).

### 3.2 Chats (Epic B)

- **`published_chat`**: `id` (public id), `source_chat_id` (no FK — survives
  source deletion; also the "Published ✓" badge join for the owner),
  `publisher_user_id` (nullable → "deleted user"), `anonymous boolean`
  (decision 1; anonymous rows never join to profile pages), `title`,
  `description` (both editable post-publish), `character_public_id` +
  `character_card_id` (pinned version), `persona_public_id` +
  `persona_version_seq` (pinned persona version, §3.4), `fork_of_published_chat_id`
  + `fork_point_seq` (nullable — provenance stamped from the source chat's fork
  columns; drives Continuations), `view_count`, `fork_count` (denormalized),
  `published_at`, `removed_at`, `removed_kind`.
- **`published_chat_message`**: `(published_chat_id, seq, role, content)`,
  PK `(published_chat_id, seq)`, FK CASCADE to `published_chat`. A frozen COPY
  of the visible transcript at publish time (hidden messages and non-selected
  swipes excluded) — the live chat stays private and editable. Messages are
  reaction targets (kind `chat_message`, target id = `publishedChatId:seq`).
  *Built 4a — additive deltas from the column list above, with rationale:*
  `published_chat` also stores `character_name` (frozen display name — the
  header must survive catalog rename/removal without parsing card JSONB per
  view), `message_count` (transcript is immutable, so lists never COUNT the
  message table) and `screen_verdict` allow|flag (the §10.1 allow-and-flag
  trail, same posture as `published_persona_version.screen_verdict`; a title/
  description edit re-screens and can only worsen it). Frozen `seq` is
  renumbered dense 1-based (source seqs have hidden-message gaps); frozen
  `content` has `{{char}}`/`{{user}}` macros RENDERED (readers have no live
  template context). The persona pin is the publisher's ACTIVE persona at
  publish time (chats don't record which persona spoke historically).
  *2026-09-18 — the persona became OPTIONAL.* `persona_public_id` +
  `persona_version_seq` are nullable (CHECK: both or neither) and the row
  gained **`speaker_name`** (frozen, the `character_name` posture): the ONE
  label the page renders for the user's turns and what `{{user}}` rendered to.
  The rule (`speakerNameFor` in `published-chats.ts`): persona name when a
  persona is active (pinned only when it has a LIVE public page); otherwise the
  account first name via `resolveUserName` on an attributed story, and the
  generic `ANONYMOUS_SPEAKER` ("You") on an anonymous one — the account name is
  exactly what anonymity hides (ToS §5). The chip links to `/p/` only when
  pinned AND attributed; every other case is the unlinked snapshot.
- **Fork (B3)**: private `chat` gains nullable columns
  `forked_from_published_chat_id` + `forked_from_seq`. Forking copies
  `published_chat_message` rows up to the branch point into a new private
  `chat` + `chat_message` rows, pins `characterId` to the published chat's
  `character_card_id` (decision 4), and bumps `fork_count`. A later publish of
  that chat stamps `fork_of_*` from these columns → Continuations.
  *Built 4b — two clarifications the implementation forced, both recorded here
  because they are contract, not detail:* the "character must be public" gate
  matches the CATALOG IDENTITY (`character_public_id`), never the pinned card —
  matching the card would make a fork impossible the moment the creator published
  a new version, which is precisely the case version pinning exists to serve. And
  because chat resolves cards from the caller's own account, the fork must
  materialise the forker's own pointer + lineage AT the pinned card (reuse-or-
  create, the `clonePublicCharacter` rule); pinning a `card_id` the forker has no
  entitlement to would 404 in the room. `fork_count` counts private forks too
  (it answers "did anyone take this somewhere"); Continuations lists only the
  published ones, anonymous forks INCLUDED but handle-less — the shelf is a
  content chain (§1.3), not an identity join like the profile/persona shelves.
- **Publish gate (B1)**: character must be public; enforced server-side in the
  publish route. *Revised 2026-09-18:* the persona half of the gate is GONE
  (persona optional, see §3.2's `speaker_name`), and a still-private character
  is published **in the same request** when the body carries
  `publishCharacter: { allowImageGeneration }` — `publishChat` runs the cheap
  chat gates (ownership, one-publication, empty, screen budget) FIRST, then
  `publishCharacter` (the user door: avatar gate ON, its own screen + version
  row, permanent), then the chat screen + insert. A character-side refusal is
  `422 character_publish_failed` with the inner code (`avatar_not_generated`,
  `remix_not_distinct` + its `distinctness` payload, …) and NOTHING written for
  the chat; the modal routes the two resolvable ones to the shared character
  flow's gate step (`entry` prop), never to a second confirm. The UX is ONE
  modal: consequence line + studio opt-in for the character, anonymous toggle,
  one button. A chat that can't be published at all (older snapshot, deleted
  character) is a disabled ⋯ row carrying the reason.

### 3.3 Images (Epics C2, F) — generator ships IN-PROGRAM

**There is no in-app image generator today** (only avatar upload/serving;
`scripts/novita-image.mjs` is a dev tool). C2 is generated-only by decision 15
— and the provenance gate (§10) extends that to avatars — so the generator
ships as its own slice *inside this program* (decided 2026-07-25), before
character publishing. It needs a design pass of its own (model roster,
metering on the billing spine, the at-generation `explicit` flag + screen):

- **`generated_image`** (private): id, `user_id`, subject columns
  `character_lineage_id` + `persona_id` (both nullable, exactly one set —
  generation is always rooted in a character or, for persona-avatar
  generation, a persona; §10.2), content **hash** (the R2 key — see storage
  below), `explicit boolean`
  (stamped at generation, decision 15), screen verdict, prompt metadata,
  `created_at`. Two prompts (migration 0094, VT-100): `prompt` is what the
  renderer and the screen saw (anchored, or the studio's composed
  `image_prompt`) and stays server-side; `user_prompt` is the words the user
  typed, the ONLY prompt the owner's library, viewer and "reuse this prompt"
  get (`GeneratedImageView.prompt`). NULL when there were none (a portrait
  written from the card) — the viewer then shows no prompt at all. A chat
  anchor (migration 0096): `chat_id` (FK chat, SET NULL on delete) +
  `anchor_index` — the chat and the message index a chat-image-mode result
  card sits under. `POST /api/images` takes it as `anchor: { chatRef,
  afterIndex }` (chat resolved userId-scoped, else 404), the list serves it as
  `GeneratedImageView.anchor`, and the chat page rebuilds its in-thread cards
  from it on reload (before 0096 a card was session-only React state). NULL
  for every other origin. The hash column doubles as the **provenance registry** the
  publish gate checks (§10).
- **Storage (decided 2026-07-25): generated/published image bytes live in
  Cloudflare R2, NOT Postgres.** Key = content hash (dedup free); bucket
  private; Postgres rows are the source of truth/recovery index, R2 is dumb
  blobs. **Character avatars live in the same blob store** under their own key
  (`<hash>.avatar`, moved out of the old `character_avatar` `bytea` table
  2026-10 — the creator made every avatar a MB-scale render, ~12 GB of
  Postgres; design: `docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md`).
  Persona avatars stay in Postgres `bytea` (bytes, not megabytes). Serving: one app route (`/img/[hash]`) behind the
  Cloudflare CDN — the route is the authorization choke point (owner-only for
  private, public for published, 404 on `removed_at`/hidden) with long cache
  headers but a bounded TTL (~24 h). `?tile=1` (2026-09-03) serves the ~40 KB
  WebP derivative written beside the master at delivery (`lib/images/derivatives.ts`,
  key `<hash>.tile`) through the SAME branches, master fallback when absent —
  what every grid/picker tile fetches. `?view=1` (2026-10-18) is the same
  contract for the 1200 px-long-edge WebP (`<hash>.view`, 55–109 KB measured
  for a 1248×1824 master) that open views (lightbox, viewer, `/i`) fetch; both
  flags set → the tile. Downloads, OG and the avatar crossover stay on the
  master. **The master is a full-size WebP q95 since 2026-10-27**
  (`encodeMaster`, `MASTER_CONTENT_TYPE`; ~7 % of the PNG it replaced). Its
  KEY is the identity: sha256 of the bytes delivered — the stored WebP for
  anything delivered since, the original PNG for the objects that were
  re-encoded in place that day (prod had no image store yet; the local dir
  was the only one). So a reader NEVER recomputes a key from stored bytes:
  OG passes the row's hash to the §10.2 lookup, and the crossover copies
  under the image's hash (`putAvatar(bytes, key)`). Removal purges and deletes all three
  objects — ONE list, `imageObjectKeys` in `blobs.ts`, mirrored as URLs by
  `purge.ts` (the edge caches by full URL). Note a fallback is cached UNDER
  the derivative URL (private 1 h / public 24 h), so a later backfill for old
  images shows up only after that TTL or a purge.

  **Serving tiers and cache policies, per route and flag** (requirement
  `docs/roadmap/engineering/image-derivatives-webp-2026-10-18.md` §3; the
  avatar routes gained `?s=` the same week). Every flag changes only WHICH
  object streams — the authorization branch, the 404 family and `nosniff` are
  identical per route; `Content-Type` always follows the object actually
  served (derivative or master — all WebP since 2026-10-27); a missing derivative is the normal
  pre-backfill state and is never reported, a missing master is
  (`images.serve` / `avatars.serve`, once per request).

  | route | flag → object | fallback | Cache-Control |
  | --- | --- | --- | --- |
  | `/img/<hash>` (proxy-public; authorizes per image) | bare → `<hash>` master; `?tile=1` → `.tile`; `?view=1` → `.view`; both → tile | master, labelled `image/webp` (`MASTER_CONTENT_TYPE`) | owner branch `private, max-age=3600` + `Vary: Cookie`; public branches (profile avatar, live publication) `public, max-age=86400` — unchanged by the flag, so a fallback is bounded under the tier URL |
  | `/api/avatars/<cardId>` (`withUser`) | bare → `<hash>.avatar`; `?s=160` → `.avatar160`; `?s=400` → `.avatar400`; `?s=1200` → `.avatar1200`; any other `s` → master | master, `image/webp` | `private, max-age=31536000, immutable` + `Vary: Cookie` when the object REQUESTED was served (cardId = sha256(card + avatarHash), so the bytes can never change under the URL); **`private, max-age=3600`** when a size was requested but the master was served, so the backfill can reach that browser (§4.7 pitfall 1) |
  | `/api/public-avatars/<cardId>` (proxy-public; `isCardPublished` per request) | same `?s=` contract | master, `image/webp` | `public, max-age=86400` for EVERY case — bounded so an un-publish falls out of browser + edge caches; never immutable |

  Which tier a surface requests is the consumer's job, by its CSS box: open
  views → `viewUrl`; grids/strips → `tileUrl`; avatar peeks (≤ 80 css px) →
  `avatarSized(path, 160)`; card/tile avatars (≤ ~300 css px) → `…400`; the
  Discover spotlight, the `/c/` hero + phone banner and the chat art headers
  (400–600 css px) → `…1200` (the avatar VIEW tier, 2026-10-19); lightboxes
  of an avatar, downloads, email (mail clients cannot take WebP), OG and the
  publish screen → the master. The per-surface table is the
  prompts file's §Leftovers › Prompts 2 and 4. The edge cache key includes
  the query string and the two routes are not edge-cached today — both
  measured and recorded in `docs/operations/cloudflare.md` § Cache.
  Ops: R2 creds in the env contract
  (`check:env`), local dev via MinIO or a dev bucket, no nightly blob dump
  (R2 durability + DB index is the recovery story — note in backups doc).
- **`published_image`**: `id`, `source_image_id`, `publisher_user_id`
  (nullable), `character_public_id`, `explicit boolean` (copied),
  `hidden_by_character_creator boolean` (A4 curation, decision 19 — hides from
  the character page only; gallery/profile unaffected), `view_count`,
  `published_at`, `removed_at`, `removed_kind`.
  *Built slice 5c (migration 0034), with four additive deltas recorded here:*
  - *`publisher_user_id` is **NOT NULL** — images are always attributed in v1
    (no anonymous toggle, character wireframe §05), and account deletion
    tombstones the row like every other `published_*` table rather than
    nulling attribution;*
  - *`hash` is stored, so serving, the CDN purge and the unreferenced-blob
    check never need the private `generated_image` row — which §10.3 lets the
    publisher delete out from under the publication;*
  - *`screen_verdict` (allow|flag) is COPIED from the generation-time screen —
    publishing an image runs no screen of its own (§10.1: images are judged at
    generation), and the slice-7 queue still needs the trail;*
  - *`source_character_lineage_id`, so the studio can show per-image published
    state without joining back through the catalog.*
  *Uniqueness: one publication per `source_image_id`, forever — a tombstoned
  one 409s on republish (the published_chat permanence rule). Which PUBLIC
  character an image lands on is resolved server-side from the image's subject
  lineage — the publisher's own live publication if they have one, else
  `publishedCharacterForCard(lineage.currentCardId)` — which is what lets a
  HOLDER publish to someone else's character page (wireframe §04's
  "published by @…"). The client never names a target page.*
  *There is no `/i/[id]` route: the lightbox is a VIEW of the character page
  (`/c/[id]?img=<publishedImageId>`), so it inherits that page's gates,
  tombstone posture and slug canonicalisation and adds no public path.*

### 3.4 Personas (Epic I)

Personas gain publishing with **compulsory versioning** (decision 3). The
private `persona` table stays mutable; versions are snapshotted into the
published tables (personas have no content-addressed store, so unlike
characters the version copies its bytes):

- **`published_persona`**: `public_id`, `source_user_id` (nullable),
  `source_persona_id` (no FK), `current_seq`, `published_at`, `removed_at`,
  `removed_kind`. Unique on `(source_user_id, source_persona_id)` — republish
  appends a version, never a new public identity.
- **`published_persona_version`**: `(public_id, seq, name, description,
  avatar_blob, screen_verdict, published_at)`, PK `(public_id, seq)`,
  append-only, immutable. (`screen_verdict` added at build time, slice 3a:
  the §10.1 allow|flag stored where the screened content lives, so the slice-7
  queue can find allow-and-flag publishes — refuse never creates a row.)
  Published chats MAY pin `(persona_public_id, persona_version_seq)` (nullable
  since 2026-09-18 — a story needs no persona; the name is frozen as
  `published_chat.speaker_name`); when pinned, version rows survive tombstoning,
  so anonymous chats and tombstoned personas still render the unlinked
  name+avatar snapshot (B1 anonymity tension) with zero extra snapshot storage.
- **"Use this persona" (idempotent copy)**: private `persona` gains nullable
  `based_on_public_id` + `based_on_seq`. Provenance is the dedup (decision in
  brief): the CTA's state = does the viewer already have a persona with this
  `based_on_public_id`. Upstream updates compare `based_on_seq` to
  `current_seq` and *offer*, never push.

## 4. Shared social tables (polymorphic, one union)

`CommunityTargetKind` (in `src/lib/community/types.ts`) =
`"character" | "chat" | "image" | "persona" | "chat_message" | "comment" | "bio"`.
Target ids are the public ids (`chat_message` uses `publishedChatId:seq`).
Which kinds each feature accepts is a per-feature subset union derived from the
master (rule 5) — reactions: character/persona/image/chat_message; comments:
character/chat/image; favorites: character/chat/image; reports: all seven.

| table | columns | notes |
| --- | --- | --- |
| `reaction` | `(target_kind, target_id, emoji, user_id, at)` PK all-but-at | counts-only reads (decision 17): `COUNT(*) GROUP BY emoji` + the viewer's own rows. Emoji = closed union, **re-pinned 2026-09-27** to familiar emotion emoji in two groups (`types.ts`): **general** `❤️ 😂 😮 😢 😶` (love · funny · wow · sad · speechless) on every target, and **negative** `😡 🤬` (angry · furious) on `chat_message` ONLY — a reader reacts to the story, while a character, persona or image never collects an angry face. The CHECK encodes both rules (`emoji IN (general) OR (target_kind = 'chat_message' AND emoji IN (negative))`), and zod refines the same rule through `reactionsFor(kind)`. Negatives never count as loved — story totals and message highlights filter to the general group, every JS total goes through `lovedTotal` — and never notify. Every other "Most loved"/Trending/profile count runs an unfiltered `COUNT(*)`, which is correct ONLY because the CHECK keeps negatives off those kinds; `reaction-palette.test.ts` fails if `reactionsFor` widens. The heart is stored WITH its U+FE0F variation selector — import the constants, never retype a glyph. Migration `0093_reaction_emotion_emoji` dropped every earlier row (no customers; the hi-fi placeholder set `♥ ✧ ★ ✿ ♪ ☾ ✦` from 0039 had no meaning-preserving map). Public totals render through `ReactionCount` (outline heart icon), never a typed glyph. Index `(target_kind, target_id)`. |
| `comment` | `id, target_kind, target_id, user_id (nullable), body, parent_id (nullable, one level max — server-enforced), created_at, removed_at, removed_kind` | shared component mounts on character page, published chat, lightbox (decision 11). No reactions on comments v1. *Built 4b: the component is a SERVER component (comment text is the §8.1 indexable long tail; a client-fetched thread is invisible to crawlers), so the Top/New tab is a `?c=` link and only composer/reply/delete are client islands. "Top" = reply count, since v1 has no reactions to rank by. The one-level rule is enforced in `comments.ts` — a CHECK cannot express "my parent's parent is null", and a third level would live in the table while never rendering. A tombstoned comment keeps its slot (its replies need an anchor, and a moderation removal must stay visible) with `body` projected out of the read entirely.* |
| `favorite` | `(user_id, target_kind, target_id, at)` PK first three | fully private (Epic G): no counts exposed anywhere, no notifications. Reads are `user_id`-scoped like any private table. |
| `content_report` | `id, target_kind, target_id, reporter_user_id, reason, note, created_at, resolved_at, resolved_by, resolution` | `reason` = closed union (`underage`, `nonconsensual`, `harassment`, `spam`, `other`). Queue groups by `(target_kind, target_id)` (J2: one row per item). |
| `moderation_action` | `id, admin_user_id, action, target_kind, target_id, reason, cascade jsonb, at` | the J audit log. `cascade` lists every id removed/flagged by the one action (J3). `action` union: `dismiss`, `remove`, `ban`. *Built 7a (migration 0038), two recorded readings: (1) `target_kind` is `MODERATION_TARGET_KINDS` = the master union **plus `account`** — a ban's target is a USER, and none of the seven content kinds can honestly name one; (2) `reason` is the closed `REPORT_REASONS` category (CHECK-pinned), not free text — free text stays on the reports the action resolves. `cascade` is zod `CascadeAuditSchema` (validators.ts): `{removed, scrubbed, flagged, purgedUrls, resolvedReports}`, safeParsed on read (rule 4) — `resolvedReports` is J2's "which reports it resolved" (every action closes the open `content_report` rows on its whole cascade, incl. a removed chat's per-message reports). Rows are written ONLY for admin actions — an author delete or account deletion runs the same cascade executors but is not an admin act (its trail is `deleted_account_audit`).* |
| `notification` | `id, user_id, kind, target_kind, target_id, count, last_actor_user_id, last_actor_at, created_at, read_at` | aggregated (Epic E): unique `(user_id, kind, target_kind, target_id, read_at IS NULL)` — a repeat event bumps `count`/`last_actor_at` on the open row. `kind` union: `reacted`, `commented`, `forked`, `fork_published`, `remixed`, `remix_published`, `content_removed`, `character_updated` (§10 — new version published, sent to holders). No actor ids stored for `reacted` (decision 17). *Built 6b. One additive delta: **`last_actor_user_id`** (nullable) — "no actor ids for `reacted`" only means something if the other kinds DO name theirs ("@rin commented…"), and the wireframe's rows do. It is NULL for exactly two cases, both decided centrally in `notify()` rather than at any call site: `reacted`, and an ANONYMOUS publisher (a fork published anonymously must not out its author in the source author's inbox — §11 / ToS §5). The aggregation rule is the PARTIAL unique index itself, so no write path has to remember it; **reading is `/inbox`'s own render** (`markAllRead` after the list is read — 6a's view-counter posture), which is why there is no read endpoint and no new public path. `count` counts EVENTS, not people: with no actor id on a reaction there is nobody to de-duplicate by, so the copy says "3 new reactions", never "3 people". Slice 7a added a second delta: **`reason`** (nullable, CHECK over `REPORT_REASONS`) — §5's "reason category" on `content_removed`, chosen over a read-time join through `moderation_action.cascade` because the removed item is often a cascaded CHILD whose id lives inside some other target's jsonb (resolving that per inbox render means a GIN index and a containment probe to reconstruct one word). NULL for every other kind; `content_removed` also stores NO actor — naming the acting moderator in a user's inbox would disclose who moderates, decided centrally in `notify()` like the other two cases.* |

**View counting** (decision 6 assumes it; **decided 2026-07-25**): a view =
one `(viewer_hash, target)` per 24h, where `viewer_hash` = userId or salted IP
hash for logged-out; author self-views excluded. Implemented as a small dedupe table with a rolled-up counter column
on the target row; dedupe rows are prunable after the window.

## 5. Removal & cascade semantics (Epic J3, decisions 12/14)

`removed_kind` union: `author` | `moderation` | `account`. One shared helper
(`src/lib/community/removal.ts`) executes removals so the cascade matrix lives
in exactly one place:

| removed target | cascades (removed together) | scrubbed | auto-flagged into queue |
| --- | --- | --- | --- |
| image | its comments + reactions | — | — |
| chat | its message highlights (derived — vanish by query) | — | published forks ("parent removed") |
| character | its published images + featuring published chats | — | published remixes |
| persona (scrub-only) | — | persona chip flattens to neutral "User" | — |
| persona (scrub+cascade) | featuring published chats | chip flattens | — |
| account deletion | tombstone ALL the user's published content | attribution → "deleted user" (`publisher_user_id` NULL) | — |
| ban (J2) | = account-deletion tombstone treatment | same | — |

- Reactions/comments/favorites on a tombstoned target are retained rows but
  unreachable (reads filter `removed_at`); no need to delete them.
- Removed items vanish from all browse queries (`removed_at IS NULL` in every
  list read — enforce via one shared `liveOnly()` query helper per table, not
  ad-hoc WHERE clauses). Placeholders render only at direct URLs and chain rows.
- Each cascade = one `moderation_action` row + one `notification`
  (`content_removed`, with reason category) to the author.
- **Image removals also purge the CDN**: the removal helper calls the
  Cloudflare cache-purge API for the affected `/img/[hash]` URLs as part of
  the cascade (a takedown — critical for the 24 h SLA — must not survive in
  edge caches); the bounded route TTL is the backstop. Purged URLs are listed
  in the action's `cascade` audit field.
- Account deletion hooks the existing account-cleanup path (precedent: the
  prompt-lifecycle `deleteUserTaskRuns` hook).

*Built 7a (`src/lib/community/removal.ts` — the headless engine; the queue UI
is 7b). The recorded readings, each a deliberate decision:*

- *Auto-flagging, the audit row and the author notification fire on
  **moderation removals only** (the J3 principle is a moderation concept): an
  author deleting their own story says nothing about its forks, account
  deletion has no admin actor and nobody left to notify, and either would spam
  the queue. Author deletes and the account sweep run the SAME cascade
  executors, so the matrix itself can never fork.*
- *Cascaded rows inherit the ROOT's removal kind (the union has no fourth
  "collateral" variant — 5c's `tombstoneImagesForCharacter(kind)` set the
  precedent). Ban stays the 3c decision: the sweep is `account`; a violating
  ITEM is its own `moderation` removal, composed by 7b.*
- *The author-delete character path now cascades **featuring published chats**
  too (5c had only images); `deleteCharacterCard` calls the shared
  `cascadeRemovedCharacter` via a dynamic import (a static one closes the
  characters → removal → notifications → published-cards → characters cycle).*
- *Auto-flags go through `createReport` (the ONE report write path), reporter =
  the acting admin, reason `other`, note exactly `parent removed`.*
- *One notification per cascade, to the ROOT target's owner — cascaded
  children's owners are deliberately not notified (a character removal would
  otherwise fan out to every image publisher with a sentence about someone
  else's violation).*
- *Ban = `user.banned` + `banReason` + session-row deletion, and it is
  **immediate**: `getSession()` (current-user.ts — the one chokepoint every
  identity resolution flows through) re-reads `user.banned` per resolution, so
  Better Auth's ≤5-min signed cookie cache cannot keep a banned account signed
  in (a moderation lock that lags is a lock that lets the abuse continue). The
  cost is one single-column PK lookup on requests that already run many
  queries; the same read also kills a session whose user row was deleted
  mid-cache.*
- *`moderationRemove` covers **all seven report target kinds**: the four §5
  matrix rows plus `comment` (its own tombstone — the slot survives, the read
  layer already projects the body out), `bio` (a SCRUB — the columns clear;
  there is no tombstone shape and violating text must not be retained on a
  served row), and `chat_message` (resolves to its STORY — a frozen message
  can't be tombstoned individually — while the audit row and the author's
  notification keep the message-level target).*
- *`moderationDismiss` writes the audit row and closes the target's open
  reports (`resolution = 'dismissed'`), touching no content — deliberately no
  liveness check, so dismissing reports against an already-author-deleted
  target IS J2's auto-resolve state. Every remove/ban likewise closes the open
  reports across its whole cascade (`resolution = 'removed'`), so no report
  sits in the queue pointing at a stub.*
- *Slice **7b** is the queue UI over this engine and adds no removal semantics:
  `src/lib/community/moderation-queue.ts` is a READ-ONLY projection of
  `content_report` + `moderation_action`, and `POST /api/admin/moderation/actions`
  dispatches straight into `moderationDismiss` / `moderationRemove` / `banUser`.
  The queue RENDERS `resolved_*`; only this engine writes it. See
  `docs/features/community-moderation.md`.*
- *Per-table `liveOnly()` helpers are now exported by `published-catalog`,
  `published-chats`, `published-images` and `published-personas`; every list
  read and tombstone write filters through them, never an ad-hoc
  `removed_at IS NULL`. Discover's server-side search (2026-10-12,
  `discover/discover-search.ts`) carries the catalog's `liveOnly()` in its
  predicate AND its count, and its trigram index is partial on the same
  predicate — so a tombstoned or archived character leaves search in the same
  statement it leaves browse, with no cache window between them.*

## 6. Shared UI components (built by their first consuming slice)

`src/components/community/`: `AttributionChip` (name @handle pair; tombstone/
anonymous variants + the no-handle legacy fallback — display name only, §3.1),
`ReactionBar` (+ picker popover), `IrreversibilityModal`
(one shell, per-type copy — checkbox confirm), `Tombstone` (per-surface theme),
`Comments` (composer, top/new sort, report, removed placeholder), `ReportModal`
(closed reason list), `FavoriteStar`, `ShareSheet` (Copy link / X / Reddit /
Web Share API). One component, N mounts — never re-implemented per surface.
*All built. `ShareSheet` shipped in slice 8 with two recorded deviations —
it is its own button beside the ⋯ rather than an item inside it, and it offers no
Discord destination (there is no web share-intent URL for it); see
[`../../features/community-share-and-og.md`](../features/community-share-and-og.md).*

## 7. New routes & pages

Share targets use short one-letter namespaces (decided 2026-07-25 — reddit-style
`/x/` prefixes; a root-level `/[id]` was rejected: it collides with every
current/future top-level route and would invert the `PUBLIC_PATHS` allowlist
into "unknown root paths are public"):

| route | access | notes |
| --- | --- | --- |
| `/c/[id]` | **public** | Epic A character page (private creator stays `/characters/*`) + optional slug (§7.1) |
| `/u/[handle]` | **public** | Epic D profile (the handle IS the identity — no slug needed) |
| `/s/[id]` | **public** | Epic B2 read-only published chat ("s" = story; private room stays `/chat/[id]`) + optional slug from title (§7.1) |
| `/p/[id]` | **public** | Epic I persona page + optional slug (§7.1) |
| `/gallery` | **public** | Epic F (navigational, not a share target — full word). *Built 6c: additionally behind the `CHAR_GALLERY` launch flag (§11.3), enforced by the PAGE as a 404 — `PUBLIC_PATHS` is the public/private allowlist, not a feature-flag registry. The sidebar entry needs the flag AND 24 live images.* |
| `/t/[tag]` | **public** | cross-cutting 7 tag browse. *Built 6c: a tag has no table — the page filters the cached public catalog, and images ride their character's tags. Identity is `tagKey()` (lowercase, alphanumerics), so every spelling is one page and any other spelling 308s to it — §7.1's id-canonical posture applied to tags. NOT flag-gated: every tag chip on the platform links here.* |
| `/img/[hash]` | **public** (self-authorizing) | §3.3 image serving — per-image authz in the route: owner-only private, public published, 404 removed/hidden; `?tile=1` = the WebP tile through the same branches (PNG fallback) |
| `/favorites` | signed-in | Epic G |
| `/inbox` | signed-in | Epic E (bell popover + page) |
| `/admin/moderation` | admin (+2FA) | Epic J — `withAdmin`/`requireAdmin` only |

### 7.1 Human-readable URLs — decorative slug, id-canonical (decided)

The three content share targets (`/c/`, `/s/`, `/p/`) carry an optional
human-readable slug: `/c/[id]/[name-slug]`, implemented as an optional
catch-all segment (`[id]/[[...slug]]`). The pattern (Reddit/StackOverflow
style) — chosen over slug-as-identity because content names are deliberately
neither unique (H2 allows same-name remixes) nor immutable (decision 20):

- **The slug is a pure function of the name/title** (`slugify()`: NFKD →
  lowercase → non-alphanumerics to `-` → trim, cap ~60 chars). It is **never
  stored, never unique** — two characters named "Luna" share a slug and differ
  by id; there is no collision to prevent, no slug column, no rename/redirect
  table, and nothing to coordinate across replicas.
- **Resolution is by id only.** If the slug segment ≠ the current canonical
  slug (stale after rename, truncated, absent), the page issues
  `permanentRedirect()` to the canonical URL. Pages set `alternates.canonical`.
- **One URL builder** — `src/lib/community/urls.ts` exports `slugify()` +
  `characterUrl()`/`publishedChatUrl()`/`personaUrl()`; every internal link, OG
  card, share sheet, and sitemap entry goes through it, never a hand-built
  path (fragility rule 3). Routes accept slugs from slice 1 of their page;
  emitting them everywhere was slice 8. **Built: `npm run test:community-urls`
  (a static guard in `test:guards`) now enforces this — it found four bypasses
  that had accumulated across slices 3a–6c, each emitting a bare id where the
  builder emits the slugged canonical.**
- **Public ids are the uniqueness story, and they stay humane**: ~12 chars from
  an unambiguous alphabet (no `0/O/1/l`), generated randomly per replica with
  no coordination (32¹² ≈ 10¹⁸ space), arbitrated by the Postgres PK — a
  theoretical collision fails the INSERT and the publish path retries once
  with a fresh id. Same two-layer story as handles (`lower(handle)` unique
  index + atomic `WHERE handle IS NULL` claim): random generation + DB unique
  constraint, nothing else.

*Extended INWARD (2026-08-03): the same humane-id posture now covers the
signed-in surfaces — `/chat`, `/characters`, `/personas`, `/lorebooks` carry a
`short_id` column (UUID PK stays internal; no slugs — a name-slug is ambiguous
with the chatId segment). By owner decision the same day there is NO legacy
form: the short id is the only ref the pages resolve — a UUID URL is a plain
404. The generator moved to `src/lib/short-id.ts`; the private URL builders
live in `src/lib/app-urls.ts` and the §7.1 static guard covers both modules.
See `docs/features/humane-urls.md`.*

APIs: all mutations `withUser` + zod `readJsonBody` (reactions, comments,
favorites, reports, publish/fork/remix/copy actions); public page data loads
are server components reading `published_*` directly (no private-table access);
admin actions `withAdmin`. `test:route-guard` allowlists nothing new — every
route uses the wrappers.

## 8. Gate matrix for the new public routes (⚠ the route-group trap)

These are the first logged-out-reachable content pages beyond Discover. The
public pages live in the **existing `(public)` route group** — they inherit its
already-verified gate wiring (18+ minor lockout first, then onboarding for
signed-in users, per-visit `ConsentGate`, `AppNav` mount) instead of creating a
fifth gate mount point. Required wiring per route:

- **`src/proxy.ts` `PUBLIC_PATHS`/`isPublic`**: add the seven public
  prefixes — the six page prefixes plus `/img` (the image route must serve
  logged-out visitors and OG scrapers; it self-authorizes per image, §3.3) —
  each with a comment (the deliberate-edit rule). `/favorites`, `/inbox` are
  NOT added (session-gated).
- **ConsentGate** (per-visit 18+ interstitial) applies to every public page —
  same treatment as Discover.
- **Signed-in gates still apply**: a stored-minor hits the 18+ lockout, a
  not-onboarded user is redirected by the `(public)` layout exactly as on `/`.
  Handle-missing joins `needsOnboarding()` (§2) so it inherits all four mounts.
- **Interactions from logged-out** (react/comment/fork/favorite/start-chat)
  prompt sign-in in place (cross-cutting 5) — APIs stay `withUser` (401 → the
  client shows the prompt); no anonymous mutation paths.
- **Verification**: extend the runtime gate-matrix probes (auth.md §13) with
  one row per new route × user state before each slice ships.

OG cards (cross-cutting 6): `next/og` `ImageResponse` per surface — no new
service. The OG route for a page is public alongside it. Explicit-flagged
content renders the blurred-card variant (decision 16); OG routes never emit
explicit imagery. Sitemap for public pages ships with slice 8 (nav/share/OG).

*Built 8, with one delta recorded here: it is **ONE route** — `/og/[kind]/[id]`
over `c`·`s`·`p`·`u`·`i` — not one file per surface. The image lightbox is a VIEW
of `/c/[id]` (`?img=`), and Next's `opengraph-image.tsx` file convention cannot
vary a card by search param, so a hand-built route was needed regardless; five
copies of the template would have been five places for the blur rule to rot. The
`explicit` flag is resolved from stored classification inside `resolveOgCard` and
cannot be passed in by a caller — for the four avatar-fronted surfaces it comes
from the §10.3 crossover (the avatar's bytes were COPIED from a generation
UNDER that generation's hash — `card.avatar_hash` is the key the lookup takes;
since the 2026-10-27 in-place re-encode it is never recomputed from the bytes),
which is why none of them needed a column. The one copy with no key beside it
is the persona `bytea` avatar: its OG lookup still hashes the bytes, which
matches for every master delivered since 2026-10-27 and misses for a converted
master picked later (known gap; fix = a source-hash column on `persona`).
`/og/`, `/sitemap.xml` and `/robots.txt` are the three `PUBLIC_PATHS` additions.
The kind list also covers the two BROWSE surfaces (`g` = gallery, id is the sort;
`t` = tag, id is the `tagKey()`), which have no subject of their own and so
borrow a lead — both preferring a SAFE one, since a single flagged member must
not blur a whole shelf. `/og/g/*` is gated on `CHAR_GALLERY`: a card must never
advertise a page that 404s.*

### 8.1 SEO & adult-content posture (decided 2026-07-25)

Public pages are **indexed, not hidden**. Adult sites live on search traffic;
SafeSearch filters explicit content per-user (and its default "Blur" mode
still shows adult sites in web results), so the platform cooperates with
classification instead of self-censoring:

- **Index every legal public page.** Character descriptions are the long-tail
  text that ranks; suppressing them would forfeit the organic half of the
  growth loop for nothing.
- **The 18+ consent gate renders as a client overlay ON TOP of server-rendered
  content** — crawlers read the full page, visitors see the gate. Never serve
  crawlers different content than users (cloaking — penalized). This
  constrains ConsentGate's implementation on public pages and is set by the
  first public page template (slice 1).
- **Sitewide adult self-labeling** in the public page template:
  `<meta name="rating" content="adult">` + the RTA label
  (`RTA-5042-1996-1400-1577-RTA`). The trade: strict-Filter users and minors
  (who would bounce at the gate anyway) reliably exclude us; the default-mode
  majority still finds us. Honest labels, never classifier evasion.
- **`noindex` is a thin-content tool, not a content-rating tool**: tombstone/
  removed pages and sparse tag pages only. Explicit pages stay indexed —
  SafeSearch blurs/filters them per user; we don't.
- OG-card blurring (decision 16) is unchanged and orthogonal — it governs
  off-platform link previews, not search.

## 9. Anti-abuse

Reactions/views are the ranking currency (brief engineering note). Publish,
comment, react, report, and fork mutations all go through the existing
`src/lib/rate-limit.ts` seam with per-action limits; view counting dedupes per
§4. **Every community mutation — publish, comment, react, fork, AND report —
additionally requires `emailVerified`** (decided 2026-07-25, stricter than
the publish-only proposal; extended to fork + report 2026-07-26): unverified
accounts can browse and favorite but cannot feed the ranking currency
(reactions, views, fork counts) or the report queue. No new infrastructure.

**Product analytics (entity-level).** Client analytics (PostHog) gets entity
context via one standardized property contract, not URL parsing: a shared
`TrackEntityView` helper mounted by every public page fires `entity_viewed`
with `{entity_kind, entity_id, entity_name, creator_handle, …}` —
`entity_kind` derives from the `CommunityTargetKind` union (one list), and
the same properties ride every funnel event (`published`,
`visitor_started_chat`, `fork_created`, …). `entity_id` is the stable
aggregation key; `entity_name` is view-time denormalization for readable
dashboards. This is analytics only — the ranking currency stays the
server-side §4 view counter (dual-sink pattern, as with `message_sent`).

## 10. Publish screen, image provenance & version updates (decided 2026-07-25)

### 10.1 Automated publish screen

Instant publish (decision 10) gains an **algorithmic** gate — instant for
clean content, so it is not a pre-approval queue:

- One `publish_screen` task in the existing prompt-task registry (metered
  `runTask` spine). **Multimodal**: the card/persona/transcript text plus
  every image about to become public go into the same call, regardless of how
  the image originated.
- Outcomes: **allow** / **refuse** (clear violation, reason shown) /
  **allow-and-flag** (borderline → publishes instantly but lands an
  auto-flagged row in the Epic J queue, reusing J3's auto-flag mechanics).
- Per type: characters/personas reuse the same hard-block policy file as the
  card-import screen (`config/moderation-policy.yaml`, `architecture/prompts.md`); chats
  are screened at publish (chunked for long transcripts); **images are
  screened at generation time** (the pipeline knows prompt + model; verdict
  stored on `generated_image` alongside the explicit flag). Comments, bios,
  reactions are NOT screened — high volume, small blast radius, report-driven.
- **Photorealistic imagery is allowed publicly** (owner decision 2026-07-25),
  so the screen's critical axes are *content*, not style — tuned strictest and
  fail-closed on **apparent-minor** and **real-person likeness / NCII** (the
  two axes where photoreal concentrates legal risk).
- Edge layer: **Cloudflare CSAM Scanning Tool enabled** at the CDN
  (fuzzy-hash vs. NCMEC) — ops task, slice 2.
- The screen lowers the stakes of the moderation SLA (§10.4); it does not
  replace it.

### 10.2 Image provenance gate — generated-only public images, day one

Every image that goes public — **gallery images AND avatars** — must
hash-match the platform-generated set (`generated_image.hash`). Uploaded,
imported, or edited-after-download bytes fail the membership check and are
refused with "generate an avatar to publish." One indexed lookup; provenance
is unforgeable server-side. Provenance proves *origin*, not *content* — the
§10.1 screen still runs on generated output.

- **Scope (decided 2026-07-26): ALL public imagery** — character avatars,
  gallery images, **persona avatars, and profile avatars**. A persona or
  profile avatar that doesn't hash-match renders as the neutral/initials
  variant on public surfaces (publishing avatar-less is allowed; private
  in-app views are unchanged). Consequences: persona avatar generation needs
  a persona-rooted prompt task (`image_prompt_from_persona`, mirroring
  §11.1's character task); the public profile avatar is **picked from the
  user's existing generated images** (pick-only — no profile-rooted
  generation; the picker is the inline modal's pick-from-existing mode and
  ships in slice 3a, the first stage after both the profile page and the
  generator exist). Prompt 8's character-rooted studio gains
  these two entry points. *Storage (decided at build time, slice 3a): the
  profile avatar is a POINTER — `user.avatar_image_hash` — re-verified against
  `generated_image` on every read and served through `/img/[hash]`'s public
  branch; no byte copy, because a profile avatar is mutable presentation
  (re-pickable anytime), unlike version avatars, whose §3.4 byte copies are
  what immutable history requires. Deleting the image cleanly reverts the
  profile to the initials avatar.*

- **Import-publish flow**: a SillyTavern-imported character MUST get a
  generated avatar before publishing — the H2 inline avatar picker (generate
  in-modal with progress, or pick from the user's existing generated images
  of it) is the **shared component**, mounted in both remix-publish (H2) and
  import-publish. *Smoothed 2026-09-20:* the gate is **answered up front** by
  the ONE predicate `avatarIsGenerated` (`community/published-characters.ts`,
  also the batched `avatarProvenanceByLineage`) — the same check the publish
  route refuses on — so the chat publish modal shows it as a step with the fix
  beside it and the library flow opens at the picker. In a PUBLISH flow the
  picker has **no free-text lever**: one button, **Create a portrait**, runs
  `POST /api/characters/[ref]/portrait` (`lib/images/card-portrait.ts`) — a
  prompt written FROM THE CARD by the same metered wand task the studio uses,
  rendered on the roster's default (first enabled) row, screened like every
  generation, and applied as the portrait, all server-side — beside "pick one
  you made" (screened images only). The studio's editable prompt stays where
  private images are made; what governs any picked image is the §10.1 screens,
  not the prompt. From the chat door a portrait applied after the user pressed
  Publish re-submits the chat by itself (one consent, never the character
  flow's second "permanently"). An img2img "start from the current portrait"
  seed shipped for a day and was removed: only Runpod rows can img2img, and a
  cold worker turned the gate into a three-minute wait. The editor's
  portrait column offers the same picker; on the creator's own live
  publication the upload control is gone and `PUT /api/characters/[id]`
  refuses an uploaded `avatar` with `422 avatar_locked` — an upload there could
  only ever surface as a refusal at the next republish.
- **Grandfathering (decided)**: existing admin-curated catalog avatars stay
  (human-reviewed at curation time); the gate applies to new publishes and
  new versions.

### 10.3 Image classes & deletability

| class | deletable? | why |
| --- | --- | --- |
| private generated images | freely, anytime | never public |
| published gallery images | **yes** → tombstone; bytes purged if unreferenced | leaf content — no chains derive from an image; stub renders only at the direct lightbox URL; its comments/reactions go unreachable with it |
| avatars in published versions | **never** | referenced by version history + other users' pinned chats |

Crossover rule: a gallery image picked as an avatar (H2 picker) is **copied
into the avatar store at selection time** — its own blob-store object,
`avatarKey(hash)` = `<hash>.avatar`, beside (never instead of) the gallery
master. The bytes are MB-scale renders, which is why the avatar store is the
blob store and not Postgres; the copy semantics are unchanged. The ONE byte
deleter (`deleteBlobIfUnreferenced`) removes only `<hash>` and its tile, so
deleting the gallery publication (and purging its R2 object) can never
break a card version's avatar. The two stores' guarantees stay independent.
This asymmetry is intentional; don't "fix" it.

The one thing the copy does NOT carry is provenance: §10.2 proves an avatar
was made on Char by finding its hash in the owner's `generated_image` rows, and
deleting the private image hard-deletes that row. The portrait keeps
rendering, but that character can no longer be PUBLISHED with it (the gate
calls it "unverified" and asks for a generated one). So every hard-delete
confirm for a generated image warns when the image is a live character's
CURRENT portrait — `GeneratedImageView.avatarFor` (batched, owner-scoped in
`toImageViews`) feeds the ONE sentence in
`components/images/avatar-delete-warning.ts`. Keeping the row on delete (a
tombstone) would remove the trade-off; not done — it changes what "delete"
means for a private image.

### 10.4 Character version updates — offer, never push + SLA

- A new published version (avatar or text — the version system deliberately
  doesn't distinguish) never mutates anyone's chat: chats stay pinned.
  Holders of the character (cloned it / have chats with it) get one
  aggregated **`character_updated`** notification with an "update available"
  offer on affected chats — the Epic I upstream-update rule, extended to
  characters. Build order: slice 5 ships the offer (computed from the
  chat's pinned version vs the latest); the notification row itself is
  retro-wired in slice 6 with the `notification` table, like every other
  kind. **No per-chat avatar picker**: the version is the unit of
  choice (a parallel avatar override would be a second source of truth,
  fragility rule 5). Old versions stay chattable, old avatars stay visible in
  the timeline; nothing is ever deleted from version history.
  *Built slice 5c. The offer is COMPUTED, per chat, from the pinned card vs the
  catalog's current one (`upstreamCharacterUpdate`) — no column, no fan-out, so
  a publish writes nothing into anyone's chat. It appears only when the viewer
  isn't the publisher AND their copy is an unedited clone of a published version
  (once they have edited it, it is their own character, and there is no upstream
  "update" to offer). **Taking it starts a NEW chat on the new version** via the
  existing `/start/[id]` clone-or-reuse path (owner call 2026-07-28): the
  existing chat and the existing library copy are never written to, so there is
  nothing to reconcile and nothing to lose. The room shows this OR the local
  "use latest" banner, never both.*
- Fan-out is async, one notification row per holder.
  <!-- ponytail: linear fan-out per publish; batch job when a character has thousands of holders -->
  *Built 6b: ONE multi-row upsert (`notifyMany`) at the end of the publish core,
  to every user whose lineage still sits on an older PUBLISHED version's card —
  the same "unedited clone of a published version" predicate the per-chat offer
  uses. Never on a first publish (nobody can hold what was never public), never
  to the publisher. It needed one index: `character_lineage_current_card_idx`,
  since the fan-out asks by CARD across all users (EXPLAIN'd at 200k rows,
  11.7 ms seq scan → 0.03 ms). Note a FORKER becomes a holder — the fork's
  entitlement lineage is an unedited clone — which is correct and intended.*
  *Extended (stories discovery, 2026-08-25): `publishChat` reuses the same
  holder fan-out for **`story_published`** — every holder of ANY published
  version of the pinned character (current included, unlike
  `character_updated`), aggregated on the CHARACTER target so repeat publishes
  fold into one "N new stories" row. Recipients are holders, deliberately NOT
  favoriters: "who favorited X" is the query Epic G's favorite schema
  structurally forbids (owner decision 2026-08-25), and holders are the
  stronger interaction signal anyway.*
- **Moderation SLA (decided)**: `underage` + `nonconsensual` reports → human
  review within **24 h**, immediate admin email on report creation + queue
  priority sort. The email hook ships with the **first public UGC** (plan
  slice 3, pulled forward 2026-07-26) — reports must never accumulate
  unseen while the queue UI (slice 7) is unbuilt. All other categories → **72 h**, oldest-waiting sort. On a
  confirmed underage hit: remove first, investigate second; retain removed
  content per the §11 retention window.

### 10.5 The origin idea goes public with the character (owner call 2026-09-26)

A character built by the creator pipeline carries the sentence it was built
under (`creator_idea.text`, via its `creator_cast_member`). **Publishing the
character publishes that sentence too.** It is COPIED onto
`published_character.origin_idea_text` at publish time (migration 0092) —
never joined: the publication outlives the publisher's account while the idea
row is erased with it, and the idea is verbatim + permanent so the copy cannot
drift. The copy is written on every publish call, unchanged-card republishes
included, so a publication that predates the column picks it up the next time
its owner taps Publish; there was no backfill, because those publishers were
never told the sentence would go public. The §10.1 screen reads it as part of
the card text. The confirm step of the publish modal states it ("The idea it
was built from goes public too: “…”", fed by the mounts that know it — the
library card and the chat-room ⋯; the Ready card sits directly under the idea's
own header). On `/c/[id]` it renders in About as an "Original idea" block with
**Start from this idea**: a one-shot `sessionStorage` handoff
(`lib/start-from-idea.ts`, the clone-to-edit shape) into Spark (`/ideas/new`),
where the RAW sentence (`{{user}}` intact) lands prefilled and editable — no
row is written on the viewer's account until they press, and the page never
carries the publisher's idea ref, so a stranger can never reach the
publisher's cast or idea page (those 404 for anyone but their owner); the
owner simply gets their own sentence back, which reopens their idea on press.
A guest is sent to sign in and back. The private surfaces
(library peek, chat sheet, editor header) keep their owner-only "Make more" /
"Edit idea" doors, which are links into the owner's own creator tree.
Suite: `test:character-publish` §13.

## 11. Open items (decided by owner before their slice starts)

1. **Image generator design doc** (before slice 2 — generation is integrated
   EARLY, owner call 2026-07-25) — **drafted 2026-07-26: `image-generator.md`**
   (roster/pricing interview done; awaiting owner review). The *decisions* are
   made, the doc turns them into a build spec: **owner-curated model catalog** where users see
   only a display name + a hint tag ("best for anime", "photorealistic") and
   the provider/model routing stays hidden behind the scenes (mirror the
   managed-inference catalog pattern — `char_catalog` / display-name seam);
   **metered + small markup** on the prepaid-wallet spine, refund on failure;
   **paid-only** — no free tier (accepted consequence: unfunded users can't
   pass the avatar gate); explicit flag + §10.1 screen at generation.
   **Prompt derivation (decided 2026-07-25)**: the generation prompt is
   derived from the character card by an `image_prompt_from_character` task
   (registry + `llm_prompt` store → owner-tunable at runtime in
   `/admin/prompts`; template branches on the model's style hint), surfaced
   through the existing `generate-wand.tsx` Accept/Regenerate/Edit pattern so
   the user can optimize or hand-edit the prompt before generating; the final
   prompt is stored on `generated_image`. The image-director critique loop
   (render → vision-critique → refine) is deliberately v2 — 3–5× cost per
   image; the seam (wraps the same generate call) stays clean. The former
   design gap is closed: Prompt 8's wireframe ("Image Generation Studio
   Wireframes") is in the Claude Design project as of 2026-07-26 (v0,
   pending owner review — see plan.md §Wireframes).
2. **Promo-code system** — owner may later grant free generations via promo
   codes; mechanics (codes, payment interaction) deliberately undecided. Not
   in this program; do not build speculative hooks for it.
3. **Launch-gating details** — **DECIDED 2026-07-28** (owner, at slice 6c):
   - **Only `/gallery` launches env-flag-gated**, via `CHAR_GALLERY` (default
     OFF → the page is a plain 404, indistinguishable from a route that does not
     exist). `/t/[tag]` ships LIVE and is deliberately not behind the flag: tag
     chips link there from Discover cards and every character page, and
     a flag that turned those into dead links would be worse than no flag.
   - **The gallery-sidebar volume threshold is 24 live published images**
     (`GALLERY_NAV_MIN_IMAGES`) — one full desktop masonry screen. It is
     INDEPENDENT of the flag: the page can be live, shareable and indexable while
     the nav entry stays hidden. Implemented as an `OFFSET 23 LIMIT 1` probe (not
     a count) because it runs in the app shell on nearly every page.
   - Nav label: **"Gallery"**, not the wireframe's proposed "Stills" — the route
     is `/gallery` and `/c/[id]` already says "Gallery"/"Back to gallery".
   (Seeding was already decided: the owner imports characters manually — **no
   seed tooling or seed-content maintenance in the repo**.)
4. **Owner action items** (no code): file the fallback payment-processor
   application (CCBill/Epoch/Segpay) now — longest lead time; Stripe stays
   until/unless forced.
5. **Push notifications — explicitly post-program** (decided 2026-07-25,
   reaffirming the brief's v1 scope): the in-app inbox is the v1 loop. When
   revisited, the path is **native Web Push** (service worker + VAPID, no
   vendor SDK) as a dispatch hook on the `notification` table's write path —
   nothing gets harder by waiting. Trigger to revisit: inbox engagement data
   after slice 6.

6. **A "replied" notification — OPEN, needs a §4 union decision** (raised
   2026-07-28 at the end of slice 6b). Today a reply notifies the COMMENT
   THREAD'S CONTENT owner (`commented`, like any comment) and **not the person
   being replied to** — so if you comment on someone's character and they answer
   you, you never hear about it. That is the discussion loop's whole point, and
   it is the one product hole 6b knowingly left. It is listed here rather than
   in a slice because closing it amends a DECIDED contract: either a new
   `replied` kind in the §4 `notification` union (migration + CHECK + the
   exhaustive `sentence()` switch), or a `comment` target that resolves to a
   page (`comment` and `bio` targets deliberately resolve to no href today —
   they exist for slice 7's `content_removed`). The write site is one call in
   `createComment`, beside the existing one; the cost is the contract, not the
   code. **Trigger to decide: comments getting any real traffic** — cheaper to
   pick before there are rows to backfill than after. See
   `docs/features/community-inbox.md` §5.

Decided: URL scheme (§7, 2026-07-25 — short `/c/` `/s/` `/p/` `/u/` `/t/`
prefixes, root `/[id]` rejected); human-readable URLs via decorative
id-canonical slugs on all three content share targets (§7.1, 2026-07-25 —
slug-as-identity rejected: content names are non-unique and mutable); SEO
posture (§8.1, 2026-07-25 — index everything legal + adult self-labels +
crawlable overlay gate; blanket-`noindex` of NSFW rejected); publish screen +
provenance gate + image deletability + offer-never-push version updates +
moderation SLA (§10, 2026-07-25 — incl. photoreal allowed publicly, legacy
catalog avatars grandfathered, generator moved in-program); view-count
definition (§4, 2026-07-25 — 24h viewer-hash dedupe, self-views excluded);
one-level comment replies (§4); reaction emoji union pinned (§4 — re-pinned
2026-09-27 to `❤️ 😂 😮 😢 😶` + story-only `😡 🤬`, was `♥ ✧ ★ ✿ ♪ ☾ ✦`, before that `❤️ 🔥 😂 😭 😳 👀`); `emailVerified` required for ALL community mutations
incl. reactions (§9, 2026-07-25); admin unpublish retired (§3.1); anonymity
disclosure copy — the publish modal states "Anonymous hides your identity
from the public — not from moderation" (slice 4); legal bundle (2026-07-25 —
removed-content retention 90 days internal-only then purge; **geo-block UK +
US age-verification states via Cloudflare rules from the first public page**
(ops, slice 1); ToS additions + NCMEC/DSA runbook drafted in-house and shipped
WITHOUT counsel review — owner-accepted risk, revisit when revenue justifies
counsel; fallback processor = owner action item); generator economics
(2026-07-25 — curated hidden-provider model catalog, metered + markup,
paid-only, promo system deferred); cold start (2026-07-25 — manual admin
imports, no seed tooling); image storage (§3.3, 2026-07-25 — generated/
published image bytes in Cloudflare R2 keyed by content hash, served via the
authorizing `/img/[hash]` route behind the CDN with purge-on-removal;
avatars stayed in Postgres `bytea` — character avatars moved to the blob
store 2026-10, §3.3). Cross-validation pass (2026-07-26):
provenance gate covers ALL public imagery incl. persona + profile avatars
(§10.2); the persona page is a fifth share surface (ShareSheet + OG card);
per-message reports confirmed (reports accept all seven target kinds); bio
UI deferred to slice 3 so public bios are never unreportable (§2);
`emailVerified` extended to fork + report mutations (§9); reporter-side
self-hide cut to v2 (brief J1); `/img/[hash]` joins `PUBLIC_PATHS` as a
self-authorizing public prefix (§7/§8); `generated_image` gains a nullable
persona subject column (§3.3); the character page mounts the ReactionBar
(C1 — absent from the Character Page wireframe, add in the hi-fi pass); the
profile-avatar picker ships in slice 3a (§10.2); the favorites nav entry
ships in slice 8; the `character_updated` notification write is retro-wired
in slice 6 — slice 5 ships the offer only (§10.4).
