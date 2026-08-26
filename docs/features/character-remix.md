# Character remix, lineage & family stats (community slice 5b)

**Status: shipped 2026-07-27.** Contract:
[`../roadmap/community/architecture.md`](../architecture/community.md)
§3.1 "Remix" + §10.2 (image provenance); product truth:
[`../DESIGN-BRIEF-COMMUNITY.md`](../archive/design/design-brief-community.md) Epic H (H1–H5).
Ledger: [`../roadmap/community/plan.md`](../archive/community/plan.md).
Wireframe: "Character Page Wireframes" §01 (hero badge, Lineage section), §06
(distinctness gate), §07 (badge + stacking variants).
Publishing itself: [`character-publishing.md`](character-publishing.md) (5a).

Remix is the character-shaped twin of the chat fork (4b) and the on-ramp Epic H
exists for: **editing an existing character is a five-minute act where creating
one from scratch is a blank page.** Out of scope, deliberately: remix
notifications (`remixed` / `remix_published` are retro-wired in slice 6 with the
`notification` table — 5b writes no notification rows), and the image gallery /
message highlights (5c).

---

## 1. What shipped

- **Migration 0033** — `character_remix (lineage_id PK, source_public_id,
  source_version_seq, at)` + `published_character_source_lineage_idx`.
- **`src/lib/community/remix.ts`** — the action, the provenance reads, the
  lineage walk, the family aggregate, and the H2 comparison.
- **`POST /api/community/remix`** (`withUser` + zod + `emailVerifiedGate` + the
  `character_remix` rate bucket) and **`POST /api/characters/[id]/rename`** (the
  one-tap fix; an ordinary edit under the hood).
- **The H2 distinctness gate** inside the ONE publish core, so both publish doors
  inherit it, plus its inline resolution screen in `character-publish-flow.tsx`.
- **`/c/[id]`** gains the hero remix badge, the secondary **Remix** CTA, and the
  **Lineage & remixes** section (chain + shelf + family stats).
- **Discover** gains the corner-glyph badge and **"+N variants"** family stacking.
- **`/u/[handle]`** gains its real Characters count + tab and the H5 downstream
  aggregate ("↗ N remixes by others").

---

## 2. Provenance is a property of the data, not of a code path

Three things make a remix correct rather than "a copy with a label":

1. **The stamp is written once and pins the SOURCE VERSION** (H1). The row is
   never updated, so the original publishing v4 tomorrow can neither reach into
   the copy (the lineage sits on the v3 card) nor rewrite what the copy says it
   came from. The badge and the lineage chain resolve the name **at that
   version** — provenance, not a live mirror of the original's current name.
2. **The row outlives everything around it.** No FKs, on purpose: the source can
   be tombstoned and the remixer can delete their own character; the chain keeps
   its trail either way (§1.3). Version rows are never deleted, so the frozen
   name/avatar always resolve — `getVersionCardId(..., { includeRemoved: true })`
   is the one read allowed past the liveness filter, and it is a READ of a frozen
   name, never a path back into chatting a dead character.
3. **Multiple remixes of one character are legitimate and never deduped** (H1 —
   the opposite of the persona copy, whose whole point is one copy per source).
   Remixing always mints a NEW lineage, even when the user already owns a clone
   of the same card: reusing one would retro-stamp a copy they made for some
   other reason.

The new lineage's `source` is `"public"` rather than a new `OwnedSource` value —
a fourth source would ripple through trust, filters and labels to say something
the `character_remix` row already says.

---

## 3. The H2 distinctness gate

**A remix may not be published with the original's name AND avatar.** AND, not
OR: one changed axis is enough to tell two cards apart in a grid, and demanding
both would block the legitimate "same portrait, different character" and
"renamed, art unchanged" cases.

It is **provenance-driven**, so it can never fire on two unrelated characters
that happen to share a name (tested). Names compare normalized (`slugify`, with a
plain case/whitespace fold as the fallback for a name that slugifies to nothing),
because "the original's name" is what a reader recognises, not a byte string —
"Astrid, the Oracle" beside "astrid the oracle" is not two characters told apart.
Avatars compare by content hash, which is exact by construction.

**The refusal is meant to be RESOLVED, so it ships the material to resolve it
with**: the 422 body carries `distinctness` = the original's name, canonical URL
and public-avatar path, plus a one-tap rename suggestion. `ApiError` now keeps
the raw body for exactly this; the modal `safeParse`s it (rule 4). The resolution
screen offers the rename (a real save — a new card snapshot, so the side-by-side
shows what will actually publish) and the same 2c avatar picker the §10.2 gate
already mounts. **Publish is never disabled on a client guess**: the server
re-runs the whole gate, and a second hit says so.

### Two gate-order deltas 5b had to make (both recorded in architecture §3.1)

- **A remix inherits its pinned source version's avatar for §10.2.** Those bytes
  are in the platform-generated set and were screened when the ORIGINAL published
  them; the `character_remix` row is the entitlement. Without this the remixer
  would be told their avatar "wasn't generated on Char" — untrue — and the
  duplication case (same name AND avatar) would be unreachable for exactly the
  remixes the wireframe designs for. Owner-scoping still applies to every other
  avatar: that check, not set membership, is what stops someone re-uploading a
  downloaded public image (tested — a lineage that merely points at the same
  bytes without a remix stamp is still refused).
