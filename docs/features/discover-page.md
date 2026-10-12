# The Discover page (`/`)

Discover is **one ranked grid**, not a page of shelves. The layout is the "3a"
build from the Discover wireframes: re-engagement leads, the toolbar carries
every browse affordance, and everything below it is a single grid.

```
Discover                          [+ Create character]  ← page header
Pick a character to start chatting.
────────────────────────────────────────────────
Jump back in                          See all →     ← signed-in + has chats only
[resume card] [resume card] [resume card] [·]
────────────────────────────────────────────────
🔍 Search N characters…  Recommended ▾  🎲  🌙     ← STICKY at top-0
🔥 Trending  ✨ New  ⭐ Staff picks  romance  …
────────────────────────────────────────────────
┌──────────┐ ▢ ▢ ▢ ▢
│ ★ Today's│ ▢ ▢ ▢ ▢       one grid, 3-up phone → 6-up desktop
│ spotlight│ ▢ ▢ ▢ ▢
└──────────┘ ▢ ▢ ▢ ▢
        [Show 24 more (22 left)]
ⓓ Discord strip
```

## The rules that make it work

1. **No banner hero.** The daily spotlight is the top-left `col-span-2
   row-span-2` cell of the grid — it reads as content, not as an ad, and costs
   zero vertical space. Same daily rotation as the old hero (**featured** picks
   first, deterministic within a UTC day).
2. **Sections are chips, not shelves.** Trending / New / Most loved / Staff
   picks / Where the hours go are filter chips over the same grid. The labels
   are single-sourced in `src/lib/discover/discover-rank.ts`; since
   2026-10-12 each chip is a SQL predicate in `discover-search.ts`
   (`VIEW_PREDICATES`, keyed by `tagKey(label)`), so `?tag=Trending` narrows
   to exactly the set the page's `addView` tags.
3. **A chip that would match nothing is never rendered.** Every candidate is
   checked against the keywords the page computed (`shippedKeywords` in
   `page.tsx`) — the "no empty sections" guarantee, kept in the new costume.
4. **Filtering happens in place — and on the server.** A chip or a query
   collapses the resume row AND the spotlight, swaps in a `N results for …`
   header with "Back to browse", and narrows the same grid. Nothing navigates;
   the filter lives in `window.history` (`use-discover-filters.ts`). Since
   2026-10-12 (server-side-search migration, Prompt 3) the filtered grid is a
   `usePagedQuery` list from `GET /api/discover/search`: q + tag + sort +
   page are ONE request evaluated by Postgres over EVERY live published
   character (`searchPublicCharacters`, `src/lib/discover/discover-search.ts`),
   never over the rows the browser holds, and a change to any of them restarts
   at page 0. The haystack is `published_character.search_text`
   (`characterSearchFields` + the creator's `@handle`, lower-cased — written by
   the publish core through `publishedSearchText`, re-written on an admin tag
   edit and a handle claim; no backfill — the column shipped before the
   platform had a publication), served by a `pg_trgm` GIN
   index so `ILIKE '%term%'` keeps the substring-per-term semantics of
   `search-terms.ts`. The sorts are `sortComparator` spelled in SQL over the
   materialised `discover_ranking` table (the page's cached ranking getters
   write it). A shared `?q=`/`?tag=` link renders page 0 on the server
   (`initialResults`), so it paints its answer with no flash. The UNFILTERED
   grid is unchanged: the whole live catalog still ships and sorts
   client-side. A failed search page is its own state with a retry, never the
   zero state.
5. **"Recommended" is the default sort** (`compareRecommended`): the trending
   ranking leads in its own order, then lifetime popularity, then name. It is
   deliberately **not** personalised — the viewer's in-progress chats already
   own "Jump back in", so floating them into the grid would spend the best real
   estate on characters they've already found.
6. **"Jump back in" shows only started conversations** (a chat with a user
   turn), newest first, capped at 4. A greeting the viewer opened and abandoned
   isn't something to resume. `getResumeInfoMap` answers the resume target, its
   last-message snippet, and the character's last-activity time in one pass over
   the chat list.
