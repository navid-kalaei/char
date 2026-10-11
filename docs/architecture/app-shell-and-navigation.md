# App shell & navigation

Status: **current truth** (shipped 2026-07-22).

How the authenticated app is framed: a fixed sidebar on desktop, a bottom tab
bar on mobile, and the one component that owns both. Replaced the previous
sticky top bar (7 flat links + Discord pill + Import/Create buttons).

```
desktop (≥ lg)                          mobile (< lg)
┌────────┬──────────────────────┐       ┌──────────────────────┐
│ C Char │                      │       │ C Char           (NT)│ ← minimal header
│        │                      │       ├──────────────────────┤
│ Discov.│                      │       │                      │
│ Chats  │   page content       │       │   page content       │
│ My ch. │   (scrollable)       │       │                      │
│        │                      │       │                      │
│WORKSHOP│                      │       │                      │
│ Person.│                      │       ├──────────────────────┤
│ Lorebk.│                      │       │ ◎    ▭    ○    ⋯    │ ← fixed tab bar
│ Import │                      │       │ Disc Chat Char More  │
│        │                      │       └──────────────────────┘
│ Discord│                      │        "More" opens a bottom sheet:
│ Admin  │                      │        WORKSHOP rows, Discord,
│ Settngs│                      │        Settings, Admin, Sign out
│[account│                      │
└────────┴──────────────────────┘
 224px ↔ 64px collapsible
```

---

## The one thing to know first

> **`AppNav` is the shell, not a bar — and while NINE places mount it, they all
> go through ONE definition: `src/components/app-shell.tsx`.**

`src/components/app-nav.tsx` takes `children` and renders a flex row: the
sidebar, then the content column. Since the 2026-08-24 consolidation the ONLY
component that mounts it is `AppShell` (which also exports `RailShell`, the
`variant="rail"` door) — a static guard,
`src/components/app-shell-mounts.test.ts`, fails any other import of
`AppNav`/`AppThemeShell`, because every previous hand-copy had drifted (the
studio's rail copy, `PublicShell`'s signed-in copy). The mounts:

| File | Covers | Variant |
| --- | --- | --- |
| `src/app/(app)/layout.tsx` (via `AppShell`) | every authenticated page except `/`, `/u/*`, `/chats/*`, `/images/*` and `/studio/*` | `full` |
| `src/components/public-shell.tsx` (`PublicShell`) | every public page, BOTH states — `/` (Discover), `/u/[handle]`, `/c`, `/s`, `/p`, `/i`, `/t`, and the app-wide 404 (`src/app/not-found.tsx` — every `notFound()` and unmatched route). Logged out this is the GUEST shell (see below) | `full` |
| `src/app/chats/(index)/layout.tsx` (via `AppShell`) | `/chats`, `/chats/import` | `full` |
| `src/app/images/(index)/layout.tsx` (via `AppShell`) | `/images` (My images) | `full` |
| `src/app/images/[ref]/layout.tsx` (via `RailShell`) | `/images/[ref]` — the private image viewer; same posture as the signed-in `/i/[id]` (in flow beside the rail on desktop, full-bleed on phones, `AppFooter` skips it via `isMyImagePage`) | `rail` (forced) |
| `src/app/chats/[id]/layout.tsx` (via `RailShell`) | `/chats/[id]` (+ `/[chatId]`) | `rail` (forced) |
| `src/app/(public)/i/[id]/page.tsx` (via `RailShell`, signed-in branch only) | `/i/[id]` — the image lightbox; logged out it stays a bare `fixed inset-0` overlay with no shell chrome. Desktop only in effect: the rail has no mobile chrome, and the lightbox is full-bleed on phones | `rail` (forced) |
| `src/app/studio/(index)/layout.tsx` (via `AppShell`) | `/studio` — the studio home, a tab-bar destination, so it keeps the mobile header + tab bar (under the rail it had no way out on a phone, VT-017) | `full` |
| `src/app/studio/[characterRef]/layout.tsx` (via `RailShell`) | `/studio/[characterRef]/[sessionRef]` — the chat-driven image studio's session (docs/architecture/studio.md). Gates (18+ → onboarding) live once in `src/app/studio/layout.tsx` for the whole tree — the `/chats` split | `rail` (forced) |

