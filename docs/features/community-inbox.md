# The notification inbox (community slice 6b)

The retention loop's last missing half. Slices 3–5 shipped every action worth
hearing about — reactions, comments, forks, published forks, remixes, published
remixes, new character versions — and deliberately wrote **no** notification
rows, because the table didn't exist. 6b adds the table and retro-wires all of
them, plus the bell in the app chrome and the `/inbox` page.

Contract: [`../roadmap/community/architecture.md`](../architecture/community.md)
§4 (`notification`) and §10.4 (version updates). Wireframe: "Retention Surfaces
Wireframes" §3a–3d (Claude Design project — see the plan's §Wireframes).

---

## 1. The data model is one index

`notification` (migration **0036**) carries
`id, user_id, kind, target_kind, target_id, count, last_actor_user_id,
last_actor_at, created_at, read_at`, and the aggregation rule is
`notification_open_idx` — **unique on `(user_id, kind, target_kind, target_id)`,
partial on `read_at IS NULL`**.

That one index is the whole lifecycle:

- there is at most **one OPEN row** per (recipient, kind, target), so a repeat
  event can only bump `count`/`last_actor_at` — no write path has to remember
  the rule, and two concurrent events cannot both decide they are the first;
- **reading closes the row**, which drops it out of the partial index, so the
  next event opens a fresh one instead of re-inflating something already seen;
- read rows don't bloat the index they're no longer in, and the unread badge is
  an index-only count on its leading column.

Both reads were EXPLAIN'd at 200k rows (fragility rule 14): the inbox list is an
index scan on `notification_user_recent_idx`, the badge an index-**only** scan on
`notification_open_idx`.

### `count` counts events, not people

The wireframe says "3 people reacted". We render "**3 new reactions**". With no
actor id stored for reactions (decision 17) there is nobody to de-duplicate by,
so "3 people" is a claim the data can't back — one person with three emoji looks
identical. Same house rule as never rendering a fake "0 views".

### The one additive delta: `last_actor_user_id`

§4's column list has no actor column, but "no actor ids stored for `reacted`"
only means something if the other kinds DO name theirs — and the wireframe's rows
are "@rin commented…", "@lio forked your chat". So the column exists, nullable,
and is NULL for exactly two cases:

1. **`reacted`** (decision 17);
2. an **anonymous** publisher — a fork published anonymously reaches the source
   author as "Someone published a fork of your story". ToS §5 promises anonymity
   from the public, and the source author is the public.

Both are decided inside `notify()`, **not at the call sites** — a call site
passes the actor (it must: that is what suppresses self-notifications) and the
module decides whether it is stored. A new surface therefore cannot leak an
identity by forgetting the rule.

---

## 2. Where the writes live

All of them are inside the existing action functions, not their routes, so a
second caller inherits the behaviour (`src/lib/community/`):

| kind | written by | recipient | entry points at |
| --- | --- | --- | --- |
| `reacted` | `toggleReaction` (add only) | target's owner | the target |
| `commented` | `createComment` | the commented content's owner | the content |
| `forked` | `forkPublishedChat` | the story's author | the story |
| `fork_published` | `publishChat`, when the chat carries fork columns | the ORIGINAL's author | the **new** publication |
| `remixed` | `remixCharacter` | the original's creator | their character |
| `remix_published` | the publish core, first publish of a remix | the original's creator | the **remix's** page |
| `character_updated` | the publish core, seq > 1 | every holder of an older published version | the character |
| `story_published` | `publishChat`, after the insert tx | every holder of any published version of the pinned character (deliberately NOT favoriters — "who favorited X" is structurally forbidden, Epic G) | the character (so repeat publishes aggregate to "N new stories") |
| `content_removed` | *nobody yet* — slice 7 calls `notify()` | the author | whatever was removed |

Two ownership questions had to be answered once, not seven times:

- **Who owns a target?** `targetOwner()` in `targets.ts`, beside
  `publicTargetExists`, exhaustive over `CommunityTargetKind` with `assertNever`
  — so a new kind is a compile error, never a silently un-notified surface. A
  `chat_message` resolves through its story; a `bio`'s target id IS the user id.
- **Who acted?** always passed, never always stored (above).

`notify()` **never throws**: it catches, reports to GlitchTip and returns. A
comment must not fail because its notification did.

### `content_removed` has a write path but no writer

The kind, the CHECK, the sentence and the "Content rules" link all exist and are
tested; slice 7's removal cascade calls `notify({ kind: "content_removed", … })`
and is done. Nothing dead was left behind for it — no unused helper, no unused
column (the removal *reason* rides slice 7's own `moderation_action` row; if the
inbox should restate it, that slice adds the column with its own migration).

---

