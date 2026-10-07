# Mobile-native follow-ups — session prompts

What is left after the Samsung A52 pass (`mobile-a52-findings.md`, M-1 … M-17),
split into six sessions. Each session is one prompt, run in its own clean Claude
Code session.

**How to run one:**

- One session at a time. They share one working tree and one branch
  (`visual-regression`), so two at once would collide. Any order works; the
  tracker order is the suggested one.
- Pick the model with `/model` and set the effort shown under the session title.
- Type the slash command shown under **Start with**, then paste the fenced
  prompt block verbatim after it.
- **Delegate** means paste and let it run. **Plan mode** means press shift+tab
  first and approve the plan before any code.
- Nothing from an earlier chat is needed. A session hands off only through this
  file: it ticks its tracker box and fills in its own **Result** block.

Progress tracker — each session ticks its own box:

- [x] 1. System popups become in-app dialogs (2026-10-06)
- [x] 2. Keyboard hints on forms (2026-10-06)
- [x] 3. Hover-only controls get a touch route (2026-10-06)
- [x] 4. Leftover phone layout fixes (2026-10-06)
- [x] 5. Unchecked pages and states, and the install icon (2026-10-06)
- [x] 6. Page transitions (2026-10-06)

---

## Rules for every session

Every prompt below starts by sending the agent here. These rules are part of
each prompt.

**Before you change anything**

1. Run `git branch --show-current`. If it is not `visual-regression`, stop and
   say so. Do not switch branches.
2. Run `git status`. Uncommitted changes that are not yours stay untouched and
   uncommitted; name them in Leftovers.
3. Read `CLAUDE.md` and follow `docs/feature-playbook.md` (the `/feature` skill).
   The approach in your prompt is already approved by the owner: do not stop to
   ask for a thumbs-up. Where the prompt leaves a choice, take the sensible
   default, state it, and carry on. A decision you cannot default goes in
   Leftovers.
4. Skim the finding your session continues in
   `docs/testing/mobile-a52-findings.md` (each prompt names it). Do not edit
   that file; this file is the record for these sessions.

**How fixes must be shaped**

- The A52 (412×915) is a sample device, not the target. Every fix is driven by
  the app's existing breakpoints (`sm`, `lg`) or by content. No 412 or 915
  literal, no fixed pixel widths.
- Desktop stays exactly as it is unless your prompt says otherwise. Put phone
  changes under `max-sm:`, the mobile-first base class, or `pointer-coarse:`.
- When you fix one place, look for the same flaw in sibling places and fix or
  list them.
- A small control that sits in a row (text link, tiny icon, chip option) gets
  its touch target from `TOUCH_ZONE` (`src/lib/utils.ts`; the `touch-zone`
  utility in `globals.css`): the visible element keeps its size and an
  invisible area takes the tap. A chip may be `pointer-coarse:min-h-9`. Only a
  standalone button or a list row may be `pointer-coarse:min-h-11`. Never let
  the zone of a paid action overlap a neighbour's.
- Tailwind is v4, so `hover:` and `group-hover:` apply only on devices that can
  hover. On a phone they never fire.
- The code-hygiene rules in `CLAUDE.md` apply. The ones these sessions hit
  most: rule 12 (cancel long-lived client work on unmount), rule 13 (a failed
  load or action is its own state), rule 16 (no named HTML entities in JSX
  text), rule 17 (z-index tokens and the dialog stack own layering and Escape).
- Any new surface that shows chat, persona or prompt text, or a generated
  image, gets `ph-no-capture`. A portal escapes its parent's block. No user
  content in `aria-label` or `alt` on unblocked elements.
- If something on your list turns out not to be a real problem, do not force a
  change. Record the evidence and move on.
- If a file on your list turns out to be unused, say so in Leftovers; do not
  polish dead code.

**How to test and verify**

- Load the `browse` skill and use it for every browser check. Never use the
  `mcp__claude-in-chrome__*` tools.
- Use the dev server that is already running on port 3000. Never stop, restart
  or rebuild it, and never run `next build` against the live `.next`. If no
  server is running, boot your own on another port with its own
  `NEXT_DIST_DIR` (memory: `dont-kill-dev-server`).
- Sign in with the dev account described in memory `dev-browser-pass-account`.
- The test browser is a mouse device and never renders `pointer-coarse:`
  styles. Before judging any phone layout, force them on with the method in
  memory `touch-styles-preview-and-touch-zone`. If you could not, say so.
- Check at 320×568, 360×740 and 412×915 with touch styles on, and at 1280×800
  to prove desktop did not change. Add 768×1024 when your change has a
  breakpoint near it. Check for sideways page scroll at every width.
- Exercise at least one failure path in the browser, not only the success path.
- Add or extend a unit test for any logic you add (a branch, a state, a guard).
- Run all four and read the whole output, never through `| tail`:
  `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:guards`.
- Run a DB-backed `test:*` suite only if you changed what it covers, and never
  two booted suites at once (memory: `concurrent-booted-suites-collide`).
- Do not run `npm run test:visual` or `test:visual:update` on this machine. The
  baselines are x86 and the run needs more memory than the Mac has (memory:
  `visual-regression-program-done`). Instead, list in **Not checked** the pages
  whose baselines your change will alter.
- A real finger cannot be simulated here. Anything that depends on it (feel of
  a gesture, the soft keyboard, the invisible tap zones) goes in **Not
  checked** as a thing for the owner to try on the phone, worded as a step
  they can follow.

**How to finish**

1. In this file: tick your tracker box (`- [x] N. … (YYYY-MM-DD)`) and fill in
   your session's **Result** block. Write it for the owner, in plain words.
   - **Status:** `complete`, `complete, no change needed`, `partial` or
     `blocked`.
   - **What shipped:** one line per change, with the file.
   - **Checked:** what you ran and saw, with the numbers you measured.
   - **Not checked:** what you could not verify and why.
   - **Leftovers:** what remains, decisions waiting on the owner, sibling
     flaws you found and did not fix. Write "none" if there are none.
   If the status is `partial` or `blocked`, leave the tracker box unticked.
2. Dispatch the `git-committer` agent (Agent tool, `subagent_type:
   "git-committer"`). Never run `git commit` yourself. Tell it to commit your
   code and this file on `visual-regression` as small atomic Conventional
   Commits, to end each message with the attribution trailer your session
   specifies, to leave files that are not yours uncommitted, not to skip hooks,
   and not to push.
3. Confirm with `git status` and `git log --oneline` that the commits landed.
4. Report honestly in your final message: what is tested and what is not.

---

## Session 1 — System popups become in-app dialogs

**Model:** Opus 5.5 · **Effort:** high · **Mode:** delegate
**Start with:** `/feature`
**Skills to load:** `browse`, `building-components`, `web-design-guidelines`

```text
You are running session 1 of docs/testing/mobile-native-sessions.md in the Char
repo, on branch visual-regression. First read that file's "Rules for every
session" section and follow it exactly; it is part of this prompt. Load the
skills listed under this session's title.

GOAL
Replace every browser-native confirm() and alert() in src/ with the app's own
dialog. On a phone the native ones show a grey system box titled with the site
address, which is the least native-looking thing left in the app.

BACKGROUND
- The app already has the pieces. `ConfirmDialog`
  (src/components/ui/confirm-dialog.tsx) is used by about twenty call sites
  (chat menu, chats list, character actions and others). `Modal`
  (src/components/ui/modal.tsx) is a bottom sheet on phones and a centred card
  from `sm`, built on src/components/ui/drawer.tsx (finding M-4).
- There is no toast system. Do not add one.
- The precedent for a failed action is in
  src/app/chats/[id]/history-dropdown.tsx: "the failure is a row in the
  dropdown, never alert()".

KNOWN SITES (re-run the grep yourself; line numbers drift)
- src/app/(app)/personas/(index)/persona-list-actions.tsx — 3 alert, 1 confirm
- src/app/(app)/lorebooks/(index)/list-actions.tsx — 1 confirm, 1 alert
- src/app/(app)/lorebooks/[id]/editor.tsx — 1 confirm, 2 alert
- src/app/(app)/characters/character-form.tsx — "Discard your unsaved changes?"
- src/app/chats/[id]/chat-image-mode.tsx — "Replace your edited prompt…?"
- src/components/images/image-studio.tsx — the same question
- src/components/studio/session-pill.tsx — delete session
- src/components/images/image-library.tsx — delete image
- src/lib/hooks/use-chat-messages.ts — delete this message and all after it

WHAT TO DO
1. First look at `ConfirmDialog` at 320 and 412 wide with touch styles on. If
   it reads well on a phone, use it as it is. If it does not, fix it once in
   that file (every existing call site gets the fix) rather than making a
   second confirm component.
2. Move every confirm() to `ConfirmDialog`, with a specific title, a confirm
   label that names the action ("Delete image", not "OK"), and `destructive`
   where the action destroys something.
3. Move every alert() to an inline error next to the control that failed. A
   failed action is its own visible state (rule 13) and must leave the user a
   way to retry.
4. Enable ESLint's built-in `no-alert` for src/ in eslint.config.mjs so they
   cannot come back.

TRAPS
- confirm() is synchronous and the dialog is not. Two sites `return
  window.confirm(…)` from a function, and the character-form one calls
  preventDefault on a link click. Each needs a small state-driven rewrite:
  remember the pending action, open the dialog, run or drop it on the answer.
- use-chat-messages.ts is a hook with no JSX. Expose the pending delete from
  the hook and render the dialog in the component that uses it.
- A dialog opened from a dropdown menu loses focus back to the menu trigger
  unless the action is queued one macrotask later. Copy how the chat ⋯ menu
  does it (finding M-4, "Found and fixed on the way").
- Rule 17: no new document keydown listener, no bare z-index, no second focus
  trap. `ConfirmDialog` already registers with the dialog stack.
- The delete-message dialog sits over chat text: the portal needs
  `ph-no-capture` if it shows any of that text.

DONE WHEN
- `grep -rnE "(window\.|[^.a-zA-Z_])(confirm|alert)\(" src` finds nothing but
  functions that are merely named confirm, and `npm run lint` passes with
  `no-alert` on.
- Unit tests cover, for at least one delete flow and one error flow: confirm
  runs the action, cancel does not, a failure shows the inline error.
- In the browser, at 412 wide with touch styles and at 1280: delete a lorebook
  entry, delete an image, and discard character edits each open the in-app
  dialog; cancel leaves everything as it was; Escape and a backdrop tap close
  it; focus returns to the control that opened it.

OUT OF SCOPE
Admin pages' wording, a toast system, redesigning any of the flows.

FINISH as the Rules section says: fill in this session's Result block, tick the
tracker, dispatch git-committer, confirm the commits.
```

