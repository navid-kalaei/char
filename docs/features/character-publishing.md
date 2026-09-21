# Character publishing & the character page (community slice 5a)

**Status: shipped 2026-07-27.** Contract:
[`../roadmap/community/architecture.md`](../architecture/community.md)
§3.1 (content model), §7 (routes), §8 (gates), §10.1 (publish screen), §10.2
(image provenance). Ledger: [`../roadmap/community/plan.md`](../archive/community/plan.md).
Wireframe: "Character Page Wireframes" in the Claude Design project.

Slice 5a turns the admin-only Discover catalog into the **user-facing publish
target** and gives every public character its own page. Out of scope, and
deliberately absent rather than stubbed: remix + the H2 distinctness gate + the
lineage/remixes shelf (5b), and the image gallery, message highlights and image
publish (5c).

---

## 1. What shipped

- **Migration 0032** — `published_character` gains `current_seq`, `featured_at`,
  `chat_started_count`, `view_count`, `removed_at`/`removed_kind`;
  `published_character_version` (append-only, PK `(public_id, seq)`) arrives with
  an idempotent seq-1 backfill of the whole existing catalog.
- **One publish core**, `src/lib/community/published-characters.ts`, behind two
  doors: the user-facing `POST /api/community/characters/[id]/publish` and the
  admin's existing `POST /api/admin/community/characters`.
- **`/c/[id]/[[...slug]]`** on the slice-1b public-page template: hero (portrait,
  name, tagline, attribution, tags, stats, Start chat, ReactionBar, report ⋯),
  curated About with a native `<details>` expander, the public-chats shelf with
  Top / Most viewed / New chips, the version timeline (every version chattable),
  and the shared Comments component's third mount.
- **`/start/[id]?v=N`** — decision 18's "every version is chattable", wired into
  the timeline.
- **The widened B1 chat-publish gate** (carried over from 4b — see §5).

---

## 2. A version is a pinned card, not a copy

Unlike personas (§3.4, which snapshot their bytes), publishing a character
version **copies nothing**: `character_card` rows are already immutable and
content-addressed, so a version is `(public_id, seq) → card_id`.
`published_character.card_id` mirrors the newest version's, and
`current_seq` is what makes the append race-safe — the atomic
`current_seq + 1` UPDATE serializes concurrent republishes exactly as
`published_persona` does. `MAX(seq)` would race, and `card_id` can't stand in
for it because a revert republishes bytes the character already had.

Two republish cases are deliberately NOT new versions:

| case | behaviour |
| --- | --- |
| same card, already live | no-op. `changed: false`. The timeline must not fill with identical entries because someone tapped Update twice. |
| same card, **archived** | un-archives, still no new version — the bytes the public saw before are the bytes they see now. |

`changed: false` is a **success**, not an error: the post-condition holds. The
two doors then diverge on purpose — the admin's "Update on Discover" is an
idempotent sync and reports success (it always returned the stable public id),
while the user's "Publish update…" turns it into a 409 `no_changes`, because
they were promised "this becomes version N" and deserve to hear that nothing
changed rather than watch the modal close on a no-op.

**The `!archived` check in that short-circuit is load-bearing** and was a real
bug caught by `test:public-library-native`: republishing an archived publication
at the same card is how an admin RESTORES it, so short-circuiting on the card
alone made "publish again" a silent no-op that never un-archived.

---

## 3. The two doors, and the one gate that differs

```
POST /api/community/characters/[id]/publish   →  publishCharacter(…, { avatarGate: true  })
POST /api/admin/community/characters                  →  publishCharacter(…, { avatarGate: false })
```

Everything else is shared: the same version rows, the same §10.1 screen, the
same tombstone semantics. A screen can never be skipped by taking the other door.

**Why the admin waives §10.2.** Provenance approximates "a human looked at this
before it went public"; admin curation *is* that human review, which is the same
grandfathering the pre-5a catalog got. Without the waiver the manual cold-start
runbook (§11.3 — the owner imports and curates characters by hand) could not
import a single character, since imported cards have imported avatars. The
screen still runs: the only thing an admin skips is "were these bytes generated
here", never "is this content allowed".

