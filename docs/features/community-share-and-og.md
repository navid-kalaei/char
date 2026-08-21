# Share, OG cards & the sitemap (community slice 8)

Status: **current truth** (shipped 2026-07-28). The last slice of the community
program — cross-cutting 6 in
[`../roadmap/community/architecture.md`](../roadmap/community/architecture.md)
(§6 `ShareSheet`, §7.1 slug emission, §8 OG + sitemap). Wireframes: "Retention
Surfaces Wireframes" §5a–5e and "Nav Wireframes" in the Claude Design project.

Everything before this slice made content; this one makes it **leave the
platform intact** — a link that unfurls a real card, a URL that is the canonical
slugged one, and a sitemap a crawler can walk.

---

## 1. What shipped

| Piece | Where |
| --- | --- |
| `ShareSheet` — the one share affordance, five mounts | `src/components/community/share-sheet.tsx` |
| OG card DATA (what goes on a card, and whether it blurs) | `src/lib/community/og.ts` |
| OG card PIXELS — one route, seven kinds | `src/app/og/[kind]/[id]/route.tsx` |
| `/sitemap.xml` + `/robots.txt` | `src/app/sitemap.ts`, `src/app/robots.ts`, `src/lib/community/sitemap.ts` |
| The `Favorites` nav entry, in all three `AppNav` mounts | `src/components/app-nav.tsx` |
| The slug-emission guard | `scripts/community-url-guard.mjs` (`npm run test:community-urls`) |

No migration. No new env var. Three new public paths (`/og/`, `/sitemap.xml`,
`/robots.txt`), each a deliberate `src/proxy.ts` edit with its rationale.

---

## 2. The OG card: one route, not five files

Next's file convention (`opengraph-image.tsx` beside a page) was the obvious
choice and is the wrong one here, for a concrete reason: **the image lightbox is
a VIEW of `/c/[id]`** (`?img=<id>`, slice 5c), and the file convention cannot
vary a card by search param. A hand-built route was needed for images no matter
what — and five copies of the template would have been five places for the blur
rule to rot.

So there is ONE route, `/og/[kind]/[id]`, over seven kinds spelled as the same
one-letter namespaces the pages use (§7): `c` · `s` · `p` · `u` · `t`, plus `i`
for the image (a `?img=` VIEW of `/c/[id]`, no page namespace of its own) and `g`
for the gallery (whose id is the SORT, matching the `entity_id` convention
`analytics.ts` already set for that surface). `ogImageUrl()` in
`lib/community/urls.ts` is the only place that path is written.

The two BROWSE cards (`g`, `t`) have no subject of their own, so they borrow one
— and both **prefer a SAFE lead**: the gallery takes the first non-flagged tile,
a tag probes up to four characters for a non-flagged portrait. One flagged member
must not blur a whole shelf while safe art is sitting right there. (The tag card
shipped without that preference and the `/browse` pass caught it: a tag whose
first character happened to be explicit blurred the entire tag.) `/og/g/*` is
additionally gated on `CHAR_GALLERY` — a card must not advertise a page that
404s, the same rule the sitemap follows.

Each page's `generateMetadata` pulls in `ogMetadata(kind, id)` — one helper
returning `openGraph.images` AND `twitter.images` together, because a page that
set only one of them would unfurl the site-default card on half the platforms.

### 2.1 The blur rule (decision 16) — where it lives and why

> **Explicit imagery never leaves the platform inside a card.**

`resolveOgCard()` decides `explicit`, and **the caller cannot pass it in** — so
no page can accidentally opt out. Two sources feed it:

- **an image** carries its own `published_image.explicit` column (§3.3), stamped
  by the generation-time classifier;
- **every avatar-fronted surface** (character, story, persona, profile) has no
  such column — and does not need one. The §10.3 crossover **copies** a
  generated image's bytes into the avatar store, so an avatar's sha256 **IS** its
  generation's hash. One indexed lookup (`isExplicitGeneratedHash`, EXPLAIN'd:
  index scan at 200k rows) answers the question for all four.

Art with **no** matching row — a curated import, a pre-provenance legacy avatar —
answers `false`. §10.2 already grandfathers that content, and blurring every
legacy card would assert "explicit" about art nobody ever classified.

