# Gallery & tag browse (community slice 6c)

Epic F plus the cross-cutting tag dimension — the two surfaces that let someone
who arrived for one character find the next one. Contract:
[`../roadmap/community/architecture.md`](../architecture/community.md)
§7 (routes), §8/§8.1 (gates + SEO), §11.3 (launch gating). Wireframe: "Retention
Surfaces Wireframes" §1 (gallery) and §4 (tag browse). Landed 2026-07-28 —
**slice 6 is complete.**

Both surfaces are pure READS. There is no new API route, no new mutation, no new
table, and no new rate-limit knob: every gate that matters was already built, and
this slice's job was to point them at content that already exists.

---

## 1. The two launch decisions (owner, 2026-07-28)

§11.3 left two questions open. Both are now answered, and the answers are the
reason the gating looks asymmetric:

**Only `/gallery` is env-flag-gated** (`CHAR_GALLERY`, default OFF). The page
404s while the flag is off — indistinguishable from a route that does not exist,
not a teaser. `/t/[tag]` is deliberately **not** gated: tag chips link there from
Discover, every character page and the Discover peek sheet, and a flag that
turned those into dead links would be worse than having no flag at all.

**The sidebar entry additionally needs 24 live published images**
(`GALLERY_NAV_MIN_IMAGES`) — one full desktop masonry screen (4 × 6), the point
at which the page reads as a place rather than a stub. The two gates are
independent on purpose: the flag can be on (page shareable, indexable, linkable)
while the nav stays clean.

The nav label is **"Gallery"**, not the wireframe's proposed "Stills" — the route
is `/gallery` and `/c/[id]` already says "Gallery" and "Back to gallery", so the
alternative would have been a second word for one thing.

### The volume gate is a probe, not a count

`galleryNavVisible()` runs in the app SHELL — all three `AppNav` mounts, i.e.
nearly every page in the product — so it asks "is there a 24th live image":

```sql
SELECT 1 FROM published_image WHERE removed_at IS NULL LIMIT 1 OFFSET 23
```

That walks exactly 24 entries of `published_image_live_recent_idx` and stops
(EXPLAIN'd at 200k rows: index-only scan, 0.04 ms). A `count(*)` would read the
whole live set to answer a yes/no question. Because it is O(24) it needs **no
cache**, which is what makes the threshold honest — it flips the moment the 24th
image lands, and it is testable at runtime instead of hiding behind a
five-minute window.

It returns `false` on any failure. That is normally rule 7's forbidden collapse
of "couldn't load" into "nothing" — permitted here because the entry is
decoration for an optional surface, and a shell that 500s over a nav probe takes
the whole app down.

---

## 2. `/gallery` — the global image gallery

`(public)` route group, so the 18+ lockout → onboarding gates and the crawlable
ConsentGate overlay are inherited, not re-implemented (auth.md §13). No
`loading.tsx` above it: streaming would flush a 200 before `notFound()` could set
the status — the slice-1b lesson, and it matters here because the launch flag's
answer IS a 404.

### What it shows, and the one rule that is easy to get backwards

Every live publication, platform-wide. **Images hidden by the character's creator
are still in it.** A hide is decision 19's page curation — "not on my page" — and
it has never meant "gone" (5c already keeps hidden images on the publisher's
profile tab). The global gallery is the publisher's shelf, not the character's.
`removed_at` is the only exclusion, because a tombstone *is* gone (§5).

The suite asserts both halves of that sentence, because getting it backwards
would silently delete work from a surface and nobody would notice.

### Liveness is a JOIN, not a post-filter

The lightbox IS the character page (`/c/[id]?img=…`, §3.3), so an image whose
character has left the live catalog is a tile that leads to a 404. Removal
already cascades to images (§5); an **admin archive** does not. The feed query
therefore INNER JOINs `published_character` on `archived_at IS NULL AND
removed_at IS NULL`.

The first implementation filtered against the cached Discover payload instead —
correct-looking, and wrong: a browse surface would have inherited another
surface's five-minute staleness window, so an archived character's images would
have kept tiling for minutes. Doing it in SQL takes effect on the next request,
which is what the suite pins.

### Six sorts, one query (grown from two, 2026-08-20)

`?sort=` as plain LINKS (server state — shareable, back-button-able, no client
component). **Trending is the default** — all-time Top compounds early winners
and goes stale; a windowed default keeps the landing view alive. `"top"` stays
the WIRE VALUE for Most loved, so shared `?sort=top` URLs and the three
hardcoded callers (`/t/[tag]`, Discover, the OG card) never churned. One query
per sort; each joins ONLY the aggregate its ORDER BY reads, and every ranking
tie-breaks by recency:

| sort | ranks by | plan at 200k rows (index-scan verdicts) |
| --- | --- | --- |
| Trending (default) | reactions in the last 7 days (`TRENDING_WINDOW_MS`; `reaction.at` is epoch ms, so the cutoff is a JS bind) | reaction-PK slice, `at` filtered post-scan — 0.04 ms aggregate |
| New | recency | `published_image_live_recent_idx`, stops at the cap — 0.06 ms |
| Most loved (`top`) | all-time reactions | reaction-PK slice + top-N heapsort of the live set — ~30 ms |
| Most viewed | `published_image.view_count` (the §4 lightbox counter) | top-N heapsort of the live set — ~35 ms |
| Most chatted | `published_character.chat_started_count` on the already-joined catalog row | top-N heapsort of the live catalog — ~23 ms |
| Most commented | live comments (`removed_at IS NULL` inlined — a removed comment stops counting immediately) | leading-column match on `comment_target_idx` — 0.14 ms aggregate |

Most chatted is deliberately the stampable `/start` counter, not Discover's
k-anon distinct-user aggregate: that aggregate costs ~1 s and is only acceptable
behind `unstable_cache`, and a cached rank cannot be composed with an uncached
SQL `LIMIT` without producing wrong orderings. The `ponytail:` note in
`gallery.ts` names both upgrade paths. **Deliberately not cached** — a publisher
sees their image the moment they publish it.

The feed's `reactionCount` is now the RANKING count only (all-time under `top`,
windowed under `trending`, 0 elsewhere); the gallery page is a feed read plus
ONE `readReactionsForTargets` batch (the `/c/[id]` pattern) that feeds the
per-tile quick-react bars below.

