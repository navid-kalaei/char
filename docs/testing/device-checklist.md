# Real-device checklist — run before a release

The visual-regression gate (`docs/testing/visual-regression.md`) screenshots
every page at five **emulated** Playwright viewports. Emulation cannot
reproduce real browser chrome, real touch input, or real hardware, so this
checklist covers only what it structurally misses. Everything else is the
gate's job — if a screenshot or a machine check could catch it, it belongs in
a flow spec (`docs/testing/visual-regression.md` §4.4.3), not here.

**Devices.** A real iPhone on Safari and a real Android phone on Chrome — the
smallest emulated viewport (`phone-sm`, 360×780) is Android-class, so iPhone
Safari is the one browser engine the matrix never runs. A short iPad Safari
pass covers the tablet/laptop band's touch behaviour.

**How to read an item.** Where → what to do → what "pass" looks like. Use
`visual-rich` (content everywhere) signed in through `/login`, credentials
from `.visual/fixtures.json` (see `visual-regression.md` §4.3) if you have a
seeded environment handy; otherwise any signed-in account with a chat, a
studio session and a published image works.

## iPhone Safari

1. **`dvh` when the URL bar collapses.** Go to `/chats/<id>/<thread>` or
   `/studio/<ref>/<ref>`. Scroll the transcript so Safari's URL bar collapses,
   then scroll back up so it expands. **Pass:** the composer stays pinned to
   the bottom of the viewport in both states — no gap beneath it when the bar
   is collapsed, no clipping when it expands.
2. **On-screen keyboard pushing the composer.** Tap the chat composer, the
   studio composer, and the onboarding handle field (`/onboarding`). **Pass:**
   the focused field stays visible above the keyboard (not hidden behind it),
   and the page doesn't jump-scroll past the field once the keyboard finishes
   animating in.
3. **Safe-area insets.** On a notched/Dynamic-Island iPhone, open any page
   with the mobile tab bar (e.g. `/`) and the chat room's art header.
   **Pass:** no content sits under the notch or the home indicator; the tab
   bar clears the home indicator (`--tab-bar-clearance` in `globals.css`
   should already do this — confirm it visually).
4. **Background scroll locked behind an open sheet/dialog.** Open the chat
   character sheet, the mobile "More" sheet, and the studio top-up sheet in
   turn. With each open, try to scroll the page behind it. **Pass:** the page
   behind the sheet does not scroll; closing the sheet restores the previous
   scroll position.
5. **The long-press message sheet.** In a chat room, long-press a message
   bubble. **Pass:** the bottom sheet opens with every action at a 44px
   labeled target, and a short tap elsewhere dismisses it without triggering
   an action.
6. **Momentum scrolling.** The chat image filmstrip, `/images` masonry
   grid, and the lightbox's thumbnail rail. **Pass:** each scrolls with
   native momentum/rubber-banding, not a janky or clipped scroll.
7. **Swipe and pinch in the lightbox.** Open an image at `/images/<ref>` or
   the lightbox overlay. **Pass:** a horizontal swipe moves to the next/
   previous image; a pinch zooms the current image; a second pinch-out
   (or double-tap, if supported) returns to fit.
8. **Tap targets in the icon rail.** On `/chats/<id>` (desktop/tablet rail
   layout won't appear on phone — check the mobile nav's icon row instead, and
   the rail at `laptop`-class width if you have an iPad on hand). **Pass:**
   every icon is comfortably tappable with a thumb, no mis-taps into a
   neighbour.
9. **Zen mode entering and leaving.** In a chat room, trigger zen mode (the
   composer's zen toggle). **Pass:** the transition is smooth (no flash of
   unstyled layout), the composer and transcript reflow correctly in zen, and
   leaving zen restores the normal layout without a stuck scroll position.