- **5a's `already_public` refusal is skipped for a remix of its OWN source.** An
  unedited remix has its source's exact bytes, so that gate fired first and told
  the user to "edit it and remix" — which is what they just did. The H2 gate is
  that state's honest refusal and it can be resolved inline. Scoped to their own
  source, so a byte-identical copy of some THIRD character is still refused.

---

## 4. Lineage, the shelf, and family stats

The **Lineage & remixes** section is the CROSS-USER tree, deliberately distinct
from the version history above it (one creator's own edits over time). It is
absent entirely when a character is neither a remix nor remixed — an empty family
tree teaches nothing.

- **The chain** (H4) walks up `character_remix`, nearest parent first, bounded by
  `MAX_CHAIN_DEPTH` (12). Origin and parent always show; a deeper chain collapses
  the middle into "via N remixes". It is a loop of indexed lookups rather than a
  recursive CTE — real chains are one or two hops, and the depth cap is what
  makes that safe.
- **The shelf** lists direct published children, ranked by chats: its job (H5) is
  to funnel traffic to the ones people actually use, including the ones that
  outgrew the original.
- **`familyStats`** is ONE recursive CTE, seeded with every id the caller cares
  about — the character page passes its own, the profile passes all of a
  creator's, so a profile headline costs one query no matter how big the family
  is. `UNION` (not `UNION ALL`) dedupes, because a node visited twice would
  double-count chats. Only LIVE rows count. Chats include the seeds: "9.7k chats
  across the family" is the original creator's number.
- **The profile headline** (H5) gains "↗ N remixes by others", rendered only when
  non-zero — this stat exists to make "someone remixed my character" read as
  reach, not theft, and a "0 remixes" on every profile is the fake-stat problem.
  The Characters count and its tab went live in the same change: a real count
  over an empty tab reads as broken.

Only PUBLISHED descendants are counted. Private remixes stay invisible — unlike
`fork_count` (4b), there is no denormalized counter to maintain and nothing leaks
about what someone is working on privately.

---

## 5. The badge and "+N variants" (H3)

The badge is **non-optional wherever a remix is shown** — it is the credit the
original creator was promised at publish time and the funnel back up the chain.
Two variants, one component (`remix-badge.tsx`): the **full** chip ("↗ remix of
*Original* by *@creator*", both halves linked) on the hero, and the **corner
glyph** on dense grids, which expands to the full text on hover/focus (and is
always expanded on touch, where there is no hover). It shrinks; it never
disappears. When the original's catalog row is gone entirely the badge names the
character only.

**Stacking** (`stackFamilies` in `discover-rank.ts`, pure + unit-tested) collapses
a family that CO-RANKS in one grid into a single cell: the best-ranked member
holds the slot it earned and the rest ride a "+N variants" tap. Two properties
are load-bearing:

- **The walk stops at the edge of the list.** The root is the highest ancestor
  *present in this grid*, which is what makes this about co-ranking rather than
  lineage. When that ancestor is absent (filtered out, tombstoned, not loaded)
  its id is still the grouping key — two siblings of a missing original are
  exactly the near-identical pair the affordance exists for.
- **Order is preserved.** A family takes the position of its best-ranked member,
  so stacking never promotes anything: a remix that outranks its original keeps
  its slot, with the original as one of its variants (H5 — rank on merit).

The grouping is client-side over the payload Discover already ships; the server
only adds `remixOfId` per card, so there is no second ranking pass.

---

## 6. Tests

`npm run test:character-remix` (53 booted-server checks, port 3189, registered in
`ci-http-suites.mjs`): the route's gates (401 / 403 unverified / 404 unknown,
archived, tombstoned / 400 zod), provenance permanence across a v2 publish and a
tombstone, the H2 gate's hit AND clean paths (including a case/spacing-only
rename that must NOT pass), both "one axis is enough" halves, the non-remix
namesake that must never be gated, the §10.2 inheritance and its boundary, the
family aggregate at depth (grandchild included) on both the character page and
the profile headline, the badge + chain after the source is tombstoned, and
isolation (foreign rename, foreign publish, no stray lineage).

`stackFamilies` is unit-tested in `src/lib/discover/discover-rank.test.ts` (7
cases) — a booted server structurally can't exercise a client-side grouping.

`/browse` pass: remix → editor → publish → the duplication hit → one-tap rename →
published, then the badge + chain on the remix's page, the shelf + "remixed 1×"
on the original's, the profile aggregate, and the Discover stack expanded.

Both new indexed reads EXPLAIN'd at 200k rows (index scans; the catalog join by
`source_lineage_id` had NO usable index before this slice — the unique index
starts with `source_user_id` — so every provenance read would have seq-scanned
the catalog).

---

## 7. Residuals (deliberate)

- **No notification rows** (`remixed`, `remix_published`) — slice 6 retro-wires
  the whole `notification` table, same as forks and comments.
- **No "remix this version" entry point.** A remix always pins the version the
  remixer is looking at; the timeline's job is chatting old versions (decision
  18).
- **The shelf caps at 6** direct remixes, disclosed inline ("Showing the 6
  most-chatted of N") rather than silently truncated.
- **No dedup or idempotency on the action** (H1 says multiple remixes are
  legitimate), so a double-tap creates two lineages. The button's busy state and
  the immediate navigation are the only guard, exactly as with fork.
- **The `already_public` skip is scoped to the remix's own source**, so an
  identical copy of a third character still can't be published — but two
  byte-identical characters CAN both be public if they came from different
  remixes. Content-addressing makes that vanishingly unlikely (a name is part of
  the card) and the H2 gate covers the case that matters.