### "Infinite scroll" without a fetch loop

Discover's pattern: the whole capped page (240, disclosed) is server-rendered and
`ImageMasonry` reveals it as the visitor scrolls, then hands over to an explicit
button so the footer stays reachable. No cursor endpoint, no new public route,
and the first screen renders with JS off. The `IntersectionObserver` is torn down
by the effect's destructor (rule 12).

Masonry via CSS `columns` — generated art is portrait, square and landscape at
once, and the 5c square crop (right for a small shelf) throws away composition on
a page where the art is the content.

### Tiles: quick-react, attribution, and the Create CTA (2026-08-20)

Gallery tiles mount the live `ReactionBar` as a FOOTER under the art. §2a's
concern — a react tap confusable with the navigate tap — is answered
structurally: the `<Link>` wraps only the art and the bar is a sibling element,
so there are no pointer-events tricks and no button-inside-anchor. The bar is
opt-in per mount (`ImageTile`'s `quickReact` prop): the tag page and the profile
tab keep the passive reaction-total pill (`ReactionCount`). A signed-out visitor sees SSR'd counts; a tap
gets ReactionBar's own inline "Sign in to react" prompt, whose `returnTo` is the
CURRENT sort's URL — after login the visitor lands back on the exact view they
left. The private ☆ still never appears on any grid; it lives in the lightbox.

Tiles also reveal the character's name on hover/keyboard-focus (bottom gradient
scrim — touch has no hover; the lightbox names the character there), and the
header carries the page's one primary action, **Create → `/studio`** (logged-out
visitors ride the proxy's `/login?next=/studio` bounce). Six chips don't fit one
mobile row, so the sort nav is a horizontal scroller under the title row.

**Migration 0037** — `published_image_live_recent_idx` on `(published_at)`
partial on `removed_at IS NULL`. Every other index on the table leads with a
scoping column, so "the newest live images, platform-wide" could use none of them
and seq-scanned + sorted the whole table.

---

## 3. `/t/[tag]` — tag browse

### A tag has no table

It is a string on a published character's card (or its catalog `tags_override`),
so "what is under #tsundere" is answered by filtering the already-cached public
catalog — no query, no index, no write path, nothing to keep in sync. That is
also why `src/lib/community/tags.ts` is PURE and client-safe, and why its whole
surface is unit-tested without a database.

**Images have no tags at all.** An image is under a tag because the CHARACTER it
depicts is, which is the honest reading of the wireframe's "1.4k images" and why
`listGalleryForCharacters()` takes resolved character ids: the tag → characters
step already happened.

### One tag, one URL

Identity is `tagKey()` — lowercase, alphanumerics only — so "Sci-Fi", "sci fi"
and "SciFi" are one page, one count, one set of results. Any other spelling 308s
to the canonical key, the same id-canonical posture §7.1 gives slugs. A tag that
normalizes to nothing (`/t/---`) is a 404; an empty but well-formed tag is a
**200** with the nothing-here block, because that is a real answer about a real
tag.

`tagKey` lives in `types.ts` (the pure leaf) and has THREE consumers that used to
disagree: `characters.ts` normalizes what it STORES, `urls.ts` normalizes what it
LINKS to, and the Discover page had its own copy for chip matching. Three
normalizers is three ways to disagree about whether two tags are the same tag.
The tag stoplist moved the same way, for the same reason — Discover's chip row,
the character page's links, and which tags get a page worth indexing must agree.