### Result

- **Status:** complete
- **Date:** 2026-10-06
- **What shipped:**
  - No native popup is left in `src/`: all 15 (9 `confirm()`, 6 `alert()`, in
    9 files) now use the app's own dialog or an inline error. The done-when grep
    finds only a comment and `irreversibility-modal.tsx`'s own function named
    `confirm`.
  - `ConfirmDialog` (`src/components/ui/confirm-dialog.tsx`), fixed once for
    every call site: its two buttons are 44px tall on a touch screen (they were
    40px; desktop unchanged at 40px), and when an action fails while the dialog
    is busy, focus goes back to the confirm button (the retry) instead of
    falling to the page. Shape left as is: a centred alert reads well at 320
    and 412, like Android's own.
  - Lorebook list delete → dialog "Delete lorebook"; a failure stays in the
    dialog with the reason (`lorebooks/(index)/list-actions.tsx`).
  - Lorebook entry delete → dialog "Delete entry"; "+ Add entry" failure is a
    line under the button (`lorebooks/[id]/editor.tsx`).
  - Persona delete → dialog "Delete persona" (names the permanent tombstone when
    published); "Make active" / "Set as default" failures are a line under the
    row (`personas/(index)/persona-list-actions.tsx`).
  - Character editor Cancel with unsaved edits → dialog "Discard changes" /
    "Keep editing", which navigates on confirm (`characters/character-form.tsx`).
  - "Replace your edited prompt?" now lives once in the wand
    (`components/generate-wand.tsx`, `confirmRegenerate` became a boolean);
    chat image mode and the image studio just say whether the prompt was edited.
  - Studio session delete → dialog "Delete session"; a failure stays in the
    dialog (it used to fail silently) (`components/studio/session-pill.tsx`).
  - Image delete → dialog "Delete image" over the viewer; Escape closes only
    the dialog (`components/images/image-library.tsx`).
  - Chat "Delete from here" → the hook (`lib/hooks/use-chat-messages.ts`) only
    records the pending message, and `chat-panel.tsx` renders the dialog
    ("This message and the N after it…", "Delete messages"). It shows no chat
    text, so it needs no `ph-no-capture`.
  - The chat ⋯ menu's "run after the menu closes" logic moved into
    `lib/hooks/use-after-menu-close.ts`; the chat menu and the message ⋯ menu
    (`message-row.tsx`) both use it, so the delete dialog keeps focus.
  - `no-alert` is on for `src/` (`eslint.config.mjs`); CLAUDE.md rule 13 says why.
  - Tests: `persona-list-actions.test.tsx` (new), plus rewritten or extended
    session-pill, image-library, generate-wand, use-chat-messages, message-row
    and confirm-dialog tests. They cover confirm runs the action, cancel does
    not, a failure shows inline and the button retries, and no native popup is
    called.
- **Checked:**
  - `npm run typecheck`, `npm run lint`, `npm test` (183 files, 1,718 tests) and
    `npm run test:guards`, all passing, read in full. `no-alert` checked to fire
    on a probe file.
  - Browser (own dev server on :3031, since none was running on 3000; touch
    styles forced on below 1280): every open below landed focus inside the
    dialog, and no width scrolled sideways.
    - Lorebook entry delete at 412 and 1280: Cancel, Escape and a backdrop tap
      each close it and return focus to Delete. A forced failed DELETE shows
      "QA forced failure" in the dialog, with focus on "Delete entry".
    - Image delete at 412 and 1280, over the viewer: the same, and Escape and
      the backdrop close only the dialog, so the viewer stays open.
    - Discard character edits at 412 and 1280: Keep editing, Escape and the
      backdrop keep the edit, with focus back on Cancel. Confirming lands on
      `/characters` with no save request sent.
    - Lorebook list delete at 360 and 320: the same, plus the failure path.
    - Chat "Delete from here" from the message ⋯ at 1280: the dialog keeps focus
      after the menu closes, and Cancel and Escape return focus to ⋯.
    - Dialog card at 320 / 360 / 412 is 288 / 328 / 380 wide, with buttons 44px
      on touch and 40px at 1280.
  - Nothing was deleted: the failure path used a patched `fetch`, and the
    lorebook, entry and image counts were unchanged afterwards.
- **Not checked:**
  - On the phone: tap Cancel / Delete in any of these dialogs and confirm the
    whole button takes the tap. Long-press a chat message → "Delete from here"
    and check the dialog opens and Cancel leaves the chat as it was (the
    long-press sheet can't be driven here).
  - In the browser (unit tests only): persona actions (the QA account has no
    personas), studio session delete, the wand's "Replace prompt", and
    "+ Add entry" failing.
  - Visual baselines: no capture opens a confirm dialog, so none should change.
    `/personas` and `/lorebooks/[id]` got one extra wrapper element each, which
    should not move pixels when no error is showing.
- **Leftovers:**
  - `session-pill.tsx`'s "+ New session" and rename still fail silently (no
    catch, no message). That isn't a native popup, so it's out of this scope.
  - `docs/README.md` has an uncommitted edit that is not mine (index links to
    the A52 findings and this file). Left uncommitted.

---

## Session 2 — Keyboard hints on forms

**Model:** Sonnet 5.5 · **Effort:** high · **Mode:** delegate
**Start with:** `/feature`
**Skills to load:** `browse`, `web-design-guidelines`

```text
You are running session 2 of docs/testing/mobile-native-sessions.md in the Char
repo, on branch visual-regression. First read that file's "Rules for every
session" section and follow it exactly; it is part of this prompt. Load the
skills listed under this session's title.

GOAL
Make the phone's soft keyboard fit each field: the right key layout, the right
action key, sensible capitalisation, and autofill where the browser can help.

BACKGROUND (counts from a grep on 2026-10-06; re-count yourself)
- About 180 <input>/<Input> in 68 files and about 50 textareas in 32 files.
- `inputMode` is set in 4 places, `enterKeyHint` in 1 (the list search in
  src/components/list-toolbar.tsx), `autoCapitalize` in 1, `autoComplete` in 17
  files.
- The shared primitives are src/components/ui/input.tsx and textarea.tsx. They
  are already 16px on phones so iOS does not zoom on focus. Keep that.

DO NOT TOUCH THE COMPOSERS' ENTER KEY
On touch, Enter in the chat composer (src/app/chats/[id]/chat-panel.tsx,
`onKeyDown`) and the studio composer (src/components/studio/studio-composer.tsx)
inserts a new line, and Send is the button. That is deliberate. Do not give
them `enterKeyHint="send"`: the key would promise something it does not do.

WHAT TO DO
Go through every text field and set only what is wrong or missing:
- `enterKeyHint` matching what Enter really does in that form on touch:
  `search` for search boxes, `next` where it moves to the next field, `done`
  or `go` where it submits, nothing where it makes a new line.
- `inputMode` for the key layout: `numeric` for codes and whole numbers,
  `decimal` for money and sliders' number boxes, `email`, `url`, `search`.
  Prefer `inputMode` over changing `type`: `type="number"` and `type="email"`
  change validation and value handling, and desktop must not change.
- `autoComplete` with the standard tokens on auth and account forms: `email`,
  `username`, `current-password`, `new-password`, `one-time-code`, `name`,
  `bday`.
- `autoCapitalize="none"` plus `autoCorrect="off"` and `spellCheck={false}` on
  handles, emails, URLs, codes, tags and API keys. `words` on names. Leave
  prose fields (bio, descriptions, chat, prompts) with spell-check on.

Order of work, most used first:
1. Auth: /login, /signup, /forgot-password, /reset-password, /two-factor, and
   the 2FA cards in settings.
2. Onboarding: handle, name, birthdate.
3. Search boxes: Discover, the model picker, the studio finder, usage search.
4. Tag and phrase inputs (see the trap below).
5. Money and numbers: the top-up sheet, numeric settings.
6. Profile, persona, character and lorebook forms.

TRAP TO CHECK — ADDING A TAG WITH A COMMA ON ANDROID
src/app/(app)/characters/tag-chips.tsx, phrase-chips.tsx and
src/components/edit-tags-dialog.tsx add a tag on `e.key === "Enter" || ","`.
Android soft keyboards often do not report a comma in keydown (the key arrives
as "Unidentified"). Check whether each has another path that catches a typed
comma (for example in onChange). If one does not, add it and cover it with a
unit test.

HOW TO VERIFY
The test browser has no soft keyboard, so prove the attributes, not the look:
- For each page you changed, read the attributes off the live DOM with browse
  and confirm they are what you intended.
- Confirm at 1280 that typing, submitting and validation messages behave as
  before on /login and /signup, including one wrong-input path.
- Run any existing unit tests for the forms you touched, plus the gates.

DONE WHEN
Every field in groups 1–5 has been looked at and either changed or left on
purpose, and group 6 is done or listed in Leftovers.

RESULT BLOCK EXTRA
Under "Not checked", give the owner a short list to try on the phone: field,
what the keyboard should now show.

OUT OF SCOPE
Admin forms, restyling any field, changing validation rules.

FINISH as the Rules section says: fill in this session's Result block, tick the
tracker, dispatch git-committer, confirm the commits.
```

