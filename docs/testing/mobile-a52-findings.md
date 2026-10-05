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