7. **Community proof sits below the grid.** The Discord strip is a footer note,
   never a thing between a visitor and the characters.
8. **The page owns its title and its primary action.** The nav is a sidebar now
   (`architecture/app-shell-and-navigation.md`), so there is no top bar to hang
   a Create button on: the page header carries the `Discover` title, the
   subtitle, and **Create character** — which is deliberately *not* a nav item.
   The toolbar therefore sticks at `top-0`, not `top-14`.
9. **Every global signal is keyed by the catalog PUBLIC id, never the snapshot
   card.** `usage_event.character_id` records the chat's *pinned card*, so the
   usage rankings (popularity / trending / depth / segments) fan in through
   `published_character_version` — see `discover-usage.ts`. Before that join,
   publishing a new version pointed Discover at a snapshot with no history and
   **reset the character's standing to zero**; harmless while only an admin could
   edit a catalog card, routine the moment slice 5a let anyone publish an update.
   The fan-in is done in SQL rather than by summing per-card counts, because
   these are `count(DISTINCT user_id)` numbers and `DISCOVER_PRIVACY_MIN_USERS`
   is a k-anonymity floor over them: summing would let two people who each tried
   two versions clear a floor meant for three people.
10. **"Most loved" is the one purely human signal.** Popularity, trending and
   depth are all inferred from usage; a reaction is somebody choosing to say so.
   It is also version-stable for free (a reaction targets the character's public
   id, not a card). The chip floors at `DISCOVER_PRIVACY_MIN_USERS` reactions —
   two hearts is not "most loved", it's two friends. (No Discover card renders
   the count today; the sort and chip are the only surface. A character can only
   receive the general reactions, so "loved" is every reaction it has.)
11. **"Staff picks" reads `featured_at`, not the card's `favorite` flag.**
   Decision 10's editorial layer, toggled by an admin through
   `PATCH /api/admin/community/characters/[id]`. The old `favorite` flag arrived inside
   imported cards' `extensions.fav` and had no UI anywhere, so curation meant
   "whatever the import happened to carry" — untenable now that Discover is
   user-generated. A fresh instance shows Staff picks empty until an admin
   features something, which is the honest state, and the chip self-hides.
12. **Grid cards carry no 18+ badge, and there is no After Dark / SFW filter.**
   Every visitor has passed the 18+ consent modal, so a per-card badge or an
   NSFW toggle on an adults-only platform was noise (removed 2026-09-12). The
   spotlight badge and the `Saved ✓` marker stay.