### Result

- **Status:** complete
- **Date:** 2026-10-06
- **How the choices were made** (defaults I picked where the prompt left room):
  - `enterKeyHint` goes only on the field where Enter really does the thing:
    the last field of a form that submits (`go` for sign-in-like steps, `done`
    for saves, `send` for "Send reset link"), single-field saves, and searches.
    Earlier fields in a form are left alone on purpose: Android already shows
    "next" there and moves on, while iOS submits the form on Enter, so a
    "next" label would lie on an iPhone.
  - Live-filter searches get `search`; the model picker and the studio finder
    get `go`, because there Enter opens the highlighted row.
  - Chip inputs get `enter` (a plain return key): Enter adds the chip and stays,
    and without it a phone would guess "next"/"go" from the surrounding form.
  - Number pads: `numeric` only for whole numbers that can't be negative.
    Decimals and negatives (temperature, top-p, penalties, the 0–1 similarity
    threshold) keep `type="number"`'s own keyboard: the iOS pads have no minus
    key, and in a comma locale the decimal pad types "," which a number field
    drops. Money keeps `decimal` as the prompt asked.
  - Composers untouched (no `enterKeyHint` on chat or studio composer).
- **What shipped:**
  - Auth (`components/auth/auth-ui.tsx`): the shared `PasswordField` turns off
    capitals, autocorrect and spell-check, because "show password" makes it a
    text field where the keyboard would otherwise start "fixing" the password.
    Covers login, signup and reset.
  - `/login`, `/signup` (`components/auth-form.tsx`): name `words`; password
    `go`. `/forgot-password`: email `send`. `/reset-password`: confirm `go`.
  - `/two-factor` (`two-factor/two-factor-challenge.tsx`): code `go`, no
    capitals or autocorrect (backup codes are mixed case).
  - Settings 2FA confirm code (`settings/account/two-factor-cards.tsx`): `done`.
    Change password (`account-form.tsx`): confirm field `done`.
  - Onboarding: display name `words` (`onboarding/handle-form.tsx`); the three
    birthdate selects get `bday-month` / `bday-day` / `bday-year` autofill
    (`onboarding/onboarding-form.tsx`). The handle field was already right.
  - Searches: Discover (`discover/discover-toolbar.tsx`), usage
    (`usage/usage-table.tsx`), studio community browse and studio character
    picker (`search`); model picker dialog and studio finder (`go`); the
    model-select dropdown (`search`). All with autocomplete and spell-check off.
    The model picker and model-select inputs also got an `aria-label` (they
    had only a placeholder).
  - Tag / phrase comma trap: `characters/tag-chips.tsx` and
    `characters/phrase-chips.tsx` had no other path for a typed comma (on blur
    the comma became part of the tag). Both now commit in `onChange` on any
    comma in the value, so an Android comma and a pasted "a, b, c" both work.
    Tag box: no capitals/autocorrect. Tests: `characters/chip-inputs.test.tsx`
    (7). `components/edit-tags-dialog.tsx` is admin-only and already splits on
    commas when it commits, so it was left alone.
  - Sibling bug, fixed: the creator's lore "Trigger keywords" box
    (`characters/new/creator-lorebook.tsx`) rebuilt its text from the parsed
    list on every keystroke, so a typed comma vanished on every device and a
    second keyword could not be typed. It now keeps its own text
    (`KeywordsInput`). Test: `characters/new/creator-lorebook.test.tsx`.
  - Money: settings top-up amount `decimal` (`settings/billing/billing-form.tsx`);
    the studio top-up sheet already had it. Promo code: capitals keyboard (codes
    are matched upper-cased), no autocorrect, `go` (`redeem-card.tsx`).
  - Numbers: the six user-facing whole-number settings in
    `settings/settings-form.tsx` get `numeric`. Connection settings
    (`connection-form-fields.tsx`): `NumberField` picks `numeric` itself for a
    whole, non-negative field (context window); URL fields get the URL keyboard
    from a new `inputMode` on `ProviderField` (`lib/connection/providers.ts`);
    every provider text field, YAML box and the API key get no capitals,
    autocorrect or spell-check (`connection-form-sections.tsx`).
  - Group 6: profile display name `words` + `done`, profile link `done`
    (`u/[handle]/edit-name.tsx`, `edit-bio.tsx`); persona name/title `words`,
    depth `numeric` (`personas/persona-form.tsx`); character name `words` in the
    editor and the creator review; creator field "e.g. navid" no capitals or
    autocorrect; depth `numeric` (`character-review-fields.tsx`); Build sheet
    name `words`, pronouns no capitals (`ideas/build-identity-block.tsx`);
    lore keyword boxes no autocorrect (`lorebooks/[id]/editor.tsx`,
    `ideas/build-lore-card.tsx`); lorebook scan depth, depth and chance %
    `numeric`. Single-field renames that save on Enter get `done` (chat title,
    studio session, character version label, new lorebook name). Chat import
    URL `go`.
- **Checked:**
  - `npm run typecheck`, `npm run lint`, `npm test` (185 files, 1,726 tests)
    and `npm run test:guards`: all pass, read in full.
  - Own dev server on :3032 (none was running on 3000), fields read off the live
    DOM with browse at 412 wide: `/login`, `/signup`, `/forgot-password`,
    `/reset-password`, `/`, `/settings`, `/settings/billing`, `/settings/usage`,
    `/settings/account`, `/settings/connection` (switched to Custom locally, not
    saved, Generation parameters open), a character editor, a lorebook with its
    entries, `/personas/new`, `/chats/import`, `/studio`. Every attribute matched
    the list above, and the fields left alone on purpose read without one.
  - Comma trap in the real page: putting "Space opera," and "qa slow burn," into
    the tag and Turn-ons boxes as a value change only (no comma key event, as on
    Android) added both chips and cleared the boxes. Nothing was saved.
  - At 1280: `/login` wrong password, Enter in the password field → "Invalid
    email or password", as before. Show password → field becomes text and keeps
    `autocapitalize="none"`. `/signup` with "not-an-email" and a 5-character
    password, Enter → the browser's own messages on both fields, focus on email,
    no request sent. Same as before (no validation rule changed).
- **Not checked:**
  - The soft keyboard itself (the test browser has none). On the phone, tap and
    check:
    - Login password: the action key says Go (Android shows Next on email
      first). Tap the eye, type "abc": no capital A.
    - Forgot password email: the key says Send.
    - 2FA code at sign-in: a number pad, and the code from your SMS/email is
      offered above the keyboard. Backup code: no capital at the start.
    - Onboarding: display name starts each word with a capital; birthdate
      offers your saved birthday (Chrome autofill, if you have one saved).
    - Discover search and usage search: the key is a magnifier (Search).
    - Model picker / studio finder search: the key says Go and opens the top
      match.
    - Character editor tag box: type "noir," on the phone keyboard and a chip
      appears straight away; the key is a plain return. Same for Kinks /
      Turn-ons / Turn-offs.
    - Creator review → lore entry → Trigger keywords: type "Marra, innkeeper";
      the comma stays.
    - Settings top-up amount: a number pad with a decimal point. Promo code:
      capitals keyboard, key says Go.
    - Settings → Threshold / Keep recent: a plain number pad. Connection →
      Custom → Endpoint URL: keyboard with "/" and ".com".
    - Profile → edit display name: capitals per word, key says Done.
  - In the browser, code-checked only: the onboarding page (the QA account is
    already onboarded and is redirected), `/two-factor` (needs a 2FA-pending
    sign-in), the settings 2FA confirm card (needs an enrolment in progress),
    the profile name/link dialogs (`/u/navqastep2` redirected to `/` in the
    test browser), the model picker dialog, the studio top-up sheet, and the
    Build sheet / creator review fields.
  - Visual baselines: these are attributes only, so no capture should change.
- **Leftovers:**
  - ~~iOS zooms on focus where a field is under 16px on phones.~~ Fixed the same
    day as a follow-up: 28 fields (not the 5 first listed — most passed
    `text-[12px]` etc. to `Input`/`Textarea`, which beat their phone 16px). Every
    field is now 16px below `sm` and a standard Tailwind step from `sm` up
    (`sm:text-xs` / `sm:text-sm` / `sm:text-base`; hand-tuned px sizes rounded to
    the nearest step). `ui/select.tsx` and `MODAL_SEARCH` got the `Input`
    primitive's `text-base sm:text-sm`; the studio character search and the
    session rename box now ARE `Input`. Guard: `ui/field-font-size.test.ts`
    (fails on any field whose phone size is under 16px). Measured at 412: every
    field 16px on `/settings`, `/images`, `/studio` and a character editor; at
    1280 the same pages read 14px / 12px as before. Desktop moves by at most 1px
    where a hand-tuned size was rounded (13px → 14px, 12.5px → 12px, 15px → 16px).
    Baselines that change at phone widths: pages with a select or with the
    Build sheet fields (settings, onboarding, personas, lorebook editor, My
    images, chat import, the creator).
  - Live-filter search boxes (Discover, usage, studio) do nothing on Enter, so
    tapping the Search key leaves the keyboard up. Making it blur the field
    would be a behaviour change; not done.
  - Priority (lorebook) and the sampling numbers keep the default number
    keyboard on purpose (can be negative or decimal; see above).
  - `components/edit-tags-dialog.tsx` (admin) still only commits on Enter/blur
    on Android, which it splits correctly; left as admin scope.
  - Admin-only fields in `settings-form.tsx` were not touched (out of scope).
  - `docs/README.md` still has the uncommitted edit that is not mine. Left
    uncommitted.

---

## Session 3 — Hover-only controls get a touch route