10. **The consent modal.** Load the app in a fresh Safari private tab (no
    cookies). **Pass:** the consent modal appears, is fully visible above the
    keyboard/chrome, and accepting it persists (reload doesn't re-show it).
11. **The Stripe Payment Element in the top-up sheet.** Open the studio
    top-up sheet, pick the card step. **Pass:** the Payment Element's iframe
    renders correctly (not clipped, not overlapping the sheet's own fields),
    accepts a named Stripe test card (`pm_card_visa`'s test number,
    4242 4242 4242 4242 — **never a raw real card**, per CLAUDE.md), and the
    on-screen keyboard behaves correctly when focusing its fields. Note VT-127
    (`visual-triage.md`): the CTA is known to sit below the fold at several
    emulated viewports — confirm whether real Safari has the same issue or if
    Safari's own viewport math hides it.

12. **The attention slot (Discord ask card / welcome card) above the home
    indicator.** With a `user_moment` row pending (delete the account's row,
    or use a fresh account that has sent one message), open `/chats` and wait
    ~2 s for "Your story has company". **Pass:** the card sits above the tab
    bar and the home indicator with the URL bar both collapsed and expanded
    (`--tab-bar-clearance` carries `env(safe-area-inset-bottom)` — emulation
    reads it as `0px`, so only a device proves it); both actions are one row,
    44 pt tall, and neither is clipped. Then tap the `/chats` search field so
    the keyboard rises: **Pass:** no card appears while the field has focus,
    and it appears after the keyboard dismisses, never over the composer or
    the keyboard. Finally enable Settings → Accessibility → Motion → Reduce
    Motion and reload: **Pass:** the card appears with no slide-in and no
    confetti (an unseen achievement toast likewise). Unverified by Session 4
    (`attention-moments-execution-sessions.md`): browse cannot emulate the
    safe-area inset or a soft keyboard.
13. **The ask's 20 s timer, the slimmer welcome and the phone paper
    (Session 6, `attention-moments-decisions-execution.md`).** With a
    `user_moment` row pending, open `/chats` and leave the card alone.
    **Pass:** it leaves by itself at about 20 s, above the home indicator
    with the URL bar collapsed AND expanded, and a thumb resting on it keeps
    it (a real touch fires no `mousemove`, so only a device shows whether the
    pause ever engages by touch — note what you see, it is an owner finding).
    Then a brand-new account's first Discover (`?welcome=1` lands there):
    **Pass:** the welcome is title + credit note + links (no body line), the
    paper is a light rain (60 per cannon, not 90) that clears in about 3 s,
    the card is readable through it in the first second, and it leaves at
    about 9 s. Tap the chat composer with the ask pending: **Pass:** nothing
    appears over the keyboard; the card comes after blur. With Reduce Motion
    on: **Pass:** the welcome card appears with no paper and no slide-in.
    Unverified by Session 6: browse and the repo Playwright emulate none of
    the safe-area inset, the keyboard geometry or device Reduce Motion.

## Android Chrome

Repeat items 1–10 above (Stripe's Element is also worth one pass, item 11, if
time allows — Android's keyboard-resize behavior differs from iOS's). Focus
areas where Chrome's behavior diverges from Safari's, since the emulated
viewports already approximate Chrome:

- **On-screen keyboard resize mode.** Android Chrome can resize the viewport
  or overlay the keyboard depending on the manifest/meta viewport setting —
  confirm the composer behaves the same as item 2 above (visible, no
  jump-scroll).
- **Back-gesture / back-button interaction with open sheets.** Open the chat
  character sheet or the More sheet, then use the system back gesture.
  **Pass:** it closes the sheet, not the whole page/app.
- **Long-press message sheet and momentum scroll** (items 5–6 above) —
  Android's long-press has a different default (text selection, context menu)
  that can conflict with the app's own handler. **Pass:** the app's sheet
  wins; no native text-selection popup appears first.

## iPad Safari

A shorter pass — the laptop/tablet band is mostly covered by the `tablet` and
`laptop` emulated viewports, but touch-specific behavior on a real iPad still
needs a check:

1. **Split-view / Slide Over.** Resize Safari into iPad split view at roughly
   the `tablet` width. **Pass:** the layout reflows the same way the emulated
   `tablet` viewport does, not a broken in-between state.
2. **Swipe and pinch in the lightbox** (same as iPhone item 7). **Pass:**
   works identically on the larger canvas.
3. **Background scroll lock behind sheets/dialogs** (same as iPhone item 4),
   specifically the chat character sheet, which renders as a side panel
   rather than a bottom sheet at this width per D5 — confirm it does NOT also
   need a scroll lock (it shouldn't, since it's not an overlay here).
4. **Apple Pencil / trackpad hover** on the icon rail and reaction palette
   (`/images/<ref>`) — **pass:** hover states appear for pointer input the way
   they do on desktop, since iPad Safari reports a fine pointer with a
   trackpad/Pencil connected.

## Reporting

Log failures the same way as a visual-triage finding (`VT-NNN` in
`docs/testing/visual-triage.md`), tagged `[device]` in the "Source" field so
they're not confused with a crawl/machine-check finding. A `[device]` finding
still goes through the §8 triage rubric (broken / degraded / cosmetic) and the
D7 escalation rule (a fix that changes what a user sees or can do escalates).
