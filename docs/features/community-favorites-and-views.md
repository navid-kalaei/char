# Favorites & view counting (community slice 6a)

Epic G plus the §4 view counter. Contract:
[`../roadmap/community/architecture.md`](../roadmap/community/architecture.md) §4
(favorite, view counting) and §9 (anti-abuse). Wireframe: "Retention Surfaces
Wireframes" §2a–2d. Landed 2026-07-28.

Two features in one slice because they are the two halves of "what does a reader
leave behind": one the reader can see (their private list) and one only the
platform can (the ranking currency). They share nothing but a target-kind union.

---

## 1. Favorites — the private star

`favorite (user_id, target_kind, target_id, at)`, PK on the first three, over
`FAVORITE_TARGET_KINDS` = character | chat | image (derived from
`CommunityTargetKind`, never re-typed).

**The privacy promise is structural, not a policy.** Epic G says a favorite
exposes no count, notifies nobody and feeds no ranking, and four things enforce
that rather than one:

- **The PK leads with `user_id`** (unlike `reaction`, which leads with the
  target). A "how many people favorited X" query would have to scan the table —
  the shape of the index makes the forbidden query the expensive one.
- **`favorites.ts` has no count function.** There is deliberately no
  `countFavorites` and no "who favorited this" read to accidentally call later.
- **The API response is `{ favorited }` and nothing else** (`FavoriteStateSchema`).
  An endpoint that never sends a total is one nobody can build a public count on.
- **The star renders no number** — `aria-label` included. Asserted by the suite.

**No `emailVerifiedGate`.** This is the ONE community mutation exempt from §9,
and the omission is the point: unverified accounts "can browse and favorite but
cannot feed the ranking currency". A favorite feeds nothing. The `favorite` rate
bucket is therefore the only brake on it (`CHAR_FAVORITE_RATE_PER_MIN` /
`_PER_DAY`, 60/2000), bounding row growth rather than abuse.

`publicTargetExists` still runs, so a fabricated or tombstoned id can't grow a
row pointing at nothing.

### FavoriteStar

`src/components/community/favorite-star.tsx`, mounted three times: the character
hero (trailing the title), the story header (trailing the title), and the image
lightbox's top bar. The wireframe's whole §2a is "never confusable with the
heart", encoded as: **square** (`rounded-md`) vs the heart's round pill,
**outline until saved** vs filled-and-ringed, **no number** vs a count, and
always at the opposite end of the surface from the ReactionBar — never in the
same cluster, so a mis-tap can't turn a private save into a public act.

Optimistic toggle, rolled back on failure; 401 is its own state with a sign-in
link. There is deliberately no unverified-email branch (there is no such gate).

### `/favorites`

`src/app/(app)/favorites/page.tsx` — in the `(app)` group, which IS the access
story (auth + 18+ + onboarding inherited from that layout; no fifth gate mount).
`requireUserId()` on top scopes every read.

Three tabs as a plain `?tab=` LINK — server state, so a tab is shareable and
back-button-able and needs no client component. All three lists load so the tab
counts are real; each is one capped index scan (`favorite_user_recent_idx`,
EXPLAIN'd at 200k rows) joined to its target table, which both resolves the
display fields and **drops anything tombstoned or archived** — §5's "retained
rows but unreachable", with no cascade needed. Capped at
`FAVORITES_PER_TAB` = 60 with the cap disclosed (the gallery/comment posture).

The empty state is per-tab and teaches: the exact glyph, the privacy promise in
one line, and a CTA to Discover.

---

## 2. View counting — the §4 definition, clause by clause

`entity_view (target_kind, target_id, viewer_hash, at)`, PK on the first three,
plus the denormalized `view_count` columns slices 4a/5a/5c landed dormant.

| §4 clause | where it lives |
| --- | --- |
| one view per (viewer, target) per 24 h | ONE `INSERT … ON CONFLICT DO UPDATE … WHERE at < cutoff RETURNING`: the row is written when the viewer is new, or its `at` moves forward when the last counted view aged out. Anything else returns no row, which IS "already counted today". No read-then-write window. |
| viewer hash = userId, or salted IP logged-out | `u:<userId>` / `ip:<hashIp(ip)>` — reusing the rate limiter's already-salted hash. An IP is PII and a counter has no business naming anyone. No usable IP → one shared bucket (undercount is a wrong number; overcount is an inflatable one). |
| author self-views excluded | the caller passes the author id it already has loaded |
| dedupe rows prunable | `pruneEntityViews` — deleting an expired row only lets that viewer count again, which would have happened anyway. Not scheduled yet (`ponytail:` note); the table is small at current volume. |

**Recorded during the public page's own render**, not from a client beacon. All
four public pages are `force-dynamic`, so this adds no new public mutation
endpoint, no `PUBLIC_PATHS` edit, and no CSRF surface — and views count with
JavaScript off. The cost is that crawlers would count, since §8.1 deliberately
invites them, so announced bots are skipped by user agent. That filter is kept
SHORT (`bot|crawler|spider|facebookexternalhit|slurp`) — an earlier draft matched
`headlesschrome` and silently discarded every real headless-browser view,
including the QA pass that caught it. The 24 h dedupe is the real bound on
anything that slips through: one view per crawler IP per day.

`recordView` never throws — a counter must not take a public page down.

### What went from 0 to real

- the character page's stats row gained a leading **N views** (zeros still drop,
  and an all-zero row still disappears);
- the story page's meta line gained `· N views`;
- the lightbox's top bar shows the image's views;
- the "**Most viewed**" chip on `/c/[id]`'s public-chats shelf and the `viewed`
  sort in message highlights now order by something — both shipped in slices
  4a/5a reading 0 for everything.

---

## 3. Tests

`npm run test:community-favorites` (50 booted-server checks, port 3187, in
`ci-http-suites.mjs`): the gate family (401 / 400 on a non-favoritable kind / 404
unknown + tombstoned) and the §9 EXEMPTION as a positive test; the privacy set
(API shape, no digit in the star's label, the creator's page learning nothing,
the favoriter's profile saying nothing, and no reaction/report/comment row
written); isolation both ways; `/favorites`' session gate, tab scoping, junk-tab
fallback, empty state and the tombstone drop-out; and the view definition clause
by clause — signed-in dedupe, author exclusion, two IPs vs one, the hash never
being the raw IP, a crawler not counting, the window expiring, plus the chat and
lightbox mounts and the "Most viewed" ordering.

Plus a `/browse` pass: the logged-out star prompt, sign-in, star/unstar, the
favorites list, the per-tab empty state, the lightbox star, and the live view
stat.

---

## 4. Residuals (deliberate)

- **No `/favorites` nav entry** — the sidebar entry is slice 8's job (the nav
  wireframe), reached by URL until then.
- **No favorite star on Discover cards or gallery tiles.** The three canonical
  surfaces (character page, story page, lightbox) plus the favorites cards cover
  the wireframe's cases; a star per grid tile is a batch "which of these are
  favorited" read that nothing needs yet.
- **`pruneEntityViews` is unscheduled** — written and tested-by-use, but no cron
  calls it; hang it off the daily retention loop when the table grows.
- **Views are not shown on `/u/[handle]` or the persona page** — neither carries
  a `view_count` column, and neither ranks.
- **The tab counts are list lengths**, capped at 60. A user with 200 saved
  characters sees "60" — honest for what the tab renders, not a total.
- **No un-star-leaves-it-in-place grace** on the favorites page (wireframe §2b's
  "greyed until you navigate away"): the card stays until the next navigation
  because the page is server-rendered and nothing refetches, which produces the
  same user-visible behaviour without a client list.