**Model:** Opus 5.5 · **Effort:** high · **Mode:** delegate
**Start with:** `/feature`
**Skills to load:** `browse`, `web-design-guidelines`

```text
You are running session 3 of docs/testing/mobile-native-sessions.md in the Char
repo, on branch visual-regression. First read that file's "Rules for every
session" section and follow it exactly; it is part of this prompt. Load the
skills listed under this session's title.

GOAL
Find every control or piece of information that only appears on mouse hover,
and make sure a phone user can reach it.

BACKGROUND
Tailwind is v4, so `group-hover:` and `hover:` never fire on a touch device. An
element that is `opacity-0 group-hover:opacity-100` with no touch rule is
invisible on a phone. It may still be reachable another way (a long-press
sheet, a ⋯ menu, a detail page), which is fine.

CANDIDATES
These lines reveal something on group-hover and have no `pointer-coarse:` or
`pointer-fine:` rule on the same line (grep of 2026-10-06; re-run it, line
numbers drift):
- src/app/(app)/characters/character-history.tsx ~206 — rename pencil
- src/app/chats/[id]/chat-header.tsx ~69 — overlay on the avatar
- src/app/chats/[id]/message-row.tsx ~49 — zen-mode message actions
- src/components/memory-drawer.tsx ~890, ~899, ~906 — row actions
- src/components/studio/studio-thread.tsx ~299 — tile corner button
- src/components/images/image-library.tsx ~546, ~564 — select box, corner button
- src/components/discover/discover-card.tsx ~310
- src/components/community/image-tile.tsx ~89 — caption over the picture
- src/components/app-nav.tsx ~696–697 — brand mark swap (desktop sidebar only;
  probably nothing to do)

Then widen the search yourself: `opacity-0` or `hidden` paired with `hover:`,
`group-hover:` or `peer-hover:` anywhere in src/, including rules on a
neighbouring line.

Second, smaller pass: `title="…"` tooltips never show on touch. Do not audit
all of them. Look only for a `title` that carries something the user needs and
cannot get otherwise (why a button is disabled, what a price includes) and for
icon-only buttons whose only name is `title` (they need an `aria-label`).

WHAT TO DO, PER SITE
1. With touch styles forced on, decide: is the control visible, and if not, is
   there another way to do the same thing on a phone?
2. Already reachable: leave it, and record the other route.
3. Not reachable: pick the first of these that fits.
   a. Show it always on touch (`pointer-coarse:opacity-100`) when it does not
      clutter the row or cover the picture.
   b. Put the action in a ⋯ menu or long-press sheet that already exists on
      that surface.
   c. If neither fits, do not invent a new pattern: list it in Leftovers with
      what you would propose.
4. Size any control you make visible by the touch-target rule in the Rules
   section. A badge on top of a picture must not grow to 44px (finding M-10).

DONE WHEN
Every candidate has a row in the Result table and every "not reachable" one is
fixed or listed in Leftovers. Desktop hover behaviour is unchanged at 1280.

RESULT BLOCK EXTRA
Under "What shipped", a table: site · reachable on touch before? · what
changed.

OUT OF SCOPE
New gestures (swipe-to-delete and the like), redesigning the message row.

FINISH as the Rules section says: fill in this session's Result block, tick the
tracker, dispatch git-committer, confirm the commits.
```

### Result

- **Status:** complete
- **Date:** 2026-10-06
- **How the sites were found:** the prompt's grep re-run, then widened to any
  `opacity-0` / `invisible` / `hidden` within three lines of a `hover:` /
  `group-hover:` / `peer-hover:` rule, plus JS hover handlers
  (`onMouseEnter`). No new hover-only site turned up beyond the prompt's list;
  the other `group-hover:` hits are motion or colour only (a nudge, a scale, a
  border), not a reveal. For `title`, a small TypeScript-AST scan listed every
  button / link that has a `title` and no `aria-label`, then I read the dynamic
  and price/disabled-sounding titles by hand.
- **What shipped:**
  - `characters/character-history.tsx`: the version-rename pencil now shows on
    touch, and the name button gets `TOUCH_ZONE` (the text keeps its size; the
    tap area is 40px tall). Desktop still reveals the pencil on hover only.
  - `settings/connection/connection-form-sections.tsx`: what a model price
    includes ("Estimate. You pay the provider's actual cost ×3 … never more than
    1.5× this.") lived only in a `title`. On touch it is now one line above the
    model list. The sentence is built from `MARGIN_TARGET` /
    `PRICE_CEILING_FACTOR` (`billing/margin-policy.ts`) and no longer
    hard-codes 3 and 1.5, so it cannot drift from what is charged. Desktop is
    unchanged: the line is hidden there and the hover `title` stays. The list
    sits in a plain wrapper so the hidden line adds no gap.
  - `components/discover/discover-toolbar.tsx`: "Surprise me" is icon-only
    below `sm` and was named only by `title`; it now has `aria-label`.
  - `components/app-nav.tsx`: the collapsed rail's nav links (icon only) were
    named only by `title`; they now get `aria-label` when collapsed. The full
    sidebar keeps its visible text as the name.

  | Site | Reachable on touch before? | What changed |
  | --- | --- | --- |
  | `characters/character-history.tsx` rename pencil | Yes, by tapping the name, but nothing said it was tappable ("Unnamed" in grey italics) | Pencil shown on touch; `TOUCH_ZONE` on the name |
  | `chats/[id]/chat-header.tsx` portrait overlay | Yes. The whole portrait is the button and the name + › under it is always visible; the overlay is only a hover hint. The panel is `lg`+ only | None |
  | `chats/[id]/message-row.tsx` zen labels (`ZEN_FADE_LABEL`) | Yes. They dim to 45%, never 0, so they stay readable. Message actions: the hover bar is `pointer-coarse:hidden` and the long-press sheet has the same actions | None |
  | `components/memory-drawer.tsx` pin / edit / ⋯ | Yes. On touch the row renders the pin state only, and long-press opens a sheet with Pin, Edit, Save as character and Forget | None |
  | `components/studio/studio-thread.tsx` ↪ on a tile | Yes. A tap opens the mobile viewer, which has "✨ More like this" | None |
  | `components/images/image-library.tsx` select box | Yes. Long-press selects; once one is selected, every box shows | None |
  | `components/images/image-library.tsx` ↪ corner button | Yes. Only the studio passes it (strip, library modal), and there a tap opens the mobile viewer with "More like this" | None |
  | `components/discover/discover-card.tsx` chat button | Yes. `pointer-coarse:opacity-100` is on the next line (28px, with an invisible zone). The hover photo cycle has a touch swipe | None |
  | `components/community/image-tile.tsx` name caption | No on the tile, by design: showing it would cover the picture. The image page it opens names the character | None |
  | `components/app-nav.tsx` brand-mark swap | Yes. Desktop rail only; the button opens the panel on tap and has an `aria-label`. The swap is a hover hint | None |
  | `components/generate-wand.tsx` disabled tooltip (`onMouseEnter`) | Yes. Tapping a disabled wand toggles the tooltip | None |
  | `admin/billing` user picker (`onMouseEnter`) | Highlight only; tap selects | None |
  | Connection page price explanation (`title`) | No | One line above the list on touch |
  | Discover "Surprise me" below `sm` (`title` only) | Visible, but its only name was `title` | `aria-label` |
  | Collapsed rail nav links (`title` only) | Visible, but their only name was `title` | `aria-label` when collapsed |

- **Checked:**
  - Own dev server on :3033 (none on 3000), QA account, touch styles forced on
    by copying the `pointer: coarse` rules out (43 rules).
  - Character editor → History & versions: pencil opacity 1 at 320, 360 and
    412 with touch styles on. The button is 78×20 with a −10px/−4px tap zone,
    which does not reach Use / Chat →. At 1280: pencil 0, then 1 on hover, then
    0 when the pointer leaves, no zone. No sideways scroll at any width.
  - Failure path: rename with every non-GET `/api/` call faked as a 500, at 412
    with touch styles. The error shows ("nope") and the edit box stays open for
    a retry. Nothing was saved.
  - `/settings/connection`: at 1280 the line is `display:none` and the list's
    wrapper is exactly the list's height (1432px both), so desktop has no new
    gap. At 320 / 360 / 412 with touch styles it shows above the 16 models,
    and the text matches the old `title` word for word. No sideways scroll.
  - Discover at 412: "Surprise me" is a 50×40 icon button named "Surprise me".
    At 1280 its label is visible and the name is the same. The card chat
    button is opacity 1 at 28×28 with touch styles. `/i` with touch styles: the
    caption stays hidden, and the image page shows "Senna Voss" as a link.
  - Chat room at 1280 (rail): the four rail links are named Discover / Chats /
    My characters / Studio in the accessibility tree. The full sidebar on `/`
    has no `aria-label` (its visible text names it).
  - `npm run typecheck`, `npm run lint`, `npm test` (186 files, 1,729 tests),
    `npm run test:guards`: all pass, read in full.
- **Not checked:**
  - Code-read only, not driven in the browser: the studio mobile viewer's
    "More like this" (its switch is `useCoarsePointer`, a JS media query the
    test browser can't fake, and opening a studio room creates a session row),
    the memory long-press sheet, and the image-library long-press select.
  - On the phone: open a character → History & versions. Each "Unnamed" row
    should show a small pencil, and tapping just above or below the name should
    still open the rename box. Then Settings → Connection: the price line
    should sit just under "Spendable balance".
  - Visual baselines that change: the character editor with History & versions
    open, at the touch viewports (pencil), and `/settings/connection` at the
    touch viewports (one extra line). Desktop baselines should not move.
- **Leftovers:** none. The four listed at first were fixed the same day at
  the owner's request (follow-up below).
- **Follow-up (2026-10-06), the leftovers fixed:**
  - Rename editor at phone width (`characters/character-history.tsx`): while a
    row is being renamed, Use / Chat → step aside below `sm` and the name box
    takes the row's width. At 1280 the editor is unchanged (192px box, Use /
    Chat → still there).
  - Row errors in that list: a failed rename, Use or Chat → now shows inside
    its own row (`role="alert"`), next to the control that retries. Before,
    all three landed below the whole list. Starting any row action clears the
    old error, and so does Cancel. Only a failed list load still shows below.
    Test: `characters/character-history.test.tsx`.
  - Chat version notice (`chats/[id]/chat-panel.tsx`): on touch the strip adds
    "Only new replies change." (the short form of the hover `title`'s
    promise). At 320 that made three lines, and the phone clamp of two cut it
    off. Long version labels were cut the same way, with the full text only in
    a `title` touch never shows. So `NoticeStrip` (`notice-stack.tsx`) now
    clamps at three lines below `sm`. From `sm` up it is still one line.
  - Usage (`components/usage/usage-table.tsx`): a phone card whose model has no
    price now says "≈ Model not in price table — rough estimate" under its
    numbers. The wide table keeps the hover `title` and, on a touch screen
    (a tablet at `lg`+), shows the same line once inside the table's box. One
    constant feeds all three. Test: `usage-table.test.tsx`.
  - Long-press hints: the memory drawer shows "Press and hold a memory to pin,
    edit or forget it." on touch when there are memories. It uses the same
    `coarse` flag that arms the gesture. The studio library grid's header reads
    "Newest first · hold to select" on touch. My images has no selection and
    gets no hint. Tests: `memory-drawer.test.tsx` (touch / mouse / empty) and
    `image-library.test.tsx` (selectable / not).
  - Checked (own server :3033, touch styles forced on):
    - History at 320 and 412: the editor row holds only box + Save + Cancel,
      the forced-500 error ("nope") shows in that row, and nothing shows below
      the list. At 1280: a failed rename and a failed Use each show in their
      own row, and Cancel clears the rename error.
    - `/settings/usage` at 320 and 412: the one unpriced row's card shows the
      line. At 1280 with a mouse the footnote is hidden and the table box is the
      table plus its 2px border, as before. With touch styles at 1280 it shows.
    - A chat pinned to v6 of a v10 character: the notice is 3 lines at 320, 2
      at 360 and 412, nothing cut. At 1280 it is 1 line without the touch
      phrase.
    - No sideways scroll at any width.
    - `typecheck`, `lint`, `npm test` (187 files, 1,737 tests) and
      `test:guards` all pass.
  - Not checked in the browser: the memory hint and the studio grid hint. The
    memory hint follows `useCoarsePointer` (JS), which the test browser can't
    fake, and opening a studio room creates a session row. Both are covered by
    the unit tests above. On the phone: open a chat's memory panel (the hint
    should sit above Cast) and a studio's Library (header says "hold to
    select").
  - More visual baselines that change at the touch viewports: `/settings/usage`
    (only if the fixture has an unpriced row), a chat room showing the version
    notice at 320, and the character editor with a rename open (if the crawl
    opens one).
