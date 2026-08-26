# Public profile `/u/[handle]` & the public-page template (community slice 1b)

Shipped 2026-07-26 (`feat/community-public-profile`). The first
logged-out-reachable content page beyond Discover, and — more importantly —
**the template every later public community page copies** (`/c/`, `/s/`, `/p/`,
`/gallery`, `/t/`; community architecture §8.1). Contract docs:
`docs/roadmap/community/architecture.md` §2 §7 §8 §8.1 §9 §10.2; gate rows:
`docs/architecture/auth.md` §13.

## The public-page template (copy THIS for every later public page)

1. **Live in the `(public)` route group.** The group layout already enforces
   18+ minor lockout → onboarding for signed-in users and falls through for
   logged-out visitors — never build a fifth gate mount.
2. **`src/proxy.ts`**: add the route prefix to `isPublic()` with a why-comment
   (the deliberate-edit rule). Include the bare prefix (`/u`) so it 404s
   instead of bouncing to `/login` and dead-ending.
3. **Server-render ALL content; ConsentGate stays the root-layout client
   overlay.** Crawlers read the full page under the overlay — never serve
   crawlers different content than users (cloaking). Nothing to mount
   per-page.
4. **⚠ NO loading.tsx / Suspense boundary above the page's data lookup.**
   Streaming flushes HTTP 200 before `notFound()` can set the status — even
   from `generateMetadata` (streaming metadata). An unknown id must be a REAL
   404. Discover's skeleton therefore lives in the nested
   `(public)/(discover)/` group. Belt-and-braces: throw `notFound()` in
   `generateMetadata` too.
5. **Param hygiene**: `try { decodeURIComponent(param) } catch { notFound() }`
   (crawler garbage must 404, never URIError → 500), then schema-validate
   before querying.
6. **Metadata**: `generateMetadata` with `alternates.canonical` (id-canonical,
   lowercase); indexed by default (`noindex` is a thin-content tool only).
   The sitewide adult self-labels (`rating: ["adult", RTA]`) live in the root
   layout `other:` — already global, don't repeat.
7. **Shell**: wrap the body in `<PublicShell>` (`src/components/public-shell.tsx`)
   — the ONE public-page mount of `AppShell` (full sidebar signed-in, GUEST
   sidebar logged-out). See `docs/architecture/app-shell-and-navigation.md`.
8. **Analytics**: mount `TrackEntityView`
   (`src/components/community/track-entity-view.tsx`) with the §9
   `EntityViewProps` contract (`src/lib/community/analytics.ts`). PostHog
   capture only — `/api/analytics/events` is `withUser` and would 401 for
   logged-out visitors; the server-side sink is the slice-6 view counter.
9. **Isolation by construction**: public page data loads select only public
   fields / `published_*` tables; the booted-server suite asserts seeded
   private data never appears in the HTML.

## The profile page itself

- `src/app/(public)/u/[handle]/page.tsx` + `profile-tabs.tsx` + `edit-name.tsx`;
  data in `src/lib/community/profiles.ts`; URL built by
  `profileUrl()` in `src/lib/community/urls.ts` (rule 3 — never hand-built).
- Lookup: `lower(handle) = $1 AND banned IS NOT TRUE` — hits 1a's partial
  functional index (`lower()` is strict, no explicit NULL predicate needed —
  same rule as `takenHandles`); **banned users 404** (§5 ban = tombstone).
  Mixed-case URLs resolve; canonical is lowercase. React `cache()`-wrapped so
  `generateMetadata` + page share one query.
- Header: initials avatar (the universal state until the §10.2 generated-avatar
  picker ships in slice 3a) · name + `@handle` · joined month/year · zero
  counts via the `profileCounts()` seam (each content slice replaces its zero).
  Own view (session id match): "This is you", `permanent · locked` handle
  marker, Edit name. **No bio** (ships slice 3 WITH report plumbing, §2), no
  Share/⋯ (later slices).
- Tabs: Characters / Chats / Images / Personas — ARIA tablist (roving
  tabindex + arrow keys), all four panels server-rendered (`hidden` toggle →
  crawlable), intentional empty states; own view adds source pointers
  (none for Images — no surface exists until slice 2).
- Display-name edit: `POST /api/community/profile` (`withUser` +
  `readJsonBody` + `DisplayNameSchema`) → `updateDisplayName()` → expires the
  Better Auth session-data cookie (the `claimHandle` gotcha — AppNav renders
  `session.user.name`, stale for 5 min otherwise) → client `router.refresh()`.

## AttributionChip (first shared community component, §6)

`src/components/community/attribution-chip.tsx` — server-compatible, one
component, N mounts. Discriminated `Attribution` union (assertNever):
`user` (links via `profileUrl`) · `legacy` (creator without a handle —
display-name only, unlinked, §3.1) · `anonymous` · `deleted` (account gone OR
**banned** — a banned creator must not stay a live named link to a 404).
Sizes `full`/`compact`. The union carries **no user id** to the client.
SSR gotcha baked in: `@handle` renders as ONE template string (adjacent JSX
text nodes SSR with a `<!-- -->` separator that breaks matching/copy).

**Discover mount** (cross-cutting 3): attribution resolves **outside** the
`unstable_cache` payload — per-request `listCatalog()` (live rows) →
`attributionUsers()` (PK batch incl. `banned`) — so renames show immediately
with zero cache-shape change. Chip renders in the card's copy stack;
`pointer-events-auto` ONLY on the linked variant (an unlinked chip must not
punch a dead zone in the card's stretched link).

## Verification

`npm run test:profile` (`scripts/profile-tests.mjs`, 45 checks): the full
auth.md §13 gate column (7 states, real TOTP for admin+2FA), zero-private-data,
404s (unknown/invalid/reserved/banned/malformed-encoding/bare `/u`),
case-insensitivity + canonical, crawlability + `rating`/RTA metas, name-edit
(happy/401/400s/isolation/cookie-cache), Discover chip incl. rename freshness.
Plus `test:route-guard`, `db:explain` on both new queries, and a `/browse` pass
(visitor/own/tabs/404/error path/chip click-through).
