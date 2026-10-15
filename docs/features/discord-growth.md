# Social Growth & Discord Funnel

> **Status:** Shipped — current truth (as of 2026-07). The in-app surfaces
> (nav icon, footer, community showcase, first-visit modal, contextual nudges)
> are live; the emails in §4 remain deferred as noted there.

How char funnels **all visitors and users** into our social channels, with an
initial focus on **Discord**. Built on the existing stack: Next.js (app router),
Tailwind + shadcn-style UI, `lucide-react`, PostHog, better-auth. Every Discord
surface is gated on `NEXT_PUBLIC_DISCORD_INVITE_URL` being set.

---

## 1. Goals & principles

**Goal:** maximise the share of *everyone who touches char* — anonymous
visitors and signed-in users alike — who joins Discord, without annoying
people, hurting retention, or cannibalising signup.

**Principles**
- **One ask at a time.** Don't stack a modal + banner + footer prompt on the
  same screen. At most one *active* ask per session; passive surfaces (nav
  icon, footer, showcase) don't count.
- **Anonymous ≠ signed-in.** An anonymous visitor's most valuable conversion
  is **signup** — a signed-up user gives us repeated contextual chances to
  pitch Discord plus an email channel. So: passive surfaces only for
  anonymous visitors; active asks (modal, nudges) only after auth. Never let
  the Discord ask compete with the signup ask.
- **Show the community, don't just advertise it.** A footer link makes Discord
  *findable*; it doesn't make it *desirable*. For anonymous visitors,
  curiosity comes from evidence — live member count, community-attributed
  content, "drops land in Discord first" — not from asking harder.
- **Contextual beats generic.** A "share it in Discord" nudge right after a
  successful import converts far better than a cold banner. Post-value
  moments are the highest-leverage ask pattern we have — ship them early,
  not last.
- **Make joining a single click.** Use a direct invite link that opens Discord
  (app or web). No copy-paste, no "search for our server".
- **Respect dismissal.** "No thanks" or a Join click must end proactive asks
  for that account, forever. Not true yet: the device-local funnel re-asks —
  attention-moments Session 2 (server-owned `user_moment`) makes it true.
- **Measure everything.** Every surface gets a PostHog event so we can compare
  conversion and kill what doesn't work. Our PostHog setup is
  "anonymous now, users later" (`src/lib/analytics/analytics-client.ts`): anonymous
  events are back-stitched to the user on signup, so even logged-out Discord
  clicks are attributable later.
- **Lead with value, not "join our Discord".** Tell them *why* (early access,
  help, character sharing, events), not just *what*.

---

## 2. Surfaces

### 2.0 Audience map (who sees what)

| Surface | Anonymous visitors | Signed-in users |
|---|---|---|
| Navbar Discord icon | ✅ always | ✅ always |
| Footer (root layout) | ✅ always | ✅ always |
| Community showcase (Discover, `/start`) | ✅ | ✅ (harmless) |
| Discord ask card (attention slot) | ❌ never | ✅ when due (§2.4) |
| Contextual nudges | ❌ | ✅ post-value moments |
| Signed-in banner | ❌ | ⛔ cut — redundant with nav icon (see §2.5) |

The logged-out footprint is bigger than it looks: `src/app/(public)/(discover)/page.tsx`
(the Discover page) **is the public landing page**, and `/start/[id]` share
links land anonymous visitors directly. Every shareable-artifact idea in §4
generates exactly this traffic — it must see a Discord path too.

### 2.1 Navbar Discord icon (every page, every visitor, always in view)

The strongest passive placement we have: `AppNav` renders on both the public
Discover page and every authenticated page, so one mount covers both
audiences — and unlike the footer (needs a scroll), a banner (gets dismissed),
or the modal (fires once), it is permanently visible with zero
cooldown/dismissal machinery.

- **Icon-only.** The nav already carries seven text links plus
  archived/admin items; a text label would crowd it. A lone Discord mark,
  muted by default and blurple (`#5865F2`) on hover, reads clearly without
  competing with navigation.
- Desktop: right side of `AppNav`, near the user menu. Mobile: a
  "Community" row in the existing drawer (`MobileNavLink` already supports
  icons).
