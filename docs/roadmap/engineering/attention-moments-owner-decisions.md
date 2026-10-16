# Attention moments — owner decisions after Session 5

*Written 2026-10-15 by Session 5 (`attention-moments-execution-sessions.md`).
Everything mechanical is fixed and merged (`2149570b4`). What was left were five
product calls the session was not allowed to make alone — all five decided by
the owner on 2026-10-15 (option A in every case); each section carries the
decision above its options. Execution prompts (Sessions 6–7):
`attention-moments-decisions-execution.md`. Each one below states
the problem as it looked on screen, why it is the owner's call, the options, and
the recommendation. Screenshots: `.gstack/design-reports/screenshots/moments-s5/`.*

Status key: ⬜ undecided · ✅ decided (write the choice and the date beside it).

## Ranked by importance

Highest first, by how much each one changes what a stranger does. If only two
get decided: 3 and 4. If only one: 3.

| Rank | Decision | Why it sits here |
|---|---|---|
| 1 | **3 · Discord ask hold rule** | The only moment Session 5 would not ship today: the second unsolicited card within five seconds of the first success, over the thing the user wants to tap. Everything else is polish; this is a reason to leave. |
| 2 | **4 · Ask timer** | The other half of the same card: whatever the hold rule does, a timerless ask still squats on Discover until a navigation. Decide 3 and 4 together — 3 fixes when it arrives, 4 fixes how long it stays. |
| 3 | **1 · Welcome body line** | Every new account sees the card for 12 s over the first Discover card. One line and three seconds helps every signup, but nobody leaves over it. The cheapest change on the list. |
| 4 | **5 · In-page unlock delivery** | Makes three of four achievements feel like the studio one does. A late toast is a missed smile, not friction. The most code of the five. |
| 5 | **2 · Paper density on a phone** | Two seconds of noise, once per account, over a card that is readable anyway. Worth doing, last. |

---

## 1. The welcome's body line — ✅ A (2026-10-15)