13. **A card opens the character SHEET; the sheet's button starts the chat**
   (2026-09-13). Tapping a card used to go straight to `/start`, which clones
   the card into the viewer's library, bumps the creator's `chat_started` stat
   (Trending's lead signal) and lands them in a room whose first reply costs
   wallet money — a curiosity tap was an irreversible one, and Trending was
   rewarding the best portrait. Now the whole card is ONE link to `/c/[id]`,
   rendered as an overlay over the still-mounted grid (Next intercepting route
   `(public)/@modal/(.)c/[id]/[[...slug]]` → `RouteModal`; full-screen below
   `sm`, a centered sheet above; Esc / back / backdrop return to the same
   scroll position; a hard load of the URL is the ordinary page). The card's
   ONE secondary control is the **Chat / Continue pill** (`/start`, or the
   viewer's own chat for a `Saved ✓` card) — an explicit intent, so
   `bumpChatStarted` in `/start` now counts decisions, not taps. Up to three
   **tag chips** on the card filter the grid in place through the same
   `DiscoverFilterContext` the toolbar chips use; the dots pill deep-links to
   the sheet's gallery (`characterGalleryUrl`). Gone on purpose: the split
   target (name → `/c/`, everything else → chat), the long-press / right-click
   menu, and the gallery + profile peek overlays — each was a partial copy of
   the `/c/` page. "Surprise me" still jumps straight into a random chat: it
   is an explicit action. The `/characters` library's ⓘ peek is untouched.

   **Links inside the sheet leave it** (2026-09-15, overlay audit RC1). Next
   keeps a parallel slot's stale content on a SOFT navigation
   (`@modal/default.tsx` only applies on a hard load), so a tag chip used to
   swap the page underneath and leave the sheet up. `RouteModal` now renders
   nothing once the pathname stops being `/c/…` (releasing the scroll lock and
   Escape), and its capture-phase click handler turns a plain click on a link to
   another `(public)` page — tag chip, creator chip, gallery tile, story row,
   "Read in context", a comment's @handle — into `router.replace`, so Back from
   that page returns to the grid, not to the sheet. `/c/<other>` links (remix
   shelf, lineage chain) still push and swap sheets; links that leave the group
   (`/start`, `/login`, `/studio`, the editor) are untouched; modified clicks
   open a new tab as usual. The group's prefixes live in `isPublicGroupPage`
   (`lib/community/urls.ts`), pinned against `src/app/(public)/` by
   `urls.test.ts` — a new top-level public route that is missing from it fails
   that test.

   **Sheet chrome** (2026-09-15, overlay audit F6 F8 F11 F13 F14 F15). The
   profile's `<main>` reserves a top row (`sm:pt-16`) for the ✕ in overlay
   presentation, so it never sits on the guest strip or the ☆ · Share · ⋯
   cluster. The Start-chat / Remix bar in the overlay is `CharacterCtaDock`
   (`character-hero-ctas.tsx`), `position: sticky` as the last child of
   `<main>`, so it stays inside the panel; the page keeps its `fixed` bar and
   footer unpin. Every sort switch (`SortSwitch`, the Comments sort) links with
   `replace` — a sort is a view state, so one Escape still closes the sheet and
   Back on any page skips sorts. `useDialogChrome` focuses the first VISIBLE
   `[data-autofocus]` (the ✕ on desktop, the mobile "‹" below `sm`). The
   intercepting route has a `loading.tsx` (the same `RouteModal`, labelled
   "Loading character") so the backdrop and a skeleton appear on the tap, and
   the dialog is labelled with the character's name.

   **Copy and labels** (2026-09-15, overlay audit F4 F7 F9 F10 N3). The guest
   strip ("Sign in to chat, react and comment.") renders on the page only;
   every gated action in the sheet has its own sign-in prompt. The character
   reaction bar shows a "React" hint beside the "+" until any pill exists. The
   bar's Remix is labelled from `sm` up and a 44px square with a `title` below.
   A creator with no handle gets a non-link chip titled "No public profile yet".
   A tagline cut by the read-time clamp ("…") gets a `more` link (`replace`) to
   About, and the "No description provided." placeholder is never shown as a
   tagline or meta description (`publicTagline` in `lib/characters/characters.ts`).

   **Invariants.** There is ONE dialog layer: the route overlay sits below every
   portal dialog (`z-overlay` < `z-dialog`), and the topmost layer alone owns
   Escape, Tab and the scroll lock (`lib/hooks/dialog-stack`). A link from the
   sheet to another `(public)` page closes the sheet (see above). The sheet's
   `<main>` and the tombstone are `ph-no-capture`; the portal dialogs that show
   character or chat text (Branch-from-here, the narrow Share sheet) carry their
   own, and `Modal` and `ConfirmDialog` are labelled by their `<h2>`, never an `aria-label`
   copy. The
   backdrop closes only when the press starts on it, not in its scrollbar
   gutter (Firefox clicks the scroller there).

   **Known behaviour** (overlay audit F16, F17). The sheet exists only on a soft
   navigation from a hydrated `(public)` page: a reload, a pasted link, a new
   tab or a click before hydration renders the full `/c/…` page. A guest who
   signs in from the sheet (`/login?next=/c/…`) lands on that full page, not
   back on the grid with the sheet open. Both are by design. A dead `/c/…` id
   (soft or hard) lands on the app-wide 404 (`src/app/not-found.tsx`, shelled,
   "Browse characters →") with no sheet and the scroll lock released; Back
   returns to the grid at its previous scroll.

## Where the pieces live

| Concern | File |
| --- | --- |
| Data assembly, view keywords, spotlight pick, page header, shell mount | `src/app/(public)/(discover)/page.tsx` |
| The ONE card builder (gallery, byline, remix badge, saved/resume) — page AND search | `src/lib/discover/discover-cards.ts` |
| Search + tag filter + sorts in SQL; the public page-0 call | `src/lib/discover/discover-search.ts`, `src/app/api/discover/search/route.ts` |
| The search haystack: composition + the handle-claim refresh | `src/lib/discover/search-text.ts` |
| Materialised rankings (`discover_ranking`) the search sorts by | `src/lib/discover/discover-ranking-store.ts` |
| The wire row (ONE declaration; the browse item extends it) | `src/lib/discover/discover-search-row.ts` |
| Chip labels + the sort registry (label AND comparator per `SortKey`) | `src/lib/discover/discover-rank.ts` |
| The usage→character fan-in join (and why it exists) | `src/lib/discover/discover-usage.ts` |
| Reaction counts (the "Most loved" signal) | `src/lib/discover/discover-reactions.ts` |
| Resume target / snippet / last-activity | `getResumeInfoMap` in `src/lib/chat/chats.ts` |
| One-line message preview (pure) | `src/lib/chat/chat-snippet.ts` |
| Filter/sort/gate orchestration | `src/components/discover/discover-browser.tsx` |
| Sticky toolbar + chips | `src/components/discover/discover-toolbar.tsx` |
| Grid, spotlight span, show-more, zero state | `src/components/discover/discover-feed.tsx` |
| Browse card (→ sheet; Chat pill; tag chips; incl. `spotlight` variant) | `src/components/discover/discover-card.tsx` |
| The character sheet's body (ONE component, page + overlay) | `src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx` |
| The overlay route + its shell | `src/app/(public)/@modal/(.)c/[id]/[[...slug]]/page.tsx`, `src/components/community/route-modal.tsx` |
| "Jump back in" row | `src/components/discover/discover-resume-row.tsx` |

## Gotchas

- **`line-clamp-*` sets `display:-webkit-box`.** Any responsive `display`
  utility that wins the cascade (`hidden … sm:block`) silently un-clamps the
  text. Use `max-sm:hidden` instead — this shipped as a real bug once.
- Rankings (trending / engaging / segments) are keyed by the snapshot
  **`cardId`**; the viewer's own lineage id keys ownership and recent use. Mixing
  them up produces silently empty views.
- **`/` is in the `(public)` route group, not `(app)`.** It serves logged-out
  visitors *and* is the default post-auth landing, so it mounts the app shell
  (`AppNav`) and the accent theme (`AppThemeShell`, parked to the house blue —
  see `architecture/app-shell-and-navigation.md`) **itself** — the `(app)`
  layout does not cover it. A shell or gate change made only in
  `(app)/layout.tsx` will silently skip Discover. See
  `architecture/app-shell-and-navigation.md`.
- **No top bar in either state** (guest sidebar since 2026-08-26 — logged-out
  visitors get the same sidebar shell). The toolbar sticks at `top-0`; nothing
  may sit above it.

## Tests

- `npx vitest run src/lib/discover/discover-rank.test.ts` — ranking order,
  snippet truncation/stripping.
- `npm run test:community-browse` — the `Discover card flow` block: the card
  links to `/c/`, only the pill links to `/start`, tag chip + gallery deep link.
- `npm run test:discover-search` — search/tag/sort/page in SQL: a deep-page
  hit, q + tag + every sort, real `total`, tie-stable pages, every removal
  door, `@handle` after a claim, `%`/`_` literal, the 2-char fallback, and the
  public HTTP half (400s, logged-out 200, `saved`/resume only signed in).
- `npm run test:chat-store` — the `Resume info (Discover)` block: resume pick,
  `started`, snippet, max-activity, archive fallout, cross-user isolation.
