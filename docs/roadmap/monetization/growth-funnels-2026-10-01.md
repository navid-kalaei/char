# Growth funnels that are not on the platform yet — findings

*Written 2026-10-01, right after the guest Studio shipped (the first
"gate the action, not the door" funnel: `docs/architecture/studio.md` §Guest
entry). This is a product read of the tree, not a build plan: every "missing"
below means "not found in the code I read," so verify before scoping. Companion
to [signup-credit-and-onboarding-funnel.md](signup-credit-and-onboarding-funnel.md),
which covers the credit amount and the milestone drip; this doc is about the
DOORS and the LOOPS around them.*

## 0. What exists today (the baseline)

| Stage | Present |
|---|---|
| Acquisition | Public Discover `/`, `/c`, `/s`, `/i`, `/t`, `/u`, `/p`; sitemap + robots; OG cards on every share link; guest sidebar (Discover, Gallery, Stories + auth CTAs); Discord invite |
| Doors | `/start/<id>` (chat, clone-then-go) and `/start/<id>?to=images` (studio; **guest composer since 2026-10-01**) |
| Activation | 18+ consent wall, onboarding (birthdate, gender, handle), `next` carried through login + onboarding, studio free-first-image grant (`ensureStudioFreeGrant`), managed "Char" connection seeded on first run |
| Monetization | Prepaid wallet, Stripe + NOWPayments top-ups, in-sheet top-up in the studio and the chat room, BYOK connections, cost-plus pricing, creator deals + commission setting |
| Social | Reactions, comments, forks, favorites, inbox, publishing (characters, images, stories, personas), remix |
| Measurement | PostHog autocapture + masked replay, activation events (`composer_focused`, `message_sent`), `balance_exhausted`, `guest_prompt_submitted` (new), `/admin/analytics` |

## 1. Ranked: build these first

### F1. Guest chat — the same gate-the-action pattern on the core loop
**Missing:** the chat door still bounces a logged-out visitor to `/login`
before they see anything. **Shape:** at `/start/<id>` (no `to=images`),
render the public character's opener (`first_mes`, already public on `/c`)
and a live composer; the first send pushes `/login?next=/start/<id>&prompt=…`;
`/start` clones and lands in the room with the draft seeded. The URL builder
(`startUrl` `prompt`), the clamp, and the `next` plumbing from the studio work
carry over; the room's composer needs a `?prompt=` seed the way the studio's
has. **Why first:** chat is the product; the studio was the pilot.
**Guard:** no guest generation, ever — same posture as the studio.

### F2. Story continuation for guests
**Missing:** `/s/<id>` is public and long-form, and its "Continue" (fork) is
members-only with no preview of what continuing feels like. **Shape:** a
composer under the last message for guests; the first send goes through
login with the draft; the fork confirm runs after. **Why:** a reader at the
end of a story is at peak intent, and the fork flow already exists.

### F3. A landing for organic signups
**Missing:** `next` works for anyone who came through a door; a sidebar
signup lands on Discover with nothing started. **Shape:** when `next` is
`/`, land on a recommended character's room with the opener rendered (the
Discover ranking already picks one). Measure the first-turn rate against the
current Discover landing.

## 2. Activation

- **F4. First chat credit.** The studio funds its first image; check whether
  chat does the same. If a new user with no key hits the reserve gate on the
  first message, that is a paywall at step one. The amount + drip design is
  in the companion doc; the point here is that F1 is hollow without it.
- **F5. First top-up bonus.** The zero-balance sheet is the moment the person
  has decided to pay. A one-time bonus on the first top-up (not on signup)
  converts there and is hard to farm (it requires a real card).
- **F6. BYOK at the moment of failure.** The connection system exists, but the
  out-of-balance sheet offers only top-up. Offer "connect your own key" beside
  it: the power-user exit that keeps them on the platform.
- **F7. Name the player during onboarding.** `{{user}}` resolves persona →
  account first name → "you". Asking for a display name (and pronouns) in
  onboarding makes the first reply address them, which is activation quality,
  not a funnel step, but it is the cheapest "this is for me" signal.

## 3. Retention and re-engagement

- **F8. Transactional email on social events.** The inbox records reactions,
  comments, forks and favorites; the email domain and the dev mail sink exist;
  content reports already send an admin email. A "someone reacted to your
  image / forked your story" email is the creator's reason to come back.
  Digest, not per-event, with the inbox as the unsubscribe seam.
- **F9. Balance-exhausted follow-up.** `balance_exhausted` is already emitted
  client-side. A next-day email with a top-up link and the character they
  were talking to is a cheap win-back; the reserve gate knows the exact turn.
- **F10. Lapsed-user nudge.** Seven quiet days → one email with their last
  character's opener and a one-click room link. The spotlight-character email
  helper (`spotlightCharacterForEmail`) suggests a digest frame exists to
  extend.

## 4. Virality and creators

- **F11. Referral credits.** Share links and OG cards exist; attribution and
  reward do not. "Invite a friend, both get a small credit" needs the same
  guards a signup credit does: email-verified, per-IP/device cap, credit
  released on the invitee's first REAL action, not on signup.
- **F12. Creator earnings loop.** Creator deals and `commissionPercent` exist.
  Not found: a creator-facing "your characters earned X this week" view and
  the nudge "this unpublished character has N chats — publish it." The `N
  chats` counter is on the catalog row already.
- **F13. Publish at the moment of success.** The publish and share flows
  exist; the ask happens only from menus. Prompt once after the first rendered
  image and after a long chat (the thread-shape telemetry knows when), with
  the share sheet one tap away.

## 5. Measurement (do this before building §2–§4)

- **F14. A funnel view in `/admin/analytics`:** guest prompt → sign-in started
  → onboarding done → first turn / first generation → first top-up, by door
  (`/start` chat vs images, `/c`, `/i`, `/s`). The events for the first and
  last steps exist; "sign-in started" and "first generation" need emitting.
  Without this, F1–F13 cannot be ranked by evidence, and the credit amount
  in the companion doc stays a guess.

## 6. Invariants every funnel above must keep

- No content to an unverified visitor: a guest sees composers and public
  pages only; generation, cloning and forking stay behind auth + 18+ +
  onboarding (`docs/architecture/auth.md` §13).
- A redirect target goes through `safeNextPath`; a carried draft is clamped
  to the destination's own cap and is never auto-sent.
- A door page for an id the catalog does not have renders the historical
  bounce, never a page that says the id exists.
- Credits are farmable; every grant ships with its abuse guard in the same
  slice.
- Analytics props stay metadata-only (ids, never prompt text).
