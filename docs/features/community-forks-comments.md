# Community forking & comments (slice 4b)

Shipped 2026-07-27. Slice 4a made a chat publicly *readable*; this slice closes
the loop that makes reading worth anything — a reader can **take the story
somewhere themselves** (fork), and the page becomes a place people **talk**
(comments). Contract: `docs/roadmap/community/architecture.md` §3.2 (fork), §4
(comment), §5, §9; wireframes: "Chat Publishing Wireframes.dc.html" §02/§03 and
"Community Wireframes.dc.html" §05 (the Comments primitive).

Slice 4a — the publish flow, the `/s/[id]` page and the tombstone family — is
recorded in the ledger ([`../roadmap/community/plan.md`](../roadmap/community/plan.md)
§Slice 4) and, for the content-judgment seam it added,
[`../architecture/publish-screen.md`](../architecture/publish-screen.md).

## What a user can do

- **Fork & continue** a published story from the end, or **Branch from here** on
  any message. One flow, one confirm, one route: the only difference is the
  branch point. The confirm is deliberately brief and non-ritual (a fork is
  private and deletable — the agree-checkbox `IrreversibilityModal` is reserved
  for what can't be undone), and it names the three things a reader actually
  needs: which character, **whose persona they'll speak as** (theirs, not the
  author's), and exactly what gets carried over vs. left behind.
- **Land straight in a live chat.** The frozen transcript up to the branch point
  is copied into a brand-new private chat with a working composer. From there it
  is an ordinary chat: edit, swipe, hide, publish it in turn.
- **See where it came from.** A persistent, non-dismissable "Forked from *title*
  · @handle" banner sits under the chat header and links back to the source
  story (or to its tombstone stub, if the author has since deleted it).
- **Find the continuations.** A story's page lists the forks that were
  *published*, with each one's branch point and how much was added. Private
  forks are counted in the fork stat but never listed — they're someone's
  private chat.
- **Comment and reply.** One level of threading, Top/New sort, report on any
  row, delete your own. Signed-out readers see the whole thread and get a
  sign-in prompt in place.

## Server contract

| Route | Guard | Notes |
| --- | --- | --- |
| `POST /api/community/chats/[id]/fork` | `withUser` + zod + `emailVerifiedGate` + `fork` bucket | Body `{seq?}` — omit for fork-from-end. 404 unknown/invalid/**tombstoned** source, 422 `character_unavailable`, 400 `bad_branch_point` (never a silent clamp). Returns the private chat's canonical URL. |
| `POST /api/community/comments` | `withUser` + zod + `emailVerifiedGate` + `comment` bucket | 404 for an unknown/tombstoned target or parent, **422 `too_deep`** for a reply to a reply. Not screened (§10.1). |
| `DELETE /api/community/comments/[id]` | `withUser` (no email gate) | Owner-scoped tombstone. Removing your own content must never be blocked behind verification — same posture as `DELETE` on a published chat. |

A **401 on any of these is load-bearing UX**, not merely a rejection: it is what
makes the public page's in-place sign-in prompt appear (§8 — no anonymous
mutations).

## Schema (migration 0031)

| Object | Notes |
| --- | --- |
| `chat.forked_from_published_chat_id` / `forked_from_seq` | Written ONCE by the fork path. No FK — the source may be tombstoned, and rendering that stub is the point of a tombstone. `writeChatMeta`'s upsert deliberately omits both from its `set:` list, so no ordinary chat write can clear them. |
| `comment` | Polymorphic over `COMMENT_TARGET_KINDS` (character/chat/image — 4b mounts `chat`, slice 5 mounts the other two by passing a different kind). `parent_id` one level max, enforced in `comments.ts`. Tombstone columns, never row deletion. |
| `published_chat_fork_idx` | Partial on `(fork_of_published_chat_id) WHERE … IS NOT NULL AND removed_at IS NULL` — the index holds only the rows that are actually forks. EXPLAIN'd at 200k rows (rule 14): seq scan → index scan. |

`published_chat.fork_of_published_chat_id` / `fork_point_seq` landed dormant in
0030; 4b is what stamps them (from the private chat's columns, at publish time).
Both comment indexes were EXPLAIN'd at 200k rows too — the thread read is an
index scan with no sort node for `new`, and the reply-count subquery rides
`comment_parent_idx`.

## Where the code is

- `src/lib/community/forks.ts` — `forkPublishedChat` (gates → copy → lineage →
  chat → counter), `forkProvenanceForChat` (the banner, `userId`-scoped),
  `listContinuations`.
- `src/lib/community/comments.ts` — `listComments` / `countComments` /
  `createComment` / `deleteOwnComment` / `tombstoneUserComments`.
- `src/lib/chat/chats.ts` — `createForkedChat`, plus the extracted
  `insertChatWithMessages` that it shares with `createImportedChat` (both
  materialise a whole chat at once; `persistChatTx` loops per message and stomps
  `updatedAt`, which is wrong for both).
- `src/components/community/comments.tsx` (server) +
  `comment-forms.tsx` (the three client islands) — the shared Comments surface.
- `src/components/community/fork-chat.tsx` — `ForkCta` + `BranchFromHere`, one
  modal behind both.
- `src/app/(public)/s/[id]/[[...slug]]/page.tsx` — the mounts.
- `src/app/chat/[id]/chat-panel.tsx` — the provenance banner.

## Decisions worth keeping

1. **The fork pins the story's version, not the character's current one**
   (decision 4). So the catalog gate matches on `character_public_id` — the
   character must still be publicly available — while the chat pins
   `published_chat.character_card_id`, the exact immutable snapshot the story was
   written against. A later character update cannot reach into a fork.
2. **The forker needs a real entitlement to those bytes**, because chat resolves
   cards from the caller's own account. The fork materialises a lineage +
   pointer at the pinned card, reusing an existing public-sourced lineage on that
   same snapshot — the same rule `clonePublicCharacter` uses for `/start/[id]`.
3. **`fork_count` counts private forks; Continuations lists only published
   ones.** The count answers "did anyone take this somewhere"; the shelf is a
   reading surface, and a private chat is nobody's to list.
4. **Anonymous forks stay in Continuations, without a handle.** Unlike the
   profile and persona shelves (identity joins, where listing an anonymous story
   would out its publisher), the shelf is a content chain, and §1.3 requires a
   chain to keep its trail.
5. **The counter is bumped after the chat exists, outside its transaction.** An
   uncounted fork is a cosmetic undercount; a counted-but-uncreated one would
   advertise a continuation that never happened.
6. **Comments render server-side.** Comment text is exactly the long-tail
   indexable content §8.1 says to publish, so the list is a server component and
   the Top/New tab is a plain `?c=` link; only the composer, reply and delete are
   client islands.
7. **One level of threading is enforced server-side, not just drawn that way.** A
   CHECK constraint can't express "my parent's parent is null". Without the
   server check a hand-rolled request could create a third level that lives in
   the table and never renders — the page would be lying about the thread.
8. **A removed comment keeps its slot.** Its replies keep an anchor, and a
   moderation removal stays visible instead of vanishing. The body is projected
   conditionally in `listComments`, so a tombstoned comment's text cannot reach a
   client even by accident.
9. **A forked chat's memory pointers start where an import's do.** The carried
   history must not drag through the metered summariser/extractor on the forker's
   first reply — they didn't write it and shouldn't pay to have it digested —
   while the free local vector index starts at 0 so the fork can recall what it
   inherited.

## Verification

- `npm run test:chat-fork` — 71 booted-server checks (port 3191, registered in
  `ci-http-suites.mjs`): the fork route's whole gate ladder, version pinning
  against a moved catalog card, branch-point truncation, the frozen-copy
  guarantee (a hidden message or unpicked swipe can't arrive via a fork either),
  fork_count vs. Continuations, `fork_of_*` stamping on a later publish,
  anonymous continuations, provenance-banner isolation, and the comment suite
  (one-level rule + no row written, cross-target parent, tombstoned targets, both
  placeholders with the body gone, foreign delete, sort links, the `comment`
  report kind through its parent).
- `/browse` pass: fork from end and from mid-transcript (both confirms, both
  landings), comment + reply, the Continuations shelf, and the unverified-account
  error path on **both** mutations — each shows its own inline "Verify your email
  address…" message, keeps the typed text, and leaves the action available.
- Regressions re-run green: `test:chat-publish`, `test:community-social`,
  `test:import-native`, `test:chat-export`, `test:concurrency`,
  `test:account-erasure`, `test:route-guard`, `test:guards`, `npm test`.

## Residuals (deliberate)

- **A fork of a story whose character has since been updated can't be
  published — and slice 5a must fix it, not merely enable a fix.**
  `publishChat`'s B1 gate (and its UX twin `isCharacterCardPublic`) match the
  chat's pinned `card_id` against `published_character.card_id`, i.e. the CURRENT
  snapshot, so any chat on an older snapshot — forked or not — fails with a
  misleading `character_not_public`. For a fork that is plainly too strict: the
  forker edited nothing, and the pinned card is publicly resolvable right now
  inside the source story's frozen transcript.

  It is rare today (publishing to Discover is admin-only, so the catalog card
  seldom moves) and becomes **routine the moment 5a ships**, because user
  publishing + versions advance `published_character.card_id` on every new
  version. So the fix belongs IN 5a, and is written into its scope
  ([`../roadmap/community/feature-prompts.md`](../roadmap/community/feature-prompts.md)
  §5a): replace the equality with "is this card ANY published version of a live
  character" —

  ```sql
  EXISTS (SELECT 1 FROM published_character_version v
            JOIN published_character c ON c.public_id = v.public_id
          WHERE v.card_id = $1 AND c.archived_at IS NULL AND c.removed_at IS NULL)
  ```

  — which is the honest reading of B1 ("a visitor can resolve exactly this
  card"), since decision 18 makes every published version publicly chattable.
  Single-source the predicate: the two call sites spell the WHERE separately
  today (rule 3). What must NOT change: a card that was never published — a
  private edit, an unpublished remix — still fails, which is the gate working.
- **Comment "Top" ranks by reply count**, because comments carry no reactions in
  v1 (§4). The subquery runs for every root of the target before the LIMIT —
  fine into the thousands; denormalize a counter if a thread ever gets big
  enough to matter.
- **The root list is capped at 100 threads** with no pagination surface (the
  wireframe has none). The cap is disclosed in the UI when hit rather than
  letting the page read as "that's all of them".
- **A fork can create a second library entry** for a user who already owns a
  newer version of the same character — correct (the fork must compose against
  what the story was written with), and the same reuse rule
  `clonePublicCharacter` already uses.
- **No `Change` persona control in the fork confirm** (the wireframe shows one).
  The confirm names the active persona and points at the chat header's picker,
  which is one tap away in the room it drops you into.
- **No notification rows** for `forked` / `fork_published` / `commented` — every
  notification kind is retro-wired in slice 6 with the `notification` table
  (§"built in one slice, activated in a later one").
- Pre-existing and unrelated: the `/s/[id]` character chip uses a plain `<img>`
  on the catalog avatar, so a catalog entry with no avatar bytes renders a broken
  image rather than the initials fallback (4a code path; real catalog cards all
  have avatars).