---

## Session 4 — Leftover phone layout fixes

**Model:** Opus 5.5 · **Effort:** high · **Mode:** delegate
**Start with:** `/feature`
**Skills to load:** `browse`, `web-design-guidelines`, `vercel-react-best-practices`

```text
You are running session 4 of docs/testing/mobile-native-sessions.md in the Char
repo, on branch visual-regression. First read that file's "Rules for every
session" section and follow it exactly; it is part of this prompt. Load the
skills listed under this session's title.

GOAL
Fix the six layout items that findings M-8, M-14 and M-17 recorded and left
open. They are independent: finish each one fully before the next, and if one
turns out badly, leave it and say so rather than holding up the rest.

ITEM A — /chats rows on the narrowest phones (M-8 sibling sweep)
At 320 wide the character name is cut to about 68px and the preview squeezed
to about 120px, because the date and the Archive / Delete icons take the right
of each row. File: src/app/chats/(index)/chat-list-row.tsx. Give the name and
preview the room. Preferred direction: below `sm`, fewer always-visible things
on the right (for example the two icons folded into one ⋯ menu from
src/components/ui/dropdown-menu.tsx, or the date moved under the name). No
swipe gestures.

ITEM B — /studio "From the community" tiles (M-8 sibling sweep)
At 320 wide they are three per row and names are cut at about 65px. Files:
src/components/studio/studio-community-browse.tsx, studio-home.tsx,
studio-tile.tsx. Follow M-8: fewer columns on the narrowest widths or a name
that wraps to two lines.

ITEM C — /i gallery character label (M-8 sibling sweep, minor)
At 320 wide the label under a picture is cut at about 66px. File:
src/components/community/image-tile.tsx. Fix it if it is cheap; if a cut label
is the better trade there, leave it and say why.

ITEM D — cast member sheet's pinned bar (M-17, "not fixed")
At 320 wide the pinned bar still wraps to two rows; it fits in one from 360.
It lives under src/app/(app)/ideas/ (start with creator-build-panel.tsx and
build-ready.tsx). Get it to one row at 320 without shrinking a tap target
below the rule.

ITEM E — the phone character banner cannot be enlarged (M-14 follow-up)
On a phone the public character page /c/<id> shows its picture as a full-bleed
banner, a plain image in
src/app/(public)/c/[id]/[[...slug]]/character-profile.tsx, with no way to see
it full size. From `sm` the page uses `CharacterPortrait`
(src/components/character-portrait.tsx) with `tapToExpand`, which opens the
shared viewer (src/components/ui/image-lightbox.tsx, `nav = { index, urls,
onSelect }`). Make a tap on the phone banner open the same viewer on the same
set of pictures the wider layout pages through.
Traps: /c also opens as an overlay sheet over Discover, so the viewer must
open above it using the z-index tokens (rule 17); the banner must still scroll
the page when dragged; the picture is generated content (`ph-no-capture`).

ITEM F — archived characters list (M-17, "not fixed")
My characters became two compact cards per row on phones; the archived list in
src/app/(app)/characters/(index)/page.tsx is still one large card per row. It
was left because each archived card carries action buttons. Make it match the
main grid if the buttons still fit and stay tappable at 320; otherwise leave
it and record why.

DONE WHEN
For each item: measured before and after at 320, 360 and 412 with touch styles
on (name width or row count, whichever the item is about), no sideways scroll,
and 1280 unchanged. Item E: the viewer opens from the banner both on the
standalone /c page and on the overlay opened from Discover, and closes back to
the same place.

OUT OF SCOPE
The cast page chip, picture height and collapsing long casts (they wait on the
owner). Very small text sizes (a design decision).

FINISH as the Rules section says: fill in this session's Result block, tick the
tracker, dispatch git-committer, confirm the commits.
```

### Result

- **Status:** complete
- **Date:** 2026-10-06
- **What shipped:** all six items. Every change is under `max-sm:` (or a class
  that only exists below `sm`), so 640 px and up is unchanged.
  - **A — `/chats` rows** (`components/chat-actions.tsx`,
    `chats/(index)/chat-list-row.tsx`): below `sm`, Archive and Delete fold
    into one ⋯ menu (the shared `ui/dropdown-menu`; 44 px rows on touch). Delete
    still asks first, and opens its confirm only after the menu has closed, so
    Escape returns focus to ⋯. The name may wrap to two lines on a phone
    instead of being cut. From `sm` the two icon buttons are as before.
  - **B — `/studio` "From the community"** (`studio/studio-home.tsx`): two
    tiles per row on a phone (was three), like the cast grid above it and the
    community modal. `sm` 4, `lg` 6 as before.
  - **C — `/i` caption** (`community/image-tile.tsx`): the caption kept a
    64 px right pad for the reaction-total pill even on `/i`, where that pill
    is never drawn. The pad is now there only when the pill is. Cheap, so
    done. Note the caption is a hover/focus reveal: a phone never shows it (by
    design, session 3), so this only helps a mouse or keyboard user on a narrow
    window.
  - **D — cast member sheet bar** (`ideas/creator-build-panel.tsx`): below
    `sm`, Start chat keeps its 44 px height but uses `px-4` instead of the lg
    `px-8`, "✓ see the cast →" reads "✓ cast →" and "open full editor" reads
    "full editor" (the dropped words are `display:none` below `sm`, so a
    screen reader on a phone hears the short form too). The "enables when the whole card is ready" hint of an
    unfinished build may wrap inside its own cell, so that state is one row
    too.
  - **E — `/c` phone banner** (`community/character-hero-art.tsx`,
    `c/[id]/[[...slug]]/character-profile.tsx`): new `CharacterHeroBanner`
    renders the banner through `CharacterPortrait` with `tapToExpand`. A tap
    opens the shared viewer on the portrait, then the gallery (the same set
    the wider hero pages through), with the same action row (✦ Generate an
    image; Open image page → on a gallery picture). The row is one function,
    `viewerAction`, used by both mounts. The banner's gradient got
    `pointer-events-none` so the tap reaches the picture. The back / ☆ /
    Share / ⋯ chips still sit on top and still take their own taps.
  - **F — archived characters** (`characters/(index)/page.tsx`): two compact
    cards per row on a phone, like the main grid: smaller title that may wrap,
    blurb desktop-only, Restore and Delete stacked full width (side by side
    they need about 200 px).
  - Tests: `components/chat-actions.test.tsx` (new: the ⋯ menu's Archive,
    Restore, a failed Archive, and Delete → confirm → Cancel) and two cases in
    `community/character-hero-art.test.tsx` (the banner opens the viewer on the
    portrait, pages to the gallery with the same row, and still expands with an
    empty gallery).