The blurred variant is not a placeholder: it is the real art, full-bleed, blurred
past legible detail and scaled so the crop keeps no sharp edge, under a dark
scrim with the wordmark, the title and an `18+ · View on Char` overlay — the
wireframe's "enticing silhouette". Satori supports CSS `filter: blur()`
(feGaussianBlur under the hood), so this needs no image processing library.

### 2.2 A removed subject has NO card

`resolveOgCard` returns `null` for anything tombstoned, archived or unknown, and
the route answers 404 — so the site-default card unfurls instead. The pages'
tombstone branches correspondingly emit **no** `og:image` override at all
(they already return early with `robots: { index: false }`, §8.1). A taken-down
page must never preview what it used to be.

### 2.3 Art is inlined, not fetched

Bytes go into the card as a `data:` URI read straight from the blob store /
avatar store. The alternative — pointing satori at `/img/<hash>` — turns one
scraper request into two and would make this module need to know its own origin.

---

## 3. `ShareSheet` — one component, five mounts

Mounted on the character hero, the story header, the persona hero, the profile
header, and the image lightbox. Props are `path` (always from `urls.ts`),
`ogPath`, `title`, `label`, `explicit`, and `entity` (the §9 contract — see §3.2).

Three decisions worth keeping:

- **It previews the exact card that will unfurl.** That is the wireframe's whole
  reason for the blurred variant: someone about to paste an explicit link should
  *see* that the preview is safe first. The `<img>` mounts only while the panel
  is open, so no page pays for a 1200×630 render it never shows.
- **The URL is `window.location.origin` + a canonical path.** No env var reaches
  the client and the link is right on every host. The panel is client-only
  (`open` starts false), so there is no SSR/hydration question.
- **Presentation is keyed to the VIEWPORT; the OS handoff to the POINTER.** An
  anchored 320px popover is a layout decision — a narrow window has no room for
  one whatever the input device is — so `useMediaQuery("(max-width: 639px)")`
  (Tailwind's `sm`, exactly where `Modal` stops being a full-width sheet) picks
  popover vs. sheet. `navigator.share` is offered only on a coarse pointer, which
  is the honest signal for "this device has an OS share sheet".

### 3.1 Two deviations from wireframe §5e, both deliberate

1. **Share is its OWN button beside the ⋯, not an item inside it.** `ReportMenu`
   is hidden on your own content — you cannot report yourself — and sharing your
   own work is the single most likely share on the platform. Putting Share inside
   that menu would hide it from exactly the person most likely to want it.
2. **No Discord destination.** Discord has no web share-intent URL; on touch it
   is one tap away behind "More…" (the OS sheet), and on desktop the copied link
   is the path. A button that opened Discord's app with nothing prefilled would
   be worse than no button.

### 3.2 `entity_shared` — the other half of the §9 funnel

Every share fires `entity_shared` with the **same** entity contract
`entity_viewed` uses, plus a `share_channel` (`copy` · `x` · `reddit` ·
`native`), so "views → shares, per surface" is one dashboard question rather than
a join across two shapes. Each page hoists the object it already builds for
`TrackEntityView` into a `const entity` and hands it to both — never a second
hand-built copy (rule 11).

Two details that decide whether the numbers mean anything:

- **`copy` is counted, and it is the one that matters.** Links leave the platform
  through the clipboard far more often than through a named destination, and
  nothing downstream can attribute those.
- **Only SUCCESS counts.** A blocked clipboard fires nothing; `navigator.share`
  fires only after the promise resolves, which it does not do when the user
  dismisses the OS sheet. So the event counts shares, not intents.

### 3.3 The copy failure is its own state

A denied Clipboard API (Safari without a user gesture, a locked-down enterprise
profile, any non-secure origin) must not read as "nothing happened" — the client
half of fragility rule 7 applied to an *action*. So `copyState` is
`idle | done | failed`, the URL lives in a **readonly `<input>`** (selectable and
focusable whether or not the API answers), and a failure selects it and says
`role="alert"`: "Your browser blocked the clipboard — the link is selected above,
press ⌘/Ctrl+C." This was found by the `/browse` pass, where the headless
context denies clipboard writes.

---

## 4. Slug emission everywhere — and the guard that keeps it that way

§7.1 has always said one builder module is the single emission point for every
public path. That rule had no teeth, and slice 8 found **four live bypasses**
accumulated across slices 3a–6c:

| Bypass | Effect |
| --- | --- |
| `personas/publish-persona.tsx` → `` `/p/${id}` `` | bare id, so the "view the public page" link 308'd |
| `published-catalog.ts` → `` url: `/c/${id}` `` | same, on the library ⋯ menu's link |
| `start/[id]/page.tsx` → `` `/start/${id}` `` ×2 | duplicated `startChatUrl` inline |
| Discover page → `` `/start/${c.id}` `` | same |

Every one emitted a **bare** id where the builder emits the slugged canonical, so
each was a needless redirect on a hot link. All four now import the builder, and
`npm run test:community-urls` (wired into `test:guards`) fails the build if a
fifth appears. It flags two shapes: a hand-built dynamic path
(`` `/c/${…}` `` — the interpolation is exactly where a name would have gone) and
a bare literal for a fixed community route (`/gallery`, `/favorites`, `/inbox`,
which now have named constants). `src/proxy.ts` is allowlisted: it is a
deliberately dependency-free middleware leaf, with its prefixes commented as such.

---

## 5. The sitemap

`/sitemap.xml` lists live public characters, stories, personas and profiles, plus
`/` and `/terms` — and `/gallery` **only while `CHAR_GALLERY` is on**, because a
404 in a sitemap is a crawl-budget bug. Excluded by construction: tombstones and
admin-archived rows (at the query, via the same `liveOnly()` predicates the
browse surfaces use), banned users' profiles (a ban is the §5 account tombstone,
so the profile 404s), `/t/[tag]` (a tag has no table and sparse ones are
`noindex` anyway), and every signed-in surface.

