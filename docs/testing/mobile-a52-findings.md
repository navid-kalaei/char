# Mobile findings — Samsung A52 (412×915, touch)

Flaws reported from a real-device pass, 2026-10-04.

**Process for every flaw:**

0. The A52 is the SAMPLE device, not the target. Every fix is breakpoint- and
   content-driven and is checked at other sizes too (320 and 360 wide, tablet,
   landscape, desktop) — nothing is tuned to 412×915.
1. Verify and fact-check the report; find the root cause.
2. Check desktop web too — a flaw seen on the phone is not assumed to be
   mobile-only.
3. Sweep for the same class of issue elsewhere and investigate each sibling.
4. Write the finding here with a proposed fix.
5. Ask the owner to confirm the fix, then apply it.

---

## M-1 — Signing out lands on `/login`, not Discover

**Status:** fixed 2026-10-04 (owner chose Discover; applies to desktop too — one shared handler)

**Report.** After "Sign out" the user is sent to the login page; unclear
whether it should be Discover instead.

**Verified.** Yes, and it is not a gate bouncing the user — it is the
destination the handler asks for. `handleSignOut` in
`src/components/app-nav.tsx:515` does `await signOut()` then
`router.push("/login")` + `router.refresh()`. Not mobile-specific; desktop does
the same.

**Root cause.** A leftover from before the app had a public surface. When every
page required a session, `/login` was the only place a signed-out user could
be. Since then `/` (Discover) became public (`PUBLIC_PATHS` in `src/proxy.ts`)
and, on 2026-08-26, got the guest sidebar with Sign in / Sign up CTAs. The
sign-out handler was never revisited, so signing out now drops the user on a
form asking them to do the opposite of what they just did.

**Recommendation: go to Discover (`/`).** A login form after logout reads as
"something went wrong / you were kicked out"; Discover confirms the logout
(guest sidebar, auth CTAs one tap away) and keeps the user in the product. It
is also what a logged-out visitor sees on a fresh visit, so the two states
match.

**Proposed fix (one line).** In `handleSignOut`, replace the
`router.push("/login")` + `router.refresh()` pair with
`window.location.assign("/")`. A full navigation rather than a client push on
purpose: it discards the client router cache and every in-memory SWR cache
(wallet, inbox, latest images), so nothing from the signed-in session can
flash in the guest shell.

**Left alone.** `src/app/eighteen-plus/exit-actions.tsx:33` also pushes
`/login` after sign-out. That one is correct: it is the under-18 lockout page,
and sending a blocked account to browse Discover is the wrong message.

**Verify after fix.** At 412×915: sign out from the mobile menu → lands on `/`
with the guest sidebar, no signed-in chrome; Back does not restore a signed-in
page; a protected URL (`/chats`) still redirects to `/login`.

### M-1 follow-up — the other identity-changing flows (fixed 2026-10-04)

A sweep of every client flow that changes who is signed in found the same two
habits elsewhere:

- **Delete account** (`settings/account/account-form.tsx`) sent the user to
  `/login` — a login form for an account that no longer exists. Now `/`.
- **Email sign-in / sign-up** (`components/auth-form.tsx`) used a soft
  `router.push(next)` while the 2FA path used a full load. Now a full load on
  both. `next` is already `safeNextPath()`-ed by the login/signup pages.
- **18+ lockout "Sign out"** (`eighteen-plus/exit-actions.tsx`) keeps `/login`
  as its destination but is now a full load too.

Unchanged and correct: the 2FA challenge (already a full load), Discord
sign-in (full-page OAuth redirect), reset-password (no session yet; `/login`
is the right next step).

**Verify.** Sign in with email → lands on the requested page, signed-in
sidebar; sign in from a `?next=/chats` bounce → lands on `/chats`; delete a
throwaway account → lands on Discover as a guest.

---

## M-2 — Guest "Sign in" button in the mobile header looks awkward

**Status:** fixed 2026-10-04 (outlined version)

**Report.** Logged out on Discover, the header's Sign in button looks awkward
and not mobile-friendly.

**Verified** at 412×915, logged out (`src/components/app-nav.tsx:973`). Three
things are wrong with it:

1. **It is a slab.** The button is a filled accent block 44px tall inside a
   56px header — 6px of air above and below, so it reads as a banner jammed
   into the bar, taller than the brand mark beside it.
2. **Two accent buttons stacked in the same corner.** Directly beneath it sits
   Discover's own filled "+ Create character". Two solid blue CTAs 30px apart
   compete, and neither reads as primary.
3. **The hierarchy is inverted versus desktop and the More sheet.** Both of
   those say "Create account carries the accent, Sign in stays quiet". The
   mobile header gives the accent to Sign in.

**Root cause.** `<Button size="sm" className="h-11">` — the 44px touch target
was achieved by inflating the *visible* button instead of the *tap area*, and
the default (filled) variant was kept. The comment says it was carried over
from the old `PublicHeader`.

**Desktop.** Not affected — the header is `lg:hidden`; the desktop guest
sidebar already has the quiet Sign in under an accent Create account. The fix
is in the one shared shell, so every public page (`/`, `/i`, `/s`, `/c`, `/u`,
404) gets it at once.

**Siblings.** Searched for other small buttons inflated to touch height. The
rest (`image-states`, `image-library`, `comment-forms`) use
`pointer-coarse:min-h-11` on buttons that sit in content rows, not in a 56px
bar — they look right and are left alone.

**Proposed fix.** Make it quiet and normal-sized, and move the 44px target to
the link around it:

- `variant="outline"`, plain `size="sm"` (36px visible), no `h-11`;
- the wrapping `<Link>` becomes `flex h-11 items-center` so the tap area stays
  44px tall.

Result: one accent CTA per screen (Create character), a Sign in that matches
desktop's quiet treatment, and the touch target unchanged.

**Alternative considered.** Show both "Sign in" (quiet) and "Sign up" (accent)
in the header, as many apps do. Rejected for now: at 412px it crowds the brand
and re-creates the two-blue-buttons problem with Create character below.

**Verify after fix.** 412×915 logged out on `/`, `/i`, `/s`: Sign in is an
outlined 36px button, vertically centred, tap area ≥44px; signed-in header
unchanged; desktop unchanged.

---

## M-3 — Should "Create character" move to the centre of the bottom bar?

**Status:** done 2026-10-04 — owner chose option B

**Today.** "+ Create character" exists on mobile only as a button in
Discover's page header (`(public)/(discover)/page.tsx`). It is at the top of
the screen (outside thumb reach), only on that one page, and it squeezes the
"Discover" title so the subtitle wraps. The bottom bar is defined in
`src/components/app-nav.tsx` (`TABS` / the guest list):

- signed in — **5 slots**: Discover · Chats · Characters · Studio · More
- guest — **4 slots**: Discover · Gallery · Stories · More

**Assessment.** A centre create button is a sound mobile pattern and fits this
app: it is in the thumb zone, available from every tab, and it frees the
Discover header. The constraint is room — the signed-in bar is already at five
slots, and six is too many (60px per slot on a 360px phone). So something has
to move. Guests have room for it as-is.

**Options.**

- **A — "+" creates a character; Studio moves to the More sheet.** Smallest
  change. Cost: Studio (the image-generation door) loses its tab.
- **B — "+" opens a two-row sheet: New character / New image.** Studio's tab
  folds into the "+"; the studio home stays reachable from More. One extra tap
  for either creation, but both creation flows share the prime slot. Slightly
  more to build (reuses the More-sheet pattern).
- **C — leave the bar alone.** Keep the header button; only tidy its layout.

Whichever of A/B is chosen, Discover's header button is hidden below `lg` (no
duplicate), and desktop is unchanged — the sidebar and Discover header keep
their Create character.

**Recommendation.** B, if image generation matters as much as character
creation; A if the bar should push characters specifically.

**Shipped (B).** `src/components/app-nav.tsx`: the bar is now Discover · Chats ·
**+** · Characters · More (guest: Discover · Gallery · **+** · Stories · More).
The "+" opens a sheet with New character (`/ideas/new`) and New image
(`/studio`); Studio is the first row of the More sheet and still lights the
More tab. Discover's header button is `lg`-only. Desktop unchanged.

**Verify.** 412×915, signed in and out: "+" centred, both rows navigate, sheet
closes on Escape / backdrop / navigation; More → Studio opens the studio home;
Discover's header shows no Create button on the phone but does on desktop.

---

## M-4 — Bottom sheets cannot be dragged down to close

**Status:** fixed 2026-10-04 — owner chose the library route (Base UI), and to
move the whole app off Radix in the same pass

**Report.** On the More sheet and the new "+" sheet, pressing the top of the
sheet and pulling down does nothing.

**Verified — by reading the code, not a guess.** No bottom sheet in the app
has any drag handling. The handle bar at the top is a plain `<div aria-hidden>`
with no pointer or touch handlers; `ui/modal.tsx` says so outright: *"Grab
handle … Decorative: the sheet is dismissed by the ✕, Escape or a backdrop
tap."* The sheets close only by tapping the dimmed area, Escape, or (Modal) ✕.

**Root cause.** A design affordance shipped without its behaviour. The hi-fi
mocks draw every mobile sheet with a grab handle, so the handle was added for
looks; the gesture it promises was never built. A grab handle that cannot be
grabbed is worse than none — it is exactly the gesture a phone user tries
first.

**Desktop.** Not applicable: these are sheets only below the `sm`/`lg`
breakpoints; from there up they are centred cards or do not exist, and the
handle is hidden.

**Siblings — every grab handle in the app (same flaw in all but one):**

| Sheet | File | Drags? |
|---|---|---|
| More sheet, "+" sheet | `components/app-nav.tsx` | no |
| Every `Modal` (Remix, Report, publish, pickers, confirms…) | `components/ui/modal.tsx` | no |
| Message actions (long-press a chat message) | `app/chats/[id]/message-row.tsx` | no |
| Memory entity actions | `components/memory-drawer.tsx` | no |
| Reaction picker | `components/community/reaction-bar.tsx` | no |
| Image-page comments rail | `components/community/lightbox-rail.tsx` | yes — its own threshold drag (peek/expand), left alone |

**Considered first.** A ~40-line `useSheetDrag` hook (no dependency, plainer
feel), and shadcn's older Drawer (built on `vaul`, which is unmaintained).
shadcn's current Drawer is built on **Base UI**, which is maintained and has
swipe-to-dismiss built in — the owner chose that.

**Shipped.**

- **`src/components/ui/drawer.tsx`** — the one bottom-sheet primitive, on Base
  UI's Drawer: the sheet follows the finger, closes on a long pull or a flick,
  snaps back on a short one, hands a scrolled body's drag over at its top
  edge, and closes on the Android back button. Mounted non-modal with Base
  UI's Escape cancelled, so Escape / focus trap / scroll lock stay with
  `dialog-stack` (rule 17) and sheets still stack with the non-drawer dialogs.
- **All five sheets** use it: More and "+" (`app-nav`), every `Modal`
  (`ui/modal` — bottom sheet on the phone, unchanged centred card from `sm`,
  where swiping is switched off), message actions, memory entity actions, the
  reaction picker. The comments rail keeps its own peek/expand drag.
- **Radix removed.** `ui/dropdown-menu`, `ui/popover` and `ui/tabs` are now
  Base UI (shadcn `base-nova`); their nine consumers moved to the Base UI
  idioms (`render=` instead of `asChild`, `onClick` + `closeOnClick={false}`
  instead of `onSelect` + `preventDefault`, `DropdownMenuLinkItem` for link
  rows). `radix-ui` is uninstalled; `components.json` is `base-nova`.

**Found and fixed on the way.** A dialog opened from the chat ⋯ menu took
focus and then lost it back to ⋯ (Base UI returns focus in a microtask after
the menu unmounts) — the queued action now runs one macrotask later. Two
styles keyed on Radix's `data-state=open` now use `data-popup-open`.

**Checked.** 1,697 unit tests, typecheck, lint, guards. In a browser at
412×915 with simulated touch: long pull closes, short pull snaps back, Escape
and backdrop tap close (nav sheets and Modal); chat ⋯ menu, history menu,
context popover, `/chats` tabs; dialog-from-menu focus lands in the dialog and
returns to ⋯. At 1280×800: Modal is the centred card and a mouse drag does not
move it.

**Not checked — needs the A52.** The real feel of the gesture (simulated touch
only here); the message long-press sheet and the reaction picker in a browser
(unit tests only); the persona picker (the test account has no personas); the
visual-regression suite, whose baselines will differ.

---

## Responsiveness audit of M-1…M-4 (2026-10-04)

The owner's clarification: the A52 is a sample; nothing may be engineered for
it alone. Re-checked every change at 320×568, 360×740, 768×1024, 1023×700,
915×412 (landscape) and 1024×768.

- **No device-specific values** in any change: no 412/915 literal, no fixed
  pixel widths. Layout switches only on the app's existing breakpoints (`sm`
  for the modal's sheet↔card, `lg` for the mobile chrome).
- **Tab bar with "+"**: five equal `flex-1` slots at every width below `lg`
  (62px each at 320, no label clipped, no horizontal page scroll); gone at
  1024, where Discover's header "Create character" returns.
- **One real flaw found and fixed — sheets taller than the screen.** The
  signed-in More sheet is 642px tall. At 568px tall, or in landscape (412px),
  its top rows were pushed off the top of the screen with no way to scroll.
  This predates the session (the sheet was `absolute bottom-0` with no height
  cap) but adding the Studio row made it 44px worse. `BottomSheet` in
  `ui/drawer.tsx` now caps every sheet at `92dvh` and scrolls inside it — the
  same rule `Modal` already had. Verified: 523px tall and scrollable at
  320×568, 379px at 915×412, unchanged at 412×915.

---

## M-5 — Tapping the notification bell again does not close notifications

**Status:** fixed 2026-10-04 — owner chose option A

**Report.** Tapping the bell shows the notifications; tapping it again does
not close them.

**Verified** (`src/components/app-nav.tsx:1035`). The bell is not a toggle and
notifications are not a panel: the bell is a plain link to the full page
`/inbox`. A second tap navigates to the page you are already on, so nothing
happens. No error, nothing broken — the control just has no "off".

**Root cause.** The chrome promises a toggle it does not have. While on
`/inbox` the mobile bell is drawn as a filled, lit round button — exactly how a
pressed toggle looks — and it sits beside the avatar, which IS a toggle (tap
opens the account menu, tap again closes it). So the natural reading is "tap
again to dismiss". The page itself offers no close or back control either; the
only exits are the tab bar and the system back button.

**Desktop.** Same link, different reading. In the sidebar the bell is a row in
the nav list ("Notifications"), highlighted like any other current page;
nobody expects a nav row to toggle. Not a flaw there; left alone.