**Decision.** Option A. Drop the body line ("Be whoever you want. Talk to
whoever you want."); the card is title + credit note + links.
`WELCOME_TOAST_MS` 12 000 → 9 000, pin updated in `celebrate.test.ts`, the
duration line in `docs/features/celebrations.md`.

**Shipped** `422350e87` (Session 6, 2026-10-16). Measured: the card is 144 px
at 390 (was 184) and 168 px at 360 with a 20-character handle (was 208); it
leaves at 9.00 s; the first Discover card's name and chat pill sit above it.

**Problem.** The welcome card carries four ideas: the title ("Hey @handle — your
fantasy starts here"), the body ("Be whoever you want. Talk to whoever you
want."), the credit note, and a link. At 390 px it is 184 px tall; at 360 px with
a 20-character handle the title runs three lines and the card is 208 px. It docks
at the bottom, so for 12 s it sits on the lower half of the first Discover card,
hiding the character's name, the description and the chat pill — the thing a
stranger is about to tap. The image half stays tappable, so nobody is blocked,
but the page's one ask is half hidden by the thing welcoming them
(`p1-05-landing-card-390.png`, `p1-06-under-welcome-390.png`,
`p1-24-welcome-360.png`).

**Why it is the owner's.** The copy was written by the owner on 2026-10-15.
Deleting a line of owner copy is a product call, not a defect.

**Options.**

| | Change | Effect |
|---|---|---|
| A (recommended) | Drop the body line; set `WELCOME_TOAST_MS` 12 000 → 9 000 | 33 → 24 words, one line (≈ 40 px) shorter, reads in ≈ 6 s; the card leaves before it is noticed twice |
| B | Keep the body line and 12 s | Correctly sized for 33 words (8–9 s to read + a link decision); the overlap with the first card stays for 12 s |

**Why A.** The title already makes the body's promise; "your fantasy starts here"
and "be whoever you want" are the same idea twice, and the bar is one idea per
card. If the body stays, 12 s is right — do not shorten the timer without
shortening the card.

**Where.** `src/components/moments/moments.tsx` (the `body:` line),
`src/components/celebrations/celebrate.ts` (`WELCOME_TOAST_MS`), the pin in
`celebrate.test.ts`, one line in `docs/features/celebrations.md`.

---

## 2. Paper density on a phone — ✅ A (2026-10-15)

**Decision.** Option A. Below `sm`: 60 per cannon, 600 ms stream; desktop
keeps the reference-demo numbers. The rule in `docs/features/celebrations.md`
becomes "counts scale by viewport tier (the demo's visual density, not its raw
count), never by capability sniffing"; pins in `celebrate.test.ts` for both
tiers.

**Shipped** `a85d1c5bc` (Session 6, 2026-10-16). `PHONE_TIER_QUERY` =
`(max-width: 639px)` read through `matchMedia` at fire time; 1280 unchanged
(`s6-05-welcome-paper-1.5s-1280.png` vs `p4-01-landing-1280.png`), 360 visibly
thinner (`s6-04-welcome-paper-1.5s-360.png` vs `p1-24-welcome-360.png`).

**Problem.** The welcome fires two cannons of 90 particles plus a 0.9 s stream,
about 400 pieces, on a 360 px viewport. In the 1.5 s screenshot the paper lies
over the card's own text and every row of the page. It clears in about 4 s, so
nothing is blocked, but for the first two seconds the message arrives under a
storm tuned on a desktop demo (`p1-24-welcome-360.png`).

**Why it is the owner's.** The look came from the owner's reference demo, and
`docs/features/celebrations.md` states that counts are never scaled by device.
Changing that reverses a recorded decision.

**Options.**

| | Change | Effect |
|---|---|---|
| A (recommended) | Below `sm`: 60 per cannon, 600 ms stream (desktop unchanged) | Two thirds of the density keeps the gesture (two angled cannons and a rise) and leaves the card readable in the first second |
| B | Accept as is | One moment per account, four seconds; defensible |

**Why A.** The card is the point and the paper is the frame. A frame that covers
the picture for two seconds is doing the wrong job on the one device most new
users sign up on.

**Where.** `src/components/celebrations/celebrate.ts` (the `welcome` case gets a
viewport branch), the pins in `celebrate.test.ts`, the presets table in
`docs/features/celebrations.md`.

---

## 3. The Discord ask: when it may fire — ✅ A (2026-10-15)

**Decision.** Option A. Hold the ask until the next pathname after any toast
showed on the current one: a "toast showed here" flag set when a toast takes
the slot, cleared in `setPathname`, one clause in `isHeld` for `kind === "ask"`.
The one-message gate stays.

**Shipped** `779205100` (Session 6, 2026-10-16). On the real sequence (one
message → Back → Back → Discover) "It begins" showed for 3.20 s and nothing
followed for 30 s on that pathname; the ask arrived on `/chats` 1.4 s after
landing.

**Problem.** This is the one moment Session 5 would not ship to a stranger today.
After the first message, the first calm page shows "It begins" at +0.5 s, empties
at +3.7 s, and the Discord ask at +4.3 s. The user has had one success and two
unsolicited cards inside five seconds. The second has no timer, so on Discover it
sits over the first character's name and chat pill until they navigate or answer
(`p1-15-discover-ask-390.png`). On `/chats` it covers an empty list and is
harmless, which is why Sessions 2 and 4 passed it — but Discover is where a new
user actually goes next.

**Why it is the owner's.** Both fixes are a store rule or a gate change, bigger
than a constant.

**Options.**

| | Change | Effect |
|---|---|---|
| A (recommended) | Hold the ask until the next pathname after any toast showed (one line in `isHeld`) | Fixes exactly the observed sequence; a returning user who chatted days ago is unaffected; also covers any future toast landing beside the ask |
| B | Raise the value gate to 3 messages | Also separates the two, but defers the ask for a user who may never reach three, and does nothing about toast-then-ask stacking later |
| C | Keep as is | Post-value by the letter; the second card in five seconds by the eye |

**Why A.** The gate at one message is right in spirit — the ask should follow
value, and one message is value. The fault is the stacking, not the threshold.

**Where.** `src/components/moments/moments-store.ts` (`isHeld`, a "toast showed
on this pathname" flag cleared in `setPathname`), a case in
`moments-store.test.ts`, the hold-rules list in `docs/features/celebrations.md`.

---

## 4. A timer on the Discord ask — ✅ A (2026-10-15)

**Decision.** Option A. `ASK_TOAST_MS` = 20 000, dismiss reason `"timer"`,
counted as unanswered (7-day re-show, max two — unchanged). Note for the
implementer: `armTimer` arms only for `kind === "toast"` today, so it must
honour `ms` on an ask too (the `Moment.ms` comment and the "no timer" prose in
`discord-ask.tsx` change with it); the host's hover/focus pause then applies to
the card, which is wanted for a card with a button.

**Shipped** `415a48089` (Session 6, 2026-10-16). Measured: the ask leaves at
20.00 s untouched; `shown_count` 1, `dismissed_at` NULL after a timer
dismissal; re-shown after 8 days, silent after the second; hover and focus
each hold it past 22 s and leaving re-arms the full 20 s (gone at 20.00 s
after the pointer left, 19.99 s after blur).

**Problem.** The ask has no auto-dismiss: it stays until answered or until the
pathname changes. The recorded reason was that a timed card is not a real
question. On screen, a timerless card over content reads as something stuck
(`p1-15-discover-ask-390.png`, `p3-01-ask-360.png`).

**Why it is the owner's.** "No auto-dismiss timer" is in the Session 1 decisions
and the `Moment` type gives asks no `ms`.

**Options.**

| | Change | Effect |
|---|---|---|
| A (recommended) | 20 s auto-dismiss, counted as unanswered (re-show after 7 days, at most twice — unchanged) | Long enough to read and decide; walking away by timer is the same answer as walking away by navigation; the card never squats |
| B | Keep timerless | A question that waits; on an empty `/chats` it costs nothing, on Discover it covers the first card indefinitely |

**Why A.** Twenty seconds is four times the achievement toast and twice the
welcome; nobody who meant to answer runs out of time, and nobody who did not is
stuck with it.

**Where.** `src/components/moments/discord-ask.tsx` (`ms: ASK_TOAST_MS`), the
constant beside `ASK_SETTLE_MS` in `moments-store.ts` (asks honour `ms` when
present), `moments-store.test.ts`, `docs/features/celebrations.md`.

---

## 5. In-page unlocks: deliver where they happen — ✅ A (2026-10-15)

**Decision.** Option A. One `refetchMoments()` exposed by the `<Moments/>`
mount; called by the three client success paths (chat send, the publish flow
after its `router.refresh()`, the cast page's ready transition). The room stays
focused — the toast holds there and shows on the first calm page. Implementer
note: after a send, refetch when the reply stream COMPLETES, not on send — the
server's `unlockAchievement` is fire-and-forget beside the turn and an early GET
misses the row.

**Shipped** `4c678674e` (Session 7, 2026-10-16) — the seam lives in
`lib/moments/refetch.ts` (a `useSyncExternalStore` tick the mount's GET effect
depends on); callers `6bc1cc471` (chat, after the stream closes, fresh sends
only), `6e3079da8` (first publish only), `b1afce594` (cast, once per
writing → ready flip). Measured: the room's post-stream GET carried the row
11/11 on the fake provider (tightest 0.59 s after send), so no settle delay;
Discover shows "It begins" 2 ms after it commits; cast flip → toast 28 ms.

**Problem.** Three of four achievements unlock on a page the user stays on: the
first message in the room, publish on the editor (`router.refresh()`, no pathname
change), the first character on the cast page. Delivery rides the next
navigation, so "It begins" arrives a page later and, via the room's Back, two
pages and 15 s later. It reads as connected only because nothing else happened in
between. By contrast the studio's "Picture this" lands at +0.24 s on the index
beside the image rail and feels like it belongs
(`p1-23-studio-back-1s-390.png`). That contrast is the argument.

**Why it is the owner's.** Delivering in place means re-running the moments GET
after a successful action at three call sites, and a decision about whether the
room may show a toast at all. The room is a focused route by decision.

**Options.**

| | Change | Effect |
|---|---|---|
| A (recommended) | Re-run `GET /api/moments` after a successful send, publish and cast-ready | Publish and cast-ready toasts land on the calm page where the thing happened; in the room the slot still holds, so the toast is simply ready the moment they step out |
| B | Keep next-navigation delivery | Simplest; the toast stays one page late and, via Back, two |
| C | Un-focus the room so the toast shows there | Rejected: the composer is where the keyboard is; a toast over it fails the first rule of the bar |

**Why A.** It makes every achievement feel like the studio one does, without
touching the hold rules.

**Where.** The three client success paths (chat send, `character-publish-flow.tsx`,
the cast page's ready transition) call the one refetch the `<Moments/>` mount
exposes; `docs/features/celebrations.md` §Delivery.

---

## Measured and kept (no decision needed)

| Knob | Value | Why it holds |
|---|---|---|
| `MOMENT_GAP_MS` | 600 | Perceptible and short; two moments never read as one |
| `ASK_SETTLE_MS` | 1500 | Never matters after a toast (the gap decides); on a bare page it is a free second |
| `ACHIEVEMENT_TOAST_MS` | 3200 | 8–10 words read in ≈ 2.5 s |
| `WELCOME_TOAST_MS` | 12 000 → 9 000 | Was right for the 33-word card; decision 1 shrinks the card, so the timer follows |
| `ASK_RESHOW_DAYS` / `ASK_MAX_SHOWS` | 7 / 2 | Verified silent after two ignored shows and after "No thanks" |