Character and persona entries read their subject's **current name** so the URL is
the canonical slugged one — a bare-id sitemap would 308 on every crawl.

`revalidate = 3600`. Two of its four queries are honest **seq scans** at 200k rows
(`published_persona` 11.9 ms, `user` 23.0 ms; the other two are index scans) —
recorded in the source with a `ponytail:` note naming the partial index that fixes
each. It runs once an hour off the request path, and a sitemap is definitionally
"read the whole table".

`robots.txt` exists to point at it. Nothing is disallowed: signed-in surfaces
307 to `/login` with no session, which is a stronger statement than a directive,
and adult content is **self-labelled** in the page template (§8.1), never hidden
from search.

---

## 6. Nav

The inbox bell (6b) and the conditional Gallery entry (6c) were already defined
once in `AppNav`, so all three mounts had them. Slice 8 adds **Favorites** the
same way — unconditional, because `/favorites` teaches the ☆ in its own empty
state, so the entry is the feature's introduction rather than a dead end.

Two structural fixes fell out:

- The More sheet's hand-inlined Gallery special case became a `browseItems`
  array the sidebar, the sheet and `moreActive` all read. **6c's Gallery entry
  was in the sheet but not in `moreActive`**, so standing on `/gallery` on a
  phone lit no tab at all — the exact "you are nowhere" state that derivation was
  introduced to prevent.