### Gate order (cheap → expensive)

1. **ownership** — `getCharacterById(userId, lineageId)`; a foreign or unknown
   lineage is the SAME 404, so the route can't be used to probe another
   account's library.
2. **republish state** — a tombstoned publication 409s forever; identical bytes
   short-circuit *before* any LLM call.
3. **already public elsewhere** — this exact `card_id` is live under someone
   else's publication → 422. Owner call 2026-07-27: content-addressing makes
   "you saved this from Discover and never changed it" exact, and the product
   answer is a remix (5b, with the H2 distinctness gate), not a byte-identical
   second catalog entry.
4. **§10.2 avatar provenance** — the card's `avatar_hash` must match an owned,
   non-`refuse`d `generated_image` (a remix inherits its pinned source's). The
   predicate is `avatarIsGenerated` in `published-characters.ts` — ONE
   declaration, also read by the chat room and the library page so the UI can
   show the gate BEFORE the request (`avatarGenerated` on the flow's props /
   `ChatPublishInfo.characterPublish`). **No avatar-less escape**, unlike
   personas: §10.2 is explicit that an imported character MUST get a generated
   avatar first, and a character page without a portrait is not a product.
5. **§10.1 screen, MULTIMODAL** — the card text and the avatar go into ONE call.
   Fail-closed.
6. **versioned upsert** — mints a §7.1 humane public id on a first publish (the
   pre-5a catalog's UUIDs stay valid; `/c/[id]` resolves by id, never by shape).

### The multimodal screen

`screenPublishText` gained an optional `image`. When one rides along, the user
turn becomes `[image, PUBLISH_SCREEN_IMAGE_NOTE, rendered]`. The note lives in
`src/lib/prompts/tasks.ts` beside the task — **not** folded into the stored
template, because the prompt seed is absent-only: a template change would leave
every already-seeded database screening images with a text-only instruction.

Provenance already proves the bytes were generated here, and a generated image
was screened at generation — but that verdict answered "may we deliver this
privately?". Publishing is a different question, and text that reads fine beside
one picture is not automatically fine beside another.

---

## 4. The page

Reading order is the wireframe's, tuned for its ten-second goal: identity +
Start chat above the fold, then proof, then archival material.

- **Stats drop zeros, and an all-zero row disappears.** `view_count` is never
  rendered (it reads 0 until slice 6 ships counting, and "0 views" that really
  means "not measured yet" is worse than an absent stat). A freshly published
  character would otherwise lead with three zeros, which wireframe §03 calls out
  as reading broken rather than new — the empty sections below already teach the
  next action.
- **About expands with a native `<details>`.** Zero JS, and the collapsed content
  is still in the HTML a crawler reads — which a client-side accordion would
  break (§8.1).
- **The public-chats shelf INCLUDES anonymous stories**, unlike the profile and
  persona shelves. Those are identity joins (listing an anonymous story there
  would out its publisher); this is a content shelf about the character, and the
  row renders "Anonymous" exactly as the wireframe draws it.
- **"Top" ranks by forks, then length** — *not* reactions. A story has no
  reactions of its own (§4: `chat` isn't a reaction target; only its individual
  MESSAGES are, under composite `publicId:seq` ids that can't be aggregated
  without slice 6's counting infrastructure). `fork_count` is the honest
  denormalized signal, already maintained by 4b. "Most viewed" reads 0 for
  everything until slice 6 — the chip is present and honest rather than hidden
  and bolted on later.
- **Reactions and comments key to the CHARACTER, not the version being viewed** —
  the persona page's rule (§3.4): a version is a lens on one published thing, and
  splitting the ranking currency across a timeline nobody browses would fragment
  it.
- **Tags are plain chips.** Clickable tag browse is `/t/[tag]`, slice 6; a link
  to a route that doesn't exist is worse than no link.

### Archived vs. tombstoned

`live = archived_at IS NULL AND removed_at IS NULL`, and the two are NOT the
same thing at the page:

| state | `/c/[id]` | why |
| --- | --- | --- |
| `archived_at` (admin unpublish, RETIRED as an action) | **404** | it predates the tombstone contract and was never announced — there is no chain to keep a link in |
| `removed_at` (author / account / moderation) | **200 stub + noindex** | forks, stories and pinned chats keep their trail (§1.3) |

`liveOnly()` in `published-catalog.ts` is one helper imported by every read there,
so a new query can't ship with only half the predicate.

---

## 5. The widened B1 chat-publish gate (carried over from 4b)

`publishChat`'s character gate and its UX twin `isCharacterCardPublic` used to
match the chat's pinned `card_id` against `published_character.card_id` — the
CURRENT snapshot only. That was survivable while characters had no versions.
**5a is what makes that card advance on every republish**, so leaving it would
have turned a rare failure into a routine one: a fork pins the card its STORY was
written against (decision 4), and any chat one version behind pins an older card
too. Both would have become unpublishable with a misleading "this character isn't
public", and their avatars would have 404'd.

The predicate is now "is this card ANY published version of a live character",
single-sourced as `publishedCharacterForCard()` in
`characters/published-catalog.ts` and used by **three** call sites that each
spelled their own WHERE before (fragility rule 3):

1. `publishChat`'s B1 gate (it needs the catalog public id to pin),
2. `isCharacterCardPublic` (the client's gate display — widening one and not the
   other would have shown a green gate that then 422'd),
3. `isCardPublished`, the `/api/public-avatars/[cardId]` gate — old versions stay
   chattable and the timeline renders their avatars, so gating on the current
   card would have broken both.

**The deliberate refusal survives**: a card that was NEVER published — a private
edit, an unpublished remix — still fails, because a visitor could not resolve
those bytes from anywhere public. Both halves are asserted in
`test:character-publish` §4.

**The combined door (2026-09-18).** The chat publish modal no longer sends the
user through this flow's own irreversibility modal to satisfy the gate. When the
chat's pinned card is the lineage's CURRENT card and still private, the chat
publish body carries `publishCharacter: { allowImageGeneration }` and
`publishChat` calls `publishCharacter(userId, lineageId, { avatarGate: true, … })`
itself — after the chat's cheap gates, before its screen — then re-runs
`publishedCharacterForCard`. The gates here are unchanged and still refuse:
`avatar_not_generated` / `remix_not_distinct` come back as
`422 character_publish_failed { inner, distinctness? }`. H2 mounts
`CharacterPublishFlow` with `entry: { step: "distinctness" }` (it publishes the
character itself and returns with the row ✓). §10.2 is handled IN the chat
modal (2026-09-20): the server answers it up front (`avatarGenerated`), so an
imported portrait is a row in the "goes public too" block with **Choose a
portrait** beside it; the shared `AvatarGenerationModal` opens OVER the confirm
(which stays mounted — consent kept) in its `create` variant — the why-card,
ONE "Create a portrait" button (`POST /api/characters/[ref]/portrait`: prompt
from the card, default model, screened, applied, server-side) and "pick one
you made"; and when the user had already pressed Publish, a portrait arriving
either way re-submits the chat by itself. The refusal path
still lands in that same modal (the belt). Neither gate ever shows the
character flow's own "permanently" confirm. Asserted in `test:chat-publish`
("combined") and `publish-chat.test.tsx`.

Consequence for fixtures: a `published_character` row with **no version row** is
now an invalid state the app never produces (every publish appends one; the
migration backfilled the legacy catalog). The 4a/4b suites seeded exactly that
shape and were updated — a test that seeds an impossible state tests nothing.

---

## 6. Tombstones & account deletion

- Deleting the private character tombstones its publication (`author`), inside
  `deleteCharacterCard` so every caller inherits it — the same posture as
  `deletePersona` and `deleteChat`. Everything pinned to one of its versions
  keeps working; version rows and immutable cards are untouched.
- Account deletion tombstones every character the user published, hooked into
  `retireDeletedUser` beside the persona/chat/comment hooks.

**A tension worth naming.** §5 says account deletion tombstones ALL the user's
published content; the catalog-decouple's whole point was that Discover survives
the publishing account's deletion. For an admin-curated row those pull opposite
ways. Privacy consistency wins — a user who deletes their account gets the same
promise for characters that personas and chats already make — and the decouple's
real win still holds: the ROW is never deleted, so links don't 404 and an
operator can restore a wrongly-darkened curated entry with
`UPDATE published_character SET removed_at = NULL, removed_kind = NULL WHERE …`.

---

## 7. Tests

`npm run test:character-publish` — 97 booted-server checks (port 3190, registered
in `ci-http-suites.mjs`):

- publish gates: 401 no-cookie, 403 unverified, 404 foreign/unknown lineage,
  422 avatar gate (no avatar · imported avatar · a `refuse`d generated image · a
  FOREIGN user's generated image of the same hash), the editor upload lock on a
  published character (`PUT` with an `avatar` → 422 `avatar_locked`, nothing
  written; the same save without one lands), 422 already-public,
  422 screen-refused, 503 screen-unavailable, 409 no-changes, allow-and-flag
  stored as the queue trail;
- versions: v2 appends, v1 still pins the original card, archived-restore
  un-archives without inventing a version;
- chattability: `/start?v=1` clones the OLD card, `?v=99` 404s,
  `chat_started_count` advances;
- the widened B1 gate, both directions;
- **backfill idempotency** — the 0032 statement is re-read from the migration
  file and executed a second time (so the assertion can never drift from the
  statement the database actually runs), asserting it is a no-op and cannot
  rewrite v1 of a character that has since published a v2;
- the page: crawlable content, slug 308s carrying `?t=`, unknown/malformed ids,
  no private ids in the HTML, the 7-state gate matrix;
- reactions (toggle semantics, counts-only, tombstoned target rejected),
  comments, archived-404 vs tombstoned-stub, and cross-user isolation.

Also re-run and green: `test:chat-publish` (99), `test:chat-fork` (71),
`test:persona-publish` (83), `test:community-social` (77),
`test:public-library-native` (23), `test:character-edit` (36),
`test:characters-native` (31), `test:images` (164), `test:profile` (45),
`test:onboarding` (59), `npm test` (312), `test:guards`.

`/browse` pass: the publish modal (remixable-forever consequence line, Publish
disabled until agreed), the §10.2 gate on an imported avatar (the error path),
a successful publish, the page with About expanded, a comment, a reaction, and
the logged-out view (server-rendered content under the consent overlay).

Both new queries EXPLAIN'd at 200k rows (fragility rule 14): the version-table
join is an index scan on `published_character_version_card_idx` (0.03 ms), and
the character shelf is an index scan on `published_chat_character_idx`
(seq scan 21 ms → 0.06 ms).

---

## 8. Residuals (deliberate)

- **"Top" ranks by forks**, not reactions — the composite `chat_message` target
  ids need slice 6's counting infrastructure. Marked with a `ponytail:` note at
  the query.
- **`view_count` lands dormant** — counting is slice 6. (`featured_at` did too,
  for one day: it now drives Discover's "Staff picks" chip and daily spotlight,
  toggled by `PATCH /api/admin/community/characters/[id]` — see
  [`discover-page.md`](discover-page.md).)
- **`chat_started_count` has no per-visitor dedupe** — a counter, not a ledger.
  Slice 6 owns the counting contract for views and can apply the same rule.
- **No notification rows.** Slice 5 writes none; the `character_updated` offer
  and the whole inbox are retro-wired in slice 6.
- **No "update available" offer on chats yet.** The data is there (a chat's
  pinned card vs. the latest version), but the surface belongs with the
  notification wiring.
- **The publish entry point is the library ⋯ menu only.** The editor and the
  image studio can mount the same `CharacterPublishFlow` component later without
  re-implementing the gate.