**Public pages mount the shell through ONE component** (community slice 1b):
`PublicShell` — since the guest-sidebar change (2026-08-26) a thin named door
straight to `<AppShell>`, which resolves the session itself. Signed in →
the full sidebar; logged out → the **GUEST shell**: the SAME `AppNav` with
`guest` set — the public destinations plain (Discover, Stories, Gallery; on
mobile they are the tab bar itself), then the signed-in FEATURE pages under a
**"WITH A FREE ACCOUNT"** header (`GUEST_TEASERS` in `app-nav.tsx`: Chats, My
characters, Studio, My images, Favorites, Personas, Lorebooks, Import — in the
sidebar's WORKSHOP seat and in the More sheet). The header is the disclosure:
public never reads as gated, gated never reads as public (unlabelled teasers in
the primary loop were dropped 2026-10-01 for that ambiguity; the labelled
section replaced them 2026-10-11). They are plain links — the proxy bounces a
guest to `/login?next=<page>`, so the click is the funnel. Auth CTAs sit in the
account slot / mobile header / More sheet (login/signup consume `?next=` via
`safeNextPath`), NO account plumbing
(bell, Wallet, Settings, Admin), and the authed data hooks
(`useNavImages`, `useWalletBalance`) disabled so public pages never fire
401ing fetches. The old logged-out `PublicHeader` bar is deleted. Guarded by
`src/components/app-nav.test.tsx`. The old hand-copy lesson still applies:
`PublicShell` never re-implements chrome, it mounts `AppShell`.

**Discover lives in the `(public)` route group, not `(app)`** — it is reachable
logged-out and is also the default post-auth landing. So the `(app)` layout does
*not* cover it, and any change to the shell's props or wrapping has to land in
every mount or `/` silently diverges from the rest of the app. This is the
same route-group hazard documented in
[`auth.md` §13](auth.md#13-the-route-group-gating-trap) — there is no single
choke point for pages. (Discover's page file sits in the nested
`(public)/(discover)/` group so its loading skeleton can't wrap `/u/*` — a
Suspense boundary above a public content page would break its real-404 status,
see auth.md §13.)

`/chats/*` sits outside both groups. Since the 2026-08-21 URL cutover its GATES
live once in `src/app/chats/layout.tsx` and the two child layouts carry only the
shell — `(index)` the full one, `[id]` the rail. `/chats/[id]` mounts it with
**`variant="rail"`**. **There is ONE sidebar system** (2026-08-24): the rail is
that same sidebar forced collapsed — identical 64px width, row style, spacing
and brand row as the user-collapsed state — reduced to the PRIMARY loop
(Discover/Chats/My characters/Studio + account), with **no mobile chrome at
all** (no top header, no tab bar, no More sheet — the chat page's own art
header owns the mobile viewport). The collapse preference is not consulted
(it's `localStorage`, which SSR can't read — the forced prop is what keeps
first paint correct). The brand mark is the **overlay expand**: clicking it
floats the FULL sidebar (`w-56`, wallet, My images, Gallery, bell — the works)
over the content, closing on navigate, outside click or Escape — the
Claude/Midjourney/Notion pattern, so immersive pages never dead-end users away
from the money surfaces. The overlay is transient client state and never
touches the stored preference; the covered rail goes `inert` while it's up.
The rail variant's root is `h-dvh` rather than `min-h-screen`: chat owns the
viewport, and `min-h-screen` would exceed `100dvh` under a mobile dynamic URL
bar and hand mobile chat a body scrollbar. Its body wrapper is `min-h-0 flex-1`,
so a rail page's `h-full` resolves to that row: a page whose content is taller
than the viewport scrolls its OWN inner scroller, never the document. Without
the `min-h-0` the wrapper grew to its content and the studio session's composer
sat below the fold on phones (VT-018).

**Chat zen mode hides the rail through ONE DOM attribute.** The room's ⋯ menu
enters zen (transcript + composer only; the portrait column, both headers and
the side panels go). Those are the room's own children, but the rail is
rendered by the layout ABOVE it, so `useZenMode()` (`lib/hooks/use-zen-mode.ts`)
mirrors the flag onto `<html>` as `data-zen` — the same seam the theme shell
uses to reach portaled content — and the rail's `<aside>` is the ONE reader
(`[[data-zen]_&]:hidden`). The hook's effect destructor removes the attribute,
so leaving the room restores the rail for the next page; the preference itself
lives in localStorage (`char.chat.zen`) so switching chats keeps it. Exit is the
floating button top-right of the transcript or Esc (from anywhere in the room; an open dialog or the ✨ image mode keeps its own Esc first).

### Why a `children` shell instead of a fixed bar plus padding

A `position: fixed` sidebar would need the content to carry a matching left
padding that tracks the 224px ↔ 64px collapse — client state that a server
layout can't read. Making `AppNav` the flex row means the sidebar is a flex item
whose width animates and the content column just flexes; no width is duplicated
anywhere. The sidebar itself is `sticky top-0 h-screen self-start`, so it stays
put during normal page scroll without the content becoming its own scroll
container.

---

## Desktop sidebar

224px, `bg-sidebar` with a `border-sidebar-border` right edge. Order is by
frequency × value of the loop — top slots to the habit surfaces, browse extras
closing the run (2026-08-24 reorder, logged in `docs/archive/design/design-implementation-log.md`):
**Discover / Chats / My characters / Studio / My images / (Gallery, when gated
on) / Favorites**, then a `WORKSHOP` header over **Personas / Lorebooks /
Import**, then a `flex-1` spacer that pins the bottom cluster:
**Notifications**, **Discord**, **Wallet**, **Admin** (only when `isAdmin`),
**Settings**, and the account card.

- **Active state** is a pathname prefix match (`isActive`), exact for `/`.
  Active = `bg-accent text-foreground`; idle = `text-muted-foreground` with
  `hover:bg-secondary`.
- **No badges on Chats.** Characters only reply in-session, so nothing is ever
  "unread". Revisit only if proactive messages ship.
- **The one badge is the bell** (`BellRow`, community slice 6b): unread inbox
  count, capped at `9+`, absent at zero, collapsing to a corner dot on the rail
  exactly like Discord's online dot. It is a **prop**, not a poll —
  `unreadNotifications`, derived server-side by `countUnread()` in the ONE
  `AppShell` (both variants — the rail's overlay renders the bell too), so no
  mount can forget it.
  Its link sets `prefetch={false}`: opening `/inbox` marks everything read, so a
  hover-prefetch that rendered the page would silently clear the badge.
  Consequence to know, MEASURED: the badge is only as fresh as the last render of
  the layout, so a soft navigation *within one layout* leaves it stale (crossing
  between `PublicShell` and `(app)`, or a hard load, renders it fresh). `/inbox`
  therefore ships a `RefreshBadge` island that calls `router.refresh()` after it
  marks rows read — otherwise the bell keeps claiming unread items the user just
  read. A notification ARRIVING mid-session still won't light the bell until the
  next full render; that is polling/push (architecture §11.5, post-program).
- **The one CONDITIONAL item is Gallery** (community slice 6c), sitting after
  My images with the other browse extra, Favorites — Discover at `/` is already
  the browse front door, so the second browse surface does not spend a top
  slot. Like the bell it is a **prop**
  (`showGallery`), resolved server-side by `galleryNavVisible()` in the ONE
  `AppShell`, and it needs BOTH the `CHAR_GALLERY` launch flag and 24 live
  published images: a permanent nav slot leading to four images teaches the
  visitor the surface is empty. The probe is an `OFFSET 23 LIMIT 1` index walk,
  not a `count(*)`, precisely because it runs in the shell on nearly every page —
  which is also why it needs no cache and flips the moment the 24th image lands.
  On MOBILE it lives in the **More sheet**, not the bottom tab bar: the bar's
  three destination tabs are fixed and reshuffling them is a product call slice 8
  deliberately did not make. Without the sheet entry the whole surface would be
  unreachable from the phone chrome.
- **Favorites** (community slice 6a's page, nav entry slice 8) closes the
  primary list, beside Gallery. Unconditional, unlike Gallery: `/favorites`
  teaches the ☆ in its own
  empty state, so the entry is the feature's introduction rather than a dead end.
  It needs no prop, so every mount gets it for free.
- **Gallery and Favorites are ONE array, `browseItems`** — read by the sidebar,
  by the More sheet, and by `moreActive`. That last one is why the array exists:
  6c inlined Gallery into the sheet but never added it to `moreActive`, so
  standing on the gallery on a phone lit **no tab at all** — the "you are nowhere"
  state the derivation below was introduced to prevent. A hand-inlined sheet row
  is how that regression happens; an array is how it can't.
- **No Create item.** "Create character" is a page action in the Discover
  header, not navigation.
- **Connection is not in the nav.** It is reached from Settings, which already
  is a settings TAB since the URL cutover: `/settings/connection`.
- **Archived characters** are reached from the `/characters` header
  (`Archived (N)`), not the nav — `/characters/archived` already treats
  `/characters` as its parent — it is `?status=archived` on that page now.

### Collapse

The panel-left toggle collapses the sidebar to a 64px icon rail: centered 17px
icons, a thin divider in place of the `WORKSHOP` label, `title` tooltips, a
corner dot on Discord instead of the online count, and an avatar-only account
button. Collapsed, hovering the logo swaps it to the expand icon. Both brand
rows are the same height so the toggle never moves between states.

The FORCED rail (`variant="rail"`) is this exact collapsed rendering — same
width, row classes and brand affordance, one `sidebarColumn` helper in
`app-nav.tsx` renders every state — reduced to the PRIMARY loop. Its brand
button opens the full-sidebar OVERLAY instead of expanding in place (see the
`/chats/[id]` section above).

The preference is stored in `localStorage` under `char:sidebar-collapsed` and
read through **`useSyncExternalStore`**, not an effect. SSR and hydration use the
expanded default (`readCollapsedOnServer`), then the stored value applies on the
first client render. Reading `localStorage` during render would desync the
server HTML; `setState` in an effect trips the React Compiler lint.

> Consequence: a collapse-preferring user sees one 200ms shut animation per
> **hard** page load. The shell survives soft navigation, so it is once per
> session. An inline pre-paint script (like the theme ones) is the fix if that
> ever grates — marked with a `ponytail:` comment in the source.

---

## Mobile (< lg)

No hamburger. A minimal top header (brand left; bell + avatar right — the avatar
opens the same account menu, the bell goes to `/inbox` with the same badge) plus
a **fixed bottom tab bar**: Discover, Chats, **+**, Characters, More (guests:
their public tabs with the **+** in the same middle seat). 20px icons over
10.5px labels, `min-h-11` (44px) touch targets,
`pb-[env(safe-area-inset-bottom)]`.

**Navigation feedback** (mobile finding M-6, all widths). One signal —
`lib/hooks/nav-progress`, fed by Next's `onRouterTransitionStart` in
`src/instrumentation-client.ts` — says "a navigation started and has not
landed". The shell reads it to light the DESTINATION's tab/row the moment it
is tapped; `components/nav-progress` (root layout) reads it to draw a thin top
bar once the wait passes 150 ms. A page that can safely have a `loading.tsx`
(a leaf or an `(index)` group with no `notFound()`/`redirect()` beneath, and
no URL-parameter tabs that would blank it on every switch) should have one;
the bar is the backstop for the rest.

**Page transition** (mobile session 6, below `lg`). The same signal drives a
short fade of the page BODY when the new page lands, the way a native screen
changes: `components/page-transition` is the ONE React `<ViewTransition>`
boundary, mounted in `AppNav` around the body slot so the header, tab bar and
sidebar sit outside it and never move; the motion is CSS in `globals.css`
(`--page-transition`, 160 ms, zeroed from `lg` and under
`prefers-reduced-motion`); and `isPageChange` in `lib/hooks/nav-progress` is
the one rule for what animates — a push/replace to another path, but not a
query-only change, a traverse (back), the `/c` sheet opening over a grid, or
paging inside an image viewer. Two things measured in session 6 shape it: the
boundary is NAMED (`page-body`, with `share`) because React drops an unnamed
boundary's enter/exit when a DOM ancestor is what gets swapped (every layout
change remounts the shell), and the class comes from the store rather than
React's `addTransitionType` because Next's router commits an interim
transition that consumes the types before a dynamic page lands. A third rule
(2026-10-06): **a hidden tab never gets a page change.** The browser rejects a
view transition on a hidden document (`InvalidStateError`), and React only
swallows the exact messages it knows — Chrome 154 appended ". Document
hidden", so every tab switch mid-navigation surfaced as a recoverable error.
`nav-progress` drops the flag on `visibilitychange` and never sets it while
hidden; `sentry.client.config.ts` ignores the family for the remaining race.

**The bell on `/inbox` is the way back out** (mobile finding M-5): lit, beside
the avatar's real toggle, it reads as one — so a second tap returns to the
page you came from (`router.back()`), or follows its link to Discover when the
tab was loaded at `/inbox` and there is nothing of ours behind it.

**The centre "+"** (owner ruling 2026-10-04, mobile finding M-3) is the one
accent in the bar and the mobile create door: it opens a two-row sheet, **New
character** (`/ideas/new`) and **New image** (`/studio`). It is a button, never
"current". Studio gave up its tab for it — the studio home is the first row of
the More sheet — and Discover's header "Create character" is `lg`-only so the
phone has one create door, not two. Guests ride the proxy's `/login?next=`
bounce from either row.

**"More"** opens a bottom sheet with the WORKSHOP rows, a divider, then Discord,
Settings, Admin (conditional), and Sign out. It closes on navigation (the
`prevPath` render-time adjustment), on Escape, and on overlay tap.

The More tab reads active whenever the current route is one of the sheet's
destinations, derived from `WORKSHOP` + the tail items rather than a second
hand-written list — so the bar never shows a state where no tab is current, and
adding a row to the sheet cannot desync the highlight.

### Tab-bar clearance lives in the footer, not the shell

`AppFooter` renders in the **root layout** (`src/app/layout.tsx`), a sibling of
and outside `AppNav`. It is the last thing in the document on every page, so the
clearance for the fixed tab bar belongs on the footer
(`max-lg:pb-[calc(64px+env(safe-area-inset-bottom))]`), not on the shell's
content div — padding inside the shell can never reach it, and only opens a dead
gap between the content and the footer. This shipped as a real bug once.

**Docked mobile bars use ONE offset.** Every other fixed or sticky mobile bar (the
character page's Start chat, the persona page's Use/Edit bar, the story's Fork
band, the editor's Save bar, the creator bars) docks at
`bottom-(--tab-bar-clearance)` — a single `:root` variable in `globals.css`
(`68px + inset`). The tab bar is mounted in EVERY full `AppShell` below `lg`,
guests included, so the offset never branches on `signedIn`: that branch is what
left a guest's only Start chat under the tab bar (visual-triage VT-001/002/003).
`tab-bar-clearance.test.ts` fails on a hand-typed 60–89 px bottom offset.

Consequence: the footer spans the full window width beneath the sidebar rather
than starting at the content column. Reviewed and accepted — it reads as a
global site band below the app shell.

---

## Theme tokens

The nav introduced four tokens in `globals.css` (defined for both `:root` and
`.dark`, registered in `@theme inline`). Never hard-code these colours:

| Token | Utility | Value (dark) | Use |
| --- | --- | --- | --- |
| `--sidebar` | `bg-sidebar` | `222 24% 6%` | sidebar + tab-bar surface, one step darker than `--background` (7%) |
| `--sidebar-border` | `border-sidebar-border` | `222 18% 14%` | the quiet seam, lighter than `--border` |
| `--discord` | `text-discord` | `227 58% 65%` | Discord blurple |
| `--online` | `bg-online` | `142 60% 50%` | members-online dot |

> **`bg-popover` is NOT a token this app defines.** `--popover` has never existed
> in `globals.css`, so the utility resolves to *transparent* — three community
> popovers (the reaction picker, the report ⋯, the share sheet) rendered
> see-through for two slices before anyone looked. Elevated surfaces use
> **`bg-card text-card-foreground`**, which is what `AccountMenu` and `Modal`
> already use. Same failure mode as the Turbopack stale-CSS gotcha below, and the
> same lesson: a missing colour token fails silently in every automated check.

> **Gotcha:** a new custom property added to `globals.css` can be served **stale**
> by Turbopack dev — the utility then resolves to *transparent* and fails
> silently (tsc and lint stay clean, the class is in the DOM, it just does
> nothing). Verify against the served chunk, not a screenshot:
> ```
> CSS=$(curl -s localhost:3000/ | grep -oE '/_next/static/[^"]*globals[^"]*\.css' | head -1)
> curl -s "localhost:3000$CSS" | grep -c '<your-token>'
> ```
> `rm -rf .next` and restart; a `touch` is not enough. (See also: never run
> `next build` against a live dev server's `.next`.)

---

## Accent theming across the group boundary

> **Gender theming is PARKED** (2026-08-25). `genderThemeClass` returns `""` for
> every user, so the whole app — signed-in or out — renders the house blue. The
> mechanism is intact and revivable with ONE flag
> (`GENDER_THEMING_ENABLED` in `lib/auth/demographics.ts`), which governs both
> halves: the gender→class mapping AND the admin theme switcher, which is hidden
> while parked (nothing to preview when nobody is themable). The `.theme-*` token
> blocks and the two rules below stay in place, and
> `lib/auth/demographics.test.ts` fails if any of that is deleted. The rest of
> this section describes the mechanism as it behaves when enabled.

`AppThemeShell` mirrors the accent class onto `<html>` so portaled UI
(dialogs, the peek popup, the lightbox — all `createPortal`'d to `<body>`)
inherits the same vars. Two rules keep that honest:

1. **The effect has a cleanup.** Without it the class outlives the component, so
   soft-navigating out of `(app)` left the destination themed while a hard load
   of the same URL was not — one page, two appearances depending on how you got
   there.
2. **Public pages render `AppThemeShell` too** (the signed-in branch of
   `PublicShell`), because `(app)/layout.tsx` does not cover the `(public)`
   route group. Without it the now-persistent sidebar would visibly change
   accent as you moved between `/` (or `/u/*`) and `/chats`. Logged-out
   visitors get no theme and keep the house blue.

---

## Where the pieces live

| Concern | File |
| --- | --- |
| The shell: sidebar (one column, every state), mobile header, tab bar, More sheet, account menu, the rail's overlay expand | `src/components/app-nav.tsx` |
| THE shell definition — `AppShell` (full: + `DiscordInviteModal`) and `RailShell` (= `AppShell variant="rail"`), with the per-request shell data. The ONLY module allowed to import `AppNav`/`AppThemeShell` (guard: `src/components/app-shell-mounts.test.ts`) | `src/components/app-shell.tsx` |
| Mount for every authenticated page except `/`, `/u/*`, `/chats/*`, `/images/*` and `/studio/*` | `src/app/(app)/layout.tsx` |
| Mount for public pages (dual-state: signed-in `AppShell` / logged-out GUEST `AppShell`) | `src/components/public-shell.tsx` |
| Mount for `/chats/[id]` (forced `variant="rail"`, no mobile chrome) | `src/app/chats/[id]/layout.tsx` |
| Mount for `/studio` (full shell) / `/studio/[characterRef]/…` (rail) — gates once in `src/app/studio/layout.tsx` | `src/app/studio/(index)/layout.tsx` · `src/app/studio/[characterRef]/layout.tsx` |
| Mount for `/i/[id]` signed-in (same rail; `AppFooter` skips the page so the in-flow `h-dvh` main doesn't scroll) | `src/app/(public)/i/[id]/page.tsx` |
| Mount for `/chats` + `/chats/import` (full shell) | `src/app/chats/(index)/layout.tsx` |
| Mount for `/images` (full shell) / `/images/[ref]` (rail) — gates once in `src/app/images/layout.tsx` | `src/app/images/(index)/layout.tsx` · `src/app/images/[ref]/layout.tsx` |
| Tab-bar clearance + global footer | `src/components/app-footer.tsx` |
| Accent class + `<html>` mirror | `src/components/app-theme-shell.tsx` |
| Surface/brand tokens | `src/app/globals.css` |

## Adding a nav destination

1. Add a `NavItem` to `PRIMARY`, `WORKSHOP`, or the tail in `app-nav.tsx` — the
   sidebar, the rail, and (for `WORKSHOP`/tail) the More sheet all render from
   those arrays, and `moreActive` derives from them, so one edit covers every
   surface.
2. If the route is a new top-level route or route group, decide its gates
   explicitly — see [`auth.md` §13](auth.md#13-the-route-group-gating-trap).
   Being in the nav grants nothing.
3. Verify at both breakpoints across user states; the active state is a prefix
   match, so a nested route highlights its parent.