- **Checked:** own dev server on :3033 (none was running on 3000), QA
  account, touch styles forced on (43 coarse rules copied out) at 320 / 360 /
  412, mouse at 1280. No sideways scroll at any width, before or after.

  | Item | Measured | 320 before → after | 360 before → after | 412 before → after | 1280 |
  | --- | --- | --- | --- | --- | --- |
  | A `/chats` | name / preview width | name 60 px, all 4 cut / preview 114 → name whole (a long one wraps to 2 lines) / preview 156 | 1 of 4 cut / 154 → none cut / 196 | none cut / 206 → 248 | unchanged (820) |
  | B `/studio` community | per row · names cut | 3 · 4 of 5 cut (65 px) → 2 · none | 3 · 3 of 5 cut (78 px) → 2 · none | 3 · none → 2 · none | 5 per row, unchanged |
  | C `/i` caption | label width | 66 px, cut → 122 px | 86 → 142 | 112 → 168 | 167 → 223 (hover only) |
  | D sheet bar | rows | 2 → 1 | 2 → 1 | 1 → 1 | 1, unchanged (Start chat 146×44) |
  | F archived | per row · card height | 1 · 561 px → 2 · 315 px | 1 · 614 → 2 · 342 | 1 · 684 → 2 · 377 | 2 · 230×484, unchanged |

  - A: ⋯ is 40×40 on touch; its rows are 44 px. Delete opened the confirm,
    Escape closed it and focus went back to ⋯. Failure path: every non-GET
    `/api/` call faked as a 500, then ⋯ → Archive shows "nope" beside the row,
    inside the screen. At 640 and 1280 the two icons show and ⋯ does not.
  - D: at 320 Start chat is 114×44, the two links 51 and 50 px wide with
    12 px gaps (their invisible zones do not touch). The unfinished-build
    state (a draft member) is one row at 320, 412 and 1280.
  - E, standalone `/c` at 412: the banner button is 412×336 and is what a tap
    in its middle hits; the viewer opens at z 70 with "1 / 2" and ✦ Generate
    an image; Escape closes it and focus is back on the banner, page not
    scrolled. At 320 and 360: back, ☆ and Share on the banner are still hit by
    a tap (44×44); → pages to "2 / 2" with Open image page →. E, overlay: from
    Discover, a soft navigation opened `/c` as the sheet (z 60); the viewer
    opened above it (z 70, the middle of the screen is inside it), and closing
    it by Escape and by ✕ both left the sheet open on the same URL. The
    banner has `touch-action: auto` (a drag scrolls) and sits inside the
    page's `ph-no-capture`; the viewer portal carries its own. At 1280 the
    wide hero's viewer is unchanged. With a mouse at 412, hovering the banner
    shows no zoom hint: it sits under the ⋯ chip.
  - F: a failed Restore (forced 500) shows "nope" inside its own card. I
    archived two QA characters through the app's API for this check and
    restored them afterwards.
  - `npm run typecheck`, `npm run lint`, `npm test` (188 files, 1,744 tests),
    `npm run test:guards`: all pass, read in full.
- **Not checked:**
  - On the phone, with a finger: (1) `/chats` at its narrowest: tap ⋯ on a
    row, then Archive; the row should move to Archived. (2) Open a character
    page `/c/…`, drag up from the picture: the page should scroll, not open
    the viewer; a plain tap should open it, and swiping left there should show
    the gallery. Do the same from a Discover card's sheet, then close the
    viewer: you should be back on the sheet. (3) On a cast member sheet, tap
    "✓ cast →" and "full editor" just above or below the text: each should
    still open.
  - The studio community pick's failure path and the `/i` caption (it never
    shows on touch) were not driven; their changes are layout only.
  - Visual baselines that change at the touch viewports: `/chats` (⋯ instead of
    two icons, a long name on two lines), `/studio` (community grid 2 per
    row), a cast member sheet (one-row bar, shorter link text), and
    `/characters?status=archived` if the crawl has archived data. The `/c`
    banner looks the same. Desktop baselines should not move.
- **Leftovers:**
  - Owner's taste call: the phone wording "✓ cast →" and "full editor" on the
    sheet bar. If shorter words read badly, the other way to one row at 320
    is moving "full editor" out of the bar on phones.
  - `/studio` with a full community shelf (11 + Browse all) is now six rows on
    a phone instead of four. Lower `GRID_CAP` on phones if that feels long.
  - Dead code, not removed (outside this list): `ChatActions`' `layout="inline"`
    branch and `compact` prop have no callers.
  - M-17 said the sheet bar fit in one row from 360; on today's code it
    wrapped at 360 too (fixed by the same change).
  - Trap for later sessions: a reused own dist dir (`.next-browse`, from
    2026-09-15) served a stale `globals.css` without the `:root`
    `--tab-bar-clearance` rule, so every pinned phone bar computed
    `bottom: auto` and looked unpinned. A fresh `NEXT_DIST_DIR` fixed it.
    Not an app bug (Tailwind and lightningcss both keep the rule).

---

## Session 5 — Unchecked pages and states, and the install icon

**Model:** Opus 5.5 · **Effort:** high · **Mode:** delegate
**Start with:** `/feature`
**Skills to load:** `browse`, `web-design-guidelines`

```text
You are running session 5 of docs/testing/mobile-native-sessions.md in the Char
repo, on branch visual-regression. First read that file's "Rules for every
session" section and follow it exactly; it is part of this prompt. Load the
skills listed under this session's title.

GOAL
Finish the phone sweep of finding M-17 on the pages and states it could not
reach, fix what is wrong, and make sure the app installs to an Android home
screen with a proper icon.

PART 1 — PAGES AND STATES M-17 DID NOT CHECK
Method: the one M-17 describes under "How". Open each page at 412 wide with
touch styles forced on and measure sideways scroll, side gutter, title
position, height of fixed bars, controls that touch styles have blown up, tap
targets under 32px, and cut-off text. Read a screenshot for what a script
cannot judge. Re-check fixed pages at 320 and, where layout changed, at 1280.

Pages:
- /signup, /forgot-password, /reset-password, /two-factor
- /onboarding and /eighteen-plus, if you can reach them
- Empty states: /chats, /characters, /ideas, /images, /inbox, /personas,
  /lorebooks, /studio for an account with nothing in it
- Admin pages: check only that they are usable on a phone (no sideways page
  scroll, no control off-screen; a wide table may scroll inside its own box).
  Do not redesign them. List what is broken.

Reaching the states:
- Signing up a throwaway account through the real /signup form is fine and
  gives you the signup page, onboarding and every empty state in one go. Say
  in Leftovers which account you created.
- Never weaken a gate, edit a database row by hand, or change auth code to
  reach a state. A state you cannot reach honestly goes in Not checked.
- States that cost money to produce (a deck still being written, a build in
  progress) stay unchecked unless you can reach them for free.

Fix what you find by the Rules section. The usual cause is the one M-17 names:
`pointer-coarse:min-h-11` on a small control.

PART 2 — THE INSTALL ICON
src/app/manifest.ts lists two icons: /icon.svg (sizes "any") and /apple-icon
(a 180px PNG made by src/app/apple-icon.tsx with ImageResponse). Its
theme_color is #3b82f6 on an app that is dark-only.
1. Look up Chrome's current requirements for an installable web app and for
   maskable icons (web.dev / developer.chrome.com, through browse). Do not
   rely on memory.
2. If the current icons do not meet them, add what is missing (most likely
   192px and 512px PNGs and a maskable one) the same way apple-icon.tsx is
   made, and list them in the manifest.
3. The icons must load without a session cookie. src/proxy.ts already lets
   /apple-icon and /manifest.webmanifest through (see its comment near
   "apple-icon"). Any new path needs the same deliberate, commented edit, and
   `npm run test:route-guard` must pass.
4. Decide whether theme_color and background_color suit the dark app (they
   colour Android's status bar and splash). Change them only if clearly wrong,
   and say what you chose.
Verify logged out: /manifest.webmanifest returns the new list, and each icon
URL returns 200 with the right content type and pixel size.

DONE WHEN
Every page in Part 1 is fixed, clean, or listed as unreachable with the
reason; Part 2 is verified or shown to need no change.

OUT OF SCOPE
A service worker, offline support, push notifications, redesigning admin.

FINISH as the Rules section says: fill in this session's Result block, tick the
tracker, dispatch git-committer, confirm the commits.
```

### Result