- `lucide-react` has **no Discord glyph**, so the nav uses an inline brand SVG —
  `DiscordIcon` from `src/components/brand-icons.tsx` (shared with the footer,
  §2.2). `AppNav` renders it only when `NEXT_PUBLIC_DISCORD_INVITE_URL` is set
  (`HAS_DISCORD`).
- Opens the invite in a new tab; fires `social_link_clicked` with
  `location: "nav"` (and stamps the account's `discord_ask` row `clicked`).
- **Members read "Open Discord"** (Session 3, 2026-10-15): `AppShell` passes
  `discordMember` — the cached `user_moment.is_member` for the signed-in user,
  a row read, never a live Discord call on the shell path — and the icon's
  `aria-label`/collapsed `title` (desktop) and the More-sheet row label (mobile)
  say "Open Discord" instead of "Join the Char Discord"; the online count still
  trails it. The visible row text stays "Discord". Guests are unchanged.

### 2.2 Footer with social links (every page, every visitor)

The app footer is the always-on baseline that also carries the secondary
channels the nav icon doesn't.

- `src/components/app-footer.tsx`, rendered in the **root layout**
  (`src/app/layout.tsx`, `<AppFooter discordOnline={…} />`) so it covers `(app)`,
  `(public)`, `/start/[id]`, and the auth pages in one mount — `(public)` has
  no `layout.tsx`, so the root layout is the single home.
- Contents: a small char wordmark, copyright, and a row of icon links — Discord
  first (via `src/components/social-links.tsx`), then the other channels.
- Icons: an inline-SVG brand set (`src/components/brand-icons.tsx`, shared with
  §2.1; lucide's `x`/`twitter` are deprecated and `discord` doesn't exist).
- Each link is `target="_blank" rel="noopener noreferrer"` with an `aria-label`,
  and fires a PostHog `social_link_clicked` event with `platform` + `location`
  properties.

### 2.3 Community showcase (anonymous visitors' reason to care)

Passive links make Discord findable; this surface makes it *desirable*.
Anonymous visitors get curious when they see **evidence of a living
community**, not a request to join one. Shipped as
`src/components/discord-showcase.tsx`, rendered on the Discover page
(`src/app/(public)/(discover)/page.tsx`, `<DiscordShowcase onlineCount={…} />`):

- **Live social proof.** `src/lib/discord/discord-widget.ts`
  (`getDiscordOnlineCount()`) reads Discord's widget API
  (`https://discord.com/api/guilds/<id>/widget.json`) server-side with a short
  cache (requires enabling the server widget). The strip on Discover —
  *"🟢 312 people online in the char Discord"* — is evidence; "Join our
  Discord" is just a request. It renders nothing when the fetch fails or the
  count is `null`.
- **Frame Discover's content as community output.** The characters on
  Discover *are* community work, but nothing says so. A strip like
  *"Characters shared by the char community — new drops land in Discord
  first"* turns content visitors already enjoy into proof that the community
  is where the good stuff comes from. "Drops land in Discord **first**"
  creates a concrete FOMO reason to join, not a vague one.
- **Attribute `/start/[id]` share links.** Someone landing on a shared
  character is experiencing a community artifact at the moment they're most
  impressed by it. One line — *"shared from the char community"* with the
  Discord link — connects the dots.

Keep it quiet: this is content, not a popup. It must never compete with the
signup CTA. Events: `discord_showcase_shown` / `discord_showcase_joined` with
a `placement` property.

### 2.4 The Discord ask card (primary ask — signed-in only)

*Rewritten 2026-10-15 (attention-moments Session 1). The first-visit MODAL is
gone; this is a non-blocking card in the attention slot
(`docs/features/celebrations.md` §The attention slot).*

**What it is.** A bottom-docked card in the same visual family as the welcome
card: Discord icon, title **"Your story has company"**, body **"Char's Discord
is where people share what they're making and get help when they're stuck."**,
and two actions — **Join Discord** (primary, `bg-discord-brand`, an anchor that
opens the invite in a new tab) and **No thanks** (ghost). No backdrop, no
scroll lock, no focus trap, no Escape, no ✕, no auto-dismiss: it stays until
answered or until the pathname changes. Component:
`src/components/moments/discord-ask.tsx` (`requestDiscordAsk()`); it renders
through the one `<MomentsHost>`, never on its own.

**When it is requested — the server decides (Session 2, 2026-10-15).**
`<Moments>` (the one mount in `AppShell`) makes ONE `GET /api/moments` per
pathname on a signed-in shell; the server's single predicate
(`pendingMoments`, `src/lib/moments/store.ts` — see
`docs/features/celebrations.md` §Server-owned moments) lists `discord_ask`
only when **all** of these hold: `NEXT_PUBLIC_DISCORD_INVITE_URL` is set; the
user has **sent at least one chat message** (it fires after value, never
after a page — nobody sees it in their first session before chatting); they
have never answered it (no "No thanks", no Join, no click on any other
signed-in Discord surface — each stamps the account's `user_moment` row and
ends proactive asks **forever**); and, if it was shown before and left
unanswered, at least `ASK_RESHOW_DAYS` = 7 days have passed and it has shown
fewer than `ASK_MAX_SHOWS` = 2 times. The card reports back through
`POST /api/moments/discord_ask`: "shown" when it actually SHOWS (never when
queued), "dismissed" on No thanks, "clicked" on Join. State lives on the user,
not the device — the old `localStorage` funnel is gone (its two keys are
cleared once on the next mount); an existing user may see the card once more,
which is accepted: it is post-value and non-blocking. The queue request itself
happens on a FULL shell only (a rail surface owns its viewport).

**Members are never asked (Session 3, 2026-10-15).** A user who signed in
with Discord has their Discord user id in Better Auth's `account` table
(`providerId = 'discord'`, read by `discordAccountId` in
`src/lib/discord/guild-membership.ts` — the table is Better-Auth-owned and not
in the Drizzle schema, so it is a scoped `sql` read). With `DISCORD_BOT_TOKEN`
(server-only, optional; blank = this whole paragraph is off) and
`DISCORD_GUILD_ID`, `isGuildMember(id)` GETs
`/guilds/{guild}/members/{id}` with a 3 s timeout: 200 → member, 404 → not,
anything else → **unknown**. The predicate asks this LAST — only when the ask
would otherwise be pending — and only `true` suppresses it: unknown means ASK
(a Discord outage or a reset token costs nothing but the ask we would have made
anyway; the deploy preflight `scripts/discord-bot-preflight.mjs` blocks a
reset token / un-invited bot before it ships). The answer, unknown included,
is cached on the row (`member_checked_at`, `is_member`; migration `0105`) and
re-read at most once per `MEMBER_RECHECK_DAYS` = 7, so the per-navigation poll
calls Discord at most once a week per user; an email-only user never triggers
a call. Email-only users keep the click proxy exactly as before. The nav icon
reads "Open Discord" for a cached member (§2.1).

**When it shows.** The card is the lowest-priority moment (`welcome` >
`achievement` > `ask`), so it always comes after a welcome or an achievement
toast, with the 600 ms gap between. It holds — and shows on the next calm
page — while the consent gate is open, on a focused route (chat room, studio
session, image viewer, character page/overlay, `/settings/account`,
`/settings/billing`), while a text field has focus (soft keyboard up), and for
1.5 s after a calm pathname is reached. Navigating away while it is up
dismisses it (`"navigation"`).

**Mobile.** Both actions are 44 px tall, on one row when they fit and wrapped
otherwise; the card docks above the tab bar through `--tab-bar-clearance`
(safe-area inset included) and never sits over a composer, because every
composer lives on a focused route.

**Events** (names kept so PostHog history stays comparable; each gains
`surface: "card"`): `discord_modal_shown { surface }` when the card shows
(`trigger` was dropped with the funnel — the row's `shown_count` is the
truth), `discord_modal_joined { source: "modal", surface }` on Join,
`discord_modal_dismissed { method: "button" | "navigation", surface }` on No
thanks / walking away. See §7.

### 2.5 Contextual post-value nudges (signed-in — ship early, they convert best)

Soft, inline Discord prompts at moments the user just got value, via
`src/components/discord-nudge.tsx`. These are the highest-converting ask
pattern — placed at post-value moments:

- **After a successful character import** → "Find more cards and share yours
  in our Discord."
- **After publishing to Discover** → "Announce it in Discord."
- **Error / limit walls** (rate limit, model error, "coming soon") → "Get help
  in Discord." Turns friction into community.
- **Empty states** (no characters/chats yet) → "Stuck for ideas? Grab
  character drops in our Discord."
- **Settings page link.** A permanent "Community" row in Settings linking to
  Discord (and other socials). Low effort, always findable.

Keep these as inline cards/toasts, never modals; one per screen; each fires
`discord_nudge_*` events with a `context` property.

**Cut: the signed-in top banner.** An earlier draft had a dismissible strip
under `AppNav` for users who dismissed the modal. With the Discord icon
permanently in the nav (§2.1), the banner is redundant — same audience, same
passive reminder, but more intrusive and needing dismissal-cooldown
machinery. Revisit only if analytics show nav icon + modal + nudges
underperforming.

---

## 3. Discord-side setup (do this FIRST — it multiplies everything)

A great funnel into a dead-looking server converts once and churns. Every
surface below inherits the server's conversion rate, so this is step zero:

- **Use a vanity / non-expiring invite** so the link never dies. Set the invite
  to never expire and no max uses.
- **Enable the server widget** — the community showcase (§2.3) needs it for
  the live member count.
- **Strong onboarding inside the server:** a `#welcome` channel, a rules/role
  gate, and an auto-role bot so new joiners immediately see active channels.
- **Reasons to stay:** announcements, sneak peeks, character/preset sharing,
  feedback/roadmap voting, support, and occasional events. The link gets them
  in; the content keeps them.
- **Actually drop characters in Discord first** — the showcase's "drops land
  in Discord first" claim (§2.3) has to be true, or joiners bounce.
- **Server Discovery + custom invite splash image** so the invite preview
  looks polished when shared.

---

## 4. Other funnel ideas (later)

**Account lifecycle**
- **Welcome email.** ✅ Shipped 2026-09-22: `welcomeEmail` in
  `src/lib/email/templates.ts`, sent exactly once by
  `src/lib/auth/welcome-email.ts` when onboarding completes (18+ confirmed +
  @handle claimed — both set-once writes, so the transition is the marker).
  Tied to onboarding rather than verification on purpose: Discord signups never
  receive the verification mail, and verification is off by default
  (`NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=0`). The Discord CTA lives HERE now
  (the "high-trust moment"), not on the verification mail, which went back to
  being single-purpose. Guard: `npm run test:onboarding` asserts exactly one
  welcome per completion via the `CHAR_FAKE_EMAIL_LOG` sink.
- **Re-engagement email.** For users inactive N days, a "here's what's new +
  join the community" email. Same dependency.

**Sharing & loops (compounding growth)**
- **Shareable artifacts.** When users publish a character to Discover, give a
  share button whose copied link/preview mentions the community. Every shared
  link is a top-of-funnel ad — and it lands on `/start/[id]`, where the
  community attribution (§2.3) is waiting.
- **OG images.** Ensure Discover/character pages have good Open Graph metadata
  so links pasted into Discord/social render rich cards.
- **Referral / invite perks** (later): reward users (cosmetic, early access)
  for inviting friends to the app or Discord.

**Other channels (after Discord is dialled in)**
- X/Twitter for reach and announcements, Reddit for niche communities
  (r/SillyTavernAI etc.), a public roadmap/changelog. Keep Discord as the hub
  and point the others at it.

---

## 5. Best practices / pitfalls

**Do**
- Gate the ask to **after** auth and **after value** (≥ 1 chat message sent —
  the server predicate, never a page count).
- Persist dismissal on the account: "No thanks" / Join end it forever;
  unanswered re-shows at most once, after 7 days (`user_moment`).
- Open Discord in a new tab so users don't lose their place in char.
- Track open / join / dismiss for every surface; compute join-rate per surface.
- Keep copy short, benefit-led, and on-brand.
- A/B the modal copy/CTA once volume allows (PostHog feature flags / experiments
  — `posthog-js` is already installed).

**Don't**
- Don't show the modal to anonymous visitors — protect signup conversion; it
  feeds the whole funnel.
- Don't show the ask on every visit, or to users who already joined (a click
  on any signed-in Discord surface counts as joined; real membership is
  Session 3).