**Siblings.** Checked the rest of the mobile header and tab bar: the avatar
already toggles; the tab-bar entries are destinations and look like it; "+"
and More open sheets that now close by tap-outside, Escape or swipe. The bell
is the only link dressed as a toggle.

**Options.**

- **A — make the lit bell a way back (recommended).** While on `/inbox`,
  tapping the bell returns you to where you were (browser back). If there is
  nowhere in the app to go back to — `/inbox` opened directly from an email
  link — it goes to Discover instead of leaving the site. Small change, one
  place, keeps `/inbox` a real page (shareable, back-button friendly).
- **B — turn notifications into a panel** (sheet on phones, dropdown on
  desktop) that opens over the current page. This is what the second tap
  "should" close in most apps, but it is a redesign of the inbox, not a fix.
- **C — leave the behaviour, stop it looking like a toggle** (no filled
  state on the bell). Cheapest; the page still has no obvious way out.

**Verify after fix (A).** Any page → bell → `/inbox` → bell again → back on
the page you came from, scroll position kept. Open `/inbox` in a fresh tab →
bell → Discover. Check at phone, tablet (<`lg`) and landscape widths; desktop
sidebar row unchanged.

**Shipped (A).** `src/components/app-nav.tsx`: on `/inbox` the mobile bell is
labelled "Close notifications"; a tap goes back when `/inbox` was reached
in-app, and otherwise follows its link to Discover (same cold-visit test the
image lightbox's ✕ uses). Browser-checked: `/chats` → bell → `/inbox` → bell →
`/chats`; `/inbox` loaded directly → bell → `/`. No size-dependent logic — the
header exists at every width below `lg`.

---

## M-6 — Page-to-page navigation feels laggy / frozen

**Status:** fixed 2026-10-04 (owner: "do whatever you think is best") — the
feedback half. The speed half is the test setup; see the last paragraph.

**Report.** Moving between pages is not smooth — it feels jammed, as if the
site is not responding. Expected a loading indicator at least.

**Verified — two separate causes, one real and one an artefact of how the
phone is being tested.**

1. **Real (ships to production): many destinations give no feedback at all
   between the tap and the new page.** Next's instant feedback is a
   `loading.tsx` next to a page: it is prefetched and shown the moment a link
   is tapped. Of 76 pages only 11 have one. Among the main destinations:

   | Has an instant loading state | Has none — tap, then nothing until the page is ready |
   |---|---|
   | Discover, Chats, My characters, Personas, Lorebooks, Settings, Import, New idea | Studio, Notifications, Favorites, My images, Ideas, Gallery (`/i`), Stories (`/s`), the chat room, public character/profile/story pages |

   There is also no app-wide navigation indicator (no progress bar, no
   pending state on the tapped tab), so on the right-hand column the old page
   just sits there, fully interactive-looking, until the new one swaps in.

2. **Dev-only (will not ship): the phone is talking to `next dev`.** The
   server on :3000 is `next dev -H`. In dev mode Next (a) compiles each route
   on first visit, (b) never prefetches links, so even the pages that DO have
   a loading state cannot show it instantly, and (c) ships unminified React
   dev bundles, which are slow on a mid-range phone. Measured on the dev
   server: a first hit costs up to 1.3 s before the first byte (`/images`),
   0.64 s (`/favorites`); a repeat hit is 0.10–0.32 s. A production build has
   none of (a)–(c).

**Root cause of the real part.** Loading states were added page by page as
each list page was redesigned; nothing made them a requirement, and no global
indicator backstops the pages that lack one.

**Desktop.** Same on desktop (same pages, same missing states); it is just
less noticeable on a fast machine.

**Proposed fix.**

- **A — one global navigation indicator.** A thin progress bar at the top of
  the viewport that starts the instant any in-app link is tapped and finishes
  when the new page is in. Next has no built-in global bar (its built-ins are
  `loading.tsx` and the per-link `useLinkStatus` hook), so this is a small
  client component in the root layout. It covers every page and every link at
  once, including the ones that can never have a `loading.tsx`.
- **B — loading skeletons for the uncovered destinations where it is safe:**
  Studio, Notifications, Favorites, Ideas (My images already streams part of
  itself). Reuses the existing skeleton components.
- **Deliberately NOT given a `loading.tsx`:** Gallery, Stories, and the public
  character / profile / story pages. They decide "404" or "redirect" inside
  the page, and a loading state above that turns a real 404 into a 200 and a
  clean redirect into a 1-second meta refresh (a bug this app has had
  before). The global bar (A) is their feedback.

**Verify after fix.** Tap every tab-bar and More-sheet destination: the bar
starts immediately; Studio / Notifications / Favorites / Ideas show a
skeleton. Then judge smoothness on staging (a production build), not on the
dev server.

**Shipped — skeleton first, bar as the quiet backstop.**

- **One signal** (`src/lib/hooks/nav-progress.ts`): "a navigation started and
  has not landed", fed by Next's `onRouterTransitionStart` hook
  (`src/instrumentation-client.ts`), so it covers every `<Link>`,
  `router.push/replace` and back — no per-link wiring.
- **The tapped tab lights at once** (`app-nav.tsx`): the shell matches its
  current item against where you are GOING while a navigation is in flight.
  Measured: lit ~70–90 ms after the tap, instead of when the page arrived.
- **A thin top bar, only when the wait is noticeable** (`components/
  nav-progress.tsx`, mounted in the root layout): appears after 150 ms, grows,
  clears when the new URL commits. A fast navigation shows nothing.
- **Skeletons** for Notifications (`(app)/inbox/loading.tsx`) and the Studio
  home (`studio/(index)/loading.tsx`).

**Changed from the proposal.** Ideas and Favorites did NOT get a skeleton:
their sort / tabs are URL parameters, and a route-level skeleton would blank
the whole page on every tab switch. The bar is their feedback.

**Checked.** Unit tests for the signal and the tab highlight; full suite
(1,705), typecheck, lint, guards. Browser at 412×915 on the dev server: tab
lit at 87 ms, bar at ~160–245 ms, bar cleared the instant `/inbox` committed,
skeleton shown, bell-back returned with no bar.

**The speed half — not a code problem.** While testing, the dev machine was
found almost out of memory: 22.5 GB of 23.5 GB swap in use. The dev server
took 81 s to flush its cache and several seconds per page, and Postgres
connections timed out. The phone is served by that machine through `next dev`
(which also compiles on demand, never prefetches, and ships unminified
bundles). How smooth the app really is must be judged on staging; freeing
memory on the Mac will also help local testing.

---

## M-7 — Too much vertical space at the top of pages on a phone

**Status:** fixed 2026-10-04 — the four-part fix, the two "seen while
measuring" items, and a sweep for sibling sizing flaws

**Report.** The space between a page's header and its first input looks too
large; other pages probably have the same flaw.

**Verified** by measuring sixteen pages at 412px wide and looking at the top
of six. The suspicion is right, and it is app-wide. On `/chats`:

| From the top | px |
|---|---|
| App header | 56 |
| Empty space above the title | 40 |
| Title (30px type) + summary | ~60 |
| Space, then the tab strip | 24 + ~37 |
| Space above the search box | 24 |
| **Search box starts at** | **~238 — over a quarter of the screen** |

`/s` (Stories) is the same shape: search starts at ~262px. Across pages the
gap above the title is 40px on 32 pages, 32px on 5, 24px on Discover and My
images — three different values for the same thing.

**Root cause.** Page chrome has ONE spacing scale and it is the desktop one.
The page container (`py-10`), the shared `ListPageHeader` (`mb-6`, `pb-6`,
tabs `mt-6`), and the page title (`text-3xl`) carry no phone step — unlike the
side gutters, which were already made responsive (1rem on phones, 2rem on
desktop). 40px above a title is right beside a sidebar on a 1440px screen and
wasteful under a 56px header on a phone. And because 38 pages each spell
their own `<main className="… py-10">`, the values drifted (40 / 32 / 24).

**Desktop.** Not a flaw there — the same numbers are proportionate on a wide
screen. The fix keeps every desktop value exactly as it is.

**Proposed fix — one phone step, applied at the shared sources.**

1. **Page top/bottom padding:** `py-10` → `py-6 sm:py-10` (and `py-8` →
   `py-6 sm:py-8`) on the page containers. Phones get 24px above the title —
   the value Discover already uses — and every page agrees.
2. **`ListPageHeader`** (the header `/chats`, `/s` and the other list pages
   share): `mb-6 pb-6` → `mb-4 pb-4 sm:mb-6 sm:pb-6`, tabs `mt-6` →
   `mt-4 sm:mt-6`.
3. **Page titles:** `text-3xl` → `text-2xl sm:text-3xl` (24px on phones, 30px
   from `sm`), in `ListPageHeader` and the 23 hand-written `<h1>`s.
4. The five hand-rolled header blocks (`mb-8 … border-b pb-6`) get the same
   step.

Effect on `/chats`: the search box moves up from ~238px to ~185px, about 50px
more content on the first screen. Breakpoint-driven (`sm`, 640px), nothing
tuned to one device; tablets and desktop are untouched.

**Seen while measuring, not part of this fix — say if you want them:**

- `/characters`: the title and "+ Create a character" sit side by side, which
  squeezes the summary into four short lines.
- `/s` and `/lorebooks`: the primary button sits on its own row under the
  summary, adding ~60px before the content.

**Verify after fix.** Phone widths (320, 360, 412): 24px above every page
title; first control visibly higher on `/chats`, `/s`, `/characters`,
`/lorebooks`, `/settings`. At 768 and 1280: pixel-identical to before.

**Shipped.**

- **Page padding:** every page container is `py-6` on phones and its original
  value from `sm` (48 pages). 24px above every page title, one value.
- **Titles:** `text-2xl sm:text-3xl` on the 23 page titles.
- **`ListPageHeader`:** phone spacing step, and on a phone the action shares
  the title's row with the summary full-width beneath; desktop keeps its
  shape (measured identical: 40px pad, 30px title, 24/24 divider spacing).
  `/personas` and `/lorebooks` now use it instead of hand-rolled copies.
- **`/characters`:** "+ Create a character" is `lg`-only (the tab bar's "+"
  is the phone's create door, as on Discover), so the summary reads in three
  full-width lines instead of four squeezed ones.
- **Skeletons** got the same step so they still reflow into the real page.

**Sibling flaw found by the sweep and fixed — three different side gutters.**
List pages sat 24px from the edge, form pages 28px, narrow pages 32px,
Discover and Settings 16px. Cause: the page-width tokens in `globals.css`
were `min(96vw, 110rem)` etc. On a phone the `vw` term wins and trims the
page ON TOP of the container's own 1rem gutter. The tokens are now plain
`rem` ceilings; every page sits at 16px. (Beside the desktop sidebar the `vw`
term never applied, so desktop widths are unchanged.)

**Measured after** (first control's top, 412px wide): `/chats` 238 → 203,
`/s` 262 → 178, `/lorebooks` and `/personas` one row shorter. 320px wide:
24px pad, 24px title, 16px gutter, no sideways scroll. 768 and 1280:
unchanged values.

**Seen in the sweep, NOT changed — owner's call.**

- **Very small text:** tag chips at 9.5px, status pills at 10px, counts and
  @handles at 10.5–11px, mostly on Discover and My characters. These are the
  design pack's values, not accidents; raising them is a design decision.
- **Touch-target sizes could not be audited here.** Many controls grow to
  44px only on a touch device (`pointer-coarse:`), and the test browser is a
  mouse device, so its measurements would be wrong. Needs the real phone.

**Consolidated (same day, owner's question: "why hand-fix 48 pages?").** The
classes used were Tailwind's standard scale, but repeating them on every page
was the non-standard part and the reason they drifted. Now declared once:

- **`src/components/page.tsx`** — `<Page width="list|form|3xl|full">` owns
  the page container (gutters, width, 24px/40px vertical padding) and
  `<PageTitle>` owns the title (24px, 30px from `sm`). 41 pages and the
  loading skeletons use `<Page>`; 24 titles use `<PageTitle>`
  (`ListPageHeader` included).
- **`src/components/page.test.ts`** — fails if a page hand-rolls
  `<main className="container …">` or a bare `text-3xl` title again.
- **Side effects, all intended:** five list pages that had 32px desktop
  padding (`/characters`, `/ideas`, …) now have the same 40px as the rest;
  five skeletons whose width never matched their page (e.g. `/chats` showed a
  narrow skeleton, then a wide page) now use the page's own width.
- **Not converted, deliberately:** Discover, My images and the public detail
  pages (`/c`, `/s/<id>`, `/u`, `/p`, `/i/<id>`). They are art-directed, with
  their own widths and bottom clearances; they already have the 24px phone
  step. Three pages keep a hand-written smaller title (`/inbox`,
  `/favorites`, `/images`: 24px at every width).

Measured on nine converted pages: 24px / 24px / 16px (padding, title, gutter)
at 412px; 40px / 30px at 1280px (Terms keeps its 48px).

---

## M-8 — Discover cards: oversized Chat / Continue button, names cut off

**Status:** fixed 2026-10-04 — owner: "do all of them"

**Report.** On Discover the Chat and Continue buttons on character cards are
too big, and three cards per row leaves no room — the character's name is
trimmed.

**Verified** in `src/components/discover/discover-card.tsx` and
`discover-feed.tsx`, and at 412px wide (names render as "Gia…", "Kay…", even
"A." and "S.").

**Root cause — two decisions that collide on a phone.**

1. **Three columns below `sm`** (`grid-cols-3`). The code comment says "small
   screens, small cards by design". At 412px each card is ~118px wide and its
   text area ~94px.
2. **The Chat / Continue button shares the name's row and becomes a 44px-tall
   filled pill on touch.** On a mouse it is 26px and hidden until hover; on a
   touch device it is always shown and `min-h-11`. "Continue" is ~70px wide,
   so of the 94px row the name gets what is left — about 16px, two letters.
   The button is taller than the name it sits beside and is the loudest thing
   on every card.

The one-line description (`line-clamp-1`, 10.5px) suffers the same width:
"A former…".

**Desktop.** Not affected: from `lg` the grid is auto-fill at ~200px per card
and the button is a small hover reveal.

**Proposed fix.**

- **Two columns on phones** (`grid-cols-2`), stepping `sm` 3 → `md` 4, then
  the unchanged desktop auto-fill. Each card becomes ~182px wide at 412px —
  55% wider. (One column was considered: a 3:4 portrait at full width is
  ~500px tall, so you would see one character per screen. Two keeps browsing
  fast.)
- **The button stays small on touch:** the same 26px pill as desktop, always
  visible, with the 44px tap area provided by an invisible hit zone around it
  rather than by inflating the pill.
- **The name may wrap to two lines** on the card instead of truncating, so a
  long name ("Astrid Halversen") is always whole.
- **The featured (spotlight) card** spans the full width on phones with a
  squarer picture, so it reads as a hero without taking a whole screen.
- **The loading skeleton** gets the same columns so it still matches.

**Siblings checked.** Other three-column phone grids: the Studio home's
character tiles and the guest Studio (picture tiles with a short name — to
re-check after this change), the character page's image shelf and the chat
gallery (pictures only — three columns is right for thumbnails).

**Verify after fix.** 320, 360, 412: two cards per row, full names, small
Chat/Continue pill that is still easy to tap; 768: three or four per row;
1280: unchanged.

**Shipped** (`discover-feed.tsx`, `discover-card.tsx`, `loading-skeletons.tsx`).

- Grid: 2 columns on phones, 3 from `sm`, 4 from `md`, unchanged auto-fill
  from `lg`.
- Chat / Continue: the 26px pill at every pointer type; on touch an invisible
  zone around it supplies the 44px target.
- Name: up to two lines, guaranteed 6rem. When the pill cannot fit beside
  that — a narrow phone, or the longer "Continue" — the pill wraps to its own
  line instead of squeezing the name. (First attempt kept the pill beside the
  name at every width; at 320px that broke names mid-word, "Astri / d…".)
- Featured card: full row on phones with a 4:3 picture (top-anchored).
- Skeleton: same columns and featured shape.

**Measured** (names clipped / columns / card width): 320 → only the
31-character "Vasilisa Dmitrievna Volkonskaya" / 2 / 138px; 360 → none / 2 /
158px; 412 → none / 2 / 184px; 768 → none / 4 / 172px; 1280 → none / 4 /
236px (unchanged). No sideways scroll at any width.

**Not verifiable here.** The test browser is a mouse device, so the pill was
previewed by forcing it visible; the invisible 44px tap zone itself needs a
real touch screen to confirm.

**Siblings.** Studio home and guest Studio re-checked at 412px: their
three-column grids are pictures only and the named tiles are already two per
row — nothing clipped, left alone.

**Revised after the owner's review (2026-10-05): icon button.** The wrapping
pill put the name and "Continue" on two rows, which looked misaligned. Below
`lg` the control is now a round 28px chat ICON at the end of the name row (a
44px invisible tap zone on touch); the "Chat" / "Continue" text pill remains
from `lg`, where cards are ≥200px and it is a hover reveal. A fixed 28px means
name and button share ONE row at every width, and the name gets the rest
(122px at 412px, up from ~90px). "Saved" on the picture already marks a
Continue; the accessible label still says which.

Measured, 15 cards, name and button on the same row at 320, 360, 412, 768 and
1280. Clipped names: none at 412 and 1280; only the 31-character one at 320,
360 and 768. Names on two lines: 13 / 8 / 3 of 15 at 320 / 360 / 412.

**M-8 sibling sweep (2026-10-05) — "does this exist on other pages?"**
Fourteen pages measured at 412px and 320px for text that is cut off.

- **412px: no.** No name or title is cut on any other page. What is clipped
  is by design — chat previews and descriptions held to two or three lines.
- **320px (the narrowest phones): yes, three places.**
  1. `/chats` rows — the character name is cut to "Sander …" (68px) and the
     preview squeezed to ~120px, because the date and the Archive / Delete
     icons take the right-hand side of each row. Same shape as M-8.
  2. `/studio` "From the community" tiles — three per row, names cut at 65px.
  3. `/i` gallery — the character label under a picture cut at 66px (minor).
- **Not auditable from the test browser: touch-inflated controls.** 105
  controls grow to 44px only on a touch device (`pointer-coarse:min-h-11`)
  by enlarging the VISIBLE element — the mechanism behind both M-2 and M-8.
  A mouse-driven browser never renders that state. Auditing them needs real
  touch emulation (Playwright with `hasTouch`, which the visual suite
  already uses) or the phone.

---

## M-9 — Tag chips on Discover cards cannot be scrolled

**Status:** fixed 2026-10-05 (owner: "do whatever you think is best")

**Report.** On Discover the tags on a character card are not scrollable on a
phone; other pages may have the same problem.

**Verified** in `src/components/discover/discover-card.tsx` (`TagRow`). The
row is `overflow-hidden whitespace-nowrap`: up to three chips on one line,
and whatever does not fit is cut at the card's edge — usually mid-chip
("broodi", "stuck-helple"). It does not scroll and is not meant to; the code
comment says "Overflow is clipped — the sheet shows every tag."

**Root cause.** A deliberate clip that reads as a broken scroller. A chip
sliced in half at the edge is the universal "there is more, swipe" signal, so
a phone user swipes it and nothing moves. On desktop the same clip is less
misleading (nobody drags with a mouse), but the cut-off chip is there too.

**A second trap behind it.** The whole card listens for a horizontal swipe to
flip through the character's pictures. If the tag row simply became
scrollable, swiping the tags would also flip the picture. The fix has to
exempt the tag row from that gesture.

**Siblings.** One other clipped, non-scrolling tag row: the character strip
on the image page (`components/community/lightbox-stage.tsx`, three tags
under the name). Every other tag list in the app wraps onto more lines
(character page, My characters cards, story cards) and shows all its tags.

**Proposed fix.**

- Put both rows on the app's existing sideways-scrolling row
  (`ui/scroll-row`, already used for the settings, admin, profile and gallery
  strips): it scrolls by touch, hides the scrollbar, and fades whichever edge
  still hides chips so the row never ends on a hard slice.
- Exempt the tag row from the card's picture-swipe gesture.
- No change to how many tags a card shows (three); the character sheet still
  shows them all.

**Verify after fix.** Phone: swipe a card's tags — they scroll, the picture
does not change, and tapping a tag still filters. Swiping the picture still
flips it. Image page: the tag strip under the name scrolls. Desktop: tags
scroll with a trackpad / shift-wheel; nothing else changes.

**Shipped.** Both rows are on `ui/scroll-row` (`discover-card.tsx` `TagRow`,
`lightbox-stage.tsx`); the card's touch handler ignores a swipe that starts on
`[data-card-tags]`.

**Checked** at 412px on Discover: 10 of 15 cards have more tags than fit; the
row scrolls (`overflow-x: auto`), the fade moves from the right edge to the
left once scrolled to the end, a simulated swipe starting on the tags did not
change the card's picture, and the page does not scroll sideways. Image page:
the strip renders on the shared row (its three tags fit at 412px, so nothing
to scroll there). Component tests, lint, typecheck, guards pass.

**Not checked.** A real finger on the row (simulated touch only), and that
swiping the PICTURE still flips it — that code path is unchanged.

---

## M-10 — Oversized pencil button on the profile picture

**Status:** fixed 2026-10-05

**Report.** On your own profile page the picture has a big pen button that
does not look native or mobile-friendly.

**Verified** in `src/app/(public)/u/[handle]/profile-avatar.tsx`. The edit
control is a round pencil badge pinned to the bottom-right of the avatar:
32px on a mouse, and `pointer-coarse:h-11 w-11` — 44px — on a touch device.
On a phone the avatar is 80px, so the badge is more than half the avatar's
width and covers roughly a quarter of the picture.

**Root cause.** The third appearance of one mechanism (M-2 Sign in, M-8
Chat pill): the 44px touch target was achieved by enlarging the VISIBLE
control. Here the control sits on top of the thing it edits, so growing it
eats the picture.

**Desktop.** Not a flaw there: 32px on a 104px avatar is proportionate.

**Siblings.** Searched for other badges overlaid on a picture that grow on
touch: this is the only one. The other 44px-on-touch icon buttons (chat
header, share, lightbox close…) stand on their own, where 44px is correct.

**Proposed fix — the native pattern: tap the picture.**

- On your own profile the whole avatar becomes the button that opens the
  picker (80px on a phone — a far better target than any badge).
- The pencil shrinks to a small indicator badge (28px on phones, 32px from
  `sm`) that no longer needs to be a touch target itself, so it never grows.
- Screen-reader label, the "Remove" link and other people's profiles are
  unchanged.

**Verify after fix.** Own profile on a phone: small pencil badge; tapping
anywhere on the picture opens "Choose a profile picture". Someone else's
profile: no badge, picture not tappable. Desktop: same badge size as before,
picture now clickable too.

**Shipped** (`profile-avatar.tsx`). On your own profile the avatar is the
button; the pencil is an `aria-hidden` indicator on it and no longer grows on
touch.

**Checked in a browser.** 412px: avatar button 80×80, badge 28×28. 1280px:
104×104 and 32×32. Tapping the picture opens "Choose a profile picture" at
both. Another user's profile has no edit button. Typecheck, lint, tests and
guards pass. Not run: the DB suite that covers the pick/clear round-trip
(`persona-publish-tests`) — it exercises the API, which is unchanged.

---

## M-11 — Own profile header: mismatched buttons, messy layout

**Status:** fixed 2026-10-05 — the pencil version (owner: "do whatever you
think is best; check both the guest view and the owner view")

**Report.** On the profile page the buttons look off — different sizes, not
natural; text and buttons seem thrown onto the page at random.

**Verified** on `/u/<own handle>` at 412px and in
`src/app/(public)/u/[handle]/{page,edit-name,edit-bio}.tsx`. Between the
avatar and the tabs the own view stacks SIX small bordered boxes in FIVE
different styles:

| Thing | What it is | Style |
|---|---|---|
| THIS IS YOU | a label | blue pill, 9px caps |
| EDIT NAME | a button | grey chip, 9px caps |
| PERMANENT · LOCKED | a label | dashed chip, 10px caps |
| Share | a button | card button, 12.5px, icon |
| ADD A BIO | a button | grey chip, 9px caps, inside a dashed frame |
| Go to your characters → | a button | outline pill, 13px |

**Root cause.**

1. **Labels and buttons wear the same clothes.** Two of the uppercase chips
   are status labels and two are buttons; nothing tells them apart.
2. **The edit chips balloon on touch.** `EDIT_CHIP` is a 9px-text chip with
   `pointer-coarse:min-h-11`: on a phone "EDIT NAME" and "ADD A BIO" become
   44px-tall boxes of tiny text — beside an 18px label and a 24px name. Same
   mechanism as M-2 / M-8 / M-10. (The test browser is a mouse device and
   shows them small; the phone shows them tall. This is the "different sizes".)
3. **The name row carries three things** (name, label, button) in one
   centred, wrapping line, so it never sits still.

**Desktop.** The same five styles are there; they are small and left-aligned
beside the avatar, so it reads as busy rather than broken. The fix should
apply at every width so the page has one vocabulary.

**Proposed fix — one edit affordance (the pencil), one real button (Share).**
This follows the page's own rule ("the affordance sits on the thing it
changes") and matches the avatar after M-10.

- **Name:** the name on its own line, with a small pencil icon after it
  (44px invisible tap zone). No "EDIT NAME" chip.
- **Handle line:** `@handle` + a small lock icon (its label: "Your handle is
  permanent"). No dashed "PERMANENT · LOCKED" chip.
- **"This is you":** a quiet line of text with the Joined date —
  "This is you · Joined July 2026" — instead of a pill.
- **Share:** unchanged — the one standalone button.
- **Bio:** the whole bio box is the edit target, with the same pencil. Empty:
  "＋ Add a bio — one line about what you make" as one tappable box. No
  "ADD A BIO" chip.
- **Stats:** unchanged.

Result on your own profile: avatar ✎ · name ✎ · @handle 🔒 · quiet line ·
Share · stats · bio ✎. Three pencils, one button, no chips. Other people's
profiles are untouched (they have none of these).

**Not proposed.** A single "Edit profile" button opening one combined form.
It is the most familiar pattern, but name and bio are two separate dialogs
with separate saves today; merging them is a new feature, not a tidy-up.

**Shipped** (`page.tsx`, `edit-name.tsx`, `edit-bio.tsx`).

- Name on its own line + a 28px pencil (`EDIT_ICON`, shared with the bio; a
  44px invisible zone on touch). A matching invisible spacer keeps the name
  optically centred on phones.
- `@handle` + a small lock icon labelled "Your handle is permanent".
- "This is you · Joined …" as one quiet line.
- Bio: visitor markup + the pencil; when empty, ONE dashed tappable box
  "＋ Add a bio — one line about what you make". The dashed frame around an
  existing bio is gone.
- Stats: "Reactions received" reads "Reactions" below `sm` and the gap is
  tighter there, so the five counts stay on one row down to 320px (it wrapped
  alone onto a second line).
- `scripts/profile-tests.mjs`: the handle-permanent assertion now looks for
  the lock's label.

**Checked in a browser.**

| View | 412px | 320px | 1280px |
|---|---|---|---|
| Owner, no bio | clean; "Add a bio" box | — | — |
| Owner, with bio + link | pencils on name and bio | one stat row, no sideways scroll | left-aligned, Share top-right |
| Guest (logged out) | no pencils, no lock, no "This is you" | — | — |
| Signed-in visitor (`/u/navid`) | Share + ⋯ only | — | — |

Both pencils open their dialogs ("Edit display name", "Edit bio"). Page
tests, typecheck, lint and guards pass.

**Not run.** `npm run test:profile` (the DB suite whose assertion was
updated) — it boots its own server, and the dev machine is short on memory.
The touch-only 44px zones need the real phone.

---

## D-1 (desktop) — A long chat title overruns the chat header

**Status:** fixed 2026-10-05

**Report.** On the desktop chat page a long chat title grows until it sits
under the header's controls ("+ persona", gallery, Memory…).

**Verified** at 1280px by giving the title chip a long title: the chip
measured 896px wide inside a 448px column and overlapped the controls by
214px.

**Root cause.** The header's centre column is correctly capped at 28rem, and
the title has `truncate`. But the chip's wrapper (`HistoryDropdown`'s root)
sits in a centred flex COLUMN, where an item takes its content's width — and
a truncating title's content width is the whole title. `min-w-0` alone does
not cap that; the wrapper had no `max-w-full`.

**Fix.** `max-w-full` on that wrapper
(`src/app/chats/[id]/history-dropdown.tsx`). One class.

**Mobile.** Not affected: there the same component sits in a flex ROW with
`min-w-0`, which does shrink it.

**Measured after** (gap between the "+" and the first control): 10px at
1024 and 1280, 171px at 1920; the title ends in an ellipsis and the full
title is still in the dropdown and the trigger's label.

---

## M-12 — Create character: the count picker and mode menu sit under the button

**Status:** fixed 2026-10-05 — owner chose option A

**Report.** On the create-character page the "See N suggestions first /
Create N characters" button has two rows; the number picker and the dropdown
are on the second row and feel like they belong on the first.

**Verified** at 412px and in `SuggestionDeal`
(`src/app/(app)/ideas/creator-states.tsx`), the one control shared by the
new-idea page, the suggestions page and the cast page. It is deliberate: the
comment says "On a phone the picker drops under the button with its own
label; from `sm` up it sits beside."

**What is wrong with it.** The order is backwards for a phone. Row 1 is the
action; row 2 is the settings that decide what the action does (how many,
and suggest-vs-create). You meet the button before the choices that price
it, and the choices sit below the thing they configure.

**Desktop.** Not affected — from `sm` everything is one row.

**Options.**

- **A — flip the rows on phones (recommended).** Settings first ("How many
  4 6 8" and the mode menu), the action button under them, still one violet
  box with a shared border. Configure, then press; the button ends up at the
  bottom edge of the box, full width, nearer the thumb. A two-class change.
- **B — everything on one row.** At 412px the label alone ("See 4
  suggestions first · ~$0.03") is ~230px, the picker ~110px and the menu
  44px: 384px into a 330px box. It only fits by shortening the label, and
  that wording was an owner ruling (suggestion / character / price copy).
- **C — leave it.**

**Shipped (A).** `SuggestionDeal` is `flex-col-reverse` below `sm` and the
divider moved to the settings row's bottom edge. Browser-checked on
`/ideas/new`: the picker row is above the button at 412px and 320px, and
still beside it at 1280px. The same component serves the suggestions and
cast pages, so they get it too (not opened in a browser). Idea-page tests,
typecheck and lint pass. Reading order for a screen reader is still button,
then settings — the DOM keeps the desktop order.

**M-12 sibling check (2026-10-05).** Every use of the control was opened at
412px: the new-idea page, an idea's suggestions page (with and without a
cast) and two cast pages. All five show the settings row above the button —
they are the one `SuggestionDeal` component, so the flip reached them all.
The only other violet split button, on the `/ideas` list rows, is a different
hand-written one: a single row (button + mode chevron, no count picker), so
it never had the two-row problem.

Seen on the cast page, not changed: "Edit idea" sits beside the now
two-row-tall deal box and is vertically centred against it, so the header row
looks uneven.

---

## M-13 — Create character: "Write it yourself" hangs to the left

**Status:** fixed 2026-10-05 (owner asked for it centred)

**Report.** On the create-character page the "Write it yourself" button
should be centred.

**Verified** in `src/app/(app)/ideas/creator-spark.tsx`: the button and its
caption were a left-aligned wrapping row. On a phone everything above them is
full width and the "or" divider is centred, so a left-aligned button with the
caption wrapped under it read as lopsided.

**Fix.** Below `sm` the button and "Every field by hand. Nothing charged."
stack and centre; from `sm` they are the same left-aligned row as before.

**Measured.** Equal space either side of the button at 412px (82 / 82) and
320px (36 / 36), caption centred beneath; 1280px unchanged (button left,
caption beside it).

---

## M-14 — The cast page is a mess on a phone

**Status:** first pass shipped 2026-10-05 (owner: "make it as mobile-friendly
as you can, then I'll give further feedback")

**Report.** The cast page on mobile looks awful — too messy to give detailed
feedback on.

**Verified** at 412px on a six-member cast.

- **Page header:** "Edit idea" (36px) shared a row with the two-row deal box
  (80px) and was centred against it; the idea sentence sat under both.
- **Card top:** the portrait and the "who" block were two ~160px columns. In
  the narrow one the name wrapped, Edit / Publish wrapped differently on
  every card (sometimes one row, sometimes two), and the tags stacked one per
  line like a list.
- **Sticky "Start chat":** each card's button was pinned above the tab bar
  while its card was on screen — a second fixed layer covering the text being
  read, and at every card boundary two of them showed at once.

**Root cause.** The card kept its desktop idea — portrait beside text — on a
screen half as wide, and the sticky bar is a single-sheet idiom applied to a
list of cards.

**Shipped — one column on phones, a feed card.** All through the card's ONE
shared geometry (`portrait-painting.tsx`), so the writing, loading and ready
states move together and a build landing still never reshapes the card.

- **Card order (phone):** portrait (full width, square) · candidate strip ·
  name + age/pronouns on one line · tags (wrapping, full width) · **Start
  chat** (full width, in flow — no longer sticky) · Edit left / Publish right
  on one row · description · into / not into · opening line.
- **Page header (phone):** title + "Edit idea" on the first row, the idea
  sentence under them, the deal control full width beneath.
- **Desktop:** unchanged — same two-column card, same header line. The DOM
  keeps the desktop order; the phone reorders with CSS.

**Checked.** 412px and 320px: one column, no sideways scroll, name and tags
whole, one Start chat per card. 1280px: as before. Full unit suite
(including the "ONE geometry from writing to landing to ready" test, whose
selector for the action seat was updated), typecheck, lint, guards.

**Not seen in a browser.** A card that is still being written, and the
loading skeleton — the test account has only finished characters. They use
the same shared cells.

**Trade-off.** The page is longer on a phone (about 6,560px for six
characters, up from 5,110px): each card now leads with a full-width picture.
Start chat is no longer always on screen; it sits under the name on each card.

**Left for the owner's next round.** The "↻ 2 · $0.06" chip that sits on the
picture's corner; how tall the picture should be; whether long casts should
collapse the prose by default.

**M-14 follow-up (2026-10-05) — "read the opening" is hard to tap.** The
owner asked whether it should move to the right. The position was not the
real problem: both disclosures ("read more", "read the opening") were a
~95px underlined phrase in 11.5px type. Moving a small target does not make
it bigger. Shipped instead, in `build-ready-body.tsx`:

- On phones each is a full-width 44px row with a chevron (338×44 at 412px).
- Tapping the clamped text itself — the description or the faded opening —
  expands it too. The button stays the control assistive tech uses.
- From `sm` the quiet left-aligned link is unchanged (92×29).

Checked in a browser at 412px and 1280px: the row's size, tap-on-text
expands, the toggle collapses again. Idea-page tests pass.

**M-14 follow-up (2026-10-05) — tap the picture to enlarge it.** The viewer
only opened from the 32px maximize button in the picture's corner; tapping
the picture did nothing. `CharacterPortrait` (`components/character-portrait.tsx`)
now has an opt-in `tapToExpand`: the whole artwork is the button ("View
<name> full size"), the corner button is hidden on touch and kept as a
mouse-hover hint (out of the tab order and the accessibility tree).

- **On:** the cast card, and the public character page's main picture.
- **Off, on purpose:** the My characters grid, where each card is a link —
  a tap on the art must stay the card's navigation, so the corner button
  remains the way in there.

Checked in a browser: cast card at 412px (336×336 tap area, viewer opens);
public character page at 1280px (222×297, viewer opens); My characters has no
tap-to-enlarge target, as intended. Component and page tests (two hero-art
assertions updated to the new control's name), typecheck, lint, guards pass.

**Found, not changed.** On a PHONE the public character page does not use
this component at all: its picture is a full-bleed banner (a plain image in
`character-profile.tsx`) with no way to enlarge it — neither tap nor button.

---

## M-15 — Image viewer: tiny counter, no sign of more images, no slide animation

**Status:** fixed 2026-10-05 — owner chose option B (shadcn Carousel)

**Report.** In the full-size viewer the number indicator is awkward,
misaligned and small; nothing says there are other images to swipe to; and
swapping images has no animation.

**Verified** in `src/components/ui/image-lightbox.tsx` — the ONE viewer used
by the cast card, the character page, the chat gallery, chat image mode and
both studio surfaces (five of them page through several images).

1. **Counter.** `"3 / 44"` in 11.5px, 70%-white text pinned to the top-left
   corner (`left-4 top-[18px]`). The close button opposite is a 40px circle
   at `top-4`, so their centres are ~9px apart vertically.
2. **No sign of more.** The ‹ › arrows are `pointer-coarse:hidden` — removed
   on touch, where swiping is the only way to page. No dots, no thumbnails,
   no neighbouring image peeking in. The tiny counter is the only clue.
3. **No animation.** A swipe drags the current image with the finger, then
   the `src` simply swaps. Nothing slides in or out.

**Root cause.** The viewer was built as "one image, zoomable"; paging was
added as keyboard/arrow navigation for desktop, with a swipe threshold bolted
on for touch — never a real carousel.

**Is there something ready-made?**

- **shadcn Carousel** (built on Embla Carousel, maintained — 8.6.0, Aug
  2026) is the closest: real finger-following slides, snap animation, an API
  for the current index. It is a carousel, not a viewer: no pinch-zoom, no
  swipe-down-to-close — both of which this viewer has and would have to keep
  working alongside it.
- **shadcn has no lightbox.** Purpose-built ones exist
  (`yet-another-react-lightbox` 3.32, maintained; PhotoSwipe) with zoom,
  swipe, counter and thumbnails included, but adopting one replaces this
  viewer in eight call sites and brings its own look and dialog behaviour.

**Options.**

- **A — fix the three things in the existing viewer (hand-crafted, small).**
  A centred, larger counter pill level with the close button; the ‹ › arrows
  shown on touch too (faint, at the edges) so "there are more" is visible; a
  directional slide+fade when the image changes. ~40 lines in the one shared
  file; every surface gets it. Not a true carousel — the next image does not
  follow the finger in.
- **B — put the image track on shadcn Carousel (Embla).** The native feel:
  neighbouring images slide with the finger and snap. Pinch-zoom and
  swipe-down-to-close stay custom and must be reconciled with Embla's drag
  (drag off while zoomed). A real piece of work with gesture edge cases that
  need a real phone to judge.
- **C — replace the viewer with a lightbox library.** Most features for the
  least custom code, at the price of restyling and re-wiring eight call
  sites.

**Shipped (B).**

- **`src/components/ui/carousel.tsx`** — shadcn's Carousel (Embla), trimmed to
  the sliding track. New dependency: `embla-carousel-react`.
- **`src/components/ui/image-lightbox.tsx`** — the viewer's images are now a
  carousel: they follow the finger and snap, the neighbours are mounted so
  the next image is already loaded, and only current ±1 are (a 44-image set
  mounts 3 images, not 44).
  - Counter: a 14px pill, centred, the same 40px height and line as ✕.
  - Dots under the image for sets of up to 10; larger sets rely on the pill.
  - Double-tap toggles a 2.5× zoom; pinch and pan as before. While zoomed the
    carousel stands down, so a sideways drag pans instead of paging.
  - Swipe down still closes; the backdrop now thins as the image is dragged.
  - Mouse: ‹ › arrows and ← → keys as before; Escape, focus trap and scroll
    lock are still `useDialogChrome`'s.
- **API:** `nav` is now `{ index, urls, onSelect }` (it was
  `{ index, count, onPrev, onNext }` and the viewer only ever knew the
  current URL). All five paging call sites updated: cast card / character
  page (`character-portrait`), chat gallery, chat image mode, both studio
  viewers.
- **`vitest.setup.ts`** — inert `ResizeObserver` / `IntersectionObserver`
  stand-ins (jsdom has neither; Embla constructs both).

**Two defects caught in the browser before hand-off.**

1. On desktop the image drew inside a full-width frame (its ring hugged the
   slide, not the picture) — the image now caps itself by viewport height.
2. On every open the carousel scrolled through the set from image 1 to the
   current one (~1 s): the viewer component stays mounted while closed, so
   its "start here" index was stale. The view now mounts with the open and
   starts on the right image at once.

**Checked with simulated touch at 412px (cast page):** opens on the current
image immediately; a left swipe pages 3/5 → 4/5 and a right swipe back, with
the track following mid-swipe; counter centred and level with ✕; 5 dots for
the 5-image set, none for the 44-image set; double-tap zooms to 2.5× and back;
a sideways drag while zoomed pans and does not page; a 50px pull-down springs
back, a 220px pull closes and releases the scroll lock. **Desktop 1280px:**
arrows, ← key, a dot and Escape all work; the picture is framed tightly.
Full unit suite (1,707), typecheck, lint, guards pass.

**Not checked.** Real fingers — pinch-zoom in particular cannot be simulated
here, nor the feel of the snap. The chat gallery, chat image mode and the two
studio viewers were updated and type-check and pass their tests, but were not
opened in a browser.

**M-15 scope check (2026-10-05) — "are the other places fixed too?"**

- **Fixed (they are the one shared viewer):** cast card, public character
  page's picture, My characters' corner zoom, chat gallery, chat image mode,
  the chat character sheet, both studio viewers, the form image studio.
- **NOT fixed — two viewers that are a different thing:** the public image
  page (`/i/<id>`, reached from Gallery) and the private image viewer
  (`/images/<ref>`, reached from My images). They are PAGES, not this popup:
  every picture is its own URL, rendered on the server
  (`components/community/lightbox-stage.tsx`, `lightbox-touch.tsx`). A swipe
  there navigates to the next picture's URL, so there is no slide animation
  and the next picture does not follow the finger; their counter is already a
  centred pill, but 10px. Giving them the same carousel means a client-side
  track that keeps the URL in sync — a separate piece of work.

**M-15, part two (2026-10-05) — the two image PAGES get the carousel too.**
Owner: "commit first, then fix them too."

- **`components/community/lightbox-touch.tsx`** — `LightboxTouch` (a
  transparent swipe layer over one static image) is replaced by
  `LightboxArt`: the current picture with its previous and next neighbours on
  the shared carousel track. On a phone a swipe drags the neighbour in and
  snaps; when it lands, the URL is REPLACED with that image's page — the same
  URLs the desktop ‹ › links and arrow keys use, so each picture is still its
  own shareable page. The neighbour is already on screen, so the page data
  arriving behind it changes nothing visible; the track is re-centred before
  paint. Swipe-down-to-close and tap-to-peek are kept.
- Before the script loads, the track is positioned in CSS on the current
  picture (otherwise the previous image would show first in the server HTML).
- From `lg` the art is the contained picture it always was and dragging is
  off.
- **Counter pill** (`lightbox-stage.tsx`): 12px, level with ✕ (was 10px mono).
- Used by `/i/<id>` and `/images/<ref>`.

**Checked with simulated touch at 412px.**
- `/i/<id>` (2-image shelf): a left swipe showed the next picture, then the
  address and counter followed (1 / 2 → 2 / 2) with the same picture on
  screen throughout; a right swipe returned.
- `/images/<ref>` (97-image shelf): the picture changed ~100 ms after the
  swipe; the address and counter (4 / 97 → 5 / 97) followed when the server
  answered. A tap still fires the sheet's peek event.
- **Desktop 1280px** (`/i/<id>`): picture contained and centred, a mouse drag
  does not page, ‹ › arrow present.
- Full unit suite, typecheck, lint, guards pass.

**Limits, stated plainly.**
- You can swipe only ONE picture ahead of the server: the track holds the
  current image and its two neighbours, and gets the next neighbours only
  when the new page arrives. On this (memory-starved) dev machine that page
  took 7–22 s, during which a second swipe hits the edge. On a healthy server
  it is a few hundred milliseconds — to be judged on staging.
- Swipe-down-to-close was not confirmed in the browser: the navigation it
  triggers had not completed inside the test's 3-second window on the slow
  server. Its code path is the previous one, unchanged.
- No pinch-zoom on these two pages (they never had it); real fingers needed
  for the feel.

---

## M-16 — The idea's suggestions page and the spark page look off on a phone

**Status:** fixed 2026-10-05

**Report.** On the idea suggestions page and the spark page the buttons,
text and everything else look off; make them mobile-friendly.

**How it was verified.** A mouse-driven test browser never renders the
touch-only styles (`pointer-coarse:`), which is where these pages go wrong —
so earlier screenshots looked acceptable. For this finding the touch rules
were switched on in the test browser by copying every rule inside
`@media (pointer: coarse)` into a plain stylesheet. What a phone actually
shows:

- **Suggestions page.** The sticky bar was 165px tall: "9 of 9 picked · Drop
  all", then "Create from my sentence instead" — each underlined link grown
  to a 44px row — then the button. With the tab bar that is a quarter of the
  screen, permanently, and a PAID action a few pixels under "Drop all". The
  suggestions control hugged its content instead of spanning the row, and its
  chosen number was a tall slab. The idea sentence ran to three lines of 26px.
- **Spark page.** The "Try:" examples were three ragged rows of 44px-tall
  bubbles between the text box and the button; "Your ideas (5) →" was a 44px
  box, pushing the text box down.

**Root cause.** The same mechanism as M-2 / M-8 / M-10 / M-11:
`pointer-coarse:min-h-11` on small controls that sit in rows — the touch
target was made by enlarging the visible element.

**Shipped.**

- **`TOUCH_ZONE`** in `src/lib/utils.ts` — the one class for "small control,
  full-size touch target": the visible element keeps its size and an
  invisible zone around it takes the taps. Its comment says when to use it
  and when not (a standalone button can simply be 44px; never overlap the
  zones of a paid action and its neighbour).
- **Suggestions page** (`creator-suggestions.tsx`): the sticky bar is two
  rows — "N of M picked" with "Drop all" at the right, then the button
  (102px, was 165px). "Create from my sentence instead" leaves the bar on
  phones and becomes its own full-width row at the end of the list; it is ONE
  element whose place depends on the width, and on desktop it is where it
  was. The suggestions control spans the row; the title is 22px on phones.
- **Number picker** (`SuggestionDeal`, shared with the cast and spark pages):
  options keep their small pill and use `TOUCH_ZONE`.
- **Spark page** (`creator-spark.tsx`): the examples are one scrolling line
  (the shared `ScrollRow`) with 36px chips; "Your ideas" uses `TOUCH_ZONE`.

**Checked** with the touch styles on at 412px and 320px (sticky bar 102px,
escape hatch outside the bar, no sideways scroll) and at 1280px (unchanged:
escape hatch inside the bar, bar 70px). Full unit suite, typecheck, lint,
guards pass.

**Not checked.** The EMPTY suggestions state and a deck that is still being
written (the test account has a finished deck). Real fingers on the touch
zones.

---

## M-17 — Full sweep: every page checked for phone-friendliness

**Asked.** Check all pages on a phone, fix whatever is found, no approval
step. Done 2026-10-05.

**How.** Each page was opened at 412px wide with the touch styles forced on
(see the note at the top of M-16 — the test browser has a mouse, so touch
styles must be injected), and a script measured: sideways scroll, side gutter,
title position, height of fixed bars, controls that touch styles had blown up,
tap targets under 32px, and cut-off text. Screenshots were read for anything a
script can't judge. Fixed pages were re-checked at 412px and 320px, and the
ones with layout changes at 1280px.

**Pages covered.** `/` (guest + signed in), `/c`, `/u`, `/t`, `/s` + a story,
`/i`, `/start`, `/login`, `/terms`, `/chats`, `/chats/import`, a chat room,
`/characters`, `/characters/new`, a character's editor and lore page, `/ideas`,
a cast member sheet, `/studio` + a studio room, `/images`, `/favorites`,
`/inbox`, `/personas` (+ new), `/lorebooks` (+ new, + edit), and every
`/settings` page.

### Root cause found again (the sixth time)

`pointer-coarse:min-h-11` on a SMALL control makes the control itself 44px
tall on a phone — a text link becomes a 44px row, a chip becomes a fat pill.
That is what made M-2, M-8, M-10, M-11 and M-16 look off, and ~30 more places
still had it.

**Fix, once.** A `touch-zone` utility in `globals.css` (`TOUCH_ZONE` in
`src/lib/utils.ts` is the same class): the control keeps its size, and an
invisible area around it takes the tap. Rule of thumb now:

- text link or tiny icon → `touch-zone`
- chip / small bordered button → `pointer-coarse:min-h-9` (36px, still a chip)
- a standalone button or a list row → 44px is fine (`min-h-11`)

### What was fixed

| Where | Problem | Fix |
|---|---|---|
| ~30 links and chips across creator, studio, images, comments, sort/filter chips, Discover card byline | Blown up to 44px on touch | `touch-zone` or 36px chip (list in `git diff`) |
| My characters | One huge card per row | Two compact cards per row on phones; name wraps to 2 lines; the stats line is desktop-only |
| Character editor | Fixed bar was two rows (Save; note + Cancel) — with the tab bar, ~175px of the screen | One row: Cancel · Save. The version note is desktop-only (the page header says the same) |
| Character editor | Name floated alone beside a tall portrait column | Portrait block takes the full row: thumbnail left, its two buttons beside it, chat-crop preview full width; Name below |
| Character editor / idea block | "Make more from this idea", "Edit idea" were 24px targets | `touch-zone` |
| Story page | Pinned panel ~190px (heading + paragraph + two stacked buttons) | One row of the two buttons (~60px); the pitch text is desktop-only |
| Cast member sheet | Pinned bar wrapped to two rows; small links | Tighter padding so it fits one row at 360px+; links get `touch-zone` |
| Character page `/c` | Top-right buttons were 36 / 44 / 32px and not aligned | All three 44px on touch, aligned |
| Favorite star (everywhere) | 36px on touch although its own comment says 44 | 44px on touch — now matches Share beside it (story page too) |
| Settings → Usage | Ragged filter row, search squeezed to "Search model," | Search on its own row; selects share rows evenly; range picker spans the row |
| Settings → Connection | Saved connection name cut to "DeepSeek: DeepSe…" | Name on its own line, details under it |
| Lorebook new / edit | Checkbox rows 24px tall | 44px rows on touch (the box itself is unchanged) |
| Character lore page, `/ideas` | "edit →", "×", "No cast yet — see suggestions", "N stalled · retry" tiny targets | `touch-zone` |
| Favorites (empty) | "Browse Discover" text not centred in its button | Centred |

Desktop is unchanged everywhere: every layout change is under `max-sm:` or
`pointer-coarse:`. Checked at 1280px for the editor, story and usage pages.

### Checked

Typecheck, lint, the full unit suite (1707 tests) and `test:guards` pass.
Screenshots at 412px and 320px with touch styles on.

### Not fixed (left on purpose)

- **Archived characters** list is still one card per row — it is a rarely
  visited list with action buttons per card.
- **Mobile `/c` banner can't be enlarged** by tapping (already an open offer).
- **Discover tag chips** are 26px tall with normal gaps — left as chips; they
  scroll in a row and a mis-tap only opens a tag page.
- **Cast member sheet at 320px**: the pinned bar still wraps to two rows.

### Not checked

- `/signup`, `/forgot-password` (the audit run failed on them; they share
  `/login`'s form shell, which was checked) and the admin pages.
- Real fingers: the touch zones are invisible and the test browser can't
  render them, so their size is by construction, not by measurement.
- States the test account doesn't have: empty lists other than Favorites,
  an in-progress build on the member sheet, a public character with a locked
  portrait in the editor.

---

## M-18 — Chat page: the memory count badge floats away from its icon

**Status:** fixed 2026-10-09

**Report.** In the chat room's art header, the number badge on the memory
(brain) icon sits far from the icon and looks detached.

**Verified.** Yes. `MemoryButton` (`src/app/chats/[id]/chat-header.tsx`)
anchored the badge to the BUTTON box (`absolute -bottom-0.5 -right-0.5`), not
the glyph. On touch the button is 44px with a 16px icon centred in it, so the
badge's corner landed ~14px off the icon on both axes. It was entirely outside
the icon and read as a stray chip. Desktop has the same flaw at a smaller scale
(36px box, ~8px gap).

**Best practice.** Material 3 and Apple HIG both anchor a badge to the ICON,
overlapping its corner, never to the touch target. The target can grow to
44/48px for fingers while the badge stays attached to what it counts.

**Root cause.** The touch-target growth (`pointer-coarse:h-11 w-11` on the
shared `IconButton` CHROME) moved the box corner. Every badge positioned
against that box drifted with it.

**Siblings (same class, fixed the same way).**
- Gallery door, desktop header (`gallery-panel.tsx`): count badge and the
  "new" dot were anchored to the 36px box.
- Mobile header bell (`app-nav.tsx`): the unread badge was anchored to the
  44px box, ~10px off the 18px bell.
- Memory's authored-lore dot (same button).

**Full sweep (every absolutely-positioned badge/dot in `src/`), left alone on
purpose:**
- Sidebar rail dots (Notifications, Discord online, My images unseen —
  `app-nav.tsx`, `nav-images.tsx`). The rail row is `p-2` around a 17px icon
  (33px box), so `right-1 top-1` already overlaps the glyph's corner by ~2px.
  Correctly attached, and the rail has no `pointer-coarse` growth.
- Mobile gallery pill's "new" dot (`gallery-panel.tsx` `GalleryPill`). The pill
  is a labelled container (glyph + count + thumbnail), so the dot belongs on
  the pill's corner, the way a badge sits on a chip.
- Inbox notification avatar's type badge (`inbox/page.tsx`). Anchored to the
  avatar it annotates.
- Card corner chips (Discover "Continue", image tiles, studio/library hover
  buttons). Overlays on a card, not icon badges.

**Fix.** Wrap the glyph in `<span className="relative flex">` and position the
badge and dot against that span: the count overlaps the icon's bottom-right
(`-bottom-1.5 -right-2.5`, the count's existing corner, so it never collides
with the top-right status dot), dots at the top-right (`-right-1 -top-1`), and
the bell's unread count at the top-right (`-right-2.5 -top-2`). It is
breakpoint-independent: the badge follows the glyph whatever size the button
is. The desktop labelled "Memory" button keeps its inline count.

**Checked.** Typecheck, lint, `chat-header.test.tsx` (15). Screenshots with
touch styles forced on at 412px (memory badge now overlaps the brain's
corner) and at 1280px (gallery count and dot on the icon, labelled Memory
unchanged). The bell was checked with an injected badge, since the QA account
had no unread notifications.

---

## M-19 — Chat page: the persona icon reads as "add a person to the chat"

**Status:** fixed 2026-10-09

**Report.** The persona control in the chat header uses an icon that looks
like "add a new person or character to the chat", but it is the user's
persona.

**Verified.** Yes. When the user has no personas, the mobile art header shows
an icon-only link to `/personas/new` ("Create a persona",
`src/app/chats/[id]/persona-picker.tsx`) drawn with lucide `UserPlus`.
"Person +" is the near-universal glyph for "invite / add someone". In a chat
room that reads as adding a participant, which this app does not do. With one
or more personas the control is the active persona's avatar, which is fine.
Desktop shows a "+ persona" text chip, so the wording carries it there.

**Best practice.** One concept, one icon across the product (consistency and
recognition over recall). The sidebar already gives Personas `UserCog`
(`app-nav.tsx` NAV), and the nav comment there chose the mask for characters
precisely so the two person-concepts don't share a glyph.

**Fix.** `UserPlus` → `UserCog`, the Personas nav icon. The aria-label and
tooltip ("Create a persona") are unchanged.

**Siblings.** `UserPlus` remains only in the memory drawer's "Save as
character" (`memory-drawer.tsx`). There it really does add a character, so it
is correct.

**Checked.** Typecheck and lint. Screenshot at 412px with touch styles on.

---

## M-20 — Chat page: the top bar's icons feel too far apart

**Status:** fixed 2026-10-09

**Report.** The spacing in the chat room's top bar looks too big. Are the
button and icon sizes in line with UI/UX and shadcn practice?

**Verified.** Partly. The TARGETS were right, the GLYPHS and the extras were
not. On touch the mobile art-header row (`MobileArtHeader`, `IconButton`
`scrim`) is 44px targets (Apple's minimum; Material asks 48) holding **16px**
icons, plus a 4px `gap-1` between targets. So glyph centres were 48px apart
with 32px of empty art between 16px icons. The back arrow beside them is
20px, so the row also mixed two icon sizes. The row's `px-3` put the back
arrow's glyph 24px from the edge while the name row below starts at 16px.

**Best practice.**
- Material 3 top app bar: 48dp targets, **24dp** icons, trailing buttons
  ADJACENT (the target is the spacing), edge glyphs on the 16dp margin.
- Apple HIG: 44pt targets, bar icons ~22pt.
- shadcn's `size="icon"` (36px box, 16px `size-4` icon) is a desktop-density
  default. It is right for the desktop header (which keeps it, unchanged) and
  too small a glyph for a phone bar.

**Fix.**
- `scrim` variant (`ui/icon-button.tsx`): `[&_svg]:size-5`, so every glyph in
  the row is 20px, matching the back arrow. One place, so a future button in
  the row inherits it.
- Controls group (`chat-panel.tsx`): `gap-1` removed. Adjacent 44px targets,
  centres 44px apart, 24px of air between 20px glyphs.
- Top row (`chat-header.tsx`): `px-3` → `px-1`. On touch the back arrow and ⋯
  glyphs land 16px from the edges, aligned with the name row.

Side effect, wanted: at 320px the collapsed bar's name gets ~28px more room
(the row's controls lost 12px of gaps and 16px of padding).

**Sweep: the same flaw elsewhere (fixed).** Every square icon button whose box
grows to 44px on touch (`pointer-coarse:h-11 w-11` / `size-11`) was checked.
Those that kept a 16px glyph now take `TOUCH_ICON` (`src/lib/utils.ts`,
`pointer-coarse:[&_svg]:size-5`, beside `TOUCH_ZONE`). Desktop is unchanged
because it is `pointer-coarse:` only.
- `FavoriteStar` (character page, image viewer, cards), `ShareButton` icon
  variant, `ReportMenu` ⋯, `LightboxMenu` ⋯, `/c` owner's Edit pencil, the
  image library's "Open library grid" chevron.
- `/c` mobile art back (`ART_BACK_CLASS`, page + overlay loading skeleton) and
  the lightbox ✕ (`LightboxClose`) were TEXT glyphs ("‹" at text-lg, "✕" at
  text-sm). Beside 20px icons they read as smaller and in another style. They
  are now lucide `ChevronLeft` / `X` with `TOUCH_ICON` on the mobile scrim.
- Fixed sizes: the touch-only Regenerate button (`message-row.tsx`, always
  44px) 16 → 20px; the studio room's mobile back arrow 16 → 20px (the chat
  room's back arrow is 20px); the mobile header bell 18 → 20px.

**Left alone.**
- The desktop chat header (36px targets, 16px icons, `gap-1`): that is
  shadcn's default density for a pointer UI.
- Labelled buttons that grow to 44px (`buttonVariants size:"sm"` +
  `pointer-coarse:h-11`, e.g. "New idea", "Remember"). The label sets the
  scale there, and a 14–16px icon beside text is standard.
- `SwipePill` ‹ › (14px glyphs, 28→44px targets). A compact inline pager
  inside a message, not a bar. Its visible pill does not grow.
- Send / Generate (already 20px in 44px).

**Checked (sweep).** Typecheck, lint, community + public suites (84). At 412px
with touch styles forced on: `/c` star/share/⋯ measure 20px in 44px, ‹ is the
same chevron weight; `/i` mobile bar ✕ · counter · star/share/⋯ consistent.

**Checked.** Typecheck, lint, chat + ui suites (133). At 412px with touch
styles forced on: glyphs measure 20px, the back arrow at x=16, ⋯ ending 16px
from the right, 44px pitch.

---

## M-21 — Chat page: the images button in the header looks awkward

**Status:** fixed 2026-10-09

**Report.** On the chat page, the button for the images in the header looks
awkward.

**Verified.** Yes. `MobileGalleryPill` (`src/app/chats/[id]/gallery-panel.tsx`),
bottom-right of the mobile art header, was a 44px glass pill holding three
things: a 10px "▤" TEXT glyph, an 11px count and a 22px thumbnail of the
newest image.
- "▤" is not an icon. At 10px it reads as a list/menu symbol, and it is the
  only text glyph in a row of lucide icons (cf. M-20's "‹"/"✕").
- The 22px thumb is a postage stamp: too small to recognise, so it reads as
  clutter.
- The pill is 44px tall beside the 28px "About" pill, so it hangs between the
  name row and the title row instead of lining up with either.
- It is ~75px wide, which squeezed the title line.

Mobile only: desktop uses the labelled `GalleryDoor` icon button in the
header.

**Best practice.** The chat-app "media" shortcut (WhatsApp/Telegram chat
info, the camera's last-photo tile): the newest image IS the button, a count
as a corner badge. One idea per control. The image says "images" better than
any glyph.

**Fix.** The pill became a 44px rounded square tile:
- the newest image fills it (`object-cover`), with a glass border and shadow
  to lift it off the art;
- the count is the neutral corner badge the other header buttons use (M-18);
- unseen renders show the primary dot, top-right;
- no image yet (card art only) shows the lucide `Images` icon (20px, M-20) on
  the same glass tile;
- press feedback is `active:scale-95` (reduced-motion off).

Same props, same call site, same aria-labels ("Gallery — N images" /
"Gallery — N new").

Side effect, wanted: the tile is ~30px narrower than the pill, so at 412px the
title line now has room for the scene chip.

**Checked.** Typecheck, lint, chat suites (126). Screenshot at 412px with
touch styles forced on (image tile, count badge, unseen dot).
**Not checked:** the no-image fallback was not rendered; the QA chat has
images. It is one branch with a lucide icon.

---

## M-22 — Chat page: the connection/model picker is a squeezed desktop palette

**Status:** fixed 2026-10-09

**Report.** On the chat page, the window that opens for the connection
(⋯ → "Connection & model…", with "Manage connections" at its foot) does not
feel mobile-friendly. It feels like a desktop dialog squeezed onto a phone.

**Verified.** Yes. `ModelPickerDialog` (`src/components/model-picker-dialog.tsx`)
was a hand-rolled portal that predates the shared `ui/modal` shell. On a phone
it was a full-screen takeover built from the desktop command palette:
- **No title, and an "Esc" button** as the only close: a keyboard term, on a
  device without one. There was no grab handle and no swipe to dismiss, unlike
  every other phone dialog (M-4).
- **The search was auto-focused**, so on a phone the keyboard rose over half
  the list before the user asked to type.
- **A highlighted first row.** The arrow-key highlight starts on row 0, and on
  touch it rendered as a second "selected" row beside the ✓ row.
- **24px star targets**, flush against a full-width row: a mis-tap waiting to
  happen. Rows were ~40px.
- **A "Char" chip on every row** of the "Char — managed" section, repeating
  its header and squeezing the model names.

**Root cause.** The picker never moved onto `ui/modal` (23 dialogs use it:
bottom sheet below `sm`, centered card above). It kept its own markup, so it
missed the phone shape every other dialog got.

**Fix.** The picker now renders inside `Modal` (title "Switch model", ✕ close,
grab handle, swipe-down dismiss, Escape/scroll lock/focus trap from
`useDialogChrome`). Sorting, search, favorites, recents and the apply logic
are unchanged.
- The search is a sticky row at the top of the body. It is auto-focused only
  with a fine pointer (`useMediaQuery("(pointer: fine)")` → `data-autofocus`).
- The keyboard highlight is drawn only with a fine pointer. Arrow keys and
  Enter still work.
- Touch rows are ≥44px; the star is a 44px target flush to the row edge.
- The provider chip is hidden in single-provider sections ("Char — managed",
  a BYOK provider's own list). It stays in Favorites/Recent/Results/Saved
  connections, which mix providers.
- "Manage connections" is the Modal footer: a full-width row, ≥48px on touch.
- Every close path is ignored while a switch is in flight, the old
  `locked: busy`.

Desktop: the same centered card as before, plus a title and ✕ (the "Esc" text
button is gone; Escape still closes).

**Checked.** Typecheck, lint, chat + ui + picker-sections suites (141),
`test:guards`. Screenshots: 412px with touch styles forced on (bottom sheet,
rows and stars measured at 44px), 1280px (card unchanged apart from the
header).
**Not checked:** the swipe gesture and the no-autofocus path. The test browser
is a mouse device, so it reports `pointer: fine`. Both need the A52.

### M-22 sweep — the same flaw elsewhere (fixed 2026-10-09)

Owner: "does other parts of the project have the same problem?" — then
"first verify your answer and then fix it". Every dialog/popover in `src/`
that does not go through `ui/modal` or `ui/drawer` was listed, and each
claim was checked with a 412px screenshot before anything changed.

**Confirmed and fixed — hand-rolled phone sheets (no grab bar, no swipe, no
focus trap), the shape M-4 fixed everywhere else:**
- The three studio pills: character picker, sessions list, settings
  (`studio-character-picker.tsx`, `session-pill.tsx`,
  `studio-settings-pill.tsx`). Each had its own `max-lg:fixed bottom-0
  rounded-t-2xl` div. They now share **`studio/pill-menu.tsx`**: the anchored
  dropdown from `lg`, the app's `BottomSheet` below it. The sheet is a real
  modal (`useDialogChrome`: focus in/trapped/restored, scroll lock); the
  dropdown stays a menu that only takes Escape. The session pill passes
  `escapeLocked` while its rename input or delete confirm is up, the gate it
  used to hand-roll.
- The chat's **About** sheet (`chats/[id]/character-sheet.tsx`). Phone →
  `BottomSheet` with the grab bar over the art; desktop keeps the slot panel.
  Same `useDialogChrome` / `useEscapeToClose` split as before.

**Confirmed and fixed — a search that raised the keyboard on open** (the
M-22 flaw):
- Studio character picker (`requestAnimationFrame(focus)` on open) and the
  studio "Community characters" browser (`data-autofocus`). Both now focus
  the search only on a fine pointer, through the app's `useCoarsePointer`
  hook (the model picker switched to the same hook).

**Confirmed and fixed — a desktop centered card on a phone:**
- The character peek on My characters (`discover/character-peek.tsx`): a
  centered card at 85vh with its own portal. It now renders in `Modal`
  (bottom sheet on a phone, the same centered card from `sm`), portrait +
  name in the title row, the actions in the footer.

**Claim corrected — left alone:**
- The Discord invite (`discord-invite-modal.tsx`). The sweep first listed it
  as "a centered card capped at 85%"; it is a content-height prompt (heading,
  three bullets, two buttons), the same shape as `ConfirmDialog`, which stays
  centered on a phone on purpose. It also records HOW it was dismissed
  (button / backdrop / Escape) for the funnel. Unchanged.
- `ConfirmDialog`, the full-screen panels (chat gallery, memory, the `/c`
  route overlay) and the image page's comments rail (own peek/expand drag).

**Checked.** Typecheck, lint, `character-sheet.test.tsx` (its scrim
assertions now point at the drawer's portaled backdrop), `session-pill`,
studio + ui suites (123), `test:guards`. Screenshots at 412px with touch
styles forced on: all five surfaces probe as `drawer-popup` with a grab bar;
at 1280px the studio dropdown and the peek card are unchanged.
**Not checked:** the swipe gesture on each (needs the A52) and the
no-autofocus path (the test browser is a mouse device).

---

## M-23 — My characters: "Your casts" shows failed casts first, not the newest

**Status:** fixed 2026-10-09

**Report.** On the characters page, the casts at the top are not newest
first. It seems to show the failed casts, which is wrong.

**Verified.** Yes, and not phone-only: desktop has the same order. The
"Your casts" preview on `/characters` shows 3 casts. `pickShelfIdeas`
(`src/lib/characters/idea-shelf.ts`) deliberately moved any idea with a
stalled or building member ahead of the rest. A stalled draft never clears
itself, so an old failure stays pinned above everything newer. In the
owner's dev data, 7 older ideas with a stalled draft outranked all five casts
made today. The QA account showed the same thing: "lighthouse keeper"
(1 stalled) sat above the newer "tidal-marsh ranger".

**Root cause.** The ranking was a design choice from birth-at-ready ("an
in-flight build has no other face on the page"). It treated *stalled* the
same as *building*. A stalled cast is not work in progress; it is a failure
waiting for a retry, and it can wait for months. The preview also contradicted
its own "See all" link: `/ideas` opens newest-first.

**Fix.** The preview is now the first 3 casts in `listIdeas`' order (newest
first), the same order `/ideas` opens in. A stalled cast still says
"N stalled" in red on its card and is one tap away under "See all".
`idea-shelf.test.ts` now pins newest-first, with the old ranking as the
failing case. The page comment and `ui-url-inventory.md` were updated to
match.

**Siblings.** None. No other list in `src/` sorts by a status or failure
flag.

**Left alone.** Building-first. A build is started from the cast page, and
the user stays there while it writes, so a new build is the newest idea and
leads the preview anyway. The exception is "＋ more" on an older idea: that
build only shows under "See all".

**Checked.** Typecheck, lint, `idea-shelf.test.ts` (3). Screenshots at 412px
and 1280px on the QA account: tidal-marsh (newest) first, lighthouse
(stalled) second.
**Not checked:** the owner's account in the browser. Its order was checked
with SQL only.

---

## M-24 — My characters takes ages to load (phone and desktop)

**Status:** fixed 2026-10-09

**Report.** The characters page takes ages to load, as if it has no lazy
loading. Desktop is the same. Follow-ups from the owner: fix the same flaw
elsewhere, then "move everything to the server side" ("I'm expecting the
platform to grow").

**Verified.** Yes. Card images were already `loading="lazy"`; they were not
the problem. The page itself was unbounded:
- `/characters` rendered EVERY owned character in one response. Each card
  also carried the character's full description, personality and scenario
  twice (the ⓘ peek and the publish dialog): ~16 KB a card, so 47 characters
  made a 754 KB page.
- The owner's dev account (2,146 characters): ~30–35 MB of HTML, and
  `listCharacters` took ~2.3 s.

**Root causes.**
1. No page size anywhere. Nothing in the app paged a user's own list.
2. `listCharacters` ran one `getCard` query PER character (2,146 round trips).
   Every caller paid for it: `/characters`, `/chats` (which loaded every
   character just to label its rows), `/lorebooks` and the studio picker.
3. `getResumeChatMap` (each card's "continue" chat) loaded every chat with
   every message.

**Fix.**
- **Batched card read** (`character-store.ts` `getCards`, one `IN` over the
  primary key). `listCharacters` went from ~2 s to ~200–260 ms warm.
- **Server-side paging, 48 at a time** (`src/lib/list-page.ts`
  `LIST_PAGE_SIZE`; 48 fills whole rows at 2, 3, 4 and 6 columns). Each
  list's sort, filters and page run in SQL:
  - **My characters**: `loadLibraryPage` (`lib/characters/library-page.ts`).
    Newest / A–Z / Last chatted, archived and unborn excluded, plus the
    per-card chat count and resume chat for just the 48 shown. The first
    page renders on the server; `GET /api/characters?sort=&offset=` serves
    the rest. One page takes ~30–60 ms at 2,146 characters.
  - **Lorebooks**: `listLorebookRows` (`lib/lorebooks/lorebook-list.ts`).
    Newest first (it was oldest first). Slim rows (chip names + an entry
    count), never the entries. `GET /api/lorebooks?offset=`.
  - **My images**: `listImagePage` (`lib/images/library.ts`) with sort,
    subject and status in SQL, at `GET /api/images/library`. Page 0 also
    carries every subject, the unfiltered total (so "no images yet" and
    "nothing matches" stay distinct) and the newest image's time (the
    sidebar's unseen dot).
- **One client mechanism**: `usePagedQuery` (`lib/hooks/use-paged-query.ts`,
  over SWR's `useSWRInfinite`) appends the next page. It de-duplicates rows by
  key and keeps the old rows while a new filter loads. A render stamp in the
  key means an archive or delete (`router.refresh()`) starts the list clean.
  `ShowMore` (`components/show-more.tsx`) is the foot: full width and 44px on
  a phone, an "N of M" caption, and a failed page said inline with
  "Try again" as the retry (rule 13).
- The card JSON is `LibraryCardSchema` (`lib/characters/library-card.ts`),
  typed against `CharacterActions` / `CharacterPeekData`'s own props
  (rule 11).
- The old in-browser arranging (`arrangeImages`, `imageSubjects`) is
  deleted.

**Correction to an earlier claim.** The first write-up said My images
downloaded the whole library (~1.25 MB at 2,391). Wrong: `GET /api/images`
stops at the newest 200 (`IMAGE_LIST_LIMIT`). So My images silently could
not show anything older, and its sorts and filters only ever saw those 200.
Server-side paging fixes that too. `GET /api/images` keeps its 200 for the
sidebar strip and the avatar picker.

**Left alone.**
- A–Z collation: Postgres's `en_US` ignores spaces, so "Anne Sutherland"
  sorts after "Anneli…" (the browser's `localeCompare` put it first). This
  is cosmetic.
- Paging is not URL state: a reload returns to the first 48.
- `/chats` is not paged. Its rows are ~2.6 KB and its 2 s was the
  `listCharacters` cost, now gone.
- `/inbox` and `/ideas` are already bounded.

**Siblings found on the way.**
- The dev server's Turbopack cache (`.next/dev/cache/turbopack`) had grown to
  57 GB. That made the server sit at ~10 GB of RAM idle and crash with "used
  memory threshold … mutex lock failed". Deleting it took idle memory back
  to ~3 GB. If it regrows, the fix is `turbopackFileSystemCacheForDev:
  false`.

**Checked.**
- Typecheck, lint, `test:guards`, vitest (199 files / 1,867 tests),
  `test:lorebooks` (10), `test:character-store` (48),
  `test:characters-native` (42), `test:db-residue`.
- New `test:list-paging` (26, in the CI DB list). It covers each list's
  order, pages and filters, chat counts and resume, admin controls for
  non-admins, and cross-user isolation on all three.
- Equivalence against the old code:
  - every card's link and chat count matched for both accounts (2,192
    cards);
  - character orders matched for all three sorts (A–Z differs only on
    same-name ties, now broken by newest);
  - all 18 image views matched on the QA account, and on the owner's
    (2,373 images) apart from the A–Z collation above.
- EXPLAIN: the real captured queries on the owner's data (4–43 ms), and
  `db:explain` at 200k rows. Every lookup is an index scan (`lorebook` and
  `generated_image` then sort that one user's rows).
- Browser at 412px with touch styles on, with a page size of 12 for the
  test:
  - My characters: 12 → 24 → 36. A failed fetch gives inline "Try again",
    and the retry loads.
  - Archiving a page-3 card resets the list to page 1 with "45" and
    "Archived (1)".
  - Lorebooks: the same path.
  - My images (at 48): 48 → 96 → 97, then the button goes; "Oldest" resets;
    a subject filter returns 1.
  - 1280px screenshots.

**Not checked.**
- The owner's 2,146-character account in the browser (its password is not
  on file); its numbers come from scripts.
- Real touch and the A52.
- A published image in the "published" filter test (the DB suite has none;
  the dev check had none on the QA account's second page).
- The visual-regression baselines need regenerating (x86).

---

## M-25 — My images: the filters don't look mobile-native

**Status:** fixed 2026-10-09

**Report.** On the My images page, the filters and selectors don't look
mobile-native.

**Verified.** Yes. Below `sm` the toolbar was the desktop filter form,
wrapped into three rows:
- Three labelled rows (CHARACTER / SORT / STATUS) took ~160px above the
  first image.
- The left edge was ragged: each row's controls started at a different x
  (107 / 135 / 179px), because the mono uppercase labels differ in width.
- Two control styles were mixed: a hand-styled select pill whose chevron was
  a 8px TEXT "▼", and two rows of toggle chips.

**Best practice.** On a phone, a filter with a handful of options is a
native select. It opens the platform's own picker (Android's bottom list,
iOS's wheel), which users already know, is labelled for screen readers and
needs nothing to hydrate. It is also the app's existing phone pattern:
`/chats`, `/s` and `/ideas` share `list-toolbar.tsx` (`ToolbarSelect`).
Material 3's alternative, a scrollable dropdown-chip row with bottom
sheets, would have been a pattern only this page used. Owner's choice:
**shared native selects**, made as native as possible.

**Fix.**
- Phone (below `sm`): `ToolbarRow` with three `ToolbarSelect`s. Character
  gets its own full-width row (names need the width; hidden at one subject,
  as before); Sort and Status split the next row. They have visible labels
  and are on the 16px gutter. The values and handlers are the chips' own,
  and the URL state is unchanged.
- Desktop (`sm`+): the chip toolbar is unchanged (`max-sm:hidden`).

**Siblings (fixed).**
- `ToolbarSelect` itself was 40px tall on touch (`h-10`), under the 44pt
  minimum, on `/chats`, `/s`, `/ideas` and now My images. It takes
  `pointer-coarse:h-11` in the shared component (desktop unchanged).
- Text-glyph chevrons (the "icons, not text glyphs" convention) were swapped
  for lucide icons: the My images desktop select's "▼", "Browse all N tags
  by category ▾" (`tag-chips.tsx`), the character form's "▸ Advanced / ▾ Hide
  advanced" toggle (`character-form-sections.tsx`, now also
  `aria-expanded`), and the image settings model chip's "▾"
  (`image-settings.tsx`).

**Left alone.**
- `/i` Gallery's sort chips and the profile's tabs: one horizontally
  scrolling row, Material 3's own phone pattern, not a stacked form.
- The "▸" on "Alternate greetings" is the browser's native `<details>`
  marker, not a text glyph.

**Checked.**
- Typecheck, lint, vitest (64 files / 475 tests), `test:guards`.
- At 412px and 360px with touch styles forced on: Character 380×44 (328 at
  360), Sort and Status 184×44 (158) side by side, all at x=16, no chips
  visible.
- Picking Sort → Oldest and Status → Published updates the URL
  (`?sort=oldest&status=published`) and reloads the list (the QA account
  has no published images, so it correctly shows "Nothing matches").
- `/chats` selects now measure 44px. At 1280px the chip toolbar is
  unchanged, apart from the lucide chevron.

**Not checked.**
- The native picker itself (the A52's own sheet).
- The "Advanced" toggle in a screenshot (it doesn't render on the manual
  creator page I loaded).
- The visual-regression baselines need regenerating (x86).

---

## M-26 — My characters: no way to search for a character

**Status:** done 2026-10-09 (a feature request, not a flaw)

**Report.** The My characters page needs a search box to find a character.
The owner left the fields to me.

**Fields searched** — what a card SHOWS, so a match is never a mystery:
- the **name**;
- the **tags** (the lineage's override, else the card's);
- the **description** (the card's blurb is cut from it).

The personality, scenario and greetings are left out: long prose that
would match almost anything. The rule is the app's one search rule
(`search-terms.ts`, as on /chats and /s): words split on spaces, EVERY word
must appear (in any order), case-insensitive, `%`/`_` literal, at most 6
words and 80 characters.

**Design.**
- Server-side, because the grid is paged in SQL (M-24): `?q=` on
  `GET /api/characters` → `matchesSearch` in `loadLibraryPage`, so the search
  covers the whole library, not the 48 loaded cards. The "N of M" caption
  counts the matches.
- The shared `SearchField` (`list-toolbar.tsx`) at the TOP of the page,
  right under the title and above the casts shelf; full width, with the ✕
  clear. Debounced 300 ms (`useDebouncedValue`). It is not auto-focused (no
  keyboard on arrival).
- While a search is on, the casts shelf steps aside (passed into the grid as
  a slot), so results start right under the box. Clearing brings it back.
- **Placement, corrected on the owner's review.** It first shipped BELOW the
  casts shelf, next to the "All characters" heading (~470px down on a
  phone). The owner pushed back ("shouldn't it be above the all
  character?"), and the guidelines agree: Apple HIG puts a list's search
  field at the top of the screen, Material 3 puts the search bar at the top,
  and /chats and /s put it straight under the header. It searches the whole
  library, so it sits above every section. It is now at y=178 on a phone.
- Sibling: `SearchField` was 40px on touch, under the 44pt minimum (on /chats
  and /s too). It takes `pointer-coarse:h-11`, like `ToolbarSelect` (M-25).
- The search text stays OUT of the URL, like /chats: a private list doesn't
  write the user's own words into browser history.
- The sort chips are now client state too (buttons writing `?sort=` with
  `replaceState`, the My images convention). As server links they
  re-rendered the page and wiped the search. Sort and search now compose,
  and a sort switch no longer costs a server render.
- No match → "No characters match “…”" with a Clear search button, never the
  "No characters yet" empty state.

**Left alone.** No trigram index: the search scans one user's rows
(~tens of ms at ~2,000); add `pg_trgm` if libraries grow past that.

**Checked.**
- Typecheck, lint, `test:guards`, vitest (166 files / 1,508 tests).
- `test:list-paging` (34) now has 8 search cases: by name (case-insensitive),
  description, tag, every word must match, `%` literal, the total counts the
  matches, never another user's character, never an archived one.
- At 412px with touch styles on:
  - "sander" → Sander Yeo;
  - "lighthouse keeper" → Caleb Drish (via the description);
  - switching to A–Z keeps the query and writes `?sort=az`;
  - "zzqx" → the no-match state;
  - ✕ restores all 46.
  - after the placement fix: search at y=178 (44px tall), shelf at 242;
    while searching, the shelf is hidden and the first result is at 286.
- 1280px screenshot.

**Not checked.** The A52 keyboard (Search key, enter-to-blur); the
owner's 2,146-character account in the browser.

---

## M-27 — Image viewer: a sliver of picture over an empty sheet

**Status:** fixed 2026-10-09

**Report.** From the studio home I tapped a character and got a strange
sheet-like page: only the character's image, cut short, a Publish button and
"made with Lustify". It made no sense.

**Verified.** Yes. Two things combined:
- **What was tapped.** It wasn't a character. It was a photo in the studio
  home's "Recent work" row, which opens the private image viewer
  (`/images/<ref>`). Character tiles open the studio room. Community tiles
  copy the character, then open the room.
- **What it showed.** The viewer's details sheet opened already dragged up
  (72% of the screen). The picture was a ~220px strip at the top. Under it
  were "made with Photo Real (Lustify) $0.03", Publish, and an empty area
  saying "Comments appear here once the image is published." Reproduced at
  412×790 (the A52's visible height with Chrome's bars).

**Root cause.**
1. `LightboxRail` saved the sheet's position in `sessionStorage` for the
   whole session, under one key shared by `/i/<id>` and `/images/<ref>`. It
   was meant to keep the sheet up while you swipe between images (each image
   is a new page, so the sheet remounts). But it also came back on any later
   image opened from anywhere: drag it up once, and every image for the rest
   of the session opened as a sliver.
2. On an unpublished image the sheet could be dragged up even though there
   is nothing to drag up to. Its only extra content is the empty "Comments
   appear here…" line. The handle's label even said "Expand comments".

**Best practice.** Google Photos and Apple Photos open every picture with its
details closed; the details stay open only while you swipe within the
viewer. Material 3 says a drag handle should only be shown on a sheet that
can actually be dragged.

**Fix.**
- "Up" now carries ONLY across a swipe. `LightboxArt` fires `LIGHTBOX_PAGE`
  (with the target URL) just before it pages. The rail records its position
  for that path in module state, and the new page takes it on mount
  (matched with `usePathname()`; `window.location` can still hold the old
  path at that moment). Every other open, and a reload, starts at peek.
  `sessionStorage` is no longer used.
- `LightboxRail` takes `expandable`. The private viewer passes
  `expandable={Boolean(published)}`: an unpublished or persona image's sheet
  has no handle (a spacer keeps the layout), and dragging or tapping does
  nothing. A published image, and every `/i/<id>` image, expands as before.
- Desktop (`lg`+) is unchanged: the static rail never used the position.

**Defect caught in the browser: the React Compiler miscompiled the first
version.** It reassigned the module variable inline in the effect
(`const c = carried; carried = null; c.pos`). The compiler treats a module
variable as immutable and folded `c` into `carried`. The emitted code read
`carried.pos` after nulling it: first the carry was silently lost, then the
page crashed with "Cannot read properties of null (reading 'pos')". Vitest
doesn't run the compiler, so the unit tests passed throughout. Fix: the
variable is read and written only inside two plain module functions
(`carry`, `takeCarried`), which the compiler doesn't compile.
**Rule: never reassign a module-level `let` inside a component or hook body,
effect callbacks included; wrap it in a plain function.**

**Siblings.**
- Other client modules with a module `let` (`top-up-sheet.tsx`,
  `turnstile.tsx`, `generation-activity.ts`, `dialog-stack.ts`) assign it
  only inside plain functions. Not affected.
- No other component persists UI position in `sessionStorage` (`grep`).

**Left alone.**
- The studio home's "Recent work" photos opening the viewer: tapping a
  thumbnail to open a full-screen viewer is the standard pattern (Photos,
  Midjourney).
- The peek sheet covers the lower ~37% of the picture (cover-cropped
  full-bleed art). That is the hi-fi 2a design M-15 kept, and the picture
  reads fine at 360, 412 and 915 tall.

**Checked.**
- Typecheck, lint, `test:guards`, community vitest (12 files / 80).
- `lightbox-rail.test.tsx` has 4 new cases: a fresh open is peek after a
  drag-up (this fails on the old code); a swipe carries "up" only to its
  target page, which uses it once; a swipe whose page never mounts carries
  nothing to another image; a non-expandable sheet has no handle and a tap
  leaves it at peek.
- Browser at 412×790 with touch styles on and a stale `sessionStorage`
  "up" planted:
  - Studio → Recent work tile opens at peek with no handle; a tap leaves
    it there.
  - `/i/<id>` (published): handle present, expands. The swipe path (the
    event + `router.replace`, exactly what a landed swipe runs) arrives at
    the next image still up, twice in a row. Reopening that image from the
    gallery is peek.
- 360×640 and 1280px screenshots. Desktop is unchanged.

**Not checked.**
- A real finger swipe: synthetic pointer events don't drive Embla, so the
  swipe was simulated through the code path it triggers.
- The A52 itself.
- The visual-regression baselines need regenerating (x86).

---

## M-28 — Studio: the header is messy, out of order and misaligned

**Status:** fixed 2026-10-09 — owner chose "icon in the bar"

**Report.** The studio page's header is a mess: everything seems out of
order and misaligned. It isn't mobile-friendly and it's hard to understand.

**Verified** at 412px with touch styles on (`/studio/<ref>/<session>`):
- **Three alignments in one row.** ← (y 24–68) and ⚙ were centred on the
  two-line title block, but the avatar (a 36×44 portrait rectangle) sat only
  beside the name line (y 12–56). "New session ▾" was indented 46px under
  the name, so the avatar, name and caption never lined up.
- **Two button styles.** ← was a plain icon; ⚙ was a bordered card box.
- **Tall.** Identity row + a full-width "Continue chat →" button = 146px,
  18% of the visible screen, before the image strip.
- Two stacked dropdowns (character ▾ over session ▾) with no clear
  hierarchy.

**Desktop.** The same markup is the 350px right rail there (design 5a),
where it reads fine. Desktop is left unchanged.

**Best practice.** Material 3's top app bar and Apple's navigation bar use
ONE row: a leading back icon, the title (a subtitle may sit under it), and a
few trailing action icons of one style, all centred on the same line. The
app's chat room header already works this way (M-20), and reaches images
with an icon.

**Fix (phone, below `lg`).** One 65px app-bar row:
← · round 40px avatar beside BOTH title lines · name ▾ over session ▾ ·
💬 Continue chat · ⚙.
- ←, 💬 and ⚙ are the same plain icon button (`iconButtonClass("header")`,
  44px with 20px glyphs on touch); all centres at y=32.
- "Continue chat" became the 💬 icon (`aria-label="Continue chat"`), the
  mirror of the chat room's images icon (owner's choice). The labelled
  full-width button stays on desktop.
- ⚙ drops its border and fill on a phone; a low balance still tints it amber
  (the studio's only money signal).
- The character picker's own avatar is hidden on a phone (the row draws the
  avatar beside both lines); its trigger and the session trigger are each
  24px-tall lines of the title.
- Header height 146px → 65px.

**Siblings.** None. The other phone headers are the chat room's art header
(already one row, M-20), the image pages' scrim (✕ + counter), and
standard pages, which use `<Page>`/`<PageTitle>`.

**Checked.**
- Typecheck, lint, `test:guards`, studio vitest (13 files / 100).
- 412×790 and 360×640 (touch styles on): one 65px row, every control centred
  at y=32, ← / 💬 / ⚙ all 44×44.
- 320×640 with a long name and a long session title: both truncate with
  their chevrons in view.
- The character menu still opens as the bottom sheet.
- 1280px: the rail measures exactly as before (same boxes, labelled
  "Continue chat").

**Not checked.**
- The amber low-balance ⚙ on a phone (needs a near-empty wallet; checked in
  the class list only).
- The A52 itself.
- The visual-regression baselines need regenerating (x86).

---

## M-29 — Image viewer: "Open in Studio" doesn't go back to where the image was made

**Status:** fixed 2026-10-09 (option 2 of the owner's question)

**Report.** Tapping a Recent work image in the studio: should the image pop up,
or should it go straight to the studio? Asked for best practice first, then:
"only do option 2". Option 2: the viewer's "Open in Studio" goes to the exact
session that made the image, with the image selected.

**Best practice (the answer given).** Show the image first. Tapping a thumbnail
opens the image in Google Photos, Apple Photos, Midjourney, Leonardo and
ChatGPT's library, each with a way back to where it was made (Jakob's law). A
redirect serves only "keep working", and skips looking at it, publishing,
downloading and setting it as the avatar. So the viewer stays, and its
"Open in Studio" has to land exactly where the image came from, so that
"view, then continue" costs one tap. The other two options are not done: the
pop-up over the studio home (1) and a name on each tile (3).

**Verified.** The viewer's "Open in Studio" (and "Reuse this prompt in
Studio →") went to `studioUrl(characterRef)`. That resumes the character's
ACTIVE session, not the one that made the image, and the canvas showed the
newest image, not this one. The link already existed in the data:
`studio_turn.image_ids` lists the images each turn made.

**Fix.**
- `findStudioSessionForImage` (`lib/studio/sessions.ts`): the session whose
  turn holds the image's id. Both tables are scoped by `userId`. It is null
  for a non-studio image (chat, portrait, creator) and for a deleted session
  (its turns cascade).
- `/images/<ref>`: for a Studio image, "Open in Studio" goes to
  `/studio/<character>/<session>?image=<ref>`, and "Reuse this prompt"
  goes to that session too. Anything else keeps the character's studio.
- The studio room reads `?image=` (`STUDIO_IMAGE_PARAM`, in `app-urls.ts`)
  once: the canvas opens on that image, and it counts as a deliberate pick,
  so a new delivery doesn't move the canvas away from it. The param is
  stripped with `?prompt=`/`?topup=` in the same single `replaceState`. An
  unknown ref is harmless (the canvas shows the newest).
- On a phone the canvas is the lightbox, so the room just opens in the right
  session and thread. It doesn't pop a second viewer over the one you just
  came from.

**Query.** Rule 14 (EXPLAIN): `db:explain` at 200k `studio_turn` rows gives
an Index Scan on `studio_turn_user_idx`, then filters that one user's turns
with `image_ids @> [id]` (0.08 ms). Rule 15 (run once): against the dev
data, the right session for 2 studio images, null for a non-studio image,
and null for another user.
ponytail: per-user filter, add a GIN index on `image_ids` if one user's turn
count ever makes it slow.

**Siblings.** The public `/i/<id>` page's Studio door is for every viewer
(it copies the character via `/start`), so it has no owner session to go to.
Left as is.

**Checked.**
- Typecheck, lint, `test:guards`, `test:community-urls`, studio vitest
  (16 files / 120).
- `test:studio` has 3 new checks, all passing:
  - the viewer of a Studio image links to
    `/studio/<char>/<session>?image=<ref>`;
  - another user's viewer for that image is a 404;
  - after the session is deleted, the link falls back to the character's
    studio.
- Browser, 1280px, QA account: I opened the character's OTHER session first,
  so the active session was not the one that made the image. From an older
  image (3 newer ones exist), "Open in Studio" landed in the image's own
  session, not the active one. `?image=` was stripped, and the canvas
  showed that image (same `/img/<hash>`), not the newest.
- Browser, 412px: it lands in the same session, and `?image=` is stripped.

**Not checked / open.**
- `test:studio` ends with 196 passed and 7 failed. All 7 are in the queue
  runner, the render sweeper and the free first-turn grant (turns stay
  `queued`, the sweeper polls 0), which this change doesn't touch. They
  failed the same way on two runs. A clean-HEAD baseline couldn't be taken
  without swapping files under the running dev server; a worktree can't boot
  Next with a symlinked `node_modules`. Suspected cause, unproven: the :3000
  dev server's own runner sharing the database. Owner to decide whether to
  run the baseline.
- The A52 itself.
- Observed, not investigated: the QA account's Astrid session shows tiles
  stuck at "taking longer than usual…".

---

## M-30 — "Create …" buttons are too big on a phone

**Status:** fixed 2026-10-09

**Report.** Many pages have a "create something" button, and on a phone most
of them aren't mobile-friendly: they look too big. Owner's rule for the fix:
use shadcn/Tailwind's own size scale, never hand-picked sizes.

**Verified** at 412px with touch styles on. Every list page's header carried
a full `default`-size filled primary button beside the title, the heaviest
thing on the screen:
- "+ New lore book" (139×40), "+ New persona" (131×40), `/ideas`' "New
  idea" (107×44) and `/s`' "Publish yours".
- The 40px ones are also under the 44pt touch minimum.
- `/ideas`' button opens the same page as the tab bar's centre "+"; `/characters`
  already hid its copy below `lg` for that reason.
- Seven buttons used a typed "+" character, not an icon (convention: lucide
  icons, never text glyphs).

**Best practice.** On a phone, a list page's create action is a "+" icon in
the top bar: Apple's nav-bar Add button (Contacts, Notes), Material 3's
top-app-bar action. A labelled filled button beside a large title is a
desktop pattern.

**Fix.**
- `button.tsx` gains shadcn's `icon-lg` size: the square of the existing `lg`
  (`size-11`), next to `icon` (`size-10`). It's derived from the scale, not a
  new number.
- `ListPageCreateAction` (`components/list-page-header.tsx`), the ONE create
  action for a list header. Below `sm`: `buttonVariants({ variant:
  "outline", size: "icon-lg" })` with a lucide `Plus`, named by
  `aria-label`. From `sm`: the labelled `default` button with the icon.
  Used by `/lorebooks` and `/personas`.
- `/ideas`: "New idea" hidden below `lg`, as on `/characters`.
- `/s`: "Publish yours" has no icon meaning, so on a phone it keeps its word
  at the `sm` size; `default` from `sm` up.
- Every typed "+" is now a lucide `Plus`: the two empty states, "Add entry"
  (lore book editor), `/characters`' header and empty state, Discover's empty
  state, and the menu rows "New chat" (chat history), "New session" (studio)
  and "New persona" (chat persona picker). The tests querying "+ New chat" /
  "+ New session" now use the real accessible names.

**Left alone.**
- Empty-state CTAs keep `default` size: a centred call to action in an empty
  state is the standard.
- Admin pages (not a phone surface).

**Found on the way (desktop, not fixed).** The studio's session menu
(`SessionPill`, `lg:left-0 lg:w-80`) runs ~30px past the window's right edge
at 1280px. That predates this change; it's a D-3 candidate for the owner.

**Checked.**
- Typecheck, lint, `test:guards`, full vitest (199 files / 1,871).
- At 412px with touch styles on:
  - `/lorebooks` and `/personas` show a 44×44 outline "+" centred on the
    title line;
  - `/ideas` shows no header button;
  - `/s` shows "Publish yours" at 36px.
- At 1280px the labelled buttons measure as before (`default`, h-10) with the
  lucide icon. The personas empty state and the studio's "New session" menu
  row render with the icon.

**Not checked.**
- The A52 itself.
- The visual-regression baselines need regenerating (x86);
  `chat-panels.spec.ts` now queries "New chat".

---

## D-2 (desktop) — Cast page: "Edit idea" sits in the wrong place, at the wrong size

**Status:** fixed 2026-10-09

**Report.** On desktop, the cast page's edit button feels badly placed and its
size isn't right. Place it where UI/UX best practice says, without breaking
the phone. (The owner called it "edit cast"; the button is "Edit idea".)

**Verified** at 1280px (`/ideas/<ref>/cast`):
- "Edit idea" (103×36, outline `sm`) sat in the top-right cluster, between
  the title and the page's primary control, "4 more suggestions" (407×46).
- It edits the idea SENTENCE ("from 'a taciturn…'"). That sentence is on
  the next line at the far left (x=256); the button was at x=730.
- Two side-by-side controls of different heights (36 vs 46) and tops
  (45 vs 40) read as misaligned. A secondary action also competed with the
  primary one.

**Best practice.** Put a control next to the content it affects (Gestalt
proximity; Apple HIG). Keep a primary action visually alone, with secondary
actions at lower emphasis. The app's own idea page already does this: there
"Edit idea" sits beside the sentence, which is that page's title.

**Fix** (`creator-cast.tsx`, from `sm`): the header's top row is "Your cast" ·
the deal control (alone). The sentence row carries "Edit idea" right after
the sentence. It's the same outline `sm` button as the idea page,
baseline-aligned, so a long sentence wraps with the button on its first
line. Rows get `sm:gap-y-2`, so at tablet width the deal control and the
button don't touch.

**Phone: unchanged.** Below `sm` the M-14 layout stays: title + "Edit idea"
on one row, the sentence, then the deal control. The phone has its own copy
of the link (`sm:hidden`); the desktop copy is `max-sm:hidden`.

**Checked.**
- Typecheck, lint, ideas vitest (9 files / 163). The "Edit idea door" test
  now pins both mounts, both pointing at `/spark`, with the desktop one a
  direct sibling of the sentence.
- 1280px: deal alone top-right; "Edit idea" at x=674, right after the
  sentence (which ends at x=662).
- 768px: same, with the rows 8px apart.
- A long, wrapping sentence keeps the button on its first line.
- 412px with touch styles on: every header box measures exactly as before
  (Edit idea 293,80 103×44; sentence at y=128; deal at y=186).

**Not checked.**
- Real devices.
- The visual-regression baselines need regenerating (x86).

### D-2 correction: the first fix made it worse (owner, 2026-10-09)

**Owner:** "it got worse! it's now under the generate more and so hard to
find and click on." Right. The sentence row was still a wrapping flex row
spanning the full width. So at most desktop widths, "Edit idea" landed directly
BELOW the right-hand deal control: 5px under it at 768, and right beneath it
whenever the sentence ran long. It was easy to miss and easy to mis-click.

**Principles applied** (the design-review skill; Vercel's Web Interface
Guidelines):
- Related things are grouped.
- One primary call to action per view, visually alone.
- The eye flows from top-left to bottom-right.
- Clickable things are obviously clickable.
Placing the button beside the sentence was the right idea; the layout around
it was wrong.

**Final layout** (`creator-cast.tsx`).
- **From `lg`: a two-column grid.** The LEFT column holds everything about the
  idea, in reading order: "Your cast" → the sentence → "Edit idea" (outline
  `sm`, pencil, the idea page's own button). The RIGHT column holds the deal
  control alone, centred across both rows. Being a grid, nothing can wrap
  under it.
- **The sentence row wraps** (`flex-wrap`). A short sentence keeps the
  button at its end. When the two don't fit on one line, the button drops to
  its own line under the sentence, left-aligned. It never squeezes the text
  into a sliver.
- **`sm` to `lg`** (tablet): title → sentence + Edit idea → the deal below
  them, on its own row.
- **Phone:** unchanged (M-14).

**Re-checked.**
- Geometry at 1440, 1280, 1100 and 1024: the button's right edge is always
  left of the deal column (777 < 841 at 1280; 553 < 585 at 1024). At 1024 and
  with a long sentence, it sits on its own line under the sentence. At 768 the
  deal control is on the row below.
- At 412: identical to before (Edit idea 293,80 103×44; sentence y=128;
  deal y=186).
- Ideas vitest (163).

### D-2 second correction: the shape, not the place (owner, 2026-10-11)

**Owner:** "i still am not happy with the place of the edit button! can it
get any better?!" Looked at it again at 1280 instead of defending it. The
position was defensible; the WEIGHT was wrong. An outlined, labelled button
under a line of grey text read as a stray box, and it gave the header a third
row that sat lopsided against the 44px deal control on the right. A
secondary action that edits one inline sentence should not look like a page
action.

**Options offered** (question tool, with previews): a ghost pencil at the end
of the sentence (recommended), a plain "Edit idea" text link after it, or
removing it (the sentence already opens the idea page, which has its own Edit
idea). Owner chose the pencil.

**Best practice.** Editing an inline field gets an adjacent icon control, not
a labelled button: Material 3's edit icon button beside text, HIG's inline
pencil (Contacts, Reminders), shadcn/Notion/Linear/GitHub's ghost pencil on
a title. Icon-only means `aria-label` + a tooltip (`title`), and the glyph
sits IN the text flow so it follows the last word even when the sentence
wraps.

**Fix.**
- `ui/button.tsx`: added shadcn's `icon-sm` (`size-8`), the way `icon-lg` was
  added in M-30. No hand-sized box.
- `creator-cast.tsx`: the sentence row is a `<p>` again. From `sm`, the Edit
  idea door is a ghost `icon-sm` pencil Link INSIDE that paragraph, after the
  sentence (`ml-1 align-middle`, `TOUCH_ZONE` for the 44px target on touch,
  `aria-label` / `title` "Edit idea"). The desktop grid from the previous
  correction stays; it now has two rows, not three.
- Phone: untouched. Its labelled button on the title row is still the right
  shape there (M-14).

**Re-checked.**
- 1280: header is two rows (title y=40, sentence y=77, h=32); the pencil is
  at x=732, right after the 553px sentence; deal centred at y=52.
- 1024: the sentence wraps to two lines and the pencil follows the last word
  (y=99, on the second line), never a line of its own.
- 412: markup for the phone unchanged; same positions as before within the
  button-height difference of touch styles off.
- `typecheck`, `eslint` on both files, ideas vitest (163), `test:guards`.

**Not checked.** Real devices; a coarse-pointer tablet between `sm` and `lg`
(the 44px zone is CSS-only there); visual baselines (x86) need regenerating.