- **Status:** complete
- **Date:** 2026-10-06
- **What shipped:**
  - **Install icon** (`app/manifest.ts`, new `app/app-icon/art.tsx` and
    `app/app-icon/[variant]/route.tsx`): Chrome only offers to install an app
    whose manifest lists a 192px and a 512px icon (web.dev "install criteria"
    and Chrome's installable-manifest page, read today). Ours had neither (an
    SVG `any` + the 180px Apple PNG). Added `/app-icon/192` and `/app-icon/512`
    (icon.svg's rounded square, `purpose: "any"`) and `/app-icon/maskable-512`
    (full-bleed, `purpose: "maskable"`, so Android fills its launcher shape
    instead of putting our icon in a white circle; the bubble sits at ~25%
    radius, inside the 40% safe circle). Drawn with ImageResponse like
    `apple-icon.tsx`, which now renders through the same `art.tsx` (its PNG is
    byte-identical to before). Unknown variants 404.
  - **theme_color** `#3b82f6` → `#0e1016` (the dark `--background`). It paints
    the installed app's status bar, and the app sets no `theme-color` meta, so
    it was a bright blue bar over a near-black app. `background_color`
    (`#0a0a0a`, the splash) left alone: close enough to the page that it is
    not clearly wrong.
  - **proxy** (`src/proxy.ts`): `/app-icon/` is public, with a comment, next
    to `/apple-icon` and the manifest.
  - **Route guard** (`scripts/route-guard-tests.mjs`): it scanned only
    `route.ts`, so a `route.tsx` handler (all ImageResponse routes) was never
    checked. It now scans both; the two public ones, `/og/[kind]/[id]` (public
    since it shipped) and `/app-icon/[variant]`, are allowlisted with reasons.
  - **Auth pages** (`components/auth/auth-ui.tsx` `MutedLink`): "Sign in",
    "Back to sign in" and "Terms" (15–17px text links on /signup, /login,
    /forgot-password, /reset-password) get `TOUCH_ZONE`.
    `onboarding/page.tsx` now uses `MutedLink` for its own copy of the same
    link ("Settings → Account").
  - **/two-factor** (`two-factor-challenge.tsx`): "Email me a code instead" /
    "Use a backup code" were 20px rows 8px apart; on touch they are 44px rows,
    and the "Trust this device" checkbox row is 44px (same as the lorebook
    checkbox rows from M-17). Desktop: still 20px.
  - **Empty states:** "Type your first one" on /ideas
    (`ideas/ideas-index.tsx`) and the Discord card's "Join →" plus its inline
    link variant (`discord-nudge.tsx`, on /chats and elsewhere) get
    `TOUCH_ZONE`.
  - **Lorebook explainer** (`lorebook-binding-paths.tsx`, on /lorebooks, the
    editor and a character's Lore section): the closed "How does lore get
    into a chat?" box toggled only from its 20px text line; the padding moved
    onto the `<summary>`, so the whole 44px box toggles. It looks the same
    (46px closed, same gaps open, at 412 and 1280).
  - **Guest footer** (`app-footer.tsx`): the Explore / Create / Community text
    links (17–20px, 30px apart) get `TOUCH_ZONE`. The zones of neighbours
    overlap by a few px; none is a paid action. The signed-in legal line was
    left alone: its 24px touch rows are a deliberate earlier choice (the "S6"
    comment in `FooterLegalLine`).
  - Test: `app/app-icon/[variant]/route.test.ts` (the prerendered variants are
    exactly the ones the manifest lists; a known one is a PNG, an unknown one
    404s).
- **Checked:** own dev server on :3035 (none was running on 3000), fresh
  `NEXT_DIST_DIR`, touch styles forced on (43 coarse rules copied out).
  - **Part 2, logged out (curl, no cookie):** `/manifest.webmanifest` returns
    the five icons and `theme_color #0e1016`. `/app-icon/192` 200 `image/png`
    192×192, `/app-icon/512` 200 512×512, `/app-icon/maskable-512` 200
    512×512, `/apple-icon` 200 180×180, `/icon.svg` 200 `image/svg+xml`,
    `/app-icon/nope` 404. Read the PNGs: rounded square and full-bleed look
    right. `test:route-guard`: 139 route files, 178 passed.
  - **Part 1 at 412, then 320:** no sideways scroll on any page below, at
    either width; side gutter 16px everywhere except /studio (24px, its own
    centred layout, as M-17 left it).
    - /signup, /forgot-password, /reset-password (no token: "Link expired";
      bogus token: the form), /two-factor, /eighteen-plus: clean apart from
      the links fixed above. Error paths: a 5-character password on /signup
      shows the browser's length hint; a wrong code on /two-factor shows its
      inline error box.
    - /onboarding, both steps, on the new account: clean. Error path: a
      2-character handle shows "Handles are 3–20 characters." inline.
    - Empty /chats, /characters, /ideas, /images, /inbox, /personas,
      /lorebooks, /studio: clean. Title at 80px (84–86 where a header button
      sits beside it), one fixed bar (the 68px tab bar), nothing cut off.
    - Hit-tested on /signup with touch styles: a tap 8px above and below each
      zoned link lands on it (below a footer link it lands on the next one, by
      the overlap above).
    - 1280: /two-factor rows still 20px, /lorebooks explainer 46px closed and
      the same open as before.
  - `npm run typecheck`, `npm run lint` (0 problems), `npm test` (189 files,
    1,746 tests), `npm run test:guards`: all pass, read in full.
- **Not checked:**
  - On the phone, with a finger: (1) on /signup tap just above "Sign in" at
    the bottom of the card: it should open the sign-in page. (2) On
    /lorebooks tap the right-hand end of the "How does lore get into a chat?"
    box (not the words): it should open. (3) In Chrome on Android, open the
    site, ⋮ → "Add to home screen" / "Install app": the icon should fill the
    launcher shape (no white circle) and the status bar of the installed app
    should be near-black. Only possible on the deployed HTTPS site.
  - /eighteen-plus as a signed-in minor: unreachable honestly. The onboarding
    year list stops at 2008, so a minor cannot be stored through the form. The
    page shows no user data, so the logged-out render checked above is the
    same page apart from the footer.
  - /two-factor in a real mid-sign-in state (with the two-factor cookie): the
    page renders the same without it; only the error text differs.
  - No paid states were produced (none were needed for this list).
  - Visual baselines that change at touch viewports: /two-factor (taller
    fallback rows and trust row). The touch zones and the explainer are
    invisible changes. Desktop baselines should not move.
- **Leftovers:**
  - Account created through the real /signup form:
    `mob5-empty-20261006@local.dev` / `Mob5Empty!2026`, handle `@mob5empty`,
    birthdate 1992-05-12, nothing else in it. Useful for future empty-state
    checks; delete it whenever.
  - **Admin on a phone (listed, not fixed):** every admin page has no
    sideways scroll and no control off-screen; the tab strip, the prompts
    table and the report-queue table scroll inside their own boxes. Broken:
    1. `/admin/moderation/<kind>/<id>`: the item page is a fixed two-column
       grid (`grid-cols-[minmax(0,1fr)_392px]`, page.tsx line 136) with no
       breakpoint, so on a phone the content column is 0px wide, the reported
       content is invisible and the "Reports" panel overlaps the "Content"
       heading. One-class fix if wanted: `grid-cols-1
       lg:grid-cols-[minmax(0,1fr)_392px]`.
    2. `/admin/usage`: the Tokens stat tile cuts its number ("44,657,65…").
    3. `/admin/moderation` queue: a stray empty divider after the Type chips
       (cosmetic). `/admin/promo/<id>`: emails cut in the redemptions table
       (inside its own box; fine).
  - `<Link><Button>` (a button inside a link) is how about 54 places render a
    link-styled button, including the empty states' "Browse characters" and
    "+ New persona". It works by tap, but it is two nested controls for a
    screen reader and invalid HTML. A codebase-wide change, not done here.
  - /two-factor shows Better Auth's raw "Invalid two factor cookie" when the
    sign-in step has expired (or the page is opened directly). A plain
    "This sign-in expired — sign in again" would read better.

---

## Session 6 — Page transitions

**Model:** Fable 5.1 · **Effort:** high · **Mode:** plan mode. It touches the
shell every page shares, so approve the approach before any code.
**Start with:** `/feature`
**Skills to load:** `browse`, `vercel-react-best-practices`, `web-design-guidelines`

```text
You are running session 6 of docs/testing/mobile-native-sessions.md in the Char
repo, on branch visual-regression. First read that file's "Rules for every
session" section and follow it exactly; it is part of this prompt. Load the
skills listed under this session's title. You are in plan mode: present the
plan and wait for approval before changing code. (This overrides rule 3's
"do not stop for a thumbs-up" for this session only.)

GOAL
Moving between pages on a phone should have a short, quiet transition instead
of a hard swap, the way a native app's screens do. Finding M-6 added feedback
(the tapped tab lights at once, a thin top bar on slow loads) but no motion.

FACTS
- Next ^16.2.9, React ^19.2.7, `reactCompiler: true` in next.config.mjs.
- Next's own docs are in node_modules/next/dist/docs/. Read what they say
  about view transitions for this exact version before planning. Do not plan
  from memory.
- The navigation signal already exists: src/lib/hooks/nav-progress.ts, fed by
  `onRouterTransitionStart` in src/instrumentation-client.ts; the bar is
  src/components/nav-progress.tsx.
- The shell (sidebar, mobile header, tab bar) is mounted in nine places, all
  through src/components/app-shell.tsx.
- next.config.mjs has an `experimental` block, and `npm run test:body-ceiling`
  validates config keys against Next's schema.

WHAT GOOD LOOKS LIKE
- Only the page body moves. The header, the tab bar and the sidebar stay put.
- Short: 200ms or less, a fade or a small slide. The duration is one named CSS
  variable so the owner can tune it after trying it on the phone.
- Off under `prefers-reduced-motion`.
- Below `lg` only, unless the same code is clearly right on desktop too; say
  which you chose and why.
- The smallest mechanism that does it. Prefer the platform's View Transitions
  through whatever Next and React support in this version over a hand-rolled
  animation layer or a new dependency.

MUST NOT BREAK
- Real 404s and redirects. No Suspense or loading boundary added above a page
  that decides 404 or redirect itself (M-6 explains the bug this causes).
- Things that change the URL without being a page change must not animate:
  sort, tab and filter changes; the Discover card opening /c as an overlay
  sheet and closing it; the image pages replacing the URL as you swipe
  (finding M-15 part two); the bell's back action.
- The navigation must not start later than it does today, and the tab must
  still light at once.
- Scroll restoration on Back, bottom sheets, dialogs and the z-index ladder
  (rule 17).
- The visual-regression suite. Find how tests/visual disables animation and
  confirm the transition is off under it, so screenshots stay deterministic.

STOP RULE
If this needs an experimental flag that misbehaves with the React Compiler,
trips a guard, or breaks any item above, or if the result is not visibly
better in the browser, do not ship it. Revert, set the status to "complete, no
change needed", and write what you tried and what you recommend.

VERIFY
At 412 wide: tab to tab, into a chat room and back, Discover → /c overlay →
close, a sort change on /chats, a swipe on /images/<ref>, a real 404 URL
(still a 404 status), a protected URL logged out (still a clean redirect).
At 1280: unchanged, or the same transition if you chose that. With reduced
motion emulated: no animation. Unit-test any logic you add.

RESULT BLOCK EXTRA
Under "Not checked", the steps for the owner to judge the feel on the phone,
and where the duration variable is. Note that the dev server is slow and
staging is the fair place to judge it.

OUT OF SCOPE
Shared-element transitions (a card growing into its page), pull-to-refresh,
haptics.

FINISH as the Rules section says: fill in this session's Result block, tick the
tracker, dispatch git-committer, confirm the commits.
```

### Result

- **Status:** complete
- **Date:** 2026-10-06
- **What shipped:**
  - `next.config.mjs` — `experimental.viewTransition: true` (Next's switch
    for React's `<ViewTransition>` on route navigations; the body-ceiling
    guard parses the config with Next's own schema, so the key is checked).
  - `src/components/page-transition.tsx` (new) — the ONE view-transition
    boundary: `<ViewTransition name="page-body">`, class `page` only while a
    navigation to another page is in flight.
  - `src/components/app-nav.tsx` — the body slot is wrapped in it (one edit;
    the shell's nine mounts all go through this file). Header, tab bar and
    sidebar sit outside it and never move.
  - `src/lib/hooks/nav-progress.ts` + `src/instrumentation-client.ts` — the
    existing signal now also says whether the navigation is a page change
    (`isPageChange`, one rule: a push/replace to another path, but not a
    query-only change, a Back, the `/c` sheet opening over a grid, or
    paging inside an image viewer) and exposes `usePageChangePending`.
  - `src/app/globals.css` — `--page-transition` (160 ms, the one knob), set
    to 0 ms from `lg` and under `prefers-reduced-motion`; the old body fades
    out, the new one fades in with a 6 px rise; the root group is pinned so
    the chrome never crossfades.
  - `src/types/react-canary.d.ts` — the type reference for React canary's
    `ViewTransition`.
  - Tests: `nav-progress.test.tsx` (page-change rule: path change, query-only,
    traverse, `/c` sheet from each public surface vs. from an app page, image
    paging vs. opening/closing a viewer), `app-nav.test.tsx` (mocks the
    boundary: the npm `react` vitest uses has no `ViewTransition`).
  - `docs/architecture/app-shell-and-navigation.md` — a paragraph on the
    boundary, the knob and the two gotchas below.
- **Checked:** own dev server on :3061 (nothing was listening on :3000), QA
  account, `document.startViewTransition` wrapped to count every transition
  and list its animations. At 412×915 (touch styles not forced on: nothing
  here depends on `pointer-coarse`):
  - Discover → Chats → Studio → My images: 3 navigations, 3 transitions, each
    `page-body` old `page-out 160ms` + new `page-in 160ms`, root group hidden
    by React (chrome live). A mid-transition screenshot with the knob at
    3000 ms shows the header, bell, avatar and tab bar crisp (Chats already
    lit) and only the body blended.
  - Chats (scrolled to 156 px) → a chat room: 1 transition; Back: no new
    transition, scroll restored to 156 px.
  - Discover (scrolled to 400 px) → a card's `/c` sheet: no transition, the
    page beneath is the same DOM node, scroll still 400 px, sheet open;
    close via Back: no transition, scroll still 400 px.
  - Chats "Drafts" tab (replaceState) and `/s` sort (`router.replace` with a
    query): no transition.
  - `/i/<id>` → its neighbour via `router.replace` (the call the swipe and
    arrow keys make): URL changed, no transition.
  - A made-up URL and a made-up `/c/<id>`: HTTP 404. `/settings` logged out:
    HTTP 307 to `/login?next=%2Fsettings`.
  - 1280×800, Characters → Personas: a transition starts with every
    animation at 0 ms (the knob reads `0s`): unchanged for the eye.
  - Reduced motion: the compiled stylesheet has `--page-transition: 0s` under
    `(min-width: 64rem), (prefers-reduced-motion: reduce)`; the visual suite
    runs its browser with `reducedMotion: "reduce"` and `animations:
    "disabled"`, so it hits that rule.
  - `npm run typecheck`, `npm run lint`, `npm test` (189 files, 1751 tests),
    `npm run test:guards`: all clean, full output read.
- **Not checked:**
  - **The feel on the phone.** On staging (the dev server is slow and its
    first hit of each page compiles it, which hides the motion): tap Chats,
    Characters, More → Settings and back to Discover; open a chat from the
    list; open a card on Discover and close it with the ‹ or a swipe down;
    swipe between pictures in a gallery. The body should fade in about a
    sixth of a second; the header and tab bar should not move at all. If it
    feels slow or too quick, the knob is `--page-transition` in
    `src/app/globals.css` (one line, in ms). Back is meant to NOT animate
    (see Leftovers).
  - Reduced motion could not be emulated in the test browser (the CDP method
    is not on its allowlist); verified through the stylesheet rule only.
  - The swipe gesture itself was not driven; the navigation call it makes
    was.
  - Visual baselines: none expected to change — under the suite's reduced
    motion the transition is a one-frame no-op, and no markup changed.
- **Leftovers:**
  - **Decision taken: Back does not animate.** Chrome on Android and iOS
    draw their own back-swipe motion, and the owner's must-not-animate list
    had two Back actions (the bell, the `/c` close). To animate Back too,
    drop the `traverse` condition in `isPageChange`.
  - **Decision taken: desktop unchanged** (the session rule). To turn it on
    from `lg`, remove `(min-width: 64rem)` from the media query in
    `globals.css`.
  - The bell's fallback on a hard-loaded `/inbox` (a link to Discover, not a
    Back) is a real page change and animates like one.
  - A page with a `loading.tsx` fades old → skeleton; skeleton → content is
    a hard swap as before (the URL has committed, so the flag is off).
  - Two React/Next facts, measured and recorded in the shell doc so nobody
    re-learns them: React drops an UNNAMED boundary's enter/exit when a DOM
    ancestor is what gets swapped (every layout change remounts the shell),
    hence the named `page-body` boundary with `share`; and `addTransitionType`
    is consumed by the first transition commit, which for a dynamic page is
    an interim router commit, not the one that lands the page — hence the
    store flag. The first attempt used types and only animated same-layout
    navigations.

---

## Not scheduled

These have no prompt on purpose.

**Waiting on an owner decision**

- **Notifications as a sheet** over the current page instead of a full page.
  This is a redesign of the inbox; the owner chose the simpler option in M-5.
- **Cast page leftovers** from M-14: the "↻ 2 · $0.06" chip on the picture's
  corner, how tall the picture should be, whether long casts collapse their
  text.
- **Very small text** (9–10.5px on tags, status pills and counts, about 280
  places). These are the design pack's values.

**Judged not worth building**

- **Pull-to-refresh.** Chrome on Android already reloads the page on a pull.
- **Haptic feedback.** Android only, and a matter of taste.

**Needs staging, not code**

- **Swiping more than one picture ahead** on `/i/<id>` and `/images/<ref>`
  (M-15 part two). The limit is how fast the server answers; judge it on
  staging before deciding anything.

---

## Leftover sweep (2026-10-06)

One run over everything the six sessions listed as a leftover that code could
fix. Taste calls (sheet-bar wording, studio shelf rows, animating Back, desktop
transitions) were left at their defaults; the soft-keyboard checklist and the
visual baselines still need a phone and the x86 runner.

- **Status:** done
- **Fixed:**
  - Admin moderation item page: one column below `lg`
    (`grid-cols-1 lg:grid-cols-[…]`), the content panel's divider moves from a
    right border to a bottom border, and the author row's Profile / Record pair
    takes its own line on a phone so the name keeps its width.
  - Admin usage (and `/settings/usage`, same component): the three stat tiles
    are one slim label · number row each below `sm`, so "44,657,652" is whole
    at 360.
  - Report queue: the chip-row dividers are hidden below `sm` (a wrapped row put
    one at a line start).
  - Studio session pill: "+ New session" and rename go through `useAsyncAction`;
    a failure shows its reason under the list (`role="alert"`), the button stays
    enabled as the retry, and a rename still revalidates the list.
  - `/two-factor` opened cold or after the step expired: Better Auth's
    `INVALID_TWO_FACTOR_COOKIE` reads "This sign-in expired. Go back and sign in
    again." instead of "Invalid two factor cookie".
  - Live-filter search boxes (Discover, usage, studio community browse, the
    shared list toolbar): Enter blurs the field (`blurOnEnter`, `lib/utils.ts`),
    so the phone's Search key dismisses the keyboard.
  - `ChatActions`: the caller-less `layout="inline"` branch and `compact` prop
    are gone.
  - `<Link><Button>` nesting: all 54 sites are now
    `<Link className={buttonVariants({ variant, size })}>` (one hand-done:
    the character form's Cancel keeps its discard-confirm `onClick`). The guest
    header's Sign in keeps its 44px target through `TOUCH_ZONE` instead of a
    taller visible button. Guard: `npm run test:link-button`
    (`scripts/link-button-guard.mjs`, in `test:guards`).
  - The `@mob5empty` test account was deleted through `wipeTestFootprint`.
- **Checked:**
  - `npm run typecheck`, `npm run lint`, `npm run test:guards`, `npm test`.
  - Own server on :3033 (none on 3000), touch styles forced on, at 360 and
    1280: the moderation item page (no sideways scroll; Reports below Content
    at 360, two columns at 1280), the queue, admin usage with real totals,
    Discover search (Enter: active element INPUT → BODY), `/characters` and
    `/personas` link-buttons (36–40px, inline-flex), the guest header's Sign in
    (36px visible, `::before` zone -10px/-4px), the studio pill with a forced
    500 on POST ("QA forced failure" shown under the list), and `/two-factor`
    opened logged-out with a code submitted (the new message).
- **Not checked:** a real phone; the visual baselines (x86 runner).
- **Leftovers:** the taste calls above, the soft-keyboard checklist from
  session 2, and the baselines.