- Don't stack multiple active prompts on one screen.
- Don't block the UI or delay first render waiting on the modal (or the
  widget fetch — the showcase renders nothing on failure, never a spinner).
- Don't hard-code the invite URL — use env (`NEXT_PUBLIC_DISCORD_INVITE_URL`).
- Don't use an expiring invite link.
- Don't ask before the user has seen any value. This is doubly true for
  anonymous visitors — hence passive-only surfaces for them.

---

## 6. Rollout order (shipped)

Steps 1–6 are live; the emails in step 8 remain deferred (§4).

1. **Discord server setup** (§3) — invite hygiene, widget enabled,
   onboarding, splash. Zero code, multiplies everything after it.
2. **Env + config:** `NEXT_PUBLIC_DISCORD_INVITE_URL` (and the guild id for the
   widget) wired through env + deployment config. Every Discord surface is
   gated on it.
3. **Navbar Discord icon** (§2.1) + **footer** in the root layout (§2.2) —
   every page, every visitor.
4. **The Discord ask** for signed-in users — a modal at first, since 2026-10-15 a card in the attention slot — localStorage-gated,
   PostHog-tracked (§2.4).
5. **Contextual nudges** — import/publish success, error walls, empty
   states (§2.5).
6. **Community showcase** on Discover and `/start/[id]` — widget member
   count, community attribution, "drops in Discord first" (§2.3).