### The mixed grid

`?show=all|characters|images`. "All" INTERLEAVES — roughly one character per two
images, deterministically (a crawler and the visitor it sent must see the same
page) — because §4a's whole point is that a tag reads as a place, not two lists.
Characters are BORDERED cells with a name; images are borderless art. The border
is what tells them apart at a glance.

A segment with nothing behind it DIMS but stays clickable, so its own honest
empty state is reachable.

### The sparse state

Whenever the active segment has a hole to explain, the §4b block renders: what
the tag has, what it lacks, and **related tags** — the tags that co-occur most
with this one, falling back to the platform's most-used tags for a fully-empty
tag. Instead of a dead end, a live neighbour.

Thin tag pages (< 3 items) get `noindex`. That is §8.1's ONE legitimate use of
noindex — a thin-content tool, never a content-rating one. Explicit pages stay
indexed.

Caps: 60 characters + 60 images, disclosed when hit (`ponytail:` — the same call
the 5c gallery and the 4b comment list made).

---

## 4. Tag chips became doorways

`TagChip` (`components/community/tag-chip.tsx`) is the ONE tag affordance, mounted
on the character page hero and the Discover peek sheet. Before 6c each spelled
its own `<span>` and `/c/[id]` carried a "clickable tag browse is slice 6" note.

The peek sheet needed one real change: it used to merge traits and tags into one
deduped `chips` array. They are now carried separately, because a tag is a
doorway and a trait is prose the summariser invented — merging them would either
make traits into dead links or leave tags unclickable.

Stoplisted platform tags ("ROOT", "GPT4") are dropped rather than linked, and the
suite asserts `/t/root` is never emitted.

---

## 5. Analytics

`ENTITY_KINDS` gained `gallery` and `tag` — page-level entities like `profile`,
not social targets. `entity_id` is the active SORT for the gallery (so "do people
use Top or New" is answerable) and the normalized tag key for tag pages (so
"which doorways actually get used" is answerable — nothing else in the program
says that about the long tail).

---

## 6. Tests

`npm run test:community-browse` — **59 booted-server checks**, port 3185,
registered in `ci-http-suites.mjs`:

- the content rules (tombstoned out, creator-hidden IN, archived-character tiles
  dropped);
- both sorts, including a reaction flipping Top;
- the tag filter across spellings, the segments, the sparse state, the fully
  empty tag, the canonical 308s, and the 404 family;
- tag chips linking from `/c/[id]`, and the stoplist NOT linking;
- the **gate matrix for both pages across all six states** (logged-out,
  onboarded, unverified, authed-not-onboarded → /onboarding, stored minor →
  /eighteen-plus, admin without 2FA, admin with 2FA);
- the sidebar gate BOTH ways (below the threshold absent, above it present on the
  `(app)` and `PublicShell` mounts, absent for a logged-out visitor);
- and the launch flag's OFF side, which needs a **second server boot** with
  `CHAR_GALLERY` unset — the flag is read from the environment, and that is the
  only honest way to prove "off means gone".

Plus `src/lib/community/tags.test.ts` (17 unit cases over the pure tag layer:
spelling equivalence, stoplist, label tie-breaks, per-item counting, related-tag
fallback) and a `/browse` pass: the consent overlay above server-rendered
content, the masonry, Top ranking the reacted tile first, the tile → lightbox
funnel landing on the canonical slug with the Start-chat CTA, tag-chip
navigation, the mixed grid at desktop and 2-column mobile with no horizontal
overflow, and the empty tag with `noindex` confirmed in the DOM.

---

## 7. Residuals (deliberate)

- **No sort control on `/t/[tag]`.** The wireframe has a "Top ▾" on the right;
  characters are ordered by the catalog and images by reactions, which is the
  Top behaviour, and a second control competing with the segment row earns its
  place only once a tag has enough content for the order to matter.
- **No ☆ follow-the-tag** (wireframe §4a's tag-header star). `favorite` accepts
  character | chat | image; a `tag` target would amend the decided §4 union, and
  a "followed tags" surface to feed has not been designed. Worth raising with
  the §11 item-6 `replied` decision rather than smuggling in here.
- **No sidebar entry on the mobile bottom TAB bar** — the conditional Gallery
  entry lives in the More sheet on mobile. Reshuffling `TABS` is slice 8's nav
  integration.
- **The lightbox's "‹ Back to gallery"** still points at the character page's own
  gallery section (5c's link), not at `/gallery`. Correct for the 5c entry point
  and merely indirect for the new one; a per-referrer back link is state this
  page deliberately does not carry.
- **Flat caps, no paging** on both surfaces (240 / 60+60), disclosed in the UI.
- **`/gallery` has no tag filter** and `/t/[tag]` has no search — the wireframe's
  "search stills" box is not built. Both are browse surfaces over a catalog that
  currently fits on one screen.