## 3. Reading is the page's own render

Opening `/inbox` marks everything read, in the server render, **after** the list
is read — so the visit that clears the rows is also the one that shows which were
new. That is 6a's view-counting posture applied again, and it buys:

- **no mutation endpoint** — nothing new to authorize, rate-limit or add to
  `PUBLIC_PATHS`;
- **works with JavaScript off**;
- no "Mark all read" button, because visiting *is* the mark (a deliberate
  deviation from the wireframe's §3b header control — it would be a no-op).

The bell links with `prefetch={false}`, because a hover-prefetch that rendered
the page would clear the badge without anyone looking at it.

**Badge freshness, measured** (the `/browse` pass, not inferred). The badge is a
server prop on a layout, and Next reuses a layout across a soft navigation that
doesn't change it:

| navigation | badge |
| --- | --- |
| soft nav within one layout (`/library` → `/personas`) | **stale** |
| soft nav across route groups (Discover's `PublicShell` ↔ `(app)`) | fresh |
| hard load | fresh |

The direction that read as broken — reading the inbox and walking away while the
bell still said "2 unread" — is **fixed**: `RefreshBadge` (a null-rendering
client island on this page) calls `router.refresh()` once, but only when the
visit actually cleared something, so the refreshed render finds nothing unread
and it cannot re-arm. Accepted cost: the rows you just read lose their unread dot
a beat after paint, which reads as "marked read" feedback.

**Still open (deliberate):** a notification ARRIVING while you sit in the app
won't light the bell until a hard load or a route-group crossing. That is polling
or push, and architecture §11.5 parks push post-program with "inbox engagement
data after slice 6" as the trigger.

---

## 4. The chrome

`AppNav` is the shell, so the bell is defined once and appears in **all three
mounts** (`(app)/layout.tsx`, `PublicShell`, `chat/layout.tsx` — each passes
`unreadNotifications` from `countUnread()`). Desktop: a labelled bottom-cluster
row with a right-aligned badge, collapsing to a corner dot on the 64px rail,
exactly like Discord's online dot. Mobile: an icon top-right of the header, since
the bottom bar's four slots are destinations and this is chrome.

`/inbox` itself is a plain reverse-chronological list — no tabs, no filters, no
settings screen (wireframe §3b), split into "This week" / "Earlier" card lists
(by age, never by read state — the post-read refresh would empty a "New"
section under the reader). Unread rows carry a dot and a tinted background;
each row badges its event glyph on the lead image and states its relative time;
a lead image that fails to load falls back to the bare glyph; the whole row is
the link; an entry whose target has no page (a removed comment) renders unlinked
rather than as a dead link. Targets resolve in **one query per kind present**,
never one per row, and deliberately without a liveness filter — a
`content_removed` entry is *about* something that stopped being live.

---

## 5. What is deliberately not built

- **No "replied" notification** — the one genuine product hole here, and it is
  tracked as an OPEN owner decision in architecture **§11 item 6**: a reply
  notifies the content's owner like any comment, so the person being replied to
  never hears about it. Closing it amends the §4 union (a `replied` kind, or a
  `comment` target that resolves to a page); the write is one call beside the
  existing one in `createComment`. Trigger: comments getting real traffic.
- **No un-notify.** Un-reacting writes nothing and never decrements; `count` is
  "how much happened since you last looked". A user toggling a reaction in a loop
  can inflate one row's count — the reaction rate bucket is the brake.
- **No pagination** — the 50 most recent, with the cap disclosed (the gallery's
  24 and favorites' 60 posture).
- **No push, no email, no settings screen** — architecture §11.5 puts push
  explicitly post-program; the in-app inbox is the v1 loop.
- **No nav entry for `/inbox` in the mobile "More" sheet** — the header bell is
  the mobile entry point.

---

## 6. Tests

`npm run test:community-notifications` (54 booted-server checks, port 3186,
registered in `ci-http-suites.mjs`) drives the REAL flows rather than seeding
rows: publish → react ×3 → comment ×2 → fork → publish the fork (attributed and
anonymous) → remix → publish the remix → publish a second version. It asserts
aggregation (3 reactions = one row, count 3), that a `reacted` row stores no
actor, that un-reacting and every self-action write nothing, that **favoriting
notifies nobody**, that the anonymous fork publish stores no actor, the §10.4
fan-out (holder notified, publisher not, and not one of the holder's chats
rewritten), cross-user isolation, `/inbox`'s session gate, the badge, the
`content_removed` render, and that reading closes rows so the next event opens a
fresh one.

Worth knowing when reading that suite: **a forker becomes a holder**. The fork's
entitlement lineage is an unedited clone of the pinned version, so the forker
legitimately receives `character_updated` when that character publishes again.