7. Measure (§7), kill underperformers, A/B copy on the winners.
8. Later: move the modal "seen" flag to the user record; welcome /
   re-engagement emails (§4) once the in-app funnel is proven.

Steps 2–6 are all client-side chrome plus one cached widget fetch, with no
schema changes.

---

## 7. Analytics events to add (PostHog)

| Event | Properties | Where |
|---|---|---|
| `discord_modal_shown` | `trigger: "first_visit"\|"re_ask"`, `surface: "card"` | the ask card shows (§2.4; the name is kept from the modal era) |
| `discord_modal_joined` | `source: "modal"`, `surface: "card"` | Join click |
| `discord_modal_dismissed` | `method: "button"\|"navigation"`, `surface: "card"` (was `"backdrop"\|"escape"` for the modal) | No thanks / navigated away |
| `discord_nudge_shown` | `context: "import"\|"publish"\|"error"\|"empty_state"` | nudge mount |
| `discord_nudge_joined` | `context` (as above) | join click |
| `discord_showcase_shown` | `placement: "discover"\|"start"`, `online_count` | showcase mount |
| `discord_showcase_joined` | `placement` | join click |
| `social_link_clicked` | `platform`, `location: "nav"\|"footer"\|"settings"` | nav icon, footer, settings row |

With these we can report a single **Discord join rate per surface** and decide
what to keep, cut, or A/B test. Anonymous events back-stitch to the user on
signup (PostHog `identify` in `analytics-client.ts`), so even logged-out
showcase clicks are attributable to eventual accounts.

---

## 8. Decisions made (was "open questions")

- **Navbar:** yes — icon-only Discord mark in `AppNav` (desktop right side,
  mobile drawer row), covering both audiences in one mount.
- **Signed-in banner:** cut — redundant with the permanent nav icon; revisit
  only if the passive+active stack underperforms.
- **Anonymous visitors:** no interruptive asks ever; they get nav icon,
  footer, and the community showcase (live member count + community
  attribution) as their reason to care.
- **"Seen modal" flag:** ~~localStorage for v1~~ — **closed 2026-10-15**: on
  the user record (`user_moment`, `GET/POST /api/moments`), see §2.4.
- **Footer placement:** root layout (`src/app/layout.tsx`), so it covers
  public and authenticated pages in one mount — `(public)` has no layout file
  to extend.
- **Welcome email:** deferred; it's net-new work (no welcome email exists,
  verification off by default) — see §4.

Still open for the team:
- What's the canonical Discord invite URL / vanity (never-expiring), and the
  guild id for the widget API?
- Which secondary channels (X, Reddit, GitHub) do we list in the footer now
  vs. later?