- `bg-popover` resolves to **transparent**: `--popover` is not defined in
  `globals.css`. Three community popovers used it (the reaction picker and the
  report ⋯ since 3b, plus this slice's share popover), so all three were
  see-through. Fixed at the root by using `bg-card`, the token that IS defined
  and that `AccountMenu`/`Modal` already use.

The mobile bottom bar keeps its three destination tabs + More; reshuffling those
is a product call this slice deliberately did not make (6c's residual stands).

Full shell contract: [`../architecture/app-shell-and-navigation.md`](../architecture/app-shell-and-navigation.md).

---

## 7. Tests

`npm run test:community-share` — **82 checks**, port 3182, in
`ci-http-suites.mjs`. Runs under `ts-register` so the blur decision is asserted
at the seam that owns it (`resolveOgCard`) — a PNG's bytes cannot be read back
into "which variant is this" — while the ROUTE is asserted over HTTP for
reachability, status family and PNG magic number. It covers:

- a card per surface renders real PNG bytes, including the **blurred** one;
- the two browse cards: `/og/g/*` 404s while `CHAR_GALLERY` is off and resolves
  with art + a count when on (the flag is environment, and the resolver runs
  in-process, so flipping it there is the honest way to assert the ON side
  without a second server boot); a tag card titles its `#tag`, counts its
  characters, prefers a safe lead, and 404s for a tag matching nothing;
- **long names**: a 60+ char character name and story title each render a card
  and are clamped with an ellipsis rather than overflowing;
- the `PUBLIC_PATHS` proof: a **cookie-less** request reaches `/og/…` (200, not a
  307 to `/login`) — the failure that would render every shared link broken;
- unknown kind / unknown id / tombstoned character / tombstoned image → 404, and
  `resolveOgCard` → `null` for each;
- a character whose avatar IS a flagged generation blurs (the §10.3 hash link);
- `og:image` + `twitter:card` + `<link rel=canonical>` on all five surfaces, with
  the lightbox declaring the IMAGE card and its own `?img=` canonical;
- a tombstone page is `noindex` and emits no `og:image` override;
- **nav parity across all three `AppNav` mounts** and neither entry logged-out;
- the sitemap: live+slugged in, tombstone out, flag-gated `/gallery` out,
  signed-in surfaces out, reachable with no cookie; `robots.txt` names it.

`npm run test:community-urls` is the static emission guard (§4), in `test:guards`.

Fixtures are content-addressed exactly as production is (`hash = sha256(bytes)`)
— identical bytes would collapse the explicit and safe characters onto one
`generated_image` row and the blur assertion would prove nothing. They are also
generated at **real sizes** (400×600 portraits, 800×800 gallery art): satori lays
art out from its intrinsic dimensions, so a 1×1 fixture stretches to fill any box
and can never overflow one — it proves the pipeline decodes and blurs, and
nothing about layout.

`/browse` pass (desktop 1440×900 + mobile 390×844): the share sheet on all five
surfaces, the blurred card on an explicit image, the **copy-failure** error path,
Favorites + bell in all three shells, the mobile bottom sheet, and Favorites in
the More sheet. Plus a direct visual read of four rendered cards at 1200×630 with
realistic art — character, long-name (3 wrapped lines, ellipsised, in frame),
tag, and gallery. That last pass is what caught the tag card's missing safe-lead
preference; no assertion in the suite would have.

Regressions green: `test:community-social` 77, `test:persona-publish` 83,
`test:community-browse` 59, `test:character-publish` 97, `test:community-images`
77, `test:profile` 45, `test:onboarding` 59, `test:community-favorites` 50,
`test:community-notifications` 54, `test:chat-publish` 99, `test:guards`, vitest
342.

---

## 8. Residuals (deliberate)

- **A tag card can lag its page by the catalog cache TTL.** Both read the same
  cached public catalog (6c), so they are always CONSISTENT with each other — a
  just-published character is simply absent from both for a few minutes. The
  suite asserts that consistency (server-to-server) rather than presence, which
  is what made an earlier version of the check flaky.
- **The card is rendered per request** with a 1 h `Cache-Control`. No ISR, no
  pre-render: a character's name, avatar and chat count all change, and an hour
  is the same backstop `/api/public-avatar` takes.
- **The profile stat is two list queries** (`characters.length` /
  `chats.length`), not a `count(*)` — the same capped lists the profile page
  itself renders, so a very prolific creator's card understates at the cap.
- **Sitemap caps at 5000 per type, flat, with no index file.** The upgrade path
  (Next's `generateSitemaps`) is named in the source.
- **`APP_URL`/`BETTER_AUTH_URL` is load-bearing for OG and the sitemap** — both
  emit absolute URLs from `resolveAppUrl()`, and a wrong value is invisible from
  inside the app: the pages render fine and only the previews and the sitemap
  point elsewhere. `check:env` now validates the *resolved* public origin
  (localhost is an error once `CHAR_ENV` names a real environment, https +
  no-trailing-slash are warnings) and calls out that **`APP_URL` silently WINS
  over `BETTER_AUTH_URL`** when the two disagree — the previous checks only ever
  looked at `BETTER_AUTH_URL`, so an APP_URL typo passed clean.
- **The `entity_shared` event is PostHog-only**, like `entity_viewed` and for the
  same reason: `/api/analytics/events` is `withUser`, so a dual-fire would 401 on
  exactly the logged-out visitors whose shares matter most. There is therefore no
  server-side share count to rank on — deliberate, since a share is not the §9
  ranking currency.
