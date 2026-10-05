# Mobile findings — Samsung A52 (412×915, touch)

Flaws reported from a real-device pass, 2026-10-04.

**Process for every flaw:**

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
