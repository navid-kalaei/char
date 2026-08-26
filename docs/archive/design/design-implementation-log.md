# Hi-fi design implementation log

One section per step of the `docs/design_handoff_hifi/` rollout (order per
`docs/archive/design/agent-prompt-hifi-rollout.md`): what landed, what deviates and why, what the designer
still has to answer. Deviations are also marked in code with `// DESIGN-DEVIATION:`.

---

## Step 1 — Design tokens + shared community primitives (2026-07-29)

Design doc: `Community Hi-Fi.dc.html` (§01–§05) + README §Design tokens.
Scope: tokens and the primitives every later surface consumes. Page layouts
deliberately untouched.

### Done

**Tokens (`src/app/globals.css`)** — four semantic colours + the reaction palette,
in both `:root` (light, darkened for contrast on white) and `.dark` (the doc's own
values), wired as Tailwind vars beside the existing `--online`/`--chat-quote`:

| token | dark | meaning |
| --- | --- | --- |
| `--warning` | `34 92% 62%` | irreversibility / permanence / pending — the amber `!` family |
| `--success` | `145 55% 58%` | succeeded · valid · "you were not charged" · money |
| `--remix` | `265 72% 72%` | everything remix + the AI wand |
| `--favorite` | `45 90% 60%` | the private favourite ☆ (gold square) |
| `--rx-like/-kira/-fav/-uwu/-vibe/-comfy/-glow` | per doc | one fixed hue per reaction glyph |

Grepped first: no existing token covered these. Amber/green/gold were being spelled
as Tailwind palette classes (`amber-500`, `emerald-500`) in ~40 places, all but two
of them on surfaces owned by later steps; the two in this step's scope switched
(`favorite-star.tsx` → `text-favorite`, `use-persona.tsx` → `text-success`).
`--warning` is a separate token from `--chat-quote` even though the dark values
coincide: dialogue amber is a chat-typography colour and must not move when the
irreversibility semantic does. None of the four is derived from `--primary` —
the gender themes retint the accent, and "this is permanent" must not turn teal.

**Reaction set** — `REACTION_EMOJI` re-pinned to the doc's closed 7-glyph set
`♥ ✧ ★ ✿ ♪ ☾ ✦`. The set generates the DB CHECK, so this needed
`migrations/0039_community_reaction_glyphs.sql`: the old six are mapped 1:1
(injective, so no PK collision) BEFORE the constraint swap, because
`ADD CONSTRAINT` validates existing rows. Verified on the real dev database — the
existing `❤️` row came out as `♥`. Down-migration included; `★` (new, no old
counterpart) is deleted on rollback. Labels + hues live in ONE `REACTION_META`
record beside the renderer, exhaustive over the union.

**Primitives** (all restyled in place, no forks):
- `attribution-chip.tsx` — name in link blue (`text-primary`), mono `@handle`,
  42px/34px/26px avatar steps, semibold names, mono "— no profile —".
- `reaction-bar.tsx` — pill on `bg-card` with mono count; "yours" = blue fill +
  primary ring-border; dashed 34×32 `+`; pills scroll horizontally with `+`
  pinned outside the scroller; picker is a popover on fine pointers and the
  doc's **bottom sheet with 44px targets** on coarse ones; signed-out pills dim
  and any tap still becomes the in-place sign-in prompt; per-glyph hue shows in
  the picker only (inside a pill the glyph takes the pill's colour, as in the doc).
- `irreversibility-modal.tsx` — amber `!` header mark, consequence `tone:"danger"`
  paints the ✕ lines red (the four mounts tag their permanence lines), Cancel is
  outline, the CTA renders **muted** (not translucent-blue) until agree is checked,
  and the footer stacks full-width with the CTA thumb-side on mobile.
- `tombstone.tsx` — `page` and `line` densities, dashed ⌀ on the sunken
  `--sidebar` plane, plus `tombstoneLabel()` — the doc's four labels in one switch
  (`author` / `moderation` / `account` / `hidden`, the last being
  `published_image.hidden_by_character_creator`).
- `report-modal.tsx` — quiet borderless ⋯ (44px on touch), Report reads muted red
  in the menu, ≥44px reason rows, blue selection tint + semibold label, green ✓ on
  the acknowledgement, outline Cancel, muted Submit until a reason is picked.
- `comments.tsx` / `comment-forms.tsx` — segmented neutral Top/New (the one blue
  action stays Post), composer as one card with Post inside it, signed-out composer
  = field + blue "Sign in" button, hairline-separated rows with avatar + mono
  handle + mono age, one level of replies by indent (no rail), removed comments as
  `Tombstone variant="line"`, empty state = the doc's single ✎ teaching card.

### Deviations

*(Deviations 1 and 2 were resolved in step 1.5 below — kept here for the record.)*

1. ~~**No photographic avatars in the chip or in comment rows.**~~ **Closed in
   step 1.5.**
2. ~~**The mobile modal is a full-height sheet, not a bottom-rising one.**~~
   **Closed in step 1.5** (in `ui/modal.tsx`, for all 18 of its consumers).
3. **No poster-shaped "list row" tombstone density** (forks / lineage / gallery rows
   in §04). Those lists live on surfaces owned by steps 4–5; a variant with no mount
   would be a guess about what they need. `page` + `line` ship now.
4. **The report acknowledgement is an in-place panel, not a toast.** Pre-existing
   deliberate choice (it survives long enough to be read); only the ✓ colour
   changed. Flagging it because the doc draws a toast.
5. **Reaction glyphs render with emoji presentation** (♥ ✿ ★ come out as colour
   emoji in the picker rather than as CSS-coloured text). Verified the design doc
   renders **identically** in the same browser, so this matches the reference; worth
   knowing before "final art" replaces the placeholders.

### Open questions for the designer

1. ~~Chip avatars~~ — answered by the owner: yes, the §10.2 profile avatar with
   initials as fallback. Built in step 1.5; a legacy (handle-less) creator keeps
   initials.
2. ~~"Hidden by creator" (§04's fourth label)~~ — **closed (2026-07-30 triage):
   already built** by slice 5c under decision 19 (later than this step's
   snapshot): the creator's `/c` gallery keeps the hidden tile visible as a
   dashed tombstone (⊘ ghost, "hidden" pill, "N hidden — only you see these");
   everyone else's query excludes it (`includeHidden: isOwn`). Auth + both views
   covered in `test:community-images` ("creator hide" block).
3. ~~The doc's §02 pill glyph colour~~ — **closed (2026-07-30 triage):**
   as-shipped stands — inside a pill the glyph inherits the pill's colour, the
   picker shows the per-glyph hue.
4. ~~Reaction glyph semantics~~ — **closed (2026-07-30 triage):** the
   ❤️→♥, 🔥→✦, 😂→✧, 😭→☾, 😳→✿, 👀→♪ mapping is accepted; it is already live
   via migration 0039 and rolling it back buys nothing.
5. ~~Sort/segmented ≥44px on coarse pointers only~~ — **closed (2026-07-30
   triage):** correct reading of the mobile target rule.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards` (113 route-guard +
  34 client-cleanup + community-urls + 40 migration checksums + `drizzle-kit check`),
  `npm test` (37 files / 354 tests) — all green.
- DB suites over real HTTP with the new glyph set: `test:community-social`
  (76/77 — the one failure is a **pre-existing flake**: the test builds a "foreign"
  id as `copyId.replace(/.$/,"0")`, which equals `copyId` when it already ends in
  `0`, so the route answers 409 instead of 404), `test:chat-publish` 99/99 (includes
  "page renders the reacted glyph"), `test:community-browse` 59/59.
- `npm run db:migrate` applied 0039 to the dev database and mapped the live row.
- Browser pass (own dev server on :3111 with an isolated `NEXT_DIST_DIR`; the
  running :3000 server was left alone) at 1440×900 and 390×844, signed-out and
  signed-in: Discover compact chips, `/c/[id]` chip + reaction pills + picker
  popover + favourite star (measured `rgb(245,199,61)` = `--favorite`) + report menu
  and modal (reason list, blue selection, muted→blue Submit, and the real
  **unverified-email error state**), comments (signed-out composer, signed-in
  composer card, rows, reply indent, both removal placeholders, and the ✎ empty
  state on a character with none), the publish modal desktop + mobile (muted →
  enabled CTA, red ✕ consequence lines), and the account-deletion **tombstone page**
  at `/s/[id]`.
- ~~**Not verified in the browser:** the coarse-pointer bottom-sheet picker and the
  `pointer-coarse:` 44px targets — headless Chromium can't be put into
  `(pointer: coarse)` (the CDP touch-emulation method is not on browse's allowlist).~~
  **Closed in step 2.5** by `reaction-bar.test.tsx`, which stubs `matchMedia` and
  asserts both branches. Do not re-list this as unverified.

---

## Step 1.5 — Closing step 1's deviations (2026-07-29)

Follow-up to step 1, decided by the owner after reading its report. Four items.

### 1. Real avatars in every attribution chip and comment row

`AttributionUser` (lib/community/profiles.ts) now carries `avatarUrl` — a ready
`/img/[hash]` path, provenance-verified at read by the SAME `verifiedAvatarHash`
fragment `getPublicProfile` uses. It is a URL rather than a raw hash so this file
stays the only place that knows how a profile avatar is addressed.

`Attribution["user"]` and `CommentView["author"]` gained a **required**
`avatarUrl: string | null`, which turned all eight construction sites into compile
errors until they passed it (discover, `/c` ×3, `/p` ×2, `/s` ×2 — comments come
free, they already read through `attributionUsers()`). Required, not optional: a
future mount that forgets it fails the build instead of silently rendering initials.

In the chip and the comment row the `AvatarFallback` stays **mounted underneath**
the `<AvatarImage>` — `/img/[hash]` can 404 if the object is purged between render
and paint, and a broken `<img>` leaves a hole while an underlying initials layer
just shows through. `legacy` (handle-less) creators keep initials; anonymous and
deleted keep their own marks.

**Rule 14 (EXPLAIN at scale)** — two runs against 200k-row clones, since the read
grew a correlated subquery:
- outer lookup: `Index Scan using user_pkey`, one index search per requested id
  (the plan's inner `Seq Scan` line is the tiny real `generated_image` in dev, and
  `db:explain`'s one-word verdict is a substring match on the whole plan — read the
  scan nodes, not the verdict);
- the EXISTS at 200k `generated_image` rows: `Index Scan using
  generated_image_user_created_idx`, 1 search, filtering hash + verdict.
So the cost is one index probe per rendered chip author, not per user row.

### 2. `ui/modal.tsx` is a bottom sheet on mobile

Seven of the nine design docs draw every mobile dialog as a sheet rising from the
bottom (`border-radius:20px 20px 0 0`), so the shape moved into the shared shell
rather than into one modal: `items-end`, `max-h-[92dvh]`, `rounded-t-[20px]`,
`slide-in-from-bottom` below `sm`, plus the grab handle every frame shows
(`aria-hidden` — the sheet is dismissed by ✕/Escape/backdrop, so it must not read
as a control that does nothing). From `sm` up nothing changed.

Dropped with it: the header's `paddingTop: max(1rem, env(safe-area-inset-top))`.
That existed because the sheet was forced `h-dvh` and its header sat under the
status bar; `env(safe-area-inset-top)` is a viewport constant, so on a notched
phone it would now add ~47px of dead space to a sheet that no longer touches the
top of the screen. The bottom inset padding stays — that one is real for a bottom
sheet.

All 18 `ui/modal` consumers inherit this. Verified live at 390×844 (report modal
and the persona publish modal: bottom-anchored, 20px top radius, content height
603px instead of a forced 844) and at 390×520 to force the cap — clamps to exactly
92dvh, header stays visible, the body scrolls internally, footer stays reachable.

### 3. Token sweep of the files no later step owns

24 files converted from Tailwind palette classes to the new semantics —
`amber-*` → `warning`, `emerald-*`/`green-*` → `success` — dropping the shade
number (the token *is* the shade) and collapsing every `text-x-600
dark:text-x-400` pair into one class, since the token already has light and dark
values. Notably `components/ui/status-badge.tsx`, the shared status pill, so its
`active`/`warning` variants are now semantic everywhere they render.

Three **presence** dots went to `--online` instead (`OnlineDot`, the admin user
page's "Online now", the Discord showcase's "N online") — that is the token's
stated job, and it keeps "someone is here" distinct from "this succeeded". The
`StatusBadge` `dot` stays on its variant colour, because callers use it for both
presence and liveness.

Deliberately NOT swept:
- `admin/analytics/page.tsx` — its amber/emerald/violet are a **categorical chart
  series palette**, not semantics, and there is no analytics design doc. Mapping a
  series colour onto "warning"/"success" would make the token lie.
- **all violet/purple outside remix + the AI wand** (lorebook chips, the personas
  page's lorebook chip, char-models' "reasoning" tag). The README reserves violet
  for remix and the wand; these are decorative categories, so `--remix` would be
  overloaded. Left as palette classes — see the open question below.
- `lorebooks/page.tsx`'s `TONES` map, for the same reason: it is keyed by HUE
  (`tone="emerald"`, `"sky"`, `"violet"`), so a semantic token in one slot would
  make the map lie. Left whole, with a comment saying why.
- `src/app/chat/*`, `components/memory-*`, `components/images/*`,
  `characters/[id]/images/*`, `admin/moderation/*`, `personas/upstream-offer.tsx`
  — owned by prompts 3, 6, 9 and 10, which will restyle those files wholesale.

### 4. Two process fixes

- The common preamble in `docs/archive/design/design-implementation-prompts.md` now tells every
  session to read THIS log first (previously only the final sweep did, so step 1's
  deviations and open questions never reached prompts 2–10).
- `scripts/community-social-tests.mjs` forged a "foreign" persona id as
  `copyId.replace(/.$/, "0")`, which equals `copyId` whenever the id already ends
  in `0` — a 1-in-36 false failure on an isolation assertion. Now it maps the last
  character to something it demonstrably isn't.

### Open questions added

6. **Violet outside remix/wand.** Lorebook chips and the char-models "reasoning"
   tag use violet decoratively. Either they get a *different* token (a neutral
   "category" accent), or they should stop being violet so the remix semantic stays
   unambiguous. Left untouched pending that call.
7. ~~**Chart series colours.**~~ — **closed (2026-07-30 triage):**
   `/admin/analytics` has no design doc, so it is out of the redesign's scope;
   it gets a small categorical palette whenever it is next touched.

### Verification (step 1.5)

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards`, `npm test`
  (37 files / 354 tests) — all green. `admin-user-cells.test.tsx` was updated to
  assert `bg-online` for the presence dot.
- `test:community-social` now **77/77** (was 76/77 — the flake above was the
  failure), `test:chat-fork` 71/71 — the two suites that exercise attribution and
  comment reads hardest, i.e. the ones the `avatarUrl` change could have broken.
- Browser (own server on :3111, isolated dist dir), signed-in and signed-out:
  chip avatar renders from `/img/[hash]` (200, `image/png`) on the character page
  hero, the Discover cards and a comment row; the **provenance gate** was proven
  negatively first — pointing a user at an image they don't own falls back to
  initials, and only reassigning the image made the art appear. Mobile sheet checks
  as described in §2 above.
- The temporary dev-DB rows used for those checks (a seeded comment, a borrowed
  avatar hash, a reassigned image owner) were all reverted; `comment` is empty
  again and no user has an avatar hash.

**Token sweep, browser pass (done second, after the first report admitted it was
missing).** The sweep is a class rename across 24 files, so it has exactly one
failure mode: a class that doesn't resolve renders transparent/inherited. Covered
two ways:
- **Every one of the 16 distinct class strings** the sweep emits (`text-success`,
  `text-warning`, `text-online`, `text-warning/70`, `bg-success[/10,/15,/70]`,
  `bg-warning[/10,/15,/30]`, `bg-online`, `border-success[/30,/40]`,
  `border-warning[/30,/40]`) was rendered in a live page and its computed value
  read back: `success` → `rgb(89,207,138)` = `hsl(145 55% 58%)`, `warning` →
  `rgb(247,170,69)` = `hsl(34 92% 62%)`, `online` → `rgb(51,204,107)` =
  `hsl(142 60% 50%)`, every alpha variant a real `oklab(… / α)`. No transparent
  or black fallback anywhere.
- **In context** on six pages, signed in as an admin (role granted + TOTP enrolled
  in the dev DB for the pass, then **reverted** — the account is a plain user
  again with 2FA off): `/admin` (the `active` StatusBadge + its dot + "Active"
  status), `/admin/char-models` (green catalog line, amber structured-output
  warning), `/admin/prompts` (live-version badge), `/settings` ("Admin · all
  users" amber pills), `/settings/account` (green 2FA "On" badge),
  `/personas` (green "active" badge) — plus screenshots of the last two.
- **Still not seen rendered** (their swept elements are conditional on data this
  dev DB doesn't have): the connection page's saved-key box, `/settings/billing`
  and `/admin/billing` positive-ledger rows, the import panel's failure notices,
  the archived-chat pill, the lorebook "constant" badge, char-models' missing-key
  rows, risk-review's "reviewed ✓", and the admin chat viewer's model-switch
  separator. Each uses one of the 16 strings proven above, so what is unverified
  is their composition, not whether the colour appears.
- `OnlineDot`'s `bg-online` never rendered in the pass (no row was online at the
  time); it is asserted instead by `admin-user-cells.test.tsx`.

---

## Step 2 — Navigation shell (2026-07-29)

Design doc: `Nav Hi-Fi.dc.html` — frames 2a (desktop sidebar + rail), 2b (mobile
tabs + More sheet), 4a/4c (the chat rail), 6a–6c (Discover footer), and the
IMPLEMENTATION SPEC block at the bottom.

**Starting point matters for reading this section:** the sidebar shell was built
from the *wireframes* in an earlier feature (`feat(nav): replace top bar with
collapsible sidebar + mobile tab bar shell`), and the hi-fi frames are that same
layout in real tokens. So the geometry (224px / 64px, the grouping, `.si`'s
8px-radius rows, the WORKSHOP header, 4-tab bar + sheet) already matched
pixel-for-pixel. What was left was conformance, not a rebuild — and the delta
list below is the whole of it.

### Done

**Active state is now segment-aware, and a chat lights "Chats".** `isActive` was
a bare `pathname.startsWith(href)`. Two problems: `/chat/abc` matched nothing, so
standing in a conversation left the rail with NO lit row (frame 4a lights the
conversation icon); and a bare prefix would match a sibling route that merely
starts with the same letters. It now matches on segment boundaries
(`p === href || p.startsWith(href + "/")`, `/` exact), plus an `also: string[]`
on the item for sections whose routes live elsewhere: Chats owns `/chat`, My
characters owns `/characters` (the creator and the editor). `TABS` is derived
from `PRIMARY` with one label override rather than being a second copy of the
same hrefs and prefixes. Verified live on all nine sections.

**Mobile touch targets.** The More-sheet rows, the header bell and the header
account button were 36–42px. All are ≥44px now (`SHEET_ROW` has `min-h-11`;
measured 44px for every sheet row in the browser). The mock's own sheet row is
39px — the ≥44px rule in the pack's README wins over the mock pixels.

**Tab bar + its clearance.** The bar took the design's `2px 6px 14px` padding
(measured 67.75px tall, vs the mock's 64px — our label line-height is 3px
taller). `AppFooter`'s `max-lg` clearance went 64px → 72px, because a fixed bar
taller than the reserved space puts the legal micro-footer *behind* it. Both
safe-area paddings are inline `style`, never Tailwind arbitrary values — the
`pb-[max(…,env(…))]` class is the one that Turbopack mangles into an unparseable
rule and takes the entire stylesheet down (the note already on `ui/modal.tsx`).

**The More sheet is the same sheet shape as every other one** — `rounded-t-[20px]`
+ the grab handle, matching what `ui/modal.tsx` took in step 1.5. Its three
identical row-rendering loops collapsed into one `SheetLink`.

**Rail polish** to frame 2a: 4px between icon rows (`gap-1`, collapsed only), and
the account avatar is 28px on the rail (26px inside the expanded account card).

**One brand mark, one Discord colour.** `BrandMark` (the blue "C" tile) moved to
`brand-icons.tsx` and is now used by the logged-out `PublicHeader` and the footer
too — both drew a *different* mark (a gradient tile with a `MessagesSquare`
glyph) than the three signed-in shells. It went into `brand-icons.tsx` rather
than being exported from `app-nav.tsx` deliberately: `app-nav` is `"use client"`,
so importing it into the logged-out chrome would drag the whole client-side nav
into the landing page's bundle. Alongside it, the last hard-coded Discord hexes
in the shell (`#5865F2` / `#7984f5` / `#a5aef9` in `PublicHeader`, `AppFooter`
and the Discover Discord card) became the `--discord` token — the sidebar row was
already on it, so the chrome was two colours for one brand.

**IMPLEMENTATION SPEC conformance** (the behavioural contracts):
- §9 "Clear messages is REMOVED, also delete `clearCurrent()`" — **already gone**;
  a repo-wide grep for `clearCurrent` / "Clear messages" returns nothing. Nothing
  to do, recorded because the spec asks for it.
- §9 menu label → "Download chat (.jsonl)" (the `.jsonl` moved out of the
  sub-line, which now just says "SillyTavern-compatible").
- §7 no back button on desktop chat / §8 no message counts or "auto-saves" text —
  both already true; the desktop header is title chip · persona · context ·
  memory · ⋯ and nothing else. Verified in the browser, not just by reading.

**The three mounts.** Checked each explicitly. `(app)/layout.tsx`,
`public-shell.tsx` and `chat/layout.tsx` needed **no edit**: every change in this
step is inside `AppNav` itself (or `AppFooter`, which the root layout owns), and
the three mounts differ only in the props they resolve and `variant="rail"` on
chat. All three were exercised at runtime — an `(app)` page (`/personas`), a
`PublicShell` page (Discover signed-in AND signed-out), and the chat rail.

### Deviations

1. **The sidebar carries four entries the mock doesn't draw** — Gallery,
   Favorites, Notifications, Admin. They are live surfaces (community slices
   6a–6c, 8) drawn in the *other* hi-fi docs; the nav frame predates them.
   Removing them to match 2a would delete navigation to shipped features. They
   sit in the group 2a's ordering implies (browse beside Discover, chrome in the
   bottom cluster) rather than opening a fourth group. `// DESIGN-DEVIATION:` on
   the `AppNav` docblock.
2. **The ⋯ chat menu keeps Publish chat… / Manage story… / View public page**,
   which SPEC §9's five-item list omits. Chat publishing (slice 4a) shipped after
   the pack was drawn and the ⋯ menu is its only door. `// DESIGN-DEVIATION:` on
   `chat-menu.tsx`.
3. **The More sheet keeps its leading icons**; the mock draws text-only rows even
   though they are the same `.si` primitive the icon-bearing sidebar rows use.
   Read as shorthand in the mock rather than an instruction to strip them.
4. **The chat rail is 64px, not frame 4a's 52px.** 4a is an abbreviated sketch of
   the rail (three icons, no divider); 2a is the real thing and the README says
   64px. One rail, one width.
5. **`AppFooter`'s mobile clearance is 72px, not the bar's exact height.** Over
   -reserving costs invisible blank space under the last line; under-reserving
   hides it. Re-measure if the bar's padding or label size changes (comment says
   so on both sides).

### Open questions for the designer

8. ~~**Where do Gallery / Favorites / Notifications belong in 2a's grouping?**~~
   **Closed by default** — deviation 1's placement stands (browse beside
   Discover, chrome in the bottom cluster). Reversible in ~5 lines if the pack
   ever grows a frame that says otherwise.
9. ~~**The mock's 14px tab-bar bottom pad**~~ — **closed**: read as a
   home-indicator allowance and implemented as
   `max(14px, env(safe-area-inset-bottom))` (14px on Android/desktop, 34px on a
   notched iPhone). Implementation detail, not a design question.
10. ~~**Frame 4a draws a 52px rail with a home icon, 2a a 64px rail with a
    compass.**~~ — **closed in step 2.5**: 4a is NOT shorthand, and 2a draws no
    rail at all. See step 2.5 item 3 below. Adopting 4a's rail is step 3's call
    (it changes what is reachable from a chat, not just a width); the shipped
    64px stands until then.

### Decisions taken after step 2 (owner, 2026-07-29)

Reviewing the accumulated list, four questions were orphaned — no later prompt
owns their surface, so they would never have closed on their own. Answered:

- **Q4 (reaction glyph mapping): keep as shipped.** The closed 7-glyph set and
  migration 0039's ❤️→♥ / 🔥→✦ / 😂→✧ / 😭→☾ / 😳→✿ / 👀→♪ pairings stand. No
  second migration. Question closed.
- **Q6 (violet outside remix + wand): recoloured, done in this step.** Violet now
  means remix-or-wand and nothing else:
  - `personas/page.tsx`'s "published · vN" chip → **primary blue**, because the
    README names "Published" badges as one of blue's jobs — not a neutral;
  - `lorebooks/page.tsx`'s persona chip → a new `neutral` tone
    (`bg-secondary text-foreground`), still legibly distinct from the dim
    `muted` "Unlinked" chip beside it. The `violet` key is gone from `TONES`;
  - `admin/char-models`' "reasoning" capability tag → `text-muted-foreground`.
  Question closed. **Verified in the browser** by seeding the two states this dev
  DB lacked (a lorebook whose `persona.lorebook` ref resolves to it, and a
  `published_persona` row) and reading the computed colours back: the lorebook
  persona chip is `rgb(29,33,42)` on `rgb(232,234,237)` = `--secondary` on
  `--foreground`, the "published · v2" chip is `rgb(60,131,246)` = `--primary`.
  Both seeded rows were deleted afterwards. `/admin/char-models` is behind
  admin + 2FA (a TOTP-forging dance to reach), so that one tag is asserted by a
  new case in `char-models-view.test.tsx` instead — it renders a `reasoning:true`
  model and checks the tag carries `text-muted-foreground` and no purple/violet
  class. The temporary admin+2FA grant used while attempting that route was
  reverted (the account is a plain user with 2FA off again).
- **Q7 (admin analytics chart series): out of scope, left as-is.** `/admin/analytics`
  is an internal tool with no design doc; its amber/emerald/violet stay arbitrary
  series colours rather than being forced onto semantics. Question closed as
  deliberately excluded — the final sweep should not flag it.
- **Q2 (the "hidden by creator" tombstone): tombstone visible to the CREATOR
  only.** A published image the character's creator hides keeps its slot as a
  dashed ⌀ "hidden by creator" tombstone in the creator's own management view,
  with a way to unhide; for everyone else the slot is simply absent. **Not built
  here** — `/c/[id]`'s gallery is step 4's surface; this is the answer step 4
  should implement, and it is why `tombstoneLabel()`'s fourth label exists.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards`, `npm run
  test:route-guard` (113), `npm run test:client-cleanup` (34), `npm test`
  (37 files / 354 tests) — all green.
- **Browser pass** against the running dev server on **:3001** (the project's
  own `next dev --webpack`; it was left running and untouched — note that :3000
  on this machine is a different project). Signed in as a throwaway
  `nav-qa-step2@local.dev` created through the real signup → onboarding →
  handle flow.
  - **Desktop 1440×900:** expanded sidebar side-by-side with frame 2a rendered
    from the doc itself (`file://` + its `support.js`) — same brand row, same
    active pill, same WORKSHOP header, same row rhythm; collapsed rail measured
    exactly `64px`; **active state walked across nine routes** — `/`, `/chats`,
    `/library`, `/personas`, `/lorebooks`, `/import`, `/favorites`, `/inbox`,
    `/settings` each light exactly one row, and `/characters/new` lights "My
    characters" (the new `also` prefix).
  - **Chat rail:** `/chat/[id]` renders the 64px rail with **"Chats" lit** (the
    bug this step fixed), no desktop back button, no message-count text. The ⋯
    menu's live contents read back as: Connection & model… · Edit character ·
    Rename chat · Download chat (.jsonl) · Publish chat… · Delete chat.
  - **Mobile 390×844:** bottom bar (Discover lit), More sheet (20px radius, grab
    handle, every row measured **44px**), "More" lit blue while standing on
    `/personas`, the signed-in micro-footer (6c) sitting clear above the bar, and
    the chat page with **zero** fixed navs and the rail `display:none`.
  - **Signed out:** `PublicHeader` with the blue "C" mark and the tokenised
    Discord button, and the full 6a footer (brand blurb, Explore/Create/Community,
    18+ strip, © + Terms) — the state that proves the footer's auth branch.
- ~~**Not verified in the browser:** the Gallery entry (its launch flag + 24-image
  volume gate are off in this dev DB, so `showGallery` is false — the code path
  is the same `SidebarLink`/`SheetLink` as Favorites, which was verified), the
  Discord *count* badge in the sidebar and sheet (the widget returns null here,
  so only the no-count branch rendered), and the unread bell badge (no
  notifications). Coarse-pointer behaviour is still unverifiable headlessly, as
  in step 1.~~ **All closed in step 2.5** — see that section for the computed
  values read back off each one.
- **Dev-DB residue:** the throwaway `nav-qa-step2@local.dev` user (handle
  `navqastep2`, one character added to its library by the `/start` flow) is still
  in the dev database. Later sessions should reuse it rather than signing up again.

### Gaps carried out of step 2 → owned by prompt 2.5

> **All five closed — see "Step 2.5" below.** The list is kept for the record.

The unverified list above is not "we ran out of time" — each item needs data this
dev database doesn't have, or a harness capability `/browse` lacks. They are
collected into **Prompt 2.5** in `docs/archive/design/design-implementation-prompts.md`, to run
BEFORE step 3, with a pass criterion each:

1. The three nav states that never rendered — Gallery entry, Discord online
   count, unread bell badge — each seeded, read back, then un-seeded.
2. **A possible bug, spotted and deferred:** on the desktop chat page the left
   `PortraitPanel` painted its scrim, name and tags but no image, while the SAME
   `avatarPath` rendered fine in the mobile art header. Could be the fade-in vs
   the screenshot, could be real (`fade-in-image.tsx` recently took a
   cached-image fix). Step 2 didn't chase it — chat internals are step 3's — but
   it should be diagnosed before step 3 restyles around it.
3. Open question 10 (52px vs 64px rail), which otherwise falls to step 3.
4. A **drift guard** for the two numbers that must agree: `AppNav`'s fixed tab-bar
   height and `AppFooter`'s `max-lg` clearance. Today nothing fails if one moves
   and the bar starts covering the legal micro-footer (fragility rule 3).
5. The `pointer-coarse:` 44px rules from steps 1 and 2, still unverifiable
   headlessly — to be closed by assertion so later sessions stop re-listing them.

---

## Step 2.5 — Closing step 2's unverified list (2026-07-29)

A verify-and-fix pass, not a restyle. Step 2's "Not verified in the browser"
list is rewritten here item by item. **All five items closed.** Two produced a
code change (both tests, no product code); three are evidence-only.

The whole pass ran against a **separate** dev server on **:3011** with an
isolated `NEXT_DIST_DIR=.next-qa25` and two QA-only env values
(`CHAR_GALLERY=1`, `DISCORD_GUILD_ID=<a public guild whose widget is enabled>`).
The project's own `next dev --webpack -p 3001` was left running and untouched.
Signed in as the reusable `nav-qa-step2@local.dev` account. The QA server was
stopped afterwards, `.next-qa25` deleted and the `tsconfig.json` include it
appends reverted.

### 1. The three nav states that had never rendered — all three now have

Seeded in Postgres, rendered, read back as **computed** values, then deleted.

**a. Gallery entry (`galleryNavVisible()`).** The real predicate is
`galleryEnabled()` (the `CHAR_GALLERY` truthy-env launch flag) **AND**
`GALLERY_NAV_MIN_IMAGES = 24` live `published_image` rows — implemented as an
`OFFSET 23 LIMIT 1` existence probe, so the boundary is "the 24th row exists",
not "≥ 24". Seeded 24 rows; with the flag on:

- **Expanded sidebar (1440×900)** — `nav` link order read back as
  `/` · **`/gallery`** · `/chats` · `/library` · `/favorites` · WORKSHOP · … , i.e.
  the entry lands **directly after Discover**, as `primaryItems` intends.
- **Collapsed rail** — sidebar computed `width: 64px`, the Gallery icon present
  with `title="Gallery"` and no visible label.
- **Mobile More sheet (390×844)** — a `Gallery` row, computed height **44px**.
- **Lit on `/gallery`** — `aria-current="page"` and computed background
  `rgb(38,43,54)` = `--accent`, in both the expanded sidebar and the rail.
- **Disappears when the gate goes false** — deleting ONE of the 24 rows (23 live)
  removed the entry from the sidebar link list on the next render. That also
  pins the threshold: 24 shows it, 23 does not.

All 24 rows deleted afterwards; `SELECT count(*) FROM published_image` = **0**,
and the entry is gone again.

**b. Discord online count.** `getDiscordOnlineCount()` returns null here for a
concrete reason worth recording: `.env.local` already carries the real
`DISCORD_GUILD_ID`, and `https://discord.com/api/guilds/<id>/widget.json`
answers **403 `{"message":"Widget Disabled","code":50004}`** — the server widget
is off in Discord's settings, so the `!res.ok → null` branch is the only one that
can ever run against the real guild. Forcing a number therefore needed no source
edit and no stub: the QA server was pointed at a public guild that *does* have
its widget enabled, which exercises the real fetch → parse → `ONLINE_FLOOR` path.

- **Expanded sidebar row** reads `Discord 34,717`, the dot computed
  `background-color: rgb(51,204,107)` = `--online` (dark: `142 60% 50%`), 6×6px.
- **Collapsed rail** shows the corner dot only:
  `absolute right-1 top-1 … bg-online ring-[1.5px] ring-sidebar`, same computed
  colour.
- **More sheet row** reads `Discord … 34,717 online` with the same dot.

Also confirms the `toLocaleString()` thousands separator, which the no-count
branch could never show.

**c. Unread bell badge.** Seeded 12 unread `notification` rows for the QA user
(deliberately >9, to hit the cap) and checked the badge **before** opening
`/inbox`:

- **Sidebar row** — text `Notifications` + pill `9+`, pill background computed
  `rgb(60,131,246)` = `--primary`; `aria-label="Notifications, 12 unread"` (the
  label carries the true count, the pill carries the capped one).
- **Collapsed rail** — the primary-coloured corner dot, `bg-primary` →
  `rgb(60,131,246)`.
- **Mobile header** — numeric badge `9+`, `--primary`, 20.8×15px.

Rows deleted; the same probe then reads `aria-label="Notifications"` with no
badge element. (`SELECT count(*) … WHERE id LIKE 'step25note%'` = 0. The 12
`notification` rows still in the dev DB belong to *other* test users and predate
this pass.)

### 2. The desktop portrait art — a screenshot-timing artifact, not a bug

**Diagnosis: false alarm, but with a real transient behind it.** No code change.

Probed the desktop `PortraitPanel` on `/chat/[characterId]` at 1440×900. The
image is there and correct: `src=/api/avatar/…`, `naturalWidth 832`,
`complete: true`, computed `opacity: 1`, box 339×900 — the art paints. (Captured
as a screenshot during the pass; not committed, same as steps 1 and 2.)

What step 2 caught is reproducible, and it is not desktop-specific. Sampling the
fade immediately after a reload:

| moment | `opacity` | `complete` | skeleton |
|---|---|---|---|
| right after reload (pre-hydration) | `0` | `true` | showing |
| after `networkidle` | `1` | `true` | gone |

So there is a window in which the image is fully decoded but still painted at
`opacity: 0` under a pulsing skeleton, because `FadeInImage` only clears
`loaded` on the client (`onLoad`, or the mount effect's `complete` re-check —
the cached-image fix). Server HTML paints the scrim, name and tags at full
opacity immediately, which is exactly the "scrim and tags but no image" shape
that was reported.

**The same probe at 390×844 gives the identical `opacity: 0 → 1`** on the mobile
art header. The two headers behave the same; step 2's desktop shot simply landed
inside that window (the `/chat/[id]` route had just cold-compiled — 7.5 s), and
the mobile shot was taken later against a warm bundle. There is no desktop-only
defect and nothing in the panel to fix.

Noted but deliberately NOT changed: the pre-hydration skeleton-over-a-loaded-image
window is real, and shortening it means changing `fade-in-image.tsx`, a primitive
shared with Discover — bigger than a one-line class change, and the panel is
step 3's surface. In production (small bundle, warm cache) the window is
hydration-length, i.e. the flash the component exists to prevent, moved earlier.

### 3. Open question 10 — settled: 4a is not shorthand, and 2a draws no rail

Both frames opened from `Nav Hi-Fi.dc.html` in the browser and measured.

- **Frame 2a** ("Desktop — left sidebar, grouped by daily use / workshop /
  account") draws **only the expanded 224px sidebar**. It has the collapse
  toggle in the brand row but **never draws the collapsed state**. The step-2
  question's premise ("2a draws a 64px rail with a compass") is wrong.
- The string `64px` appears **nowhere** in the doc as a rail width. The only
  source for it is the pack's `README.md` prose: "desktop sidebar (224px,
  collapsible to 64px rail)". So 64px describes the collapsed *sidebar*, and it
  is prose, not a frame.
- **Frame 4a** ("Desktop — icon rail · portrait panel · clean chat column") draws
  the chat rail with an **explicit inline `width: 52px`**, and a deliberately
  reduced set: brand tile · home · chats (lit) · characters · account avatar.
  No divider, no WORKSHOP group, no bell / Discord / Settings.
- The IMPLEMENTATION SPEC block says nothing about either width. Its only
  rail-adjacent line is "No back button on desktop (icon rail + title dropdown
  cover navigation)".

**Answer: the design really does specify a narrower, shorter chat rail — 52px,
five items — that is NOT the collapsed sidebar.** Step 2's deviation 4 ("4a is
an abbreviated sketch") is withdrawn: an explicit CSS width plus a different
icon set is a decision, not shorthand.

**Not implemented here, by instruction.** Adopting it is not a width change: it
would drop Personas, Lorebooks, Import, Favorites, Notifications and Settings out
of reach from inside a chat, which is a product call on the surface **step 3
owns**. The shipped rail stays 64px with the full item list until step 3 rules.
Question 10 is closed as *answered*; the open decision is now step 3's.

### 4. Drift guard for the tab bar vs its clearance — added, proven red

`src/components/tab-bar-clearance.test.ts` (vitest, runs under `npm test`).

`AppNav`'s fixed mobile bar and `AppFooter`'s `max-lg:pb-[calc(72px+env(…))]`
are two literals in two files with nothing tying them together; if the bar grows
past the clearance, the legal micro-footer renders behind it and no check fails.

Rule 3 prefers deriving one from the other, and that is not available here: the
footer's clearance is a **Tailwind arbitrary value**, resolved by scanning source
literals, so it cannot read a JS constant or an inline style (and an inline style
cannot be `max-lg`-scoped anyway); and the bar's height is content-derived, which
jsdom cannot lay out. So it takes rule 3's other sanctioned form — a drift-guard
test that pins **both** sides to one measured number, `TAB_BAR_PX = 68` (measured
67.75px at 390×844, rounded up), with the derivation spelled out in the file:

1. the bar still has the exact padding/row literals 68px was measured from
   (`pt-0.5`, `max(14px, env(safe-area-inset-bottom))`, and the tab row's
   `min-h-11 … gap-[3px] pb-1 pt-2 text-[10.5px]`);
2. every `max-lg` clearance literal in `AppFooter` is **≥ `TAB_BAR_PX`**;
3. the number of clearance literals equals the number of `<footer>` elements, so
   a third footer branch that forgets the padding also fails.

**Proven by editing one side at a time and reverting:**

| edit | result |
|---|---|
| footer `72px` → `60px` (footer alone) | ✗ `footer clearance 60px < tab bar 68px — the legal micro-footer would sit behind the bar` |
| bar bottom pad `14px` → `22px` (nav alone) | ✗ `the tab bar still has the padding/row box TAB_BAR_PX was measured from` |
| both reverted | ✓ 3 passed |

Side finding, logged not fixed: frame **6c** spells the clearance
`max-lg:pb-[calc(64px+safe-area)]`. We ship 72px — step 2's deviation 5, taken
because our bar measures 67.75px, taller than the mock's 64px (our label
line-height). The guard now makes that deviation load-bearing instead of a
comment.

### 5. Coarse-pointer targets — closed by test

`src/components/community/reaction-bar.test.tsx` (2 cases).

The list needed splitting, because the two halves are different kinds of thing:

- **Step 2's More-sheet rows are not pointer-gated at all.** `SHEET_ROW` carries
  `min-h-11` unconditionally, and step 2 measured every row at 44px in the
  browser. Nothing was outstanding here; it should not have been on the list.
  Re-confirmed at 44px in this pass's mobile probe (item 1).
- **Step 1's reaction picker is a genuine `(pointer: coarse)` branch** — and a
  *behavioural* one (`useCoarsePointer()` → a portalled bottom sheet vs an
  anchored popover), not a CSS variant, which is precisely why headless Chromium
  couldn't reach it and why jsdom can. The test stubs `matchMedia` and asserts
  both branches:
  - coarse → `role="dialog"` named "React", no `role="menu"`, all 7 glyphs carry
    `size-11` (44px);
  - fine → `role="menu"` with 7 `menuitem`s at `h-8 w-8`, no dialog.

Class-level rather than pixel-level, stated as such in the file: jsdom has no
layout, so the token → pixel mapping is Tailwind's to guarantee. **Later sessions
should stop listing coarse-pointer targets as unverified.**

### Verification (step 2.5)

- `npx tsc --noEmit`, `npm run lint`, `npm run test:client-cleanup` (34),
  `npm run test:route-guard` (113), `npm test` (**39 files / 360 tests**, up from
  37/354 — the two new suites) — all green.
- The drift guard was proven to fail on a one-sided edit to each side, then
  reverted; `git diff` on `app-nav.tsx` / `app-footer.tsx` is empty.
- Browser evidence captured during the pass (screenshots not committed, as in
  steps 1 and 2): the expanded sidebar with all three states at once, the 64px
  rail lit on `/gallery`, the mobile More sheet, the desktop chat with its
  portrait art, and frames 2a / 4a rendered from the design doc itself.

### Dev-DB and machine residue

- Every seeded row deleted and the deletion verified by count (24 images, 12
  notifications → 0).
- The QA dev server on :3011 stopped, `.next-qa25` removed, `tsconfig.json`
  reverted. The user's :3001 server was never touched.
- `nav-qa-step2@local.dev` / `NavQaStep2!2026` (handle `@navqastep2`) stays —
  it is the reusable browser-pass account. Its one character
  (`8ed6b222847f654784ce6449af61b8c9`) has a chat, reachable at
  `/chat/8ed6b222847f654784ce6449af61b8c9`. **Note for later passes:**
  `/chat/[id]` takes a **character** id, not a chat id.

### Nothing left open from step 2

All five items are closed. Two things were *found* and deliberately deferred,
both to step 3, both recorded above rather than silently dropped:

1. the pre-hydration skeleton window in `fade-in-image.tsx` (item 2);
2. the 52px / five-item chat rail that frame 4a really does specify (item 3).

---

## Step 3 — Chat page internals (2026-07-30)

Design doc: `Nav Hi-Fi.dc.html` frames 4a–4f, 5b, 10a–10c, 11a–11b + the
IMPLEMENTATION SPEC block. The chat-room layout (rail · portrait · column) had
already shipped from the wireframes, so most of the *geometry* matched; this
step is the message treatment, the revised memory drawer, the net-new gallery
panel, the leftover token sweep, and the frame-4a rail decision.

### Delta list (written before coding; ✓ = was already conformant)

- **5b/4a message treatment**: character narration must render *italic* in
  `--chat-body` with `*em*` attributions dimmer (`--chat-em`) and dialogue
  upright amber (`--chat-quote`); user pill must be plain (no quote-amber, no
  italic). Swipe pill ✓, hover bar ✓, name/timestamp row ✓, thread line ✓.
- **4c mobile scale**: avatar 24px, name 11.5px, body 12.5/1.6, char row 92% /
  user pill 72% (desktop 30px / 13px / 13.5px/1.7 / 88% / 78% ✓).
- **4b notices**: credit + truncation notices on raw `amber-*` → `--warning`;
  action links inside notices/error banner blue, not tint-colored. Copy ✓.
- **4b sheet/popovers**: character sheet ✓ (allowlist, sections, footer,
  lightbox §3), persona popover ✓, history dropdown ✓, connection switcher ✓,
  ⋯ menu ✓ (step 2).
- **4e/4f memory drawer**: Scene → tinted primary card with present chips;
  new PINNED group ("always sent"); Cast open / Places / Facts collapsed with
  counts; row actions pin·edit·⋯ on hover, long-press sheet on touch; lore
  demoted to ONE collapsed footer row; "update now" a quiet footer link;
  paused/backfill notices under the footer; desktop panel below the header
  with NO scrim; mobile full-screen with ✕ leading; ⌕ once big.
- **10a–10c/11a–11b gallery**: ▤ count chip on portrait + mobile art header;
  panel in the memory slot (one open at a time); Character/Yours segments with
  counts; ✨ Generate first cell of Yours; lightbox with counter/arrows/Esc/
  ← →/swipe, provenance chip, single bottom pill, ⋯ (Download · Regenerate
  like this · Delete image) with red-only-on-confirm.
- **4a rail**: 52px, five items (see step 2.5 item 3).

### Done

**Messages (`message-content.tsx`, `message-row.tsx`, `globals.css`).**
`MessageContent` is now variant-aware: the character variant wraps quotes AND
sets the root `italic text-chat-body` (dark `--chat-body` re-tuned 92%→88%, the
doc's narration value), with `not-italic` resets on `q`/`code`/`pre`; the user
variant skips quote-wrapping entirely, so the pill is plain `--chat-user-fg` —
5b's "two visual systems". Message rows took the 4c mobile scale as responsive
classes (24px avatar / 11.5px name / 12.5px body / 92%–72% widths below `lg`).
Verified in the browser: narration `rgb(220,223,229)` = `hsl(220 14% 88%)`
italic, em `rgb(144,150,162)` = `--chat-em`.

**Notices + token sweep (the files steps 1.5 left to this step).**
`chat-credit-notice` and `chat-truncation-notice` → `warning` tokens
(`border-warning/30 bg-warning/10 text-warning`, dashed variant `/5`);
`chat-header.tsx`'s lore-error dot → `bg-warning`; `memory-drawer`'s paused
notice → warning tokens. Action links inside the truncation notice and the
error banner are now `text-primary` (4b draws them blue — red/amber stays on
the state, blue on the way forward). Verified live: notice text
`rgb(247,170,69)`, links `rgb(60,131,246)`.

**Memory drawer rewritten to 4e/4f** (`memory-drawer.tsx`). New order: Scene
(primary-tinted card, present chips inline, green `--online` presence), Pinned
(compact, gold-`--warning` pin), Cast open / Places / Facts collapsed with
counts + chevrons, then a footer: authored lore as ONE collapsed row
(book name · N, from the character ▸ → expands to the old read-only book
list + "Manage in editor →"), "Updates as you chat · update now" as a text
link, and the paused/backfill notices inline under it. Row actions collapsed
to pin · edit · ⋯ (⋯ = Save as character on cast + Forget, red) revealed on
hover; pin stays visible when pinned (it's a state). Touch: a long-press
bottom sheet (44px rows, destructive last) — the shared `useLongPress` hook
was extracted out of `message-row.tsx` into `lib/hooks/use-long-press.ts` for
it (dedupe, not a fork). ⌕ appears at ≥8 entries and filters all sections.
Desktop is now an in-column panel **below the header with no scrim** (the
chat stays readable; the memory button stays visible as the toggle); mobile
is a full-height sheet with ✕ leading. Cast presence chips renamed
present/away → **here/away** (4e's labels) and recolored to `--online`.

**Gallery panel + lightbox — the net-new surface** (`gallery-panel.tsx` +
optional-prop extensions to `ui/image-lightbox.tsx`). Entry is the ▤ count
chip on the desktop portrait (a sibling button — the portrait still opens the
sheet) and in the mobile art-header control row. The panel takes the memory
slot (chat-panel now holds ONE `openPanel` state, so memory and gallery are
mutually exclusive, per 10a). Segments per 11a with counts in the labels:
**Character** = the card art (see deviation 2), **Yours** = the viewer's own
generations for this lineage via the EXISTING `GET /api/images` — no new API
surface, no schema change. ✨ Generate (violet, `--remix`) is the first cell
of Yours and deep-links to the studio. Tiles: 3-up 3/4, active portrait
ringed `--primary` + "in chat", hover → "Use as portrait". The shared
`ImageLightbox` gained optional `nav` (counter + ‹ › arrows on fine pointers,
← → keys, horizontal swipe-between when unzoomed), `badge` (the violet
"✨ yours · private" provenance chip), `action` (the single bottom pill) and
`topExtra` (the ⋯ menu: Download · Regenerate like this · Delete image — grey
in the menu, red only on the ConfirmDialog). "Use as chat portrait" is
SESSION-ONLY state (10a's caption wins over the t10 note's per-chat pointer):
it swaps the portrait/art-header art, resets on chat switch and reload.
A failed image-list load is its own state (rule 13): the chip drops its count
(never shows a fake "1") and the panel renders retry, not an empty grid.
Segment choice is remembered per character in localStorage (validated against
the closed set on read).

**Frame 4a rail — open question 10 CLOSED: adopted.** `AppNav`'s
`variant="rail"` now renders frame 4a exactly: **52px**, brand · Discover ·
Chats · My characters · account, `gap-1.5`, nothing else — it is no longer
the collapsed 64px sidebar. Chat is an immersion surface and every dropped
destination is one hop away. `chat/layout.tsx` stopped fetching the bell
count, Discord widget and gallery gate (the rail no longer renders them) —
two DB reads and one HTTP call off every chat page load. The full sidebar and
its collapsed state are untouched, as is the tab-bar drift guard.

**44px touch targets** on the mobile art-header controls (back, memory, ⋯,
context ⓘ, gallery chip) via `pointer-coarse:` sizing — the mock draws them
smaller; the README's ≥44px rule wins (step 2's precedent).

### Deviations (each with `// DESIGN-DEVIATION:` in code or rationale here)

1. **Desktop hover bar keeps icon-only Hide-from-story + Delete-from-here**
   after 4a's four labeled actions. The mock's bar shows only
   regenerate/edit/continue/remember; those two live in the mobile sheet
   (4b) but desktop has no long-press, so removing them would orphan the
   actions on fine pointers. (Pre-existing; unchanged.)
2. **The gallery's Character segment holds exactly the card art.** Frame 10's
   `character_image` table (multiple shipped images, sort order) is data the
   doc itself marks net-new and it has never shipped; inventing the schema is
   outside a visual step. The segment structure, copy and actions are per
   11a; the count is honest (1). When character_image plumbing lands, the
   panel only needs its list swapped in.
3. **✨ Generate deep-links to the image studio** instead of generating
   in-panel. Generation (money states, wand, refusals) lives in the studio
   (slice 2b/2c); duplicating it inside a 320px panel would fork that surface.
   Same for ⋯ "Regenerate like this" → studio with prompt+model prefilled
   (the library's existing reuse pattern).
4. **No provenance chip on the card-art image in the lightbox.** 11b's chip
   for character images is "by @creator" — a private character has no
   publisher handle to attribute. Yours images carry the violet chip as drawn.
5. **Mobile grid delete stays behind the lightbox ⋯** (one code path);
   11a's "long-press for delete" on grid tiles is not a second gesture. The
   confirm step is the red moment either way.
6. **The drawer's lore row is muted, not the mock's violet ▤** — owner ruling
   on open question 6 (violet = remix + wand only) postdates the mock.
7. **"Save as character" keeps its name** in the row ⋯/long-press sheet;
   4f labels it "⤴ Save to a lorebook", but the shipped promote action
   creates a library character, and relabeling it would lie. Flagged for the
   designer (open question 11 below).
8. **Pinned entries also stay listed in their home sections.** The mock's
   PINNED group shows a fact that plausibly also counts toward FACTS · 5; one
   list has to be authoritative, so Pinned is a compact index (name + gold
   pin), not a move.
9. **The header keeps the context ⓘ button** (real feature: token meter);
   frames 4a/10a draw only persona · memory · ⋯. Removing a live control is
   not a visual change.
10. **The persona chip stays mock-sized on touch** (its popover rows are
    44px). Growing the pill itself to 44px tall would dwarf the art-header
    row; same reading as step 1's reaction pills.

### Open questions for the designer

11. ~~4f's long-press sheet: lorebook-save vs promote~~ — **closed (2026-07-30
    owner ruling):** promote-to-library is the intended action; the mock's
    lorebook wording was a drafting slip. No lorebook-save feature.
12. ~~The drawer header's ⋯ in 4e/4f~~ — **closed (2026-07-30 triage):** it
    stays unbuilt until the design defines its contents; a menu with nothing in
    it earns nothing.
13. ~~The "scroll for N more" mid-grid hint~~ — **closed (2026-07-30 triage):**
    dropped stands — the panels genuinely scroll.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm test` (**39 files / 361 tests** —
  memory-drawer.test rewritten for the 4e structure + a new coarse-pointer
  long-press-sheet case; client-cleanup guard now tracks 36 effects),
  `npm run test:guards`, `npm run test:chat-store` (24 — the swipes/actions
  DB suite) — all green.
- **Browser pass** (own server on **:3013**, `NEXT_DIST_DIR=.next-qa3`,
  `CHAR_FAKE_INFERENCE=1`; no other dev server was running). Signed in as the
  reusable `nav-qa-step2@local.dev`, desktop 1440×900 + mobile 390×844:
  - **Rail**: computed 52px, exactly `/` · `/chats` · `/library` + brand +
    account, Chats lit in a chat.
  - **Messages**: italic narration/em/quote computed values above; swipe pill
    on the LAST reply only (the greeting lost its counter once a real reply
    landed); hover bar reveals on hover; ‹ › past the newest alternate
    **immediately** streamed a new generation (counter 1/1 → 2/2, no second
    click) with the fake-inference seam + a temporarily seeded wallet.
  - **States**: fresh-chat warm credit notice (warning tokens, blue links);
    real 402 → red error banner with blue Try again / Add funds / Connect
    links; "Try again" regenerated in place after topping the wallet up.
  - **Memory drawer** desktop: panel x=1110 w=330 y=57 (below the header),
    `scrim:false`, Scene teaching card, Cast open with count, footer
    "Updates as you chat · update now"; Esc closes. Mobile: full-screen
    0,0,390,844 with ✕ leading.
  - **Gallery**: chip "▤ 3" → panel; segments "Character 1 / Yours 2";
    card-art tile ringed + "in chat"; Generate cell (violet) linking to the
    studio; lightbox counter 1/2 → 2/2 via arrow, wrap-around via →,
    Esc closes lightbox but not the panel; ⋯ menu (Download with `download`
    attr, Regenerate like this with prompt+model in the URL, Delete);
    ConfirmDialog with red confirm (`rgb(224,82,82)`) — confirmed delete
    removed the row end-to-end and the panel refreshed to "Yours 1" / chip
    "2 images". "Use as chat portrait" swapped the portrait to `/img/…` and
    moved the "in chat" ring; a reload restored the card art (session-only
    proven). Segment memory survived the reload (localStorage).
- **Not verified in the browser** (each covered another way): the truncation
  notice never triggered (needs an oversized turn — its change is classes
  only, same warning strings proven in step 1.5); the drawer's paused/backfill
  notices (states absent in this dev DB; warning classes proven); ⌕ search
  (needs ≥8 entries; trivial client filter); touch gestures — message/drawer
  long-press, horizontal swipe, pinch, swipe-dismiss — headless Chromium
  can't emulate coarse pointers (step 1/2.5 finding), so the NEW drawer sheet
  is pinned by a jsdom coarse-pointer test and the message-row/lightbox
  gesture code is unchanged apart from the additive horizontal-nav branch,
  which only arms when `nav` is passed.
- **Dev-DB residue, seeded and reverted**: one borrowed `generated_image`
  (3d67a308…) was temporarily reassigned to the QA user and is back on its
  original owner/lineage (verified by SELECT); the `step3qa-copy2` duplicate
  row was deleted through the product's own delete flow (count 0); the
  seeded wallet + its ledger/reserve/usage rows are deleted (counts 0 each).
  The QA chat legitimately gained two turns and a title from the streaming
  test — left in place as fixture data. QA server stopped, `.next-qa3`
  removed, `tsconfig.json` reverted.

---

## Step 4 — The character page `/c/[id]` (2026-07-30)

Design doc: `Character Page Hi-Fi.dc.html` §01–§07 — the anchor surface. The
full 57-item mock-vs-current delta list was written before any edit (working
method rule 1); what follows is what it produced.

### Done

**Page frame.** `max-w-3xl` → `max-w-4xl` (the mock's 900px column), section
headers unified with step 1's comments shape (semibold + mono count), and both
sort groups (Public chats, Highlights) restyled from blue pills to the SAME
neutral segmented control comments ship — extracted as one local `SortSwitch`
used by both. §03's guest strip renders above the hero for logged-out visitors
(primary tint, blue Sign in returning to the page).

**Hero, desktop (§01).** Portrait `w-56` 3/4 with the deep shadow; name 27px;
the ☆ / Share / ⋯ cluster trails the name (step-1 primitives consumed as-is);
the created-by chip is now ONE bordered container holding the label + the
attribution chip; tag chips restyled via the SHARED `TagChip` (mono, blue on
card plane, neutral border, ＃ prefix — the retention pack's tag pages lead
with # so all three mounts agree); stats became §01's number-over-mono-label
columns between hairlines (zero-drop rule unchanged).

**Sticky Start-chat bar (§01/§02) — net-new client component**
(`character-hero-ctas.tsx`). One component renders the in-flow CTA row
(Start chat, blue glow + violet-outline Remix) AND the fixed bar; an
IntersectionObserver (torn down on unmount, rule 12) pins the bar whenever the
row is out of the viewport. Below `sm` the row is `display:none`, so the
observer never reports it visible and the bar is simply always there — and CSS
(`hidden max-sm:flex`) keeps the mobile bar present pre-hydration, so the
primary action never depends on JS. Docked full-width below `sm` (safe-area
padding inline — the Turbopack `env()` trap), floating centered pill from `sm`;
signed-in mobile docks it 68px up, above the app tab bar. `RemixCta` gained a
`square` variant (the bar's 44px ↗-only form) — extended, not forked — and went
violet (`--remix`) in both forms.

**Hero, mobile (§02).** The portrait IS the hero: full-bleed art header
(gradient scrim, overlaid ‹ back → Discover, ☆ overlay variant, Share, ⋯) with
the SHORT-form remix chip on the art; the desktop portrait and action cluster
hide below `sm`. ‹ is a plain link to `/` (zero JS; nothing in the doc says
history-back).

**About (§01).** First TWO sections open in a 2-col grid; net-new
"Opening line · preview" card renders `character.firstMessage` through the
SHARED chat `MessageContent` (variant `character` — amber dialogue, italic
narration), macros resolved with `applyTemplating(…, name, "you")`, clamped to
4 lines; the expander became §01's bordered chip and reveals everything else.

**Gallery (§01/§04).** 3-col mobile / 5-col desktop, 3/4 tiles; ＋ Publish an
image goes `text-primary`; the ✦ generate-&-publish tile (violet, dashed) holds
the last slot for anyone with a studio path; empty state = violet ✦ teaching
card with a SOLID primary CTA (§03 draws the empty-state CTAs blue). The
creator's hidden slots now render the §04 tombstone language — dashed frame,
ghosted desaturated art, centered ⊘, `tombstoneLabel("hidden")` — which closes
step 2's open question 2 for this surface (tombstone visible to the creator
only; everyone else simply doesn't get the row).

**Public chats (§01).** Rows lead with 40×50 character art, mono meta line,
right-aligned ◔ views; empty state funnels to a solid-primary Start chat.
The mock's per-row ♥ count is NOT bound — reactions don't accept the `chat`
kind (`REACTION_TARGET_KINDS`), so the row shows the numbers that exist
(views · messages · forks) rather than a faked one.

**Highlights (§01).** 2-col quote cards: primary/40 " mark, the quote itself
through `MessageContent` (the mock draws the chat treatment verbatim), mono
"from ‹title›" in blue, ♥ pill + blue Read in context › + the Branch chip on a
hairline. `BranchFromHere` here passes `lg:opacity-100` — the story page's
hover-reveal keys off a message `group` these cards don't have, and §01 draws
the chip statically.

**Versions (§01/§03).** Current dot gets the primary halo; meta is
"creator · relative time" (mono); non-current versions get the blue-tinted
"Chat with this version →" pill; the current one (multi-version) the dashed
"Chatting this version — it's the latest"; v1 of a remix carries the violet
"Remixed from X vN" chip; single-version renders §03's dashed teaching note
(no rail, no fake v0).

**Lineage & remixes (§01).** The chain lives in a bordered card, nodes carry
22×28 art thumbs + uppercase labels — the middle label renamed "remix of" →
"parent" per the mock — and "this" stays the primary-tinted node. The remix
list became the doc's 160px card shelf (art with the deep-violet corner
"↗ remix" chip, name, mono handle · chats) on a horizontal scroller, with the
family stats as the right-aligned mono chip.

**Lightbox (§04) — still the server-rendered `?img=` view.** Chrome went
near-black (`bg-sidebar`), with the counter + views chips ON the panel, circular
‹ › overlay arrows, and the top-right ☆ / Share / ⋯ / ✕ cluster. The rail
(right on `lg`, below on mobile) carries the §04 funnel: character chip + blue
Start chat, published-by, tag chips, the reaction bar, the management row, and
the shared Comments component INSIDE the rail (its root spacing became a
`className` override — extend, not fork). Net-new `lightbox-keys.tsx`: ← →
page the gallery, Esc closes — routing the SAME hrefs the rendered links carry
(listener removed on unmount; step 3's ponytail note about arrow keys is paid).

**Image publish modal (§05)** (`publish-image.tsx`). Preview took the doc's
shape: 3/4 thumb, appears-in mini chips, and the classifier flag as a chip —
GREEN for safe, neutral for 18+ (a fact, not a warning).

**Remix distinctness gate (§06)** (`character-publish-flow.tsx`). The refusal
banner went red → AMBER (unresolved is pending; red is reserved for the
destructive moment), with the amber ! header mark on the modal title; the
side-by-side "yours" card is amber-tinted while unresolved; Name/Avatar labels
carry per-fix marks (amber ! → green ✓); the one-tap rename is a blue pill; the
avatar button is violet ✦; and per the §06 caption the Publish CTA is MUTED
until name or avatar actually changed (client-observed change only enables the
button — the server still re-runs the real gate). Resolving flips the banner to
the green "good to go" state from the doc's clean frame.

**Remix badge (§07)** (`remix-badge.tsx`). `RemixBadge` violet
(border/tint/text on `--remix`, underlined links); `RemixGlyph` and the on-art
mini chips use the new `--remix-deep` token (265 60% 30%, both theme blocks —
the deep backdrop violet text reads on when the badge sits on artwork).
Discover's "+N variants" chip took the doc's ▤ + `bg-background/90` form.

### Deviations (each marked in code where it lives)

1. **The hero keeps the character ReactionBar** below the CTA row — §01 doesn't
   draw it, but it is the only place to react to a character and its total is
   the ♥ stat. `// DESIGN-DEVIATION` at the mount.
2. **Versions have no "View card" button** — no card-view feature exists;
   inventing one is behavior, not visuals.
3. **No "See all N →" doors** on public chats / remixes — no destination routes
   exist; the honest "showing N of M" text stays.
4. **The remix-publish confirm doesn't show the §06 clean-state side-by-side**
   (green check + violet keeps-credit line INSIDE the first confirm): the flow
   doesn't know it is publishing a remix until the server refuses — surfacing
   the comparison proactively needs origin data at mount (open question 14).
5. **Mobile lightbox is stacked, not a drag-up sheet** over the image — a
   draggable sheet is real interaction machinery, out of a visual step's scope.
6. **The lightbox keeps the ☆ favorite** (mock omits it; live feature) and the
   panel is `--sidebar` (6%) not the mock's 4% — no token exists for a 2% step
   and a one-off would be a second near-black.
7. **Stats show views · chats · reactions · stories** (real data, zero-dropped)
   rather than the mock's chats · ♥ · ⑂ triplet; chat rows show no ♥ (no such
   reaction kind).
8. **ShareSheet / ReportMenu / hide-toggle keep their step-1 trigger styling**
   (8×8 quiet squares, labeled hide pill) rather than the mock's 38px bordered
   squares and ◌/● glyphs — shared primitives are consumed, not re-forked;
   the hide pill's label is also the more discoverable form of the same quiet
   affordance.

### Open questions for the designer

14. ~~Lead with the §06 side-by-side on an already-distinct remix?~~ — **closed
    (2026-07-30 triage):** comparison-on-refusal stands; a proactive comparison
    costs an origin fetch at mount for a rare case.
15. ~~`<details>` vs inner scroll region~~ — **closed (2026-07-30 triage):**
    the native `<details>` expansion stands (crawlable, zero JS).
16. ~~Three blue primaries on the logged-out page~~ — **closed (2026-07-30
    owner ruling): FIXED** — the guest strip's Sign in demoted from a filled
    button to a quiet underlined link; the `PublicHeader` keeps its door and
    Start chat stays the screen's one blue primary.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards` (113 route-guard +
  **38** client-cleanup — the two new client components' teardown effects are
  tracked + community-urls + 40 checksums), `npm test` (39 files / 361) — green.
- DB suites over real HTTP: `test:character-publish` **97/97**,
  `test:character-remix` **53/53**, `test:community-images` **77/77**,
  `test:community-social` **77/77**.
- **Browser pass** (own server :3014, `NEXT_DIST_DIR=.next-qa4`; no other dev
  server was running), signed in as the reusable `nav-qa-step2@local.dev` and
  logged out, at 1440×900 + 390×844. Seeded for the pass (ALL reverted, see
  below): a remix edge between two existing published characters, a v2 version
  row, three `published_image` rows on the one real dev blob (one hidden, one
  18+), two `published_chat`s with messages + `chat_message` reactions, and a
  temporary ownership swap of `xb9yx4295yis` to the QA account for owner-view
  states. Screenshots taken of every state; verified live:
  - **Hero** both breakpoints and all three auth states (guest banner + both
    blue doors; owner "This is yours" link; visitor ⋯ report). Mobile art
    header with overlaid controls + short remix chip; desktop violet full badge.
  - **Sticky bar**: absent at top on desktop, pins as the floating pill on
    scroll; docked full-width on logged-out mobile at bottom-0; docked 68px
    ABOVE the app tab bar on signed-in mobile.
  - **Gallery**: owner sees the hidden-slot tombstone (dashed ⊘ ghost +
    "Hidden by creator") + hide/show toggles + "1 hidden — only you see these";
    the visitor sees neither the hidden slot nor the ✦ tile; 18+ badge; empty
    state (violet ✦ card, solid-blue funnel CTA) on a bare character.
  - **Lightbox**: §04 layout with comments in the rail; ‹ › arrows; counter
    "3 / 3"; ArrowLeft paged to the previous image and Esc returned to
    `#gallery` (URL-asserted — dev-mode RSC navigation is slow, so the check
    polls); creator management row present.
  - **Publish modal (§05)**: real modal off a temporarily-borrowed generated
    image — green "flagged safe at generation" chip, appears-in chips, Publish
    MUTED until the agree checkbox, enabled after, then CANCELLED (nothing
    published). A duplicate "what becomes visible" label (mine vs the
    IrreversibilityModal's own section heading) was caught here and removed.
  - **Distinctness gate (§06)**: reached through the REAL library publish flow
    with `window.fetch` stubbed to return the `remix_not_distinct` refusal (and
    a stubbed rename), so no real publish/rename could fire: amber banner +
    amber-tinted "yours" + per-fix ! marks + muted CTA, then the one-tap
    suggestion → green "good to go", NAME ✓, CTA enabled. Escaped without
    publishing.
  - **Sections with data**: chat rows (art thumb, mono meta, ◔ views,
    anonymous row), 2-col highlights with amber-dialogue quotes — this pass
    caught that `BranchFromHere` was invisible outside a `group` parent
    (hover-reveal) and pinned it visible here; re-verified, and the chip opens
    the fork confirm pinned to message 2.
  - **Versions/lineage**: v2 halo + v1 blue pill + dashed current note; violet
    "REMIXED FROM … V1" chip; parent→this chain with thumbs; remix shelf card
    with the deep-violet corner chip; single-version teaching note on the
    remix's own page.
  - **Tombstone**: a temporarily-tombstoned character renders the step-1 ⌀
    primitive with the attributed chip (author removal), then reverted.
- **Not verified in the browser**: touch gestures (headless can't emulate
  coarse pointers — step 1/2.5 finding; the new coarse-pointer classes are the
  same `pointer-coarse:` utilities proven by the existing jsdom tests);
  the signed-in EMPTY-comments composer card and comment rows (step 1 verified
  the shared component on this very page); `RemixGlyph`'s hover-expansion on
  Discover cards (class-only change to a step-1-verified component).

### Dev-DB and machine residue

- Every seeded row deleted and proven by count: `character_remix` 0,
  xb9 versions back to 1 + `current_seq` 1 + original owner restored (a typo'd
  owner id in the first restore UPDATE was caught and fixed in the same
  minute — re-SELECTed to confirm the true id), `published_image` 0,
  `step4qa` chats/messages/reactions 0, the borrowed `generated_image` back on
  its original owner/lineage, the tombstoned character un-tombstoned.
- The 1×1 dev blob (18de63c6…) was temporarily swapped for real art so tiles
  rendered meaningfully, and restored byte-for-byte (116 bytes) from backup.
- View counters on the two characters gained a handful of REAL views from the
  pass (left, as in prior steps). No comments or reactions were posted.
- QA server stopped, `.next-qa4` deleted, `tsconfig.json` reverted.

## Step 5 — Chat publishing (2026-07-30)

Design doc: `Chat Publishing Hi-Fi.dc.html` §01–§04 — publish flow, the read-only
story page `/s/[id]`, fork flow, owner states. Surfaces: `chat/[id]/publish-chat.tsx`,
`components/community/fork-chat.tsx`, `(public)/s/[id]/[[...slug]]/page.tsx`, plus the
owner list row and the "Forked from" banner. (`character-publish-flow.tsx` is step 4's;
untouched.)

### Delta list (written before coding; ✓ = was already conformant)

- **§01 gate**: amber `!` header mark + "step 1 of 2" chip; rows become GREEN ✓ /
  AMBER ! tinted cards with a 24px mark and a blue "Publish it" on the unmet row;
  Continue muted until both ✓; footer moves into the modal's footer bar.
  Behaviour (inline persona flow, never a dead end) ✓.
- **§01 confirm**: field labels to the pack's 10px/0.08em mono-ish caps + an
  `optional` chip; a real "what becomes visible" CARD — first two visible turns
  rendered as the live room renders them, the frozen count, publisher, and the
  persona as a LINKED blue chip; anonymous swaps it to "shown as ? Anonymous" +
  a dashed grayscale snapshot chip + the "unlinked snapshot" info box; the
  anonymous checkbox becomes a switch. Copy of the permanence lines ✓.
- **§02 story page**: read-only ribbon from a light bar to the near-black chrome
  plane with the AMBER mono label + mono URL + ⋯; title 21px with Share trailing;
  character/publisher/persona chips as bordered units with 3/4 art and blue names;
  stats to a glyph row; **transcript to the hybrid treatment** (prose + thread
  line + "msg N" for the character, quiet pill for you) via the SHARED
  `MessageContent`; Branch-from-here restyled quiet→primary-on-hover; the fork CTA
  from a centered card to a full-width band on the chrome plane with the glow;
  continuations rows gain the forker's avatar + mono meta.
- **§03 fork**: blue ⑂ header mark (not the amber `!` — a fork is reversible);
  `<dl>` → the character card with art + the persona pill; mid-chat entry gains
  the blue-tinted branch-point preview card with the message and what is dropped;
  outline Cancel; mobile-stacked footer.
- **§03 landed**: "Forked from" banner from neutral to the primary tint.
- **§04 owner**: manage modal gains the "Published" chip and a footer bar with a
  red-outlined "Delete story…"; the delete confirm becomes the pack's DESTRUCTIVE
  irreversibility variant (red `!` mark, muted-red CTA, "Keep it") and its
  tombstone preview matches the real page; the chat-list row's Published badge
  restyled and the frozen stats now ride along.

### Done

**One shared primitive extended, not forked.** `IrreversibilityModal` gained
`tone="destructive"` (red `!` mark + a CTA that stays muted-RED until agreed, then
solid `--destructive`), `cancelLabel` ("Keep it"), and `previewLabel={null}` for a
preview slot that carries its own headings — the chat publish modal leads with the
editable Title/Description, so one label at the top would have described the wrong
thing (the duplicate-label trap step 4 hit). The amber `!` stays the default: red
appears only on the delete confirm.

**The publish preview is real data, not a mock.** `ChatPublishInfo` gained
`characterAvatar` and `previewMessages` (the first two VISIBLE turns, macros
already resolved by the same `tmpl()` the room uses, clipped to 160 chars in
`chat-room.tsx`). Nothing new is queried — chat-room already had both.

**The story transcript is now the live room's own component.** `MessageContent`
(step 3's variant-aware renderer) replaces the page's `whitespace-pre-wrap` div, so
narration is italic `--chat-body`, dialogue upright amber, and the user pill plain
`--chat-user-bg` — the doc's stated goal ("published stories read exactly like the
live room"). The row geometry is copied from `message-row.tsx` (24/30px avatar,
12.5→13.5px body, 92%/72% widths) rather than the mock's absolute pixels, for the
same reason.

**The character chip is now a link.** `/s/[id]`'s comment said "unlinked until the
public character page ships (slice 5)"; it has shipped (step 4), and §02 draws the
name in link blue. It links only when the LIVE catalog row resolves — the same
condition that produces the art — so an archived character drops to a plain chip
instead of a dead blue link.

**Two data fields added, both free.** `Continuation.avatarUrl` (the forker's
profile avatar; `attributionUsers()` was already being called, so no extra query)
and `viewCount`/`forkCount` on `livePublishedChatsBySource` (same row already
being selected) for §04's "frozen stats ride along".

### Deviations

1. **No Top/New sort or "See all N →" on Continuations.** There is no
   continuations sort and no destination route; step 4 took the same position on
   its "See all" doors. The honest count stays in the header.
2. **The fork confirm has no "Change" persona pill** (§03 draws one). No persona
   switcher exists outside the chat header, and a link away from the modal drops
   the fork. The copy names the header instead — `// DESIGN-DEVIATION:` at the row.
3. **No hover card-lift + floating branch chip on the hovered message.** §02's
   caption asks for "quiet, revealed on hover", which the inline chip does; the
   lift is an overlay that would fight the reaction bar for the same corner.
4. **No "Private" badge on unpublished chat rows.** §04's frame draws one, but its
   own caption lists only Published / anon / View public / frozen stats — and
   nearly every row in a real list is private, so the badge would be noise on
   every line. Captions win over mock pixels (the pack's own rule).
5. **The ribbon keeps the ☆ favourite and Share next to the title**, with only ⋯
   moved into the ribbon as drawn. ☆ is a live feature the mock predates (step 4's
   lightbox deviation, same reasoning).
6. **Stats show ◇ messages · ◔ views · ♥ reactions · ⑂ forks · published date**
   (real data, zero-dropped) rather than the mock's fixed views/reactions/forks
   triplet.
7. **The fork band is not sticky on mobile.** §02's mobile caption says "Fork &
   continue pinned" but the frame draws it in flow after the transcript; a
   viewport-pinned bar is interaction machinery, and step 4 already owns the one
   sticky CTA pattern. See open question 17.

### Open questions for the designer

17. ~~"Fork & continue pinned" — sticky bar or in-flow band?~~ — **closed
    (2026-07-30 triage): FIXED** — "pinned" plus consistency with `/c`'s sticky
    Start chat reads as viewport-sticky. The band is now `max-sm:sticky` (CSS
    only, no observer): it rides the viewport bottom while the transcript
    scrolls and releases into flow once passed; the signed-in offset clears the
    tab bar via the AppFooter clearance formula, inline-styled (the Turbopack
    env() trap).
18. ~~Per-continuation ♥ count~~ — **closed (2026-07-30 triage):** the rows are
    complete without it — `chat` is not a reaction target; the mock drew a stat
    that doesn't exist.
19. ~~"4.1k views" compact counts~~ — **closed (2026-07-30 triage):** raw
    numbers stand at current scale; when counts cross four digits, add ONE
    shared compact formatter — never per-surface copies.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards` (113 route-guard +
  client-cleanup + community-urls + 40 checksums + `drizzle-kit check`),
  `npm test` (39 files / 361 tests) — all green.
- DB suites over real HTTP: `npm run test:chat-publish` **99/99**,
  `npm run test:chat-fork` **71/71**, `npm run test:route-guard` **113**.
- **Browser pass** (own server on **:3015**, `NEXT_DIST_DIR=.next-qa5`; no other
  dev server was running), signed in as the reusable `nav-qa-step2@local.dev` and
  signed out, at 1440×900 and 390×844. The whole flow was driven through the real
  product, not seeded:
  - **Gate, persona missing** — green ✓ "Character is public" (computed
    `--success` @ 0.08 fill / 0.4 border), amber ! "Persona isn't published"
    (`--warning` @ 0.08 / 0.35), Continue disabled and MUTED (`rgb(29,33,42)` on
    `rgb(155,160,171)`), "step 1 of 2" chip.
  - **Gate, persona private** — same, plus the blue "Publish it" on the amber row.
  - **Inline persona publish** layered over it, returned with the check flipped ✓
    and Continue enabled (`rgb(60,131,246)`). Its first attempt surfaced the REAL
    `email_unverified` 403 in the modal — an error path exercised for free.
  - **Confirm modal** — fields, the "what becomes visible" card with the actual
    first two turns (italic character prose + right-aligned persona pill), the
    frozen count, publisher, the blue underlined persona chip + "↳ linked", red ✕
    consequence lines, muted → blue Publish across the agree checkbox.
  - **Anonymous ON** — title retitles to "— anonymously", the card swaps to
    "shown as ? Anonymous" + the dashed grayscale snapshot chip + "↳ snapshot ·
    not linked" + the info box; the switch computed track `rgb(60,131,246)` with
    the knob at `left:16px`, `#fff` (so the `peer-checked:` variants really
    resolve — this repo had no prior `peer-*` usage).
  - **Story page** signed-in and signed-out, both breakpoints: amber ribbon +
    mono URL (+ ⋯ report only when not the owner), chips, `◇ 3 messages ⑂ 1 fork
    published …`, the hybrid transcript, the fork band with the glowing CTA, the
    comments empty state and the signed-out "Sign in" composer.
  - **Branch chip** measured `opacity:0` at rest on ≥lg and `1` on hover; visible
    unconditionally at 390px.
  - **Fork flow** — the mid-chat confirm (blue ⑂ mark, character card with art,
    the blue branch-point card: "BRANCH POINT · MESSAGE 1", the excerpt, "↓ 1
    message carried over · messages 2–3 won't be") and the end confirm ("the end ·
    all 3 messages"); "Start writing →" really forked (200) and landed in the live
    room with the **"Forked from" banner** computed at `--primary`/0.06 fill,
    /0.25 border, blue glyph and link.
  - **Owner states** — the chats-list row (Published badge `--primary`/0.15 on
    /0.35 border, "1 view · 1 fork", View public ↗); Manage story (Published chip,
    editable fields, 🔒 frozen note, red-outlined Delete story…); the **tombstone
    confirm** (red `!` mark `rgb(224,82,82)`, the ⌀ preview + attributed pill +
    "forks & lineage keep their trail", CTA muted-red `…/0.15` while disabled →
    solid `rgb(224,82,82)` after agreeing, "Keep it").
  - **Deleted for real**, and `/s/[id]` then rendered the step-1 tombstone page
    matching the confirm's preview; the chat ⋯ then showed the gated "published
    story was removed; it can't be republished" state.
  - **Mobile publish sheet** at 390×844: grab handle, 20px top radius, stacked
    fields + preview, footer stacked full-width with the muted Publish thumb-side
    above Cancel.
- **Not verified in the browser**: touch gestures (headless can't emulate coarse
  pointers — the step 1/2.5 finding); the anonymous story's read page (the pass
  published attributed, and the anonymous rendering path is asserted by
  `test:chat-publish`); a story with published forks in the Continuations shelf
  (the pass's fork stayed private — the shelf's own query is covered by
  `test:chat-fork`, and the avatar it gained comes from the step-1.5-verified
  `attributionUsers()`).

### Dev-DB and machine residue

Everything the pass created was made through the product and then deleted; counts
re-checked after:

| created | cleanup |
|---|---|
| persona "Night Owl" (`a3004929…`) + its active pointer | deleted; QA user has **0** personas, `persona_pref` back to null |
| `published_persona` `shu6rpwakme6` + its version row | deleted (**0**); the 5 remaining rows are pre-existing fixtures |
| `published_chat` `iwm2eaw5y2qk` + 3 `published_chat_message` | deleted (**0**); the 2 remaining are the pre-existing "Doomed story" fixtures |
| the forked chat `0c0e2342…` + its 3 messages + active pointer | deleted (**0**); QA user is back to **1** chat |
| 1 `entity_view` row for the story | deleted (**0**) |
| `user.emailVerified` flipped true (the community gate) | reverted to **false** |

`nav-qa-step2@local.dev` / `NavQaStep2!2026` stays as the reusable browser-pass
account. **Note for later passes:** community mutations (publish/comment/react/
fork/report) go through `emailVerifiedGate()`, so this account needs
`emailVerified` flipped for the duration, and the `char.session_data` cookie caches
the old value for 5 minutes — set BOTH cookies from a fresh sign-in, or the gate
keeps refusing. QA server stopped, `.next-qa5` deleted, `tsconfig.json` reverted.

---

## Step 6 — Persona publishing (2026-07-30)

Design doc: `Persona Publishing Hi-Fi.dc.html` §01–§05 — publish flow, the public
persona page `/p/[id]`, the stateful "Use this persona" CTA, update offers, and the
tombstone/empty states. Surfaces: `components/community/persona-publish-flow.tsx`,
`components/community/use-persona.tsx`, `(public)/p/[id]/[[...slug]]/page.tsx`,
`(app)/personas/publish-persona.tsx`, `(app)/personas/upstream-offer.tsx` (the
last one was on step 1.5's "deliberately NOT swept, owned by prompt 6" list —
resolved here: its amber badge is now blue).

### Delta list (written before coding; ✓ = was already conformant)

- **§01 modal**: preview card onto the page plane (`bg-background`, 10px radius,
  46px avatar, bold name); "published as" moves OUT of the card into a bordered
  pill below it; consequence 3's copy updated to the design's ("…and copy it into
  their own personas" — the copy feature has shipped since that line was written);
  amber `!`, agree-gated CTA, mobile sheet all ✓ (steps 1 / 1.5).
- **§01 success**: title gains the green ✓ mark, the URL becomes the blue mono
  pill under a "now at" label, and the footer becomes primary "View persona page"
  + outline secondary, stacking on mobile.
- **§02 page**: hero avatar to `border-2` + drop shadow; name to `font-bold`;
  the PERSONA badge from neutral to **blue**; "by" + chip fused into ONE bordered
  unit (the story page's "published by" shape); description to 14px/1.65; CTA and
  reactions onto ONE wrapped row (was `justify-between`); version timeline dot
  gains the primary halo, "Current · shown above", "View this version" from a
  link to a quiet chip, footnote re-copied and indented to the rail; the chats
  shelf from a row list to the **poster grid with character art**, a Top/Most
  viewed/New switch, and a sideways scroller below `sm`; empty state ◇ mark to
  52px.
- **§02/§03 mobile**: the CTA becomes a **pinned bottom bar**, contents swapping
  with the state.
- **§03 CTA**: A = the big blue button with the glow; the tap acknowledgement
  becomes the design's toast content (green ✓ · copy · blue Open); B = ONE green
  box that IS the link ("In your personas … Open →"); C moves out of the page into
  `OwnPersonaCta` — the bordered "Edit persona" box with the blue THIS IS YOURS
  chip — so it lands in the same pinned slot.
- **§04 offer**: the roster badge from **amber to blue**, split into a static
  `copy · vN` chip + the dot-pill + a real `Review` button; the unedited modal
  gains the mono `v2 → v3` header chip and the **"what changes" diff panel**
  (strikethrough red → green); the edited modal gains the amber "you've edited
  this copy" header flag and the design's three labels; Cancel from ghost to
  outline; footers stack on mobile with the primary thumb-side.
- **§05 tombstone**: chip container to `bg-card`, plus §05's **frozen reaction
  counts** under it.

### Done

**Two shared reads grew, no queries were invented.** `PublishedChatCard` gained
`characterPublicId` (already on the row) and `liveCardIdsFor()` joined
`characters/published-catalog.ts` — the ONE place that knows how a catalog row is
addressed — so the persona shelf resolves art for a shelf spanning MANY characters
in one query. It goes through the same `liveOnly()` predicate as every other
catalog read, so an archived character drops its art and keeps its slot (a neutral
◱ plate) rather than rendering a 404ing `<img>`.

**`SortSwitch` became a primitive** (`components/community/sort-switch.tsx`). It
was a private function in `/c/[id]`; the persona shelf is its second mount, and
the rule is reuse, not fork. `/c/[id]` now imports it — same markup, no visual
change there.

**`listPublishedChatsForPersona` takes a sort**, reusing `chatShelfOrder` and
`parsePublishedChatSort` (unknown `?t=` falls back rather than 400ing a crawler).
The limit dropped 20 → 12 to match the character shelf, since the rows are now
posters.

**The offer knows what changed.** `loadOffers` aliases
`published_persona_version` a second time (the OFFERED version beside the existing
BASELINE join) and diffs name/description in one round trip — the panel is
baseline-vs-offered, i.e. "what did the creator change", which is the question the
one-tap update turns on. A version that only swaps the avatar says so.

**Rule 14 (EXPLAIN at 200k rows)**: the persona shelf's new ORDER BY →
`Index Scan` (0.019 ms exec), and `liveCardIdsFor` → `Index Scan using
published_character_live_idx` (0.006 ms). No seq scans.

**One copy bug fixed on the way past**: the version consequence read "This becomes
version 1— future edits" (JSX was eating the space after `</strong>`). Now an
explicit `{" — "}`.

### Deviations

1. **No "publish anonymously" switch** in §01's footer options slot.
   `published_persona` has no `anonymous` column — unlike a chat, a persona page
   exists to be copied and attributed. Adding the toggle would be inventing a
   feature, not restyling one. `// DESIGN-DEVIATION:` at the mount.
2. **No publisher PHOTO in the "published as" chip** — initials instead. The
   profile avatar is a provenance-verified read (`attributionUsers`), and this
   flow's other mount is the chat room, whose server render is the app's hottest
   path; a query per room paint to fill a 16px circle inside a modal that usually
   never opens isn't worth it. Everything else about the chip matches.
3. **No `char.app/p/…` URL bar** above the page. The same generic bar (URL + a
   plain ⋯) appears at the top of every "full page" frame in this doc AND in
   `Profile and Handle Hi-Fi`, which reads as a browser-chrome mock rather than
   page chrome — and `/c/[id]` (step 4) shipped without one. Step 5's ribbon on
   `/s/[id]` is a different thing: it carries the amber READ-ONLY semantic. The ⋯
   is the ReportMenu, mounted in the header row exactly as §02's second ⋯ draws
   it. See open question 20.
4. **"keeps your history" dropped** from §04's "Apply as a new version" detail.
   Only PUBLISHED personas are versioned; a private copy has no history to keep,
   so the clause would be a lie about what the button does. The rest of the line
   is the design's. `// DESIGN-DEVIATION:` at the choice.
5. **Shelf cards show `w/ {character} · @handle`, not a ♥ count.** `chat` is not
   a reaction target (`REACTION_TARGET_KINDS` — only its messages are). Same gap
   steps 4 and 5 logged; see open question 18.
6. **No "See all N →" under the shelf.** There is no destination route; steps 4
   and 5 took the same position on their "See all" doors. The honest count sits
   in the header.
7. **The edited-offer choice sheet keeps its radios on mobile** (§04's caption
   says "no radios needed"). The rows are the required ≥44px (measured 57–72px);
   the radio is the accessible control that makes the group a real `fieldset`, and
   removing it below `sm` would mean two implementations of one decision.
8. **The unedited offer opens the same modal on mobile**, rather than §04's inline
   roster banner. One implementation; the modal is already a bottom sheet there
   (step 1.5) and carries the same two choices.
9. **The tombstone shows frozen REACTION counts but no "⎘ N copies".** Reactions
   are already read for the live page; a copies count would be a new aggregate over
   the private `persona` table, which is the one table this page must never read.
   See open question 21.
10. **Share stays the shared `ShareSheet` icon button**, not §02's bordered
    "Share" text button — it is the same component `/c` and `/s` mount, and
    forking it for one surface is what the reuse rule forbids.

### Open questions for the designer

20. ~~`char.app/p/…` bar — chrome or browser mock?~~ — **closed (2026-07-30
    triage):** a browser mock; shipped-without stands.
21. ~~§05's tombstone "⎘ 24 copies"~~ — **closed (2026-07-30 owner ruling):**
    copy counts are NOT surfaced publicly — privacy-conservative, no
    denormalized counter; the mock's number reads as decoration.
22. ~~Shelf header count: shown vs true total~~ — **closed (2026-07-30 triage):
    FIXED** — a header that reads 12 when there are 40 is lying. `/p`'s shelf
    header, `/c`'s shelf header AND `/c`'s hero "published stories" stat now use
    `countPublishedChatsForPersona` / `countPublishedChatsForCharacter`
    (`lib/community/published-chats.ts`), which share each list's WHERE so the
    total can never drift from what the shelf pages over. Both EXPLAIN as index
    scans at 200k rows (`published_chat_persona_idx` / `_character_idx`).

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards` (113 route-guard + 38
  client-cleanup + community-urls + 40 migration checksums + `drizzle-kit check`),
  `npm test` (39 files / 361 tests) — all green.
- DB suites over real HTTP: `npm run test:persona-publish` **83/83**,
  `npm run test:community-social` **77/77**, `npm run test:chat-publish` **99/99**,
  `npm run test:chat-fork` **71/71**, `npm run test:community-browse` **59/59**,
  `npm run test:route-guard` **113**.
- **Browser pass** (own server on **:3016**, `NEXT_DIST_DIR=.next-qa6`; no other
  dev server was running), at 1440×900 and 390×844, as the publisher, as a second
  signed-in user, and signed out. The flow was driven through the real product
  except where noted under "residue":
  - **Publish modal, first publish** — amber `!`, "WHAT BECOMES VISIBLE", the
    preview card, the "published as" pill, red ✕ consequence lines, and the agree
    gate measured both ways: disabled = `rgb(29,33,42)` on `rgb(155,160,171)`
    (muted), checked = `rgb(60,131,246)` (primary).
  - **Success card** — green ✓ in the title, "now at" + the blue mono URL pill,
    outline Copy link + primary View persona page.
  - **Publish sheet at 390px** — grab handle, 20px top radius, muted "Publish v4"
    stacked thumb-side above Cancel.
  - **/p/[id] desktop** — hero, blue PERSONA badge, the bordered `by` unit, the
    3-version timeline (halo dot, "CURRENT · SHOWN ABOVE", chip links), and the
    poster shelf rendering three real characters' art under Top/Most viewed/New.
  - **CTA states A → toast → B** — A measured `rgb(60,131,246)` / 44px high, the
    tap went through "Adding…", and the acknowledgement rendered with the ✓ at
    `rgb(89,207,138)` (`--success`) and a blue Open; the slot became the green
    "In your personas · Open →" box. **State C** (owner) rendered the "Edit
    persona" box with the blue THIS IS YOURS chip at `rgb(60,131,246)`.
  - **Signed out** — the CTA renders and a tap becomes the in-place "Sign in to
    add this persona to yours."
  - **Mobile** — the pinned bar measured `position:fixed`, `bottom:68px` signed
    in (docked above the app's tab bar) and `bottom:0` with the safe-area padding
    signed out; the page's `pb-24` clears it (verified scrolled to the bottom);
    the shelf scrolls sideways; the hero and reactions centre.
  - **Update offers** — the roster row (`copy · v2` chip + blue dot-pill +
    Review); the **unedited** modal with the `v2 → v3` chip and the WHAT CHANGES
    panel (red strikethrough → green), and "Update to v3" really applied
    (`based_on_seq` 2 → 3 in the DB, badge gone); the **edited** 3-way with the
    amber "you've edited this copy" flag and "Apply v3 as a new version"
    preselected; the same sheet at 390px with 57–72px rows and a stacked footer.
  - **Old version** (`?v=2`) — the frozen banner, v2's description, and the
    timeline without the "shown above" suffix.
  - **Tombstone** — deleted a live published persona for real; `/p/[id]` rendered
    the dashed ⌀ page, "This persona was deleted by its author", the linked
    attribution chip, and the frozen `☾ 1  ♥ 1`.
- **Not verified in the browser**: the **moderation-removed** persona page (a
  moderation removal needs an admin+2FA session; `test:persona-publish` asserts
  both its copy and its scrubbed chip, and it renders through the same
  `Tombstone`); the §10.2 avatar gate and the inline generation step (untouched
  this step, covered by `test:persona-publish`); touch gestures (headless can't
  emulate coarse pointers — the step 1/2.5 finding).

### Dev-DB and machine residue

Driven through the product unless marked **seeded**; every row is gone.

| created | cleanup |
|---|---|
| persona "Night Owl" + its publication `xcisc384g9zj` (v1–v3) | deleted; `published_persona` back to its **7** pre-existing rows |
| persona "Dawn Chorus" + publication `7n2gaz9n3bc3` (published then deleted, to reach the tombstone) | deleted (parent + version rows) |
| 2 reactions on `7n2gaz9n3bc3` (♥ ☾) | deleted (**0**) |
| a second account `persona-qa-step6@local.dev` (signed up through the product; birthdate/gender/handle/`emailVerified` set in SQL to clear the onboarding + community gates) | user, account, session and its persona copy all deleted (**0**) |
| **seeded** 3 `published_chat` rows pinning the persona (to render the shelf; the publish path itself is covered by `test:chat-publish`) | deleted; `published_chat` back to its **3** pre-existing "Doomed story" fixtures |
| **seeded** `persona.based_on_seq` forced to 2 twice, to reach the two offer shapes | the persona holding it is deleted |
| `nav-qa-step2@local.dev`'s `emailVerified` flipped true (the community gate) | reverted to **false** |

QA server stopped, `.next-qa6` deleted, `tsconfig.json` reverted (the QA dist dir
adds itself to `include`). `nav-qa-step2@local.dev` / `NavQaStep2!2026` remains
the reusable browser-pass account.

---

## Step 7 — Identity surfaces (2026-07-30)

Design doc: `Profile and Handle Hi-Fi.dc.html` §01–§04 — the onboarding handle
step with every inline state, `/u/[handle]` in visitor and own modes, the profile
tabs, and the shared share sheet. Surfaces: `app/onboarding/handle-form.tsx` +
`onboarding/page.tsx`, `(public)/u/[handle]/{page,profile-tabs,profile-avatar,
edit-name,edit-bio}.tsx`, `components/community/share-sheet.tsx` (shared — the
restyle lands on all five mounts), `components/community/sort-switch.tsx`.

### Delta list (written before coding; ✓ = already conformant)

- **§01 field**: one bordered container holding the `@` prefix, a **mono** value
  and the status glyph, with the BORDER carrying the state colour (green
  available / red taken-or-invalid / blue checking); the ✓ and ✕ become filled
  circles; "available" moves from `text-primary` to **`text-success`** (a colour-
  semantics fix — blue is the surface's one primary action, green is "valid").
- **§01 status line**: ✓/✕ glyph prefixes; the `3–20 · a–z 0–9 _` rules move to a
  right-aligned mono hint that stays on screen once a verdict replaces the idle
  line; suggestion chips become mono + blue on `bg-card`.
- **§01 chrome**: blue "ONE-TIME SETUP" eyebrow; uppercase micro-labels; the
  display-name block gains the design's top rule and its bordered
  "kept from your account" chip; the CTA to 44px.
- **§01 warning**: from a neutral grey box with a lucide triangle to the **amber**
  box with the `!` rounded-square mark every permanence surface wears.
- **§02 header**: avatar to `border-2` + drop shadow, own view's picker becoming
  the **✎ badge on the avatar**; name to `font-bold`; `@handle` to mono; the
  "This is you" chip from neutral to **blue**; Share + ⋯ become ONE action row at
  the top right (the ⋯ was hanging off the bio); counts to 17px/10.5px with the
  ♥ total in blue and the remix total in **violet**; the divider is desktop-only.
- **§02 own view**: "Edit name" and "Edit bio" become the design's small uppercase
  chips that sit INSIDE what they edit — the name row and a dashed bio frame —
  instead of a button row under the counts; an empty bio still renders the frame
  with a muted prompt.
- **§03 tabs**: the Top/New switch above every populated tab with a ranking
  signal; character cards to full-bleed art + a padded name/meta foot; the images
  tab becomes the **gallery's own masonry tile** (♥ count + 18+ badge) instead of
  a second square grid; chat rows adopt the mono meta line `/c/[id]` uses; the
  empty-state mark to 52px.
- **§04 share**: the trigger becomes the bordered **↗ Share** button in the action
  row (`variant="icon"` stays for the two mounts sitting ON art); the body becomes
  the design's hairline-separated destination rows — Copy link (title + mono URL,
  swapping in place to a green ✓ "Link copied"), **Share to Discord** (new row —
  §04 draws it on every frame), Reddit, X, More… — with the mobile sheet gaining
  the design's Cancel footer.

### Done

**One new read, no new queries invented.** `readReactionsForTargets("image", …)`
— the same grouped read `/c/[id]` uses — fills the ♥ count the design draws on
the image tiles, bounded by the ids the page already loaded. Missing = 0, never
faked.

**`SortSwitch` grew a BUTTON mode** (a `hrefFor | onSelect` union, so "neither"
can't compile). The profile's four panels are all in the SSR HTML already, so
sorting one is an array reorder, not a request — the Link mode stays the default
for the server-sorted shelves. `ranked()` leaves "New" as the query's own order
rather than re-sorting it into a possibly different one.

**`ImageTile` is the images tab's cell**, mapped from `GalleryImage` — the
design says "reuses the gallery grid + reaction count", and the rule is reuse.

**`share_channel` gained `discord`**, in the single `SHARE_CHANNELS` list the
event type derives from (rule 5), so the new row is counted like the others.

**Two mobile bugs fixed on the way past**: the counts divider trailed the end of
a wrapped row on a phone (now `sm:` only), and the page's `pb-12` let the mobile
tab bar cover an empty tab's only action (now `pb-24` below `lg`).

### Deviations

1. **No 3-dot step indicator on the handle card** (§01 Context A's "3 / 3"). The
   app's onboarding is two conditional steps and BOTH contexts render through the
   same page, so at the handle step the denominator is unknowable — a progress
   indicator that changes its total between two loads is worse than none. The
   blue "One-time setup" eyebrow (§01 Context B) carries the same message and is
   true either way. `// DESIGN-DEVIATION:` at the mount.
2. **No separate Context B interstitial.** A legacy handle-less user gets the
   SAME page, which is what the design's own caption asks for ("exact same field
   + warning primitive"); the wrapper differs only in chrome we don't render.
3. **No "Defaults to @handle" placeholder** on the display name. Our sign-up
   always carries a name, the field is prefilled from it, and `DisplayNameSchema`
   rejects an empty string — the placeholder would describe a behaviour the
   server doesn't have.
4. **No "Back" under the handle CTA.** Demographics are already saved and the
   birthdate is immutable, so there is nothing to go back to.
5. **The share panel keeps its OG preview**, which §04 doesn't draw. It is the
   reason the blurred-explicit card exists (decision 16): someone pasting an
   explicit link has to see the preview is safe BEFORE they paste.
   `// DESIGN-DEVIATION:` at the `<img>`.
6. **"Remove" survives under the avatar ✎.** §02 draws only the ✎, but clearing
   an avatar is existing behaviour and the picker has no empty option.
7. **No "Edit profile" button** in the own-view header. Its two constituent edits
   are the "Edit name" / "Edit bio" chips the SAME frame draws; a third button
   would need a third combined modal — a new feature, not a restyle.
8. **Character cards show `◔ N chats`, not `♥ N ◔ N`.** A published character has
   no reaction count (§4 — characters aren't a reaction target yet); chats-started
   is the one honest number on the catalog row. A never-chatted card reads `new`.
9. **No Top/New switch on the Personas tab.** A published persona has no
   popularity signal at all (no view count, and its reactions aren't read here),
   so "Top" would order by nothing. Newest-first, no switch.
10. **Still no `char.app/u/…` URL bar** above the page (step 6's deviation 3, same
    call, same open question 20). The "This is you" chip §02 puts in that bar
    lives beside the name instead.

### Open questions for the designer

23. ~~Zero counts on the profile row~~ — **closed (2026-07-30 triage):** all
    four counts/tabs stay — the wireframe spec asked for empty states that look
    intentional, which implies the tabs are always present.
24. ~~Shareable `?t=` on profile tabs~~ — **closed (2026-07-30 triage):**
    client-side stands; a shareable tab param waits for evidence anyone shares a
    profile tab.
25. ~~`♥ 512 ◔ 4.1k` on the profile's character card~~ — **closed (2026-07-30
    triage):** `◔ N chats` is the right stand-in until character reactions reach
    these cards.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards` (113 route-guard + 38
  client-cleanup + community-urls + 40 migration checksums + `drizzle-kit check`),
  `npm test` (39 files / 361 tests) — all green.
- DB suites over real HTTP: **`npm run test:profile` 45/45**,
  `test:community-browse` 59/59, `test:community-social` 77/77,
  `test:community-images` 77/77. `test:community-share` is **79 passed / 3
  failed** — the same three fail on a STASHED clean tree (verified), so they are
  pre-existing, not this step: `…and resolveOgCard agrees` (gallery-flag card)
  and the two `chat rail: …` nav assertions.
- **Browser pass** (own server on **:3017**, `NEXT_DIST_DIR=.next-qa7`; no other
  dev server was running), at 1440×900 and 390×844:
  - **Handle step, every inline state, driven through the real form**: idle,
    checking, **available** (measured border `oklab(… -0.13 …)/0.6` = `--success`
    at 60%, green ✓ circle, green line, URL preview), **taken** (`✕ @navid is
    taken.` + three blue mono suggestion chips + Confirm muted), **invalid** in
    all three flavours (`yuki draws!` → the chars sentence, `ab` → the length
    sentence, `settings` → the reserved sentence), and the **network failure**
    (fetch stubbed to reject): neutral copy, and Confirm measured
    `disabled=false` — fragility rule 13 intact. Mobile 390px: warning directly
    above the CTA, 44px targets.
  - **/u/[handle] as a signed-in visitor, as the owner, and signed out.** Visitor:
    the header row, the blue ♥ total, populated Characters grid + Top/New,
    Share + ⋯ → **"Report this profile"** modal (muted Submit until a reason is
    picked). Owner: blue THIS IS YOU, EDIT NAME chip, PERMANENT · LOCKED, the ✎
    avatar badge, the dashed bio frame with ADD A BIO, and the empty tab's single
    teaching card + "Go to your characters →". Signed out: the public header and
    footer, same content (no cloaking).
  - **All four tabs populated** (see the seed table): the character grid, the
    chat row, the **persona card**, and the **image masonry** rendering the
    gallery tile with `♥ 2` on the reacted image and the `18+` badge on the
    explicit one.
  - **Share sheet**: desktop popover with the OG preview + the four rows; the
    copy row swapping in place to the **green ✓ "Link copied"**; the real
    **clipboard-denied** path (headless blocks it) rendering the alert + the
    selectable link; the mobile bottom sheet with the grab handle, 48–58px rows
    and the Cancel footer (More… correctly absent on a fine pointer).
- **Not verified in the browser**: the native "More…" hand-off and the
  `pointer-coarse` 44px minimums (headless can't emulate a coarse pointer — the
  step 1/2.5 finding); the Discord row's hand-off (it opens `discord.com/app` in
  a new tab — the copy half was exercised, the navigation was not).

### Dev-DB and machine residue

| created | cleanup |
|---|---|
| **seeded** 2 `published_image` rows (`s7qaimg…`) + 2 reactions on one, to populate the Images tab | deleted (**0** rows matching `s7qa%`) |
| **seeded** 1 `published_persona` + 2 version rows (`s7qapersona01`) | deleted (**0**) |
| **seeded** 1 `published_chat` (`s7qachat00001`) | deleted (**0**) |
| account `step7-handle-qa@local.dev` (signed up through the product, birthdate/gender set in SQL to reach the handle step, then claimed `@step7qa` through the real form) | user, account and sessions deleted (**0**) |

`generated_image` is untouched (13 rows, as before — the seeded publications
pointed at an existing dev image). QA server stopped, `.next-qa7` deleted,
`tsconfig.json` reverted. `nav-qa-step2@local.dev` / `NavQaStep2!2026` remains
the reusable browser-pass account.

---

## Step 8 — Retention surfaces (2026-07-30)

Design doc: `Retention Surfaces Hi-Fi.dc.html` §1–§5 — the "Stills" gallery + its
lightbox, the private ☆ favorites page, the notifications inbox, tag browse, and
the OG link-preview cards in both the safe and blurred-18+ variants. Surfaces:
`(public)/gallery/page.tsx`, `components/community/{image-masonry,image-tile,
favorite-star}.tsx`, `(app)/favorites/{page,favorite-cell}.tsx`,
`(app)/inbox/page.tsx` + `lib/community/notifications.ts`,
`(public)/t/[tag]/page.tsx`, `og/[kind]/[id]/route.tsx`, plus the net-new
`components/community/filter-chip.tsx` and the nav's Gallery→Stills label.

### Delta list (written before coding; ✓ = already conformant)

- **§1a Stills**: page + nav are titled **"Stills"**, not "Gallery"; header is
  title · sort chips · count on ONE rule; the sort chips become the doc's `.chip`
  (blue TINT when active, card-plane pill at rest) instead of a solid primary
  fill; the auto-reveal draws a **spinner + "loading more…"**, not a bare gap;
  tiles to 9px radius with the ♥ pill bottom-RIGHT (bordered, backdrop-blurred)
  and the 18+ flag in the opposite corner. Masonry columns/gaps ✓, infinite
  scroll ✓, "the star never appears on the grid" ✓.
- **§1b/§1d lightbox**: already the character page's §04 view (step 4) — the doc's
  own instruction is "restyle once", and the shared component is what both
  surfaces render. Only the ☆ inside it changes, via the primitive below.
- **§2a star**: saved lights the WHOLE control (gold border + 10% gold plane), not
  just the glyph — the axis that separates it from the ♥ across a grid.
- **§2b favorites**: 22px bold title + mono privacy line; tabs to 13px with mono
  counts on a hairline; cards to **full-bleed art + padded name/meta foot** (the
  step-7 character-card shape) with the star on the art; and §2b's **un-star
  leaves the card in place, DIMMED, with "un-starred · undo in place"**.
- **§2c empty**: 56px dashed ☆, 15px title, and the doc's **neutral** CTA.
- **§3b inbox**: flat full-bleed list (no card frame); unread = blue dot + a 6%
  blue plane, read rows take the dot's gutter as padding; the left affordance
  becomes the **actor's avatar** where an actor is stored; the moderation row goes
  **red** (dashed `!` square + a red panel carrying `Reason: …` + Guidelines ›);
  meta lines to mono.
- **§4a tag**: mono back link; `#tag` in the link BLUE; mono dual count; segments
  to the same `FilterChip` (empty segment dims); character cells to `char · N
  chats` mono meta on a 10px-radius card.
- **§5a–§5d OG**: the kind moves INTO the wordmark (`C` + `CHAR · STORY`, tracked
  caps) and the separate eyebrow goes; the stat becomes a bordered chip, not blue
  text; the art panel widens to the doc's 150/380 ratio; **blurred = centred**
  with the After Dark gradient `18+ · View on Char` pill; and **profile gets its
  own template in both states** (§5d), blurring only the avatar.

### Done

**`FilterChip` is one primitive, three mounts** (gallery Top/New, tag
All/Characters/Images). The two pages had grown identical solid-primary pills
independently; the doc draws a tint, and a sort control must not spend the
surface's one primary action.

**The inbox read grew two fields, no new query.** `attributionUsers()` — already
called for the actor's NAME — carries `avatarUrl` since step 1.5, so
`actorAvatarUrl` is free. `reasonLabel` moves the removal's reason CATEGORY out of
the sentence and into §3b's own panel. Rows with no stored actor (a reaction —
decision 17 stores counts, never people — an anonymous publisher, a moderation
removal) keep the event glyph.

**The tag page's chat count is `listCatalog()`, the read it already runs inside
`listPublicCharacters`** — that mapping drops `chatStartedCount`, so the page
reads the live catalog once more rather than inventing a query. Zero renders as
the trait chips, never as a fake "0 chats".

**Two real bugs the browser pass caught** (both fixed here):
1. `/inbox`'s moderation row nested the "Guidelines ›" `<Link>` INSIDE the row's
   own `<Link>` — invalid HTML, and React logged a hydration error on every
   render. The tint/padding moved onto the `<li>` so the two links are siblings.
   Pre-existing (the old markup had the same nesting); it renders wherever a
   `content_removed` entry exists.
2. The OG profile card's circle mask did nothing: satori does not clip a child by
   an ancestor's border-radius, so the square avatar showed through. The radius
   now lives on the `<img>`.

### Deviations (each marked in code where it lives)

1. **No "search stills" field** (§1a draws one top-right). Search is a feature,
   not a visual; the header keeps the live count in that slot.
2. **Stills stays out of the mobile tab bar.** §1c draws five tabs
   (Discover/Stills/Chats/Chars/More); `Nav Hi-Fi` 2b — the nav doc, shipped and
   verified in step 2 — draws four with Stills in the More sheet. The nav doc
   owns the tab bar; see open question 26 for the name clash it also creates.
3. **The inbox has no "Mark all read".** The page marks itself read in its own
   render (slice 6b), so the control would be a button whose work is already done
   before it paints. The unread count still names what the visit found new.
4. **The moderation panel sits after the row's meta line**, not between the
   sentence and it: it has to be a SIBLING of the row link (deviation-bug 1), and
   dropping the row's own link to win the reorder would remove behaviour.
5. **Aggregated reactions keep the ♥ glyph, not §3b's stacked avatars.** A
   reaction stores no actor id at all (decision 17 — "counts only, never who"),
   so there is nobody to stack. The same rule already shapes the sentence
   ("3 new reactions", not "3 people").
6. **No ☆ on the tag header** (§4a draws one). Tags are not a favorite target
   (`FAVORITE_TARGET_KINDS` is character · chat · image); adding one is a feature.
7. **No "Top ▾" sort on the tag page** (§4a draws it). The page has one order per
   kind and no sort parameter — a control that changed nothing would be a lie.
8. **The favorites empty-state CTA is neutral**, per §2c, where the character
   page's empty states are blue (§03). Flagged because the two docs differ.
9. **OG colours are literal `hsl()`, not tokens.** satori resolves no CSS custom
   properties; the constants are named after the tokens they copy, and the
   gradient does not follow the per-theme `--ad-*` retints (a card has no viewer).
10. **The lightbox is untouched.** §1b draws Start chat full-width under the
    character chip; `Character Page Hi-Fi` §04 — the same component, restyled and
    verified in step 4 — draws it inline in the chip row. Two docs, one component;
    the surface's own doc keeps it.

### Open questions for the designer

26. ~~**"Stills" vs "Gallery".**~~ — **closed (2026-07-30 owner ruling):
    FIXED** — "Gallery" wins (Nav Hi-Fi over the retention doc). Renamed in
    the nav row, the page `<h1>`, the `<title>` and the analytics
    `entity_name`; `/gallery` was the URL all along.
27. ~~Un-star undo affordance~~ — **closed (2026-07-30 triage):** re-tapping
    the star IS the undo; a toast adds machinery for a reversal that is already
    one tap away.
28. ~~Actorless inbox rows lead with a grey glyph~~ — **closed (2026-07-30
    triage): FIXED** — an actorless row (aggregated reactions name no single
    actor) now leads with the TARGET's art (26px, `rounded-md` — square says
    "art", round says "face") and drops the right-hand thumb. Rows with an
    actor keep face-left / art-right; the takedown row keeps its red glyph —
    severity outranks art.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards` (113 route-guard + 38
  client-cleanup + community-urls + 40 migration checksums + `drizzle-kit check`),
  `npm test` (39 files / 361 tests) — all green.
- DB suites over real HTTP: **`test:community-favorites` 50/50**,
  **`test:community-notifications` 54/54**, **`test:community-browse` 59/59**,
  `test:community-images` 77/77. `test:community-share` is **79 passed / 3
  failed** — the SAME three step 7 recorded as pre-existing (`…and resolveOgCard
  agrees`, and the two `chat rail:` nav assertions).
- **Browser pass** (own server on **:3018**, `NEXT_DIST_DIR=.next-qa8`,
  `CHAR_GALLERY=on`; no other dev server was running), signed in as
  `nav-qa-step2@local.dev` and signed out, at 1440×900 and 390×844:
  - **Stills** desktop + mobile + signed-out: "Stills" in the sidebar, the H1 and
    the mobile header; Top chip measured `oklab(… / 0.15)` (= `bg-primary/15`) vs
    New on `rgb(20,23,31)` (= `--card`); 26-tile masonry (4 / 2 columns) with ♥
    pills bottom-right and 18+ top-right; the **"loading more…" spinner** live at
    the fold; signed-out gets `PublicShell`'s header + footer, same content.
  - **Lightbox** (`?img=`): unchanged §04 layout, with the ☆ now measured
    `bg oklab(…/0.1)` + `border oklab(…/0.7)` + glyph `rgb(245,199,61)` =
    `--favorite`, and the ♥ pill in the rail — gapped, never adjacent.
  - **Favorites** desktop + mobile: mono privacy line, tabs with mono counts,
    full-bleed cards with the gold ★, `2 chats` meta; **un-star driven through
    the real API** → the card measured `opacity-45` with
    "un-starred · undo in place"; the **empty Chats tab** with the dashed ☆ card
    and the neutral CTA.
  - **Inbox** unread → read: mobile shows "3 unread", three blue dots, the 6%
    blue plane, the **actor avatar** on the commented row (a temporary avatar was
    given to the actor to prove the branch — the fallback glyph is what the other
    rows render), and the red moderation row with
    "Reason: Underage content. Guidelines ›". The desktop shot is the state one
    beat later — `RefreshBadge` re-renders the page as read (slice 6b's documented
    consequence) — so the unread markup was ALSO asserted in the raw SSR HTML
    (3 × `left-1.5 … bg-primary`, 3 × the tinted `<li>`, `3 unread`, and **zero**
    `<a><a>` nesting after the fix).
  - **Tag browse**: `#human` measured `rgb(60,131,246)` = `--primary`, mono back
    link + counts, the mixed masonry (bordered `char · human · dark` cells and one
    `char · 2 chats` beside borderless art), and **`/t/chronomancer`**'s sparse
    state — honest `0 characters · 0 images`, dimmed segments, the dashed teaching
    card and six related-tag chips.
  - **OG cards fetched directly** as 1200×630 PNGs and viewed: character (safe),
    story (safe), image safe AND **blurred** (centred, gradient `18+ · View on
    Char`), profile safe AND **blurred** (avatar-only blur, `creator · 18+`,
    gradient chip). The blurred variants are decided from stored classification —
    the image card's own `explicit`, and for the profile the §10.3 hash lookup.
- **Not verified in the browser**: coarse-pointer 44px minimums and the mobile
  comments sheet (headless can't emulate a coarse pointer — the step 1/2.5
  finding; the new classes are the same `pointer-coarse:` utilities the jsdom
  tests pin). The gallery's own EMPTY state was not re-rendered — this step did
  not restyle it.

### Dev-DB and machine residue

| created | cleanup |
|---|---|
| 26 `generated_image` + 26 `published_image` rows (`s8qa*`), 2 flagged 18+ | deleted (**0** matching `s8qa%`; `generated_image` back to its pre-pass **13**, `published_image` back to **0**) |
| 6 `reaction` rows on three of them | deleted (**0**) |
| 5 `favorite` rows for the QA account (3 characters, 2 images; one un-starred through the UI during the pass) | deleted — **every** favorite row for that account, all of which this pass created (**0** left) |
| 4 `notification` rows (`s8qan1–4`) incl. a `content_removed` with reason `underage` | deleted (**0**) |
| 1 `published_chat` (`s8qachatzzzz`) for the §5b card | deleted (**0**) |
| `avatar_image_hash` set on the QA user (explicit, for §5d) and on the admin (for the inbox avatar branch) | both back to NULL (**0** users with an avatar hash) |
| 12 real PNGs copied from `docs/design_handoff_hifi/assets/` into `data/blobs/` under their sha256 | all 12 removed; `data/blobs` back to its original 4 files |

The 11 `__seed_img_*` `generated_image` rows in the dev DB **predate** this pass
(they belong to `test:community-browse`'s filler seeding) and were left alone.
QA server stopped, `.next-qa8` deleted, `tsconfig.json` reverted (the DB suites
append their own dist-dir type globs to it when they run).
`nav-qa-step2@local.dev` / `NavQaStep2!2026` remains the reusable browser-pass
account.

---

## Step 9 — The image studio (2026-07-30)

Design doc: `Image Generation Studio Hi-Fi.dc.html` — §01 studio + wand states +
insufficient balance, §02 progress/result/failure/refusal/18+, §03 private
library, §04 the inline avatar modal (generate · pick · profile variant).
Scope: `src/components/images/*` + `src/components/generate-wand.tsx`, plus the
two server mounts that feed them.

### Delta list (written before coding; ✓ = was already conformant)

**§01 studio**
1. Page header was `← Back to X` button + `<h1>` + muted `<p>`. Design: one row —
   `← Back` · 34px round subject art · bold 15px name · mono "generating images of
   this character" · **wallet readout** on the trailing edge. No wallet existed.
2. Layout was one stacked column. Design: fixed **300px model column**, hairline,
   prompt column. Page container was `max-w-form` (up to 1600px); the frame is 920.
3. Model cards were a 2-up grid with a lucide `Check`; design is a vertical stack
   of radio-dot rows, name + **green** price on line 1, hint indented on line 2,
   price muted when unselected.
4. Prompt label was `text-sm font-medium`; design is the uppercase 10px `.lbl`.
5. Wand trigger was primary **blue**; README/§01 say the wand is **violet ✨**.
6. No visual "suggested vs edited" state on the field. Design tints the border
   violet while it holds the suggestion, primary once the text is the user's own.
7. Deriving was a textarea *placeholder*; design replaces the field with a
   spinner row ("writing a prompt from the character…").
8. Field caption was `text-xs`; design is mono 10px and state-dependent.
9. Action area was a full-width button with a centred caption **below**. Design:
   caption left, priced button right with a blue glow — and on mobile a
   full-width button that is **sticky above the keyboard**.
10. Insufficient balance was a grey `bg-muted` row with the Top-up button inside
    it. Design: **amber** card with a `$` glyph and green price, and Top up as a
    real primary button in the action row beside a **disabled** Generate.
11. Disabled Generate rendered as translucent blue; design's `btn dis` is muted.

**§02 progress & result**
12. Progress was a 1-line row. Design: a ~300px panel — spinner, mono
    "Generating… usually 10–30 s", a progress track — with the prompt echoed
    underneath in its own card.
13. Failure was one red row with inline Try again + Dismiss buttons. Design: a
    red `GENERATION FAILED` caption, a card with a `!` glyph, and **"You were not
    charged." in green**, then a primary Try again.
14. Refusal had no `Prompt · kept` card and no state caption.
15. The refund sentence was coming from the SERVER message *and* was about to be
    added by the UI — it would have rendered twice.
16. 18+ badge was an amber chip. Design: the **After-Dark gradient pill**
    (amber means irreversibility, not "explicit").
17. Result actions were all left-packed; design pushes **Discard** to the trailing
    edge as a quiet mono control, and stacks Save full-width on mobile.

**§03 library**
18. Header carried a lucide `Images` icon the design doesn't draw; "Open studio"
    should sit against the trailing edge of a bordered header row.
19. Grid was a horizontal strip at **every** width; design is 4-up from `sm`,
    strip only on a phone.
20. Viewer's "Made with" was a one-line `<p>` above the prompt; design is a card:
    label · prompt · `model · $price(green) · date`. Delete was a ghost button in
    the row; design is a quiet red text control on the trailing edge.
21. Empty state was left-aligned and didn't name the price floor.

**§04 avatar modal**
22. Tabs were a segmented pill; design is underline tabs.
23. Reason rendered as a muted card in the body; design is a small uppercase
    label above the title.
24. No footer — Cancel/apply were inline; design uses the modal footer with a
    quiet mono Cancel on the leading edge.
25. Pick tiles were 3/4 portraits; design is **square** for a character avatar and
    **round** for the profile-picture variant.
26. Pick-only empty state was a sentence; the rule is one teaching card, one action.
27. Collapsed model row's "Change" was a ghost `Button`; design is a blue text link.
28. ✓ The two-tab structure, "empty grid falls back to Generate", and the
    single "Use as avatar" exit were already right.

### Done

**The wand is violet everywhere** (`generate-wand.tsx`) — the inline pill, its
disabled tint, and the suggestion panel moved from `--primary` to `--remix`. This
is the README's semantic ("violet = remix + the AI wand") and it is what makes
§01 legible: the studio now has exactly **one** blue action, the priced Generate,
instead of a blue wand pill sitting inches from a blue button. Every other wand
mount (the character creator's Improve pills, the lorebook generator) inherits it,
which the doc explicitly asks for ("Wand = violet ✨, matching the character
editor's Improve pills").

**§01.** The studio page owns the design's header row (back · avatar · name ·
mono subtitle · wallet) and is capped at 960px. `WalletChip` moved from
`characters/new/` to `src/components/wallet-chip.tsx` and gained
`lowBelowMicro` — the figure is money **green**, and **amber** when the balance
can't cover the cheapest image, which is the same amber the inline nudge uses so
the two read as one fact. `ImageStudio` splits into a 300px model column and a
prompt column at `lg`, and stays one stacked column in `compact` (the modal).
The model cards are radio-dot rows with the green price; the prompt field tints
violet while it holds the suggestion and primary once it is edited; the first
derive replaces the field with the spinner row (nothing to preserve — the field
is empty), a *re*-derive keeps the text read-only instead.

**The money row.** `InsufficientBalance` is now the message only — amber card,
`$` glyph, green price, bold "Top up" — and the studio's action row grows a real
primary **Top up** beside a **muted** (not translucent-blue) disabled Generate,
which is §01's frame exactly and step 1's precedent for a gated CTA.

**§02.** `GenerationProgress` is the tall panel with the prompt echoed below.
`GenerationFailed` and `SafetyRefused` gained the doc's uppercase state captions,
the rounded-square glyphs, and **"You were not charged." in `--success`**, with
the refusal echoing a `Prompt · kept` card. `ExplicitBadge` became the
`bg-after-dark` gradient pill. The result's actions follow §02's order with
Discard as a quiet trailing control.

**The refund line is single-sourced.** `lib/images/generate.ts` no longer says
"you were not charged" in its two failure messages (they are now "Something went
wrong on our side." and a screen reason); the UI owns that sentence, in green, on
exactly the two branches that actually `releaseReserve`. Without this the card
read it twice. A test pins the count at 1.

**§03.** The library is a bordered card with the design's header, a 4-up grid
from `sm` (phone strip below it), the "Made with" provenance card, a trailing red
text Delete, and the centred teaching empty state with the violet ✦ and the price
floor. The floor is **derived from the live roster** (`cheapestImageMicro()` in
`components/images/price.ts`) and threaded from both server mounts, so a roster
edit can't leave a stale price in the copy; absent roster ⇒ the sentence drops
rather than guessing.

**§04.** Underline tabs, the reason as an uppercase label, the modal `footer`
slot with a quiet mono Cancel, square pick tiles for a character avatar and
**round** ones for the profile picture (`tileShape`), the "Change" text link, a
muted-until-selected Use button, and a teaching card (with an action) for the
pick-only empty state. `/u/[handle]`'s picker now says "Choose a profile picture"
with the doc's mono subtitle.

### Deviations (each marked in code where it lives)

1. **One wand control, not a decorative pill plus a link.** §01 draws a violet
   "✨ wand" chip AND a blue "↻ Regenerate suggestion" link on the same label row.
   The chip is not a control (no annotation gives it behaviour), so the single
   trigger carries both jobs: violet ✨ "Suggest a prompt" while idle, violet ↻
   "Regenerate suggestion" once filled. It is violet rather than the mock's blue
   because blue is reserved for the one primary action per surface.
2. **Failure and refusal keep a quiet "Dismiss".** The frames draw only "Try
   again" (failure) and nothing (refusal). Dismiss is pre-existing behaviour —
   clearing the notice without spending again — so removing it would be removing
   behaviour. It renders as a small mono text control so the one-button hierarchy
   still reads.
3. **The mobile Generate sticks 64px up, not at `bottom:0`.** §01's phone frame is
   full-screen with no tab bar; the real app has a fixed 64px + safe-area tab bar
   (`app-nav.tsx`), so `bottom:0` would park the priced CTA underneath it. Offset
   applied as an inline style — `bottom-[calc(64px+env(…))]` is the Tailwind shape
   Turbopack mangles into a stylesheet-killing rule (the `ui/modal.tsx` lesson).
4. **The reason line sits at the top of the modal BODY, not inside the header.**
   §04 puts it above the title in the header block; `ui/modal.tsx` owns that row
   and derives its `aria-label` from a **string** title, so passing a node there
   would cost the dialog its accessible name.
5. **The avatar modal's Generate button stays in the body, not the footer.** §04's
   footer is Cancel + "Generate — $0.02". The button belongs to `ImageStudio`
   (it owns price, disabled-ness and the busy label); lifting it into the modal
   footer would mean duplicating that state in the modal. Cancel is in the footer,
   the priced button is the last thing in the body — same order, one owner.
6. **The library header keeps a real "Open studio" button on mobile**, where §03
   draws a "Studio →" text link. A ≥44px target beats a 9.5px link on a phone
   (step 2's precedent).
7. **The roster is one model in dev, three in the mock.** §01's own caption calls
   it a "placeholder roster". Both card states were verified by temporarily
   seeding two extra entries (removed afterwards — see residue).
8. **The progress bar is indeterminate** (a pulsing 40% fill) where the mock draws
   a static 45%. The provider reports no progress; a determinate-looking bar would
   be inventing a number.

### Open questions for the designer

12. ~~Wallet chip on every metered surface?~~ — **closed (2026-07-30 triage):**
    deliberately limited to the two screens where a single priced action is the
    point; the chat composer and lorebook generator stay chip-less.
13. ~~Quiet Dismiss on failure/refusal notices~~ — **closed (2026-07-30
    triage):** the Dismiss stays — a notice the user can only clear by paying
    again is a trap, not a design.
14. ~~The 18+ pill at 8px on library tiles~~ — **closed (2026-07-30 owner
    ruling): FIXED** — the badge is DROPPED on library tiles: the library is
    the owner's private view, and 8px sat below the legibility floor. The
    image viewer and the studio result keep the full-size pill.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards` (113 route-guard +
  38 client-cleanup + community-urls + 40 migration checksums + `drizzle-kit
  check`), `npm test` (**39 files / 362 tests**) — all green. Three assertions
  updated for the new copy, four added: the refusal's `Prompt · kept` card, "not
  charged" appearing **exactly once**, the 18+ badge carrying `bg-after-dark` and
  no amber/warning class, and the viewer's provenance line.
- HTTP suites over the real dev DB: `npm run test:images` **164/164** (includes
  the §10.3 avatar byte-copy crossover and the refund paths whose messages this
  step rewrote) and `npm run test:community-images` **77/77**.
- **Browser pass** — own dev server on **:3011** with `NEXT_DIST_DIR=.next-step9`,
  `CHAR_FAKE_IMAGE=1` and `CHAR_FAKE_INFERENCE=1` (no dev server was running; none
  was touched). Signed in as the reusable QA account through `curl` + a `browse
  chain` cookie set, at **1440×1000** and **390×844**:
  - **studio, funded** — header row (art, name, mono subtitle, `Wallet $4.20` in
    green), 300px model column with all three cards (selected = blue dot + green
    price; unselected = muted price), violet ↻ pill, violet-tinted suggested
    field, mono caption, caption-left/button-right action row;
  - **insufficient balance** — seeded the wallet to **$0.01** against a $0.02
    price: `Wallet $0.01` turns **amber**, the amber `$` card reads "This image
    costs **$0.02** — your balance is $0.01. **Top up** to generate.", Top up is
    a real primary button and Generate is present, priced and **muted-disabled**;
  - **generating** — caught live: the tall panel, spinner, "usually 10–30 s", the
    bar, and the `PROMPT` echo card, with the model + field still visible;
  - **success** — Save · Set as avatar · Publish · Generate another · Discard
    (trailing, quiet), and the wallet ticking $4.20 → $4.18 (the charge is real);
  - **failed** (`FAKE_IMAGE_FAIL`) — red `GENERATION FAILED`, `!` glyph, "Something
    went wrong on our side. **You were not charged.**" in green, primary Try again,
    prompt untouched;
  - **refused** (`FAKE_SCREEN_REFUSE`) — amber `REFUSED BY SAFETY CHECK`, ◒ glyph,
    the green refund line, the sanitized reason, and the `PROMPT · KEPT` card;
  - **18+** (`FAKE_SCREEN_EXPLICIT`) — the After-Dark gradient pill on the result
    and on its library tile, nothing gated;
  - **library** — 4-up grid on desktop, horizontal strip at 390px, the viewer's
    `MADE WITH` card with `Realistic · $0.02 · 7/30/2026` (price green) and the
    trailing red Delete, and the **empty state** with the violet ✦ and "from
    **$0.02** an image";
  - **avatar modal** — opened from the character creator: underline tabs,
    collapsed model row (`MODEL Realistic · $0.02` + blue Change), violet ✨
    trigger, priced Generate, quiet mono Cancel in the footer; switching to "Pick
    from existing" with no images **bounced back to Generate**, which is the
    documented fallback;
  - **profile picker** (`/u/navqastep2`) — "Choose a profile picture", mono
    subtitle, **round** tiles, Use muted until a tile is picked and blue after,
    with the blue selection ring;
  - **mobile 390px** — stacked model cards, full-width Generate with its caption
    under it, and the sticky bar resting **above** the tab bar, not behind it.
- **Not verified in the browser:** the fake provider returns a 1×1 PNG, so the
  large result image is a sliver — its framing (`max-h-[70vh]`, the drop shadow,
  the badge's inset) is only proven by the library tiles, which scale the same
  bytes with `object-cover`. Coarse-pointer 44px minimums remain untestable
  headless (the step 1/2.5 finding); the classes are the same `pointer-coarse:`
  utilities used elsewhere.

### Dev-DB and machine residue

| created | cleanup |
|---|---|
| 2 extra `image_catalog` roster entries (Anime, Soft illustration) to exercise the unselected card state | restored from a pre-pass dump — `diff` of the live `data` against the backup is **identical**, 1 model (`realistic`), credentials block intact |
| 4 `character_lineage` rows (a seeded "Mirelle" + 3 creator early-creates) | deleted through `DELETE /api/characters/[id]` (**0** left) |
| 4 `generated_image` rows (1 flagged 18+, 1 refused) + their blobs | 3 deleted through `DELETE /api/images/[id]`; the retained refusal row deleted directly (**0** left) |
| 8 `wallet_ledger` rows (2 admin credits of $0.01 and $4.19, 6 real debits), 1 `wallet`, 8 `wallet_reserve` | all deleted (**0** left) |
| 3 `llm_task_run` rows from the wand's derivations | deleted (**0** left) |

Dev server on :3011 stopped, `.next-step9` deleted, `tsconfig.json` reverted (the
dev server appends its dist-dir type globs to it). `nav-qa-step2@local.dev` /
`NavQaStep2!2026` remains the reusable browser-pass account and was left as a
plain user with no wallet, characters or images — i.e. exactly as step 8 left it.

---

## Step 10 — The admin moderation queue (2026-07-30)

Design doc: `Moderation Queue Hi-Fi.dc.html` (§1–§5). Scope: queue list, report
detail, blast-radius confirms, audit log. **Desktop-only internal tool** — no
mobile work, and the grids deliberately do not reflow. Admin gating
(`requireAdmin` + 2FA) and the 7a removal-cascade engine are untouched.

### Delta list (written before coding; ✓ = was already conformant)

**§1 queue** — page chrome was a generic admin page (`← Discover`, an `h1`
"Moderation", a prose paragraph, a bordered 4-row filter box, an HTML `<table>`):
1. title → "Report queue" (19px/700) with the **Sort** chips on the same line,
   right-aligned; filters onto one row (Type · Reason · Status) with hairline
   dividers; every filter is the doc's chip, blue when selected;
2. `<table>` → a grid of `<Link>` rows (`300 96 78 1fr 108 88`), because §1a's
   caption is "whole row → detail" and a table row can't be one link;
3. 10px uppercase letterspaced column heads on the `--sidebar` plane;
4. row internals: 38×48 poster thumb, 13px semibold title, mono `by @handle`,
   type as a **chip** (was plain text), report count at 17px bold tabular;
5. status as the doc's **dot + word** (amber = open, grey = resolved) — was a
   `StatusBadge` pill that competed with the reason chip beside it;
6. auto-flagged row: 3px amber left rule + `bg-warning/5` + the ⚑ "auto-flagged ·
   parent removed" caption under the title, `auto` tag in place of a count ✓, and
   a **dashed "Parent removed"** chip in the reason column;
7. resolved row dims to 60% with a struck count;
8. §2a empty state: the green ✓ tile, "Queue clear", scoped copy ("No open
   **image** reports"), and the two ghost actions (View resolved · Audit log);
9. the doc's left rail (Queue + count badge / Audit log) → a two-entry nav under
   the existing `AdminTabs`, with the **global** open count as an amber badge.

**§3 detail** — was a stack of bordered cards in a `1fr 320` grid:
10. one top bar (‹ Queue · title · type chip · reason chip · status · mono
    `item #id` · View live page ↗) replacing the back-button row + `h1` block;
11. two panes inside one card: content left, reports + author right (392px);
12. reports as bordered cards (reason chip · reporter · age · quoted note);
13. author card on the `--sidebar` plane with the §10.2 avatar, and the
    **red-tinted "Moderation history"** card with its `N prior` red badge;
14. the three actions move into a **persistent bottom bar** whose left caption
    states that any choice resolves all N open reports and is logged; Dismiss is
    ghost, Remove is neutral outline, **Ban is filled destructive** — the one red
    button on the surface, at the one account-ending moment.

**§4 confirms** — were prose bullet lists with no counts:
15. every dialog now states its blast radius **with real counts**
    (`cascadePreview()`), rendered as the doc's glyph lines: ✕ red = dies,
    ⚑ amber = flagged not removed, ↻ blue = changes, • muted = survives;
16. §4a dismiss keeps the **primary** (non-destructive) button and gains the
    `effect` / `notice` key-line box;
17. §4d character gets the itemised red **"Will be removed"** list (character 1 ·
    images N · stories N) with a count badge, the separate amber **"Auto-flagged
    (not removed)"** group, and a button that restates the total
    ("⚠ Remove character + 3 items");
18. §4e ban gets the itemised account radius with count tags
    (`2 characters` `2 images` `3 stories` `1 persona`) and the two "does not" lines;
19. §4f persona depth: two radio **cards**, the selected one tinted, each with its
    own blast radius, and the confirm echoes the pick ("Apply · Scrub only").

**§5 audit log** — existed only as two unstyled history lists on the detail page:
20. the entry pattern (who · what · when · cascade · resolved reports · reason)
    became one component, `AuditEntryRow`, used by the log AND both history cards;
21. a new read-only `/admin/moderation/audit` renders it unscoped with the doc's
    action / window / admin filters.

### Done

- **`ui.tsx`** — the surface's whole visual vocabulary in one place: `Chip`
  (neutral / active / severe / dashed), `ColHead`, `ItemThumb`, `ItemPreview`,
  `ItemStatus` (dot), `OldestOpen`, `AuditEntryRow`. No new colour: every value is
  an existing token (`--warning` open, `--destructive` severe/removal, `--success`
  the clear state, `--sidebar` the sunken plane).
- **`page.tsx`** — the §1a screen: chip filters in two rows, grid link rows, every
  row state, §2a empty.
- **`item/page.tsx`** — the §3 screen: top bar, two panes, persistent action bar,
  red-tinted author history. `NotInQueue` restyled to the same card.
- **`moderation-actions.tsx`** — §4a–§4f with counted radii.
- **`audit/page.tsx` + `moderation-nav.tsx`** — the §5 log and the two-entry nav.
- **`lib/community/moderation-queue.ts`** (read side only — it still never writes):
  `cascadePreview()` (COUNT over the same predicates the 7a executors UPDATE),
  `listAuditLog()` / `auditAdmins()`, `decorateActions()` (resolves the acting
  admin + the target label for every entry, so the detail view's history reads
  `@admin REMOVED character "X"` and not "an admin"), `adminUserId` on
  `ModerationHistoryEntry`, `avatarUrl` on `QueueItem.author` (already fetched by
  `attributionUsers`, just not typed).
- **`ui/confirm-dialog.tsx`** — one added `size?: "md" | "lg"` (the cascade
  dialogs are wider in the doc). No behavioural change.

### Deviations (each marked in code where it lives)

1. **A ban does not auto-flag others' forks & remixes** (`moderation-actions.tsx`,
   `BanBlastRadius`). §4e draws an amber ⚑ line claiming it does. It does not:
   flagging is a MODERATION concept (§5 / slice 7a) and a ban sweeps content as
   `account`, so derived work is untouched. The line states the truth instead.
2. **No ⌀ tombstone row for "author deleted before review" (§1c).** Our engine
   tombstones rather than deletes, and the queue read has no liveness flag — it
   would cost one extra `publicTargetExists` query per row (100 per render) to
   render a thumb. The state still reads correctly: such an item auto-resolves
   (7b's `auto_resolved` outcome) and appears in **Resolved**, dimmed with the grey
   dot and a struck count. §1c's "Reopen on author" button is not built — it would
   be new behaviour.
3. **Highlights are not counted in the chat radius (§4c "+ its 3 highlights").**
   Highlights are derived at read time (top-reacted messages), not a stored set, so
   there is no number to state; the line says they stop appearing.
4. **The left detail pane does not re-render the public content** (§3's greeting /
   image strip / ringed cited image). Pre-existing deliberate choice, kept: the
   public page IS the rendering and a second copy here is what drifts from what the
   reporter saw. The pane keeps the preview + the "View live page ↗" escape hatch,
   which leaves it emptier than the mock.
5. **Selection blue is the theme accent, not literal blue.** `--primary` is
   retinted by the gender themes (step 1's note), so on a female-themed admin the
   active chips and the dismiss CTA render pink. That is the app's convention and
   the same colour `AdminTabs` already uses; the doc's "blue = selection" is
   satisfied semantically, not literally.
6. **The doc's left rail (Queue / Audit log / Users / Policy) is a horizontal
   two-entry nav** under the app's existing `AdminTabs` — Users already lives in
   `AdminTabs`, and there is no Policy surface to link to.
7. **Report ids render as 8-char prefixes** (`#8b1cfca7`), not the mock's `#r2201`:
   ours are uuids and a full one per line would drown the entry.

### Open questions for the designer

1. ~~Separate admin chrome vs `AppNav`~~ — **closed (2026-07-30 triage):**
   `/admin` keeps riding `AppNav` — a bespoke admin bar re-opens the
   three-mount shell-divergence trap for an internal page that doesn't need it.
2. ~~§1c's **"Reopen on author"**~~ — **closed (2026-07-30 owner ruling):**
   not built. Delete-before-review already auto-resolves with a note and the
   author's history shows prior removals; no new machinery until abuse
   patterns demand it.
3. ~~The doc's richer reason vocabulary~~ — **closed (2026-07-30 owner
   ruling):** the shipped 5-reason closed set stands; the mock's labels are
   placeholder copy. Revisit only if real report volume shows `other`
   overloading — splitting is a migration + report-modal change.
4. ~~"All admins ▾" dropdown vs chips~~ — **closed (2026-07-30 triage):** chips
   that hide while only one admin has ever acted are fine; a filter with one
   value filters nothing.
5. ~~Priority (24 h SLA) visual marker~~ — **closed (2026-07-30 triage):** no
   extra marker — the red reason chip plus the default sort already carry it;
   revisit only if admins demonstrably miss SLAs.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards` (113 route-guard +
  38 client-cleanup + community-urls + 40 migration checksums + `drizzle-kit
  check`) — green.
- `npm run test:route-guard` 113/113 · `npm run test:moderation-queue` 84/84 ·
  `npm run test:community-removal` 119/119 · `npm test` 39 files / 362 tests — all
  green, re-run after the last edit.
- **In the browser** (own dev server on :3196, isolated `NEXT_DIST_DIR`, signed in
  as a seeded **admin with 2FA enrolled**, 1440×900): the populated queue (5 items
  across character / image / story / persona, including the amber-ruled
  auto-flagged fork with its `auto` tag and dashed "Parent removed" chip); the
  **filtered-empty** state (`?type=comment` → "No open comment reports"); the
  **Resolved** tab both empty and with a dimmed, struck-count row; the character
  detail view; **five confirms** — §4a dismiss, §4b image, §4c chat (with the live
  "1 published fork auto-flagged" count), §4d character (real counts: character 1 ·
  images 2 · stories 1, badge 4, "⚠ Remove character + 3 items", 1 remix flagged),
  §4e ban (`2 characters` `2 images` `3 stories` `1 persona`), §4f persona depth
  (with "3 stories" on the cascade option) — **every one cancelled, nothing
  executed**; the audit log populated (REMOVED red / DISMISSED grey, cascade line,
  resolved-report ids, filled-red severe reason tag) and empty under a filter; and
  the "Not in the queue" state. No console errors on any of them.
- **Not verified in the browser**: the seeded thumbs are fake PNG bytes, so poster
  thumbs render as broken-image icons — the 38×48 / 84×104 boxes and their borders
  are proven, the artwork inside them is not. `chat_message`, `comment` and `bio`
  targets have no seeded reports, so their confirm copy is only proven by types +
  the `Record` over the union. A **ban and a removal were never executed** (they
  were cancelled by design), so the post-action success panel is unchanged code
  covered by `test:moderation-queue`.

### Dev-DB and machine residue

| created | cleanup |
|---|---|
| 6 users (`charhf-<run>-*@local.dev`: author, forker, 3 reporters, 1 admin+2FA) | deleted (**0** left matching the pattern) |
| 2 published characters + 1 remix, 3 published stories (1 a published fork), 2 published images, 2 published personas, their private chats/lineages/cards/blobs | deleted (**0** `charhf%` cards, **0** blobs with the run's hash prefix) |
| 10 `content_report` rows (incl. one hand-written `parent removed` auto-flag and one pre-resolved) and 2 `moderation_action` rows | deleted (`content_report` **0**, `moderation_action` **0** platform-wide) |
| orphaned `published_*` rows left behind by this session's `test:moderation-queue` / `test:community-removal` runs | deleted (**0** owner-less rows created in the run window) |

Dev server on :3196 stopped, `.next-modhifi` / `.next-charmq` / `.next-charrm`
deleted, `tsconfig.json` reverted (the dev server appends its dist-dir type globs).
The seeding script lived in the scratchpad and is not committed. The admin account
was **created for this pass and deleted after it** — the reusable
`nav-qa-step2@local.dev` account cannot reach `/admin` (granting `role='admin'`
forces the 2FA gate, which makes email sign-in return a `twoFactorRedirect`), so an
admin pass needs a TOTP-forging seed like this one.

---

## Final sweep — whole-redesign verification (2026-07-30)

The closing pass over all ten steps: static checks, cross-surface consistency of
the shared primitives, a browser sweep at desktop + 390 px including error/empty/
gated states, and a designer's-eye read for spacing/hierarchy drift. Only what the
sweep actually found was changed — three fixes, listed below.

### What the sweep found and fixed

1. **`/library` empty state overflowed the viewport by 33 px at 390 px.**
   Its three CTAs (`+ Create a character` · `Import a card` · `Browse Discover`)
   sat in a non-wrapping `flex` row, so the third ran off-screen and the page
   scrolled sideways — the one horizontal-overflow defect in the whole app.
   Fixed with `flex-wrap` (`src/app/(app)/library/page.tsx:120`). The same empty
   state on `/favorites` already fit and was untouched. Re-measured after the fix:
   `scrollWidth - innerWidth` = **0**.

2. **The AI wand's insufficient-balance banner was neutral, not amber.**
   `generate-wand.tsx`'s `topup` phase used `bg-muted/40` while the studio's own
   gate (`images/image-states.tsx` `InsufficientBalance`) renders the *same fact*
   in amber. The pack's colour semantics assign insufficient balance to amber, so
   one condition was reading as two different things on one screen. Recolored to
   `border-warning/35 bg-warning/[0.07]`. This is visual only — the wand's
   behaviour is unchanged.

3. **`/og/[kind]/[id]/route.tsx` exported `size` and `contentType`.**
   That export convention belongs to `opengraph-image.tsx`, not to a Route
   Handler: Next's generated route types reject any export outside the handler
   contract, so the file carried a latent `TS2344` that only surfaced once a dev
   server's generated types were on the `tsconfig` include path. `size` is used
   internally (it feeds `ImageResponse`), so it became a module-local const;
   `contentType` was dead and was deleted. The route still serves a
   **1200×630 PNG, HTTP 200** — re-verified after the change.

### Recorded deviations and open questions — re-checked

- **Open question 6 (violet outside remix/wand) is closed.** Every decorative
  violet the earlier steps flagged is gone: `lorebooks`, `personas`,
  `char-models-card` and `memory-drawer` each now carry an explicit
  "not violet — reserved for remix + the wand" comment. The only violet left is
  remix (`remix-badge`, the `/c` Remix CTA, v1 provenance), the wand
  (`generate-wand`, `image-studio`), and the gallery's own-generation `Sparkles`
  chip — all sanctioned by the pack.
- **Open questions 8, 9, 10, and 1 (chip avatars)** were already closed in steps
  2/2.5 and remain closed.
- The remaining open questions (2, 3, 4, 5, 7, 11–28, studio 12–14, moderation
  1–5) are genuine **designer decisions**, not drift — they need a call from the
  designer, not a code change, and are carried forward unchanged.
  *(Superseded 2026-07-30: the owner triaged them — see "Open-question triage"
  below. 25 closed in the first round (4 code fixes), and the remaining 7 were
  closed by owner rulings the same day (3 more code fixes). **Zero design
  questions remain open.**)*
- **One new open question** is added below (studio double-notice).

### Cross-surface consistency

- **Shared primitives are single-source.** One file each for attribution chip,
  reaction bar, irreversibility modal, tombstone, share sheet, lightbox,
  favorite star, remix badge — no forked copies. Mount sites verified by grep:
  `ShareSheet` on `/c`, `/p`, `/s`, `/u`; `ReactionBar` + `Tombstone` on
  `/c`, `/p`, `/s` (+ comments); `IrreversibilityModal` across all four publish
  doors. The step-7 share-sheet restyle landed *after* steps 5/6 verified `/s`
  and `/p`, so it was re-checked on the two surfaces reachable in this dev DB
  and renders identically.
- **The app shell matches across its three mounts.** `(app)/layout.tsx`,
  `PublicShell` and `chat/layout.tsx` all wrap `AppThemeShell` + `AppNav` and all
  three derive admin from `isActiveAdmin`. Chat passes no `discordOnline` /
  `unreadNotifications` / `showGallery` — correct, not drift: `variant="rail"`
  gates that whole cluster off (frame 4a: "no browse extras, no WORKSHOP, no
  chrome cluster").
- **☆ and ♥ are never adjacent.** On `/c` the private ☆ rides the top-right
  overlay chrome while the public ♥ bar sits in the info rail below; the code
  says so and the rendered geometry confirms it.
- **One blue primary per surface.** Verified per page: Discover → `Create
  character`; `/c` → `Start chat` (violet Remix beside it, never a second blue);
  studio → `Generate` (and when the wallet is empty, `Top up` takes the blue and
  `Generate` goes muted); `/library` → `+ Create a character`. Blue elsewhere is
  only links, `@handles`, selection, and tag chips — all sanctioned.
- **Keyboard.** Escape · scroll-lock · focus trap/restore are not per-modal code;
  they live once in `useDialogChrome`, shared by `ui/modal.tsx` and
  `ui/image-lightbox.tsx`. Verified live: the share sheet, the chat-publish modal
  and the character-publish modal each closed on Escape. The `/c` lightbox drives
  `←`/`→`/Esc through `lightbox-keys.tsx` against real URLs (it is a page, not a
  portal) and deliberately ignores keys while a field is focused.

### Static

`npx tsc --noEmit` · `npm run lint` · `npm run test:guards` (113 route-guard + 38
client-cleanup + 40 migration-checksum + `drizzle-kit check`) · `npm test`
(39 files / **362** tests) · `npm run test:route-guard` — all green, re-run after
the three fixes. `test:moderation-queue` 84/84 and `test:community-removal`
119/119 also re-run green.

*Honest note on one flake:* the first `test:moderation-queue` run of this session
reported 83/1. It passed 84/84 on the next four runs, and the dev server's log
showed a `Connection terminated unexpectedly` from the reconcile loop at that
moment — the dev server and the suite share the dev database. Recorded as a
suspected DB-contention flake, **not** diagnosed to a specific assertion.

**Colour tokens.** Grepped `src/` for raw hex/hsl. Every hit is legitimate and
none is a design-pack colour: Discord brand (`#5865F2`, a third-party brand
constant), the OG/`ImageResponse` routes (satori resolves no CSS variables — each
constant is commented with the token it mirrors), HTML e-mail templates (no CSS
vars in mail clients), and `manifest.ts` / icon routes (static metadata). No
`design_handoff_hifi` path and no `assets/` reference appears anywhere in `src/`.

### Final status table

| Surface | Matches design | Deviations | Unverified |
|---|---|---|---|
| Nav shell (3 mounts) | yes | rail omits chrome cluster (frame 4a, intended) | collapsed-rail hover tooltips |
| Discover `/` | yes | — | — |
| Chat room `/chat/[id]` | yes | step 3's logged deviations stand | streaming/typing states (no credit) |
| Character page `/c/[id]` | yes | step 4's stand; OQ 14–16 open | live remix-stacking (no remix data) |
| Chat publishing `/s/[id]` | gated + tombstone verified | step 5's stand; OQ 17–19 open | **live** story page — dev DB has no un-removed chat |
| Persona publishing `/p/[id]` | tombstone verified | step 6's stand; OQ 20–22 open | **live** persona page — all rows tombstoned |
| Profile `/u/[handle]` | yes | step 7's stand; OQ 23–25 open | populated tabs (account owns no published work) |
| Stills `/gallery` | yes (empty state) | titled "Stills" (OQ 26, owner-confirmed) | populated grid |
| Favorites | yes (empty state) | OQ 27 open | populated grid |
| Inbox | yes (aggregated row) | OQ 28 open | unread/blue-dot state (page marks itself read) |
| Tag browse `/t/[tag]` | yes | OQ 19 (raw counts) open | image results (0 published images) |
| Image studio | yes | step 9's stand; **new OQ below** | a real generation (wallet at $0.00) |
| Admin moderation | yes — verified in step 10 | step 10's stand; OQ 1–5 open | re-verified by suite only this pass (needs a TOTP admin seed) |
| `/library` | yes | **fixed this pass** (wrap) | populated grid |

### Open question added by this sweep

29. ~~**The studio shows two "out of credit" notices at once.**~~ — **closed
    (2026-07-30 triage): FIXED** via the first option — the wand suppresses,
    the studio renders. `useGenerateWand` grew an `onInsufficient` callback: on
    a 402 it stays idle and hands the fact to the host instead of showing its
    own top-up banner; the studio passes `setPhase("insufficient")`, so ONE
    amber gate renders immediately (no race against the async balance query,
    which "skip the auto-derive" would have had). Callers without the prop —
    every ordinary form wand — keep their own banner, correctly: they have no
    balance gate.

*Also observed, not changed:* the share sheet's OG preview is an empty bordered
box while `/og/...` generates (~4 s cold in dev, cached after). It fills in
correctly. Giving it a loading treatment would be new behaviour, so it is flagged
rather than invented.

### Dev-DB and machine residue

| created | cleanup |
|---|---|
| 1 character `Sweep QA Probe` (lineage `ff866f91…`, via `POST /api/characters/create` as `nav-qa-step2@local.dev`) | deleted via `DELETE /api/characters/[id]` — lineage row **0** |
| 1 chat on that character (`f7956cff…`, via `POST /api/chats/[characterId]`) | deleted via `DELETE /api/chat-sessions/[chatId]` — chat row **0**; the QA account is back to **0** chats |
| nothing published | `published_character` for that lineage **0** — the publish modal was opened and its agree-checkbox toggled to prove the gate, then **cancelled with Escape** |

Dev server on :3005 stopped and `.next-sweep` deleted; `tsconfig.json` reverted
(the dev server appends its dist-dir type globs). The two throwaway audit scripts
(`audit-sweep.js`, `overflow-sweep.js`) were deleted and are not committed. No
seeded rows remain.

---

## Open-question triage (2026-07-30)

The owner triaged every question still open after the final sweep. **25 closed,
7 remain.** Each closed question is annotated in place in its step's section
(`~~strikethrough~~ — closed (2026-07-30 triage)`); this section is the roll-up
and the record of the four code fixes the triage produced.

### Closed by ratifying the shipped default (19)

3, 4, 5, 7, 13, 14, 15, 18, 19, 20, 23, 24, 25, 27 · studio 12, 13 ·
moderation 1, 4, 5 — no code change; the shipped behaviour is the decision.
Rationale inline at each question.

### Closed because already satisfied (2)

- **2 (hidden-by-creator tombstone)** — built by slice 5c under decision 19,
  after step 1 recorded the question. Creator sees the dashed tombstone tile;
  everyone else's query excludes it; covered by `test:community-images`.
- **12 (drawer ⋯)** — was never built ("Skipped" in the question itself);
  stays unbuilt until the design defines its contents. Nothing to remove.

### Closed with a code fix (4)

1. **17 — the `/s` fork band pins on mobile.** `max-sm:sticky max-sm:z-30` on
   the band (`s/[id]/[[...slug]]/page.tsx`): rides the viewport bottom during
   the transcript, releases into flow once passed — CSS only, no observer.
   Signed-in offset `calc(68px + env(safe-area-inset-bottom))` (the AppFooter
   clearance formula), inline style per the Turbopack env() trap; logged-out
   offset is the safe-area inset alone. Desktop stays `static`.
2. **22 — shelf headers show TRUE totals.** New
   `countPublishedChatsForPersona` / `countPublishedChatsForCharacter`
   (`lib/community/published-chats.ts`) share each list's WHERE via extracted
   `personaShelfWhere` / `characterShelfWhere`, so header and shelf can never
   drift. Wired into `/p`'s shelf header and `/c`'s shelf header + hero
   "published stories" stat. Both EXPLAIN as index scans at 200k rows
   (`db:explain`, `published_chat_persona_idx` / `_character_idx`).
3. **28 — actorless inbox rows lead with the target's art.** `inbox/page.tsx`
   derives `leadArt` (actor avatar, else target art unless it's a takedown) and
   `trailArt` (only when an actor holds the lead): one image per actorless row,
   in the slot the eye scans first, `rounded-md` (square = art, round = face).
   Takedown rows keep the red glyph — severity outranks art.
4. **29 — one insufficient-balance notice in the studio.** `useGenerateWand`
   grew `onInsufficient`: on a 402 the wand stays idle and hands the fact to
   the host; the studio passes `setPhase("insufficient")` so its own gate
   renders immediately (no race against the async balance query). All other
   wand callers keep their own top-up banner — they have no balance gate. New
   jsdom case: "routes the wand's 402 into the studio's own gate — one notice,
   not two".

### ~~Still open — genuinely the designer/owner's (7)~~ → all closed same day

**11** (lorebook-save vs promote — the mock names a different feature),
**16** (three blue primaries on the logged-out character page),
**21** (public copy counts leak adoption + need a denormalized column),
**26** ("Stills" vs "Gallery" — the two hi-fi docs contradict each other),
**studio 14** (a tile-scale 18+ badge is a design asset),
**moderation 2** ("Reopen on author" is a new engine),
**moderation 3** (splitting the report-reason vocabulary is a migration +
user-facing taxonomy change).

*(Closed later the same day — see "Owner rulings close the final 7" below.
**Zero design questions remain open.**)*

### Owner rulings close the final 7 (2026-07-30, second round)

The owner answered all seven as multiple-choice. Four ratified the shipped
state (11 promote-to-library stands · 21 no public copy counts · moderation 2
not built · moderation 3 the 5-reason set stands — rulings inline at each
question). Three changed code:

1. **26 — "Gallery", not "Stills".** Nav Hi-Fi's name wins. Renamed in
   `app-nav.tsx` (nav row), `gallery/page.tsx` (`<h1>`, `<title>`, analytics
   `entity_name`). The URL was `/gallery` all along; `/c/[id]`'s per-character
   section keeps its own "Gallery" heading.
2. **16 — the guest strip's Sign in is a quiet link.** Demoted from a filled
   `bg-primary` button to an underlined `text-primary` link on
   `c/[id]/[[...slug]]/page.tsx`; the `PublicHeader` keeps its Sign in and
   Start chat is the screen's one blue primary.
3. **studio 14 — no 18+ badge on library tiles.** The 8px tile variant is
   removed from `image-library.tsx` (the tile is the owner's private view);
   the image viewer's `headerExtra` and the studio result keep the full-size
   `ExplicitBadge`.

Verification for this round: `npx tsc --noEmit` + `npm run lint` +
`npm run test:guards` + `npm test` (39 files / 363) green; grep confirms the
only remaining "Stills" in `src/` are the two explanatory comments, and
`ExplicitBadge` keeps its viewer + studio mounts. Browser-checked (own server
on :3023, `NEXT_DIST_DIR=.next-oq2`, `CHAR_GALLERY=on` + `CHAR_FAKE_IMAGE=1`):

- **26**: `/gallery` renders "Gallery" as `<h1>` and `<title>`, zero "Stills"
  in the DOM. The sidebar row itself is volume-gated off in dev (needs
  `GALLERY_NAV_MIN_IMAGES` live images) — its label is the single-sourced
  `GALLERY_ITEM`, which grep covers.
- **16**: the guest strip's Sign in computes as an underlined `text-primary`
  link with a transparent background. The fold's remaining filled blues are
  the header's Create account and Start chat, as intended. (The signed-out
  comments composer far below keeps its own blue Sign in — that is
  `comment-forms.tsx`'s documented "one blue action", out of this question's
  scope.)
- **studio 14**: a generated image flipped `explicit=true` renders its library
  tile with NO badge, and clicking into the viewer shows the full-size
  `bg-after-dark` 18+ pill (measured `text-[9px]` classes intact).

Machine residue: probe character + its image deleted through the real API
(rows re-queried to 0), the temporarily seeded wallet row deleted, server on
:3023 stopped, `.next-oq2` removed, `tsconfig.json` reverted.

### Verification

- `npx tsc --noEmit`, `npm run lint`, `npm run test:guards` (113 route-guard +
  38 client-cleanup + community-urls + 40 migration checksums + `drizzle-kit
  check`), `npm test` (**39 files / 363 tests** — includes the new OQ-29 case) —
  all green.
- DB suites over real HTTP: `test:community-images` 77/77,
  `test:persona-publish` 83/83, `test:chat-publish` 99/99,
  `test:community-notifications` 54/54, `test:chat-fork` 71/71,
  `test:images` 164/164, `test:character-publish` 97/97.
- **Browser pass** (own server on **:3022**, `NEXT_DIST_DIR=.next-oq`, webpack
  dev; no running dev server touched), signed in as the reusable
  `nav-qa-step2@local.dev`:
  - **17**: at 390×844 mid-transcript the band computes
    `position:sticky; bottom:68px; z-index:30` and its rect bottom sits exactly
    at `844 − 68` (pinned above the tab bar); scrolled past, it releases into
    flow (rect bottom 101). At 1440×900 it computes `static`.
  - **22**: `/p` header "Published chats using this persona 1" and `/c` header
    "Public chats 1" + hero "1 published story" against a seeded story.
  - **28**: a seeded actorless `reacted` notification renders ONE image — the
    target's `/api/public-avatar/…` at 26px `rounded-md` on the left, no right
    thumb.
  - **29**: with the wallet at **$0.00** the auto-derive `POST
    /api/tasks/generate` answered **402** and the page shows exactly one
    "This image costs …" gate and zero "out of credit" banners.

### Dev-DB and machine residue

Seeded for the pass and deleted after (rows re-queried to 0): one
`published_persona` + version (`qaqaqaqaqa77`), one `published_chat`
(`qaqachat7777`) + 20 messages, one `notification` (`qa-notif-oq28`), and one
QA-owned character created through the real
`POST /api/characters/create` and removed via `DELETE /api/characters/[id]`.
Dev server on :3022 stopped, `.next-oq` deleted, `tsconfig.json` reverted.
`.next-charimg` (a suite's dist dir) was deleted — its server left a truncated
`routes.d.ts` that broke `tsc` via the `.next-*` include globs; it regenerates
on the suite's next run.

---

# Image-generation entry points

New handoff package: `docs/design_handoff_image_entry_points/`. One section per
step of its `AGENT_PROMPT.md` order (2a+2c → 4a/4b/4c → 1a → 3a/3b+5a/5b → 2b).
The studio itself is step 9 above and is NOT rebuilt here — these surfaces link
into it.

## Entry step 1 — Composer image mode (2a + 2c) (2026-08-03)

Design frames: `#h2a` (image mode — same bar, retrained) and `#h2c` (the payoff
lands in the thread), plus the composer button in `#h4a` and the SYSTEM NOTE's
discoverability ladder.

### Done

**The ✨ lives in the composer, and nowhere else on the screen.**
`ImageModeButton` (`src/app/chat/[id]/chat-image-mode.tsx`) sits left of the
field at `h-11` (the textarea's own min-height, so the row still lines up) and
walks the ladder verbatim:

| rung | state | rendering |
| --- | --- | --- |
| 1 | empty field, < 3 generations | labeled pill — ✨ + "Image", violet outline |
| 2 | typing, **or** ≥ 3 generations ever | icon-only, same seat, same 44px |
| 3 | always | `title` + `aria-label` "Generate an image" |
| — | in image mode | filled violet (`bg-remix`), `aria-pressed`, tap = back |

The generation counter is `char.image.generations` in localStorage — a teaching
counter, not a gate, so a wiped one simply re-teaches. Rung 4 (the mobile
one-time coach mark) belongs to frame 4c and lands with entry step 2.

**The bar flips in place.** `useChatImageMode` returns `{active, button, bar,
cardsAfter, reset}` — the `useGenerateWand` shape, for the same reason: the chat
panel places the pieces itself and never grows a second composer. In image mode
the same row renders ✨ · field · Generate, where Generate is `Button` in Send's
exact seat (`h-11 w-11 rounded-full sm:w-auto sm:px-4`), still the ONE blue
primary. Field border carries the wand state: `border-remix/40` + the
`✨ From this scene` tag while the text is the wand's, `border-primary/55` the
moment the user types over it (tag drops). Under it, the studio's own pills —
count stepper and the priced model chip (green `text-success`, the only money on
the surface) — behind the mono `esc returns to chat — draft kept` hint. Esc (and
the ✨ itself) flips back; the chat draft was never touched, so it is still
there. Nothing navigates.

**The prompt is the moment, not the card.** New managed task
`image_prompt_from_scene` (`src/lib/prompts/tasks.ts`) — same shared
`IMAGE_PROMPT_FORMAT_RULES` / `IMAGE_PROMPT_CONTENT_RULES` prose as its two
siblings, plus one instruction that the END of the excerpt outranks the card.
`description` is `contextVar` here, not `descriptionVar`: the scene carries the
weight, so a thin character must still be able to visualise a moment. The
excerpt is the last 6 non-hidden turns, speaker-labelled, capped at 6 000 chars
(`sceneFrom`, unit-tested in `chat-image-mode.test.tsx` — newest-turns-not-
oldest and hidden-turns-excluded are both silent failures in the UI). The wand
auto-derives ONCE per fresh entry: the prompt is lifted above the bar, so
escaping and re-entering re-uses what you already paid for.

**The payoff lands in the thread (2c).** `ImageResultCard` is a centered
`max-w-[330px]` system card anchored after the message the user was reading —
the same anchoring mechanism the "now speaking as …" dividers already use.
Violet ring (`border-remix` + `ring-remix/20`) marks the pick, tap any tile to
move it; caption is `✨ generated · saved to your gallery`; actions are
↻ Regenerate · Use as portrait · ⤓ · **✨ Another** (violet pill, right).
Arriving images hold a `PendingImageTile` each. "Use as portrait" reuses the
gallery panel's existing session-only swap; a delivered image refreshes the same
SWR list the ▤ chip counts, so the gallery total moves live.

**Shared machinery, not a second copy.** Two extractions, both consumed by the
studio and the chat bar:

- `src/components/images/use-image-generation.ts` — the POST loop, the 429
  rate-brake-and-resume, the 402/422/other → notice mapping, the in-flight tile
  count, the wallet read, and the rule-12 abort-on-unmount. Requests are
  *tagged*, so each result card's skeletons resolve independently of a sibling's;
  the studio uses the anonymous bucket and behaves exactly as before.
- `src/components/images/image-settings.tsx` — `useImageCount` (the
  `char.image.count` key), `ImageCountStepper`, `ImageModelChip`. The caption
  says the chat's settings ARE the studio's pills, including the remembered
  count, so there is one source (fragility rule 3).

### Deviations

- **The result card is session state, not a stored message.** 2c says results
  land in the thread and are auto-saved to the gallery. The images *are*
  persisted (that is the API's job) and appear in the gallery/filmstrip
  immediately; the CARD is ephemeral and does not survive a reload or a chat
  switch. Persisting it means a new message kind in the chat doc — which reaches
  the store schema, export, import, publishing and the prompt composer. That is
  its own change, and the design package doesn't ask for it.
- **↻ Regenerate vs ✨ Another.** The mock shows both with no stated
  difference. Read as: **Another** = one tap, same prompt, new roll, appended to
  the same card (the caption's "compounding loop"); **Regenerate** = reopen image
  mode carrying that card's prompt, so it can be tweaked before firing. Neither
  deletes anything.
- **Model chip order.** The mock puts `2 images` left of the model chip; the
  studio's row is model-then-stepper. The chat row follows the mock; the studio
  row is unchanged.

### Not done in this step (by design)

Frame 4a's filmstrip and labeled ▤ Gallery door, 4c's mobile pill and coach
mark, and 2b's moment nudge — entry steps 2 and 5.

### Verified

`npx tsc --noEmit` clean · `npm run lint` clean (the new handoff folder joins
the other two designer-authored mock dirs in `globalIgnores` — `support.js` is
reference art, not app code) · `npx vitest run` 397/397 · `npm run test:images`
164/164 · `npm run test:prompt-store` 27/27 · `test:prompt-admin` 26/26 ·
`test:task-exec` 46/46 · `npm run test:guards` clean. No hard-coded hsl/hex in
any new file.

**Not yet verified:** no browser pass has been run on this step — the states
below are code-level only and need a real pass (a seeded character + the
`CHAR_FAKE_IMAGE` seam on a separate port/dist dir): the flip and its focus
move, the auto-derive spinner, the 402 shortfall banner replacing the pill row,
a 422 refusal keeping the prompt, and the mobile 44px row at 390px.

### Open questions

1. Should the result card persist across reloads? (See the first deviation — it
   is a chat-document change, not a UI one.)
2. Is the Regenerate/Another split above the intended one?
3. Image mode currently offers no negative prompt or seed, unlike the studio's
   API surface. Assumed deliberate — the bar is the fast path.

## Entry step 2 — Discover card redesign (3a + 5a) (2026-08-03)

Design frames: `#h3a` (card hover row + right-click menu) and `#h5a` (split-
target card + menu entry).

### Done

**The poster card is gone.** `discover-card.tsx` was a full-bleed 3:4 poster —
art with the copy on a bottom scrim, plus a sheen sweep, a hover zoom+saturate,
tag pills, the spotlight badge, the reaction heart, the hover "Start chatting"
pill and the ⓘ peek button. It is now the frames' STACKED card: 3:4 art on top,
a text block below it on `bg-card` inside a rounded border. Deleted per the
brief: tag pills (and their `TagAnchor`), spotlight badge, reaction count, sheen,
hover CTA pill, `CharacterPeekButton`. Kept: the saved chip, the remix corner
glyph, the image-error fallback, the stretched link into chat, and the H3
variants button.

`character-peek.tsx` and `peek-data.ts` are untouched and still live — the
`/library` page mounts them; only Discover stopped passing `peek`.

**Three facts, two actions.** The text block is name row → tagline → creator
byline. The card (and its Chat chip) go to chat; the NAME goes to `/c/`, taking
link treatment on hover (primary blue, underline at `decoration-primary/50`, a
trailing →). The compact blue **Chat** chip fades in on hover and is the card's
only button — always visible on touch, which has no hover to reveal it. The
byline is a 16px `Avatar` + `by @handle` → `/u/[handle]`, always visible, handle
underlining on hover; a legacy/deleted creator is named but not linked, because
there is no profile to land on.

**The art is a carousel.** Frames are `[card art, ...newest gallery shots]`, so
"no gallery yet" is simply a one-frame carousel with no pill. Desktop cycles on
hover and stops at the end (a preview, not a slideshow), resetting to the
portrait on leave; touch swipes horizontally, and a drag with more vertical than
horizontal travel is left alone so the page still scrolls. The dots + count pill
at bottom-center caps at 4 dots, carries the TRUE live total, and opens the peek.

**The menu** (`discover-card-menu.tsx`) opens on right-click or a 500 ms
long-press (cancelled by 10 px of travel, so a scroll never triggers it), in the
frames' order with **View character** directly under Start chat: Start chat ·
View character · View gallery ·N · ✨ Generate images (violet) · ─ · View creator
· Save for later. It is a real `role="menu"`: esc / outside pointer / scroll
close it, arrow keys walk it, the first item takes focus on open, and it flips
away from the viewport edges. "Save for later" toggles the existing private
favorite through `POST /api/community/favorites`, optimistically, and rolls back
and says "failed" if the request does (rule 13).

**Server plumbing** (`(discover)/page.tsx`): ONE `listGalleryForCharacters()`
feed read for the whole grid (capped at 600 tiles) bucketed per character, plus
one `favoritedTargetIds()` batch — never a request per card. New in
`lib/community/favorites.ts`: `favoritedTargetIds()`, still userId-scoped and
still countless (it answers only about the caller's own rows; the PK leads with
`user_id`, so it is a prefix scan of one user's favorites, never a scan of a
target's savers).

**`/start?to=images`** — new, and the reason ✨ Generate images works from a
character the viewer doesn't own yet. `StartDestination` is a CLOSED union of two
literals in `urls.ts` (never a caller-supplied redirect, rule 9); the route runs
the identical clone + 18+ + onboarding gates and only the last hop differs.
`bumpChatStarted` fires for the chat destination only — opening the studio is not
starting a chat, and counting it there would inflate the one stat creators read.

### Deviations

- **The spotlight cell survives, its badge does not.** The brief removes the
  badge; the 2×2 grid cell is a Discover-grid feature, not a card feature, so it
  stays — the card just flexes its art to fill it and scales the name/tagline.
- **`favorited` is server-seeded.** The frames only draw the menu row. Without
  the initial state the first tap could silently UN-save, so the grid reads it in
  the one batch above.

## Entry step 3 — Gallery peek overlay (3b + 5b) (2026-08-03)

New `gallery-peek.tsx`. `character-peek.tsx` was NOT modified — that profile
dialog answers a different question and stays.

Header is 28px avatar + name as ONE link to `/c/` (blue, underlined, →) — the
universal profile convention, and the reason 5b drops the redundant "View full
character page" footer row. Beside it, `N images · by @handle`, then ✕. Body is a
4-col grid of 3:4 thumbs (8 max), the last carrying the `+N` overflow against the
true total; any thumb opens the EXISTING `ImageLightbox` with its nav wired, so
arrow keys and touch swipe come for free. Footer is exactly two equal-width
exits in the frames' order: violet-outline **✨ Generate images** LEFT, blue
**Start chatting** RIGHT (primary position).

Overlay, not a page: esc and click-out close it, the lightbox owns Escape while
IT is open, and the body's scroll is locked and then **restored to the exact
prior offset** on close — "lands back at the same scroll" is the caption, and
`overflow:hidden` alone does not guarantee it.

Opens from the card's dots pill and from the menu's View gallery.

## Entry step 4 — Sidebar (1a) (2026-08-03)

**`✨ My images`** (`nav-images.tsx`, mounted by `app-nav.tsx`) — violet row under
the primary destinations, → `/images`, the viewer's cross-character library. New
page `(app)/images/` (inside the route group, so it inherits auth / 18+ /
onboarding — the route-group trap; moved to `src/app/images/(index)/` with its
own gate layout on 2026-08-23 when the private viewer `/images/<ref>` landed —
see "My images → /images/<ref>" below) rendering the studio's own
`ImageGridView` plus the shared lightbox (since replaced by the link tile); `ImageGridView.onBack` became optional so the
standalone page doesn't grow a dead "← Viewer" button. Named to sit beside the
community `/gallery` without collision: Gallery = everyone's published images,
My images = yours.

**The unseen dot** is an 8px violet dot driven by a timestamp, not a count
(`lib/images/unseen.ts`): an image is unseen when it finished after the last time
you opened the surface that shows it. It follows the same teach-then-collapse
ladder as the ✨ button — a tiny `NEW` label rides beside it until the user has
followed it twice (`NEW_LABEL_FOLLOWS`), then the bare dot carries it. Tooltip
"New images since your last visit", always. Cleared by opening `/images`, keyed
to the newest image so a render finishing WHILE you read stays unseen.

**"Your latest"** sits above the profile row on the expanded desktop sidebar:
newest 2 thumbs + a live spinner tile while any batch renders, `✨ Generate more`
→ the newest image's own studio ("more of what you were just making"), and the
quiet green wallet balance. It renders NOTHING when there is nothing to show.
Collapsed rail: icons only, the ✨ icon carries the same dot, no content thumbs
beside the account avatar. Chat's rail carries neither — and pays for neither
read.

**The live-spinner signal** is `lib/images/generation-activity.ts`: a module
counter + `useSyncExternalStore`, bumped by `useImageGeneration`. The sidebar is
a sibling of every surface that can generate, with no common React ancestor, and
this is a smaller answer than threading a provider through the whole shell.
Per-tab and non-persistent on purpose.

### Deviations

- **Mobile gets My images in the "More" sheet**, as a plain row (no dot). The
  phone has no sidebar and the bottom bar's slots are fixed destinations; without
  it the library would be unreachable from phone chrome.
- **Two extra client reads in the shell.** The row's dot and the strip both need
  the image list, so `AppNav` (non-rail) fetches `/api/images?scope=all` and
  `/api/billing/balance` through SWR with `revalidateOnFocus: false`. Deduped per
  key for the session. Flagged as the one real cost of this step.

## Entry step 5 — Chat gallery surfaces (4a/4b/4c) (2026-08-03)

**The corner chip is gone.** `GalleryChip` (which floated ▤ N on the portrait's
corner and sat in the mobile control row) was deleted and replaced by the two
doors the frames draw.

**Filmstrip (4a)** — `GalleryFilmstrip` in `chat-header.tsx`. The portrait band
is now a flex column: the art FLEXES, the strip is `flex-none` and always closes
the column. Newest 3 thumbs + a `+N` overflow tile whose art is the 4th image;
the +N tile IS the view-all, so there is no label row. Any thumb opens the
existing `GalleryPanel` **on that image** (new `openImageId` prop: it forces the
"Yours" segment and the lightbox in one render-time adjustment, so the panel
never flashes the grid first). An arriving render shows a dashed spinner tile at
the head; a finished-but-unseen one gets the violet ring (2px + `ring-3` glow)
and the `NEW` tag. Read-only — no ✨ competes with the composer's.

**Header door (4b)** — `GalleryDoor`, a labelled violet-outline `▤ Gallery [N]`
beside Memory in the desktop header, with an 8px violet corner dot for unseen
finished renders that clears on open.

**Mobile (4c)** — `MobileGalleryPill`, a 44px glass pill bottom-right of the art
header (new `galleryPill` slot on `MobileArtHeader`, anchored to the ART rather
than the top control row): `▤ N` + a live 22px thumb of the newest image →
full-screen gallery. And the **one-time coach mark** on the composer ✨ ("Make an
image of this scene"): coarse pointers only, first chat-open only, dismissed by a
tap anywhere (one `pointerdown` listener, `{ once: true }`), and never shown
again once the user has generated even once — using the icon beats seeing a
label.

Unseen state is per character, client-side (`useChatImagesSeenAt`) — the same
clock the sidebar uses, at a different scope.

## Entry step 6 — Moment nudge (2b) (2026-08-03)

A violet `✨ Visualize this moment` pill rendered in the THREAD's flow after the
last turn, above the composer — never a toast. Tapping it enters image mode,
which derives from a scene excerpt that already ends on that turn, so it is
pre-filled with exactly that moment. ✕ snoozes for the session.

Trigger: `isSceneSetting()` — the last visible character turn is ≥80 chars and
matches at least 2 of 4 cue families (location · light/weather · outfit ·
action/posture). Throttle: at least `NUDGE_EVERY` (10) messages since the last
nudge. Snooze: `sessionStorage` read through `useSyncExternalStore`, so a ✕
survives a reload and a chat switch, reaches every mount in the tab, and needs no
setState-in-effect.

`ponytail:` the cue heuristic is deliberately not a model call — a nudge that
costs an inference per turn is one nobody would ship. The upgrade path is already
in the product: the memory extractor writes a SCENE snapshot
(location/outfit/present cast), so "the scene changed" is the real signal the day
we want to spend a read per turn on it. Named in the code comment.

### Verified (steps 2–6)

`npx tsc --noEmit` clean · `npm run lint` clean · `npx vitest run` **401/401**
(4 new `isSceneSetting` cases beside the 4 `sceneFrom` ones) · `npm run
test:guards` 113 + 45 + 40 passed, drizzle check clean · `npm run test:images`
164/164 · `npm run test:route-guard` 113/113 · `npm run test:community-urls`
clean. No hard-coded hex/hsl in any file touched; the two on-artwork scrims use
`bg-black/70`, matching the studio's existing `GLASS_PILL`. Three radii the
frames call for resolved to existing tokens (`rounded-sm` = 8px, `rounded-lg` =
12px); `--radius-15` was added to the scale for the peek's 15px shell.

**Not yet verified:** no browser pass has been run on any of these steps. The
states below are code-level only: the carousel's hover-cycle and swipe, the
long-press menu on a real touch device, the peek's scroll restoration, the
sidebar strip's live spinner during a real batch, the filmstrip's NEW ring, the
mobile coach mark at 390px, and the nudge actually firing mid-roleplay.

### Open questions

1. The nudge's cue list is English-only. Non-English roleplay never nudges —
   acceptable for v1, or should it fall back to a length/paragraph heuristic?
2. `✨ Generate more` in the sidebar strip targets the newest image's character.
   For a persona-rooted newest image it falls through to `/library`. Should
   personas get a studio door there instead?
3. The Discover gallery feed is capped at 600 tiles per render. A catalog past a
   few hundred characters will start showing empty carousels on the tail of the
   grid — is a per-character `DISTINCT ON` query worth it at that point?

---

## Lightbox step 1 — Desktop stage + footer (2026-08-08)

Design doc: `docs/design_handoff_lightbox/Image Lightbox Hi-Fi.dc.html` frame 1b.
Scope: the full-viewport split layout, chrome off the art, the 46px stage
footer, and the ⋯ menu consolidation. Rail content redesign is step 2; mobile
(2a/2b) is step 3; the full states pass is step 4.

### Done

**Layout** (`ImageLightbox` in `(public)/c/[id]/[[...slug]]/page.tsx`) — the
boxed `max-w-5xl` card inside `PublicShell` became a viewport-filling split:
`min-h-dvh` column on mobile, `h-dvh` stage+rail row from `lg`. The live branch
drops `PublicShell` entirely (the mock's "no page shell"); the tombstone branch
keeps it — a dead image is a page, not a viewer. Gates verified intact: the
root layout owns `ConsentGate` (the 18+ modal fired on the lightbox in the
browser pass) and the `(public)` layout owns the minor/onboarding redirects.

**Zero chrome on the art** — counter/views pills and the ☆ ↗ ⋯ ✕ cluster left
the art area. Only ✕ (now top-LEFT, per mock) and ‹ › float on the backdrop,
recolored to the card plane (`bg-card/85-90`). Stage stays `bg-sidebar` (mock's
4% has no token; 6% reads the same — pre-existing note kept).

**Stage footer (46px)** — counter · views · 18+ chip (moved out of the rail
byline) left; ☆ ↗ ⋯ right. Two shared components grew a prop so their popups
work from the viewport's bottom edge, both mount-restyles not forks:
`ShareSheet placement="up"` (popover opens `bottom-full`) and `FavoriteStar
floatPrompt` (the sign-in/error prompt floats above the button in a card
instead of being clipped by the 46px bar).

**⋯ menu** (`src/components/community/lightbox-menu.tsx`, new) — Download ·
Report image (hidden for the publisher; muted red, reuses the exported
`ReportModal`) · Hide from this page (creator; `ImageHideToggle` gained a
`variant="menu"`) · Delete this image… (publisher; NEUTRAL row — red only on
the confirm step). The rail's inline manage row is gone; the hidden-image note
moved into the menu. `DeletePublishedImage` was split: the confirm modal is now
`DeleteImageConfirm`, mounted OUTSIDE the popover conditional (Modal portals to
body, so a click inside it reads as an outside click and would unmount a
modal living inside the menu). The gallery-tile pill triggers are unchanged.

### Deviations

- Dropping `PublicShell` also drops `AppThemeShell`'s gender theme tint for
  signed-in users on this one surface — Start chat renders the default blue.
  The mock draws exactly that (one blue primary); flagging in case the tint
  was expected to follow.
- Escape with the ⋯ / share popover open both closes the popover AND dismisses
  the lightbox (`LightboxKeys` and `usePopoverDismiss` both listen).
  Pre-existing behavior (ReportMenu had it too), unchanged in this step.

### Verified

`npx tsc --noEmit` clean · `npm run lint` clean (handoff folder added to the
eslint ignore block like its three siblings) · `npm run test:guards` all pass ·
`npm run test:community-images` **77/77** (covers `?img=` resolution, publish
canonical URLs, hide/delete/tombstone, SSR strings: byline, handle, Comments,
Start chat funnel). Browser pass at 1440×900 signed-out: consent gate fires,
layout matches 1b, ⋯ opens upward with Download/Report, share panel opens
upward with the OG preview + blurred-card note, ☆ floats its sign-in prompt,
Esc lands on `…#gallery`. No hard-coded hex/hsl added.

**Not yet verified:** publisher/creator/signed-in menu states in a browser
(code-level only until the step-4 states pass); ‹ › arrows (dev DB has a 1/1
gallery); mobile is deliberately still the stacked step-1 layout.

---

## Lightbox step 2 — Desktop rail (2026-08-08)

Design doc: frame 1b's rail. Scope: the three-zone rail — pinned funnel
header, byline + reactions, comments filling all remaining height with the
composer pinned.

### Done

**Funnel header** — tags demoted from a standalone chip row into the subtitle
line under the character name: the shared `TagChip` in quiet clothes
(`border-0 bg-transparent p-0 text-[10px]` via its className seam — cn is
twMerge, so the overrides are real), single line, `overflow-hidden`. Thumb +
name + the surface's one blue **Start chat** unchanged.

**Byline row** — gained the mock's age: `published by <AttributionChip> · 2d`
via `formatRelativeTime(image.publishedAt, { suffix: false })`. The chip
(28px avatar + name @handle) stands in for the mock's 20px circle — reuse
over a bespoke mini-avatar. ReactionBar moved into this block as its own row.

**Comments fill** — `Comments` grew `layout?: "page" | "fill"` (default
`page` renders byte-identical to before; the three other mounts untouched —
`test:chat-fork` 71/71 green). In `fill`: the section flexes into all
remaining rail height, the header (count + Top/New) pins top, the list
scrolls in an internal `overflow-y-auto`, and the composer renders LAST in a
hairline-topped strip — pinned. The rail itself stopped scrolling
(`lg:overflow-y-auto` removed from the aside).

### Deviations

- The mock draws a one-line input + Post as the pinned composer; the shared
  `CommentComposer` card (textarea + count + Post) is mounted as-is inside
  the pinned strip instead of being forked into a slim variant.
- The mock's byline avatar is a bare 20px circle + handle; `AttributionChip
  size="compact"` (28px + name + handle) is reused unchanged.

### Verified

`tsc` + `lint` clean · `test:guards` all green · `test:community-images`
77/77 · `test:community-social` 77/77 · `test:chat-fork` 71/71 (Comments'
home mount, default layout unchanged). Browser passes at 1440×900: signed-out
(empty state + disabled composer with Sign in pinned bottom) and signed-in as
the QA account with 8 seeded comments — list scrolled internally
(scrollTop 510 / scrollHeight 1042 / clientHeight 532) while the composer
stayed pinned; comment rows render with Delete on own rows. QA comments
hard-deleted and the account's emailVerified flip reverted afterwards.

**Not yet verified:** a long comment list on the character-page mount was not
re-checked in a browser (layout="page" classes are unchanged, tests green).

---

## Lightbox step 3 — Mobile viewer + bottom sheet (2026-08-08)

Design doc: frames 2a/2b. Scope: full-bleed art, top scrim, touch paging,
and the two-state bottom sheet. Desktop (`lg:`) untouched — verified pixel-same
after the restructure.

### Done

**Full-bleed viewer** — mobile stops being the stacked step-1 column: `main`
is `h-dvh` at every width now, the art renders `object-cover object-top`
full-bleed below `lg`, the 46px stage footer and the ✕/‹ › backdrop chrome are
`lg`-only.

**Top scrim (2a)** — gradient from the stage plane (`bg-linear-to-b
from-sidebar/80`), carrying ✕ (round) · one `4 / 23 · 18+` pill · ☆ ↗ ⋯.
Second mounts of `FavoriteStar`/`ShareSheet`/`LightboxMenu` (the footer trio is
hidden here); `LightboxMenu` grew the same `placement` prop `ShareSheet` got in
step 1, and `FavoriteStar.floatPrompt` widened from boolean to
`"above" | "below"` so the scrim's prompt drops downward.

**Touch layer** (`lightbox-touch.tsx`, new) — transparent `lg:hidden` layer on
the art: horizontal swipe pages via the SAME hrefs the ‹ › links carry
(`router.push`, server-rendered contract intact), swipe-down dismisses to
`#gallery`, a plain tap dispatches `char:lightbox-art-tap`.

**Bottom sheet** (`lightbox-rail.tsx`, new) — the aside became `LightboxRail`,
a client shell wearing both layouts: static 300px rail from `lg`, fixed
`bg-card` sheet below. Content stays server-rendered (passed as `pinned` /
`comments` slots). Peek = handle + funnel + byline/reactions with comments
hidden; up = `72dvh` with comments filling and the composer pinned — the same
zones verbatim, per the README ("the sheet peek is 1b's rail header + reaction
row verbatim"). Expand: tap anywhere non-interactive on the peek sheet, the
handle, or drag up (threshold gesture on handle + pinned zones only — never
the comments list, whose scroll would fight it). Collapse: art tap, handle,
drag down. Position persists across paging via `sessionStorage`
(closed-set read; SSR renders peek and the stored state applies
post-hydration — the one `set-state-in-effect` lint hit is a scoped disable
with rationale). Peek hint `💬 n ↑` is a passive server-rendered span fed by
the existing `countComments` — the whole sheet is the tap target.

### Deviations

- The sheet SNAPS between the mock's two states; drag is a threshold gesture,
  not a finger-following animation. Both drawn states exist; upgrade path is a
  transform-follow if it feels dead on device.
- The scrim carries ↗ and the pill omits views: the caption ("same contents as
  the desktop stage footer") beats the mock on the share button; views stayed
  desktop-only since the mock's pill is `4 / 23 · 18+` exactly.
- The peek's funnel row keeps the tags subtitle (desktop verbatim) instead of
  the mock's `by @mika · 1.2k views` merge — README's "verbatim" line wins.

### Verified

`tsc` + `lint` clean · `test:guards` 5/5 suites green (incl. client-cleanup on
the two new client components) · `test:community-images` 77/77. Browser pass
at 390×844: scrim + pill + trio render, peek matches 2a, tap-expand →
2b (art visible above, comments + pinned composer), reload restores the
stored "up" state, `char:lightbox-art-tap` collapses to peek and persists.
Desktop at 1440×900 re-checked — unchanged.

**Not yet verified:** real swipe gestures (headless can't synthesize touch
runs; paging also needs a >1-image gallery — dev DB has 1/1). The keyboard
fallbacks and links cover the same URLs, but the swipe thresholds deserve one
pass on a physical phone.

---

## Lightbox step 4 — States pass (2026-08-08) · program complete

Scope: verify every state the README lists survives the redesign, runtime
where a role could be reached, plus one behavioral fix the redesign made
prominent.

### Verified at runtime

- **Tombstone** — exercised end-to-end: seeded a `published_image` row for the
  QA account (synthetic `source_image_id`; the one-publication-per-source
  unique index forbids copying the real one), deleted it through the new ⋯ →
  Delete → confirm flow, and the direct `?img=` URL rendered the kept
  PublicShell tombstone ("removed by the person who published it"). The
  seeded row was hard-deleted afterwards; the blob hash stayed referenced by
  the real publication throughout, so no bytes were at risk.
- **Role menus** — visitor signed-out (step 1) and signed-in: Download ·
  Report; publisher (the seeded row): Download · Delete, no Report, and the
  confirm modal is the only red. Creator (+ Hide row) and the hidden-image
  note are **code-level only**: the dev character's creator is the real
  owner account, which a QA pass can't sign into. Both are plain conditional
  mounts in `lightbox-menu.tsx`.
- **Signed-out returnTo** — the SSR sign-in link (composer) carries
  `?next=<canonical image path>`; ☆ and Report receive the same `returnTo`
  prop (☆ verified visually in step 1).
- **Escape layering (the fix)** — `LightboxKeys` now ignores Escape while a
  `[role=menu]`/`[role=dialog]` is open, and listens in the CAPTURE phase:
  in the bubble phase the popover's own document-level handler has already
  unmounted the menu by the time the window handler checks, so the guard
  read "no menu" and dismissed the lightbox too (verified both before and
  after in the browser: first Escape now closes only the menu, the second
  dismisses to `#gallery`).

### Rode along

- Pre-existing red on `main`, unrelated to the lightbox: `env-contract`
  failed because commit af4dcd8 added `CHAR_GALLERY_NAV_MIN` without
  forwarding it in `docker-compose.prod.yml`. Added to the compose
  `environment:` block with its documented default (24).

### Final program verification

`tsc` clean · `lint` clean · `test:guards` 5/5 suites · `test:community-images`
77/77 · `test:community-social` 77/77 · `test:chat-fork` 71/71 · vitest
426/426 (after the env-contract fix). Still owed to a future pass: real
swipe gestures + ‹ › paging on a >1-image gallery (dev DB has 1/1), and a
creator-role browser pass.

---

## Lightbox — owner feedback round (2026-08-09)

Five complaints, four root causes, all fixed:

1. **"Unnecessary scroll" + "Start chat removed"** — ONE bug. The root
   layout's `AppFooter` renders in flow below every page; an in-flow `h-dvh`
   lightbox + that footer = 64px (desktop) / ~176px (mobile) of page scroll,
   and scrolling dragged the whole viewer up — Start chat (top of the rail)
   was the first thing to leave the screen. Fix: the lightbox main is now
   `fixed inset-0 z-40` — a true overlay, footer behind it, zero page scroll
   (z-40 under Modal's z-50 and consent's z-100). Start chat was present at
   every width all along; it now stays pinned.
2. **"Comment input is a disaster"** — the shared card composer (textarea +
   counter + Post in a bordered box) inside the pinned strip was a box-in-a-
   box. `CommentComposer` grew `compact`: one row, field + Post beside it, no
   card, no counter (`maxLength` still caps input) — the mock's form. Only the
   fill mount passes it; page/reply mounts unchanged (`test:chat-fork` 71/71).
3. **"So many duplicates of publisher name"** — the byline rendered the
   chip's name + @handle form, which for a user whose display name equals
   their handle reads "navid @navid". `AttributionChip` grew `handleOnly`
   (avatar + @handle, `user` variant only — legacy/deleted/anonymous have no
   handle) and the byline uses it: `published by @navid · 1h`, the mock's
   exact form.
4. **"Awful borders"** — the rail's funnel/byline hairlines dropped to
   `border-border/60` (the mock's rail hairline is dimmer than --border), and
   the composer card's border went with the compact form.

Verified: `tsc` + `lint` clean, `test:guards` 5/5, `test:community-images`
77/77, `test:chat-fork` 71/71; browser at 1280×700 and 390×844 — no page
scroll at either, Start chat pinned, slim composer, `@handle`-only byline.

### Feedback round 2 — the byline/reactions block (2026-08-09)

The block read as broken: a 28px initials avatar shouting over 10px mono text,
mixed type sizes, and — worst — `ReactionBar`'s empty state (the lone dashed
"+", correct per the wireframe's "zero-count pills live behind +") floating in
a row of its own. Fixes, all shared-component restyles:

- `AttributionChip handleOnly` now renders a 20px avatar dot and 10px handle,
  so the byline is one quiet line: `published by ⓝ @navid · 2h`.
- `ReactionBar` grew `emptyHint` — muted micro-copy beside the "+" while no
  reaction has a count ("be the first to react"), state-aware so it vanishes
  the moment a pill exists. Only the lightbox passes it; other mounts
  unchanged.
- Header tags softened to `text-primary/70`; block tightened
  (`gap-2 py-2.5`).

`tsc`/`lint` clean; `test:community-images` 77/77, `test:community-social`
77/77, guards 5/5.

## Promotions UI — admin + user (2026-08-10)

The promo engine's full surface, in the existing design language (no new
tokens, no new primitives):

- **/settings/billing** — "Redeem a code" section (discriminated-union state
  machine: success `text-success`, uniform invalid `text-destructive`,
  already-redeemed `text-warning`, unverified as the amber advisory panel with
  a resend-verification CTA, a live 429 countdown, and a network-failure state
  whose copy is never the invalid-code message), the promo-credit line under
  the balance, primary-tinted bonus-offer lines (Gift glyph) inside Add funds,
  and promo-aware ledger labels from the new shared
  `src/lib/billing/ledger-labels.ts` (admin page now imports the same map —
  its local KIND_LABEL copy is gone).
- **/admin/promo** — stat row + risk-review-style desktop-table/mobile-cards
  list with StatusBadge statuses and a granted-vs-budget bar (amber at ≥90%,
  amber "no cap" for budgetless), destructive-outline "Pause all active"
  button behind a ConfirmDialog, and a create form driven by the imported
  promo-config zod schemas (USD inputs, percent-XOR-flat radio, inline field
  errors, amber stacking/budgetless advisories).
- **/admin/promo/[id]** — prompts-detail pattern (server-seeded state,
  mutations refetch): canTransition-derived status buttons (End = destructive
  confirm), config/schedule editor reusing the create form's field groups,
  codes table (copy with transient "Copied ✓", one-click disable, bulk XOR
  custom generation w/ $5-ceiling pre-check, batch shown once in a mono
  textarea), paginated redemptions table, audit tail.
- **/admin/billing** — three promo StatCards, a sortable Promo column in the
  users table, and the Payment-rails panel (per-rail badges; drifts as
  destructive-bordered incident rows inside a native `<details>`).

Verified: `tsc` + `lint` clean, `test:guards` 5/5, vitest 478/478,
`test:billing:promo` 98/98, `billing-tests.mjs` 111/111 (TEST 11 added for the
new read endpoints); browser pass logged in the session report.

## Creator v2 — slice 1: ideas, suggestions, builds (2026-08-12)

Design: `docs/design_handoff_character_creator/`, wireframe sections 01 (Spark),
02 (Suggestions), 05b (Cast). Data layer only — **no UI**. Slices 2-6 consume
the shapes below verbatim; do not re-derive them.

### Schema (migration `0048_lively_maddog`, down file present, checksums recorded)

`src/db/schema/creator.ts` — three tables, all userId-scoped, all wiped by
`wipeTestFootprint` and by account content erasure.

| table | key | columns |
| --- | --- | --- |
| `creator_idea` | `id` (uuid) | `short_id` (humane ref, unique — the ONLY form URLs/API paths take), `user_id`, `text`, `created_at`, `last_opened_at` |
| `creator_suggestion` | `id` (uuid) | `idea_id` → idea (CASCADE), `user_id` (denormalized), `name`, `hook`, `blurb`, `tags` jsonb, `status`, `created_at` |
| `creator_build` | `lineage_id` → `character_lineage` (CASCADE) | `user_id`, `idea_id` → idea (CASCADE), `suggestion_id` (nullable, FK-less provenance), `status`, `sections` jsonb, `created_at`, `updated_at` |

Indexes: `creator_idea_user_text_uq` (**the create-or-reopen key**),
`creator_idea_short_id_uq`, `creator_idea_user_created_idx`,
`creator_suggestion_idea_idx` (idea, created_at), `creator_suggestion_user_idx`,
`creator_build_idea_idx` (idea, created_at), `creator_build_user_idx`. All four
shipped queries EXPLAIN'd at 200k rows — index scan, no seq scan (fragility
rule 14).

Character versioning is **not** duplicated: `character_lineage` +
`character_lineage_history` remain the snapshot chain; the creator adds
provenance and build state beside them.

### Contracts encoded

- **The idea is the root and the shelf.** Text is stored verbatim
  (whitespace-trimmed only); `""` is valid (pure inspiration mode) and there is
  exactly one empty idea per user. An exact match REOPENS: one atomic
  `ON CONFLICT (user_id, text) DO UPDATE`, so two tabs cannot fork a twin.
  `reopened` is decided by row identity, never by timestamps. `last_opened_at`
  is bumped by a re-submit AND by opening the cast, but the shelf does **not**
  sort on it — see the re-verification entry below: §01 says "newest first",
  literally `created_at`, and reopening must never reshuffle the shelf.
- **Suggestion lifecycle is bookkeeping, never deletion.**
  `dealt → picked | skipped | dropped_dup`. `skipped` is the pick-rate signal and
  `dropped_dup` is the dedupe audit trail (never charged); "not reshown
  in-session" is a read filter over a WINDOW (`skipped_at` + `SKIP_SESSION_MS`),
  not a permanent hide — again, see the re-verification entry.
  Suggestions carry no portrait column — by design.
- **The cast is a GROUP BY**, not new state: `listCast(userId, ideaId)` joins
  `creator_build → character_lineage → character_card`, so names/avatars always
  come from the card (never a stale creator-owned copy). Deleting the character
  cascades the build row away — no ghost cells.
- **The character row exists from build start.** `startBuild` inserts a `draft`
  row and marks the source suggestion `picked` in ONE transaction; `draft` covers
  both "running" and "abandoned" (the library's resumable DRAFT). Per-section
  failures live in `sections`, never in `status`, so a failed section leaves
  everything already landed intact.
- **Sticky cap.** `settings.creatorMaxSuggestions` (literal union `4|6|8`,
  default 6) — user settings doc, so the existing `PUT /api/settings` is the
  whole persistence story. **No creator-specific pref endpoint**; slice 2 reads
  it server-side, which is what makes it a spend ceiling rather than a hint.

### Shapes + API

- `src/lib/characters/creator-schema.ts` — pure zod, client-safe: the four closed
  unions (`CREATOR_SUGGESTION_STATUSES`, `CREATOR_BUILD_STATUSES`,
  `CREATOR_BUILD_SECTIONS`, `CREATOR_SECTION_STATES`, which are also the DB CHECK
  source), the JSONB readback boundaries, and the wire schemas
  `CreatorIdeaWire` / `CreatorSuggestionWire` / `CreatorCastMemberWire` /
  `CreatorIdeaDetailWire`. `MAX_IDEA_CHARS = 500`, `CREATOR_SUGGESTION_CAPS`.
- `src/lib/characters/creator-store.ts` — `createOrReopenIdea`, `resolveIdeaRef`,
  `getIdea`, `touchIdea`, `listIdeas` (shelf rollups: counts by suggestion and
  build state, `castCount`, first 3 `castAvatars`), `recordSuggestion`,
  `setSuggestionStatus`, `listSuggestions`, `startBuild`, `setBuildState`,
  `getBuild`, `listCast`, `getIdeaDetail`, `deleteCreatorDataForUser`.
  Every write validates ownership of BOTH parents (idea and lineage) and returns
  `false`/`null` on a foreign ref — the same answer as an absent one.
  `listSuggestions` / `listCast` return the newest `CREATOR_LIST_LIMIT` (60) and
  take an optional `limit`; the TRUE totals are always the idea rollup beside
  them (`castCount`, `suggestionCounts`), never `array.length`.
- `POST /api/creator/ideas` → `{ idea, suggestions, cast, reopened }` ·
  `GET /api/creator/ideas` → `{ ideas }` ·
  `GET /api/creator/ideas/[ref]` → `{ idea, suggestions, cast }` (marks the idea
  reopened). All `withUser` + `readJsonBody`/zod.

### Deviations / decisions

- **`creator_build` is its own table, not columns on `character_lineage`.** The
  "build my idea as written" escape hatch (wireframe 02) means a build can have
  an idea but no suggestion, so build state cannot live on the suggestion row;
  and keeping it out of `character_lineage` leaves the core identity table alone
  for slice 3 to churn `sections` freely.
- **No `seq` column on suggestions** — deal order is `(created_at, id)`. Cards
  land one at a time at LLM latency, so a monotonic counter (and the lock it
  needs) buys nothing.
- **Ideas are content, not library metadata**, so `eraseAccountContent`
  (`account-erasure.ts`) now purges creator rows alongside the chats. The
  characters themselves survive; they just lose their idea stamp.

### Verified

`npm run test:creator-store` 65/65 (new suite, wired into `ci-db-suites.mjs`;
tables added to `scripts/lib/test-cleanup.mjs`). `tsc --noEmit` + `lint` clean,
`test:guards` 5/5, `test:route-guard` 140/140, `drizzle-kit check` clean,
rollback→re-apply round-trip clean. Not verified: nothing in a browser (no UI in
this slice). Pre-existing local residue in `llm_prompt_audit` from an earlier
session's prompt-admin run is unrelated to this work.

### Open questions

- ~~Does the shelf want reopening to bump an idea to the top (current behavior) or
  strict creation order?~~ **Resolved** in the re-verification pass below: strict
  creation order, per the annotation.

## Creator v2 — slice 2: the suggestion dealer (2026-08-12)

Design: `docs/design_handoff_character_creator/`, slides `01-spark` + `02-suggestions`,
wireframe §01–02 (annotations win) + hi-fi §01–02. Server only — **no UI**.
Consumes slice 1's store verbatim.

### The money model (deviation from the brief — read this first)

The brief asked for `llm_task_run` rows via `runTask`. **We did not use `runTask`**,
because its metering settles unconditionally and would therefore charge for a
near-twin the dealer drops before display — the one thing the design forbids.

Instead the generation is **platform-paid** (the `image_screen` / `studio_opener`
shape: `getActivePrompt` + `renderTemplate` + `structuredGenerateWithModel` +
`recordInternalTaskUsage`), and the user pays a **flat `SUGGESTION_PRICE_MICRO`
per card that survives dedupe**, reserved and settled exactly like an image.
So "charged == dealt" is true **by construction** — a dup or a failure releases
its reserve; there is no refund path to get wrong, and no reserve-vs-settle drift
(invariant 4 is trivially safe: reserve == settle).

The cost is traceability: these runs write **no `llm_task_run` row**. They are
visible as `usage_event` rows (`kind: "task"`) plus the `creator_deal` row, and
every debit carries `meta.baseCostMicro` from the generation's *real* reported
usage, so margin analytics sees the spend exactly.

### Price + model (measured, not guessed)

`char-concept` — a NEW branded catalog model, **decoupled from the chat catalog**
(`showToUsers: false`, like `char-screen`/`char-extract`): dealing is platform-paid
batch work whose model is repinned from `/admin/prompts` without touching what
users chat with. Backend `z-ai/glm-5.2`.

**Provider reasoning is DISABLED for this task** (`buildModel(..., { disableReasoning: true })`).
Measured 2026-08-12: with thinking ON, glm-5.2 burned 900+ completion tokens and
truncated 2 of 3 cards mid-JSON; OFF, 3 of 3 landed in ~125 tokens, cheaper and
better. That is a property of the TASK (a four-field pitch needs no chain of
thought), so it lives at the call site, not in the catalog entry — the entry still
declares `reasoning: true` + `reasoningReserveMultiplier: 3`, because the backend
*can* reason and `check:catalog` is authoritative about that.

Model bake-off on the same idea sentence (3 cards each, live): char-prime 3/3 but
1222–1863 µUSD/card; char-saga 3/3 at 425 but visibly thinner writing (lowercase
names, three-word hooks); char-extract 2/3 and incoherent; char-rp 0/3 (never
produced a valid object). glm-5.2-no-reasoning won on both axes.

`SUGGESTION_PRICE_MICRO = 1400` = 2× the measured 689 µUSD/card (house rule, cf.
`image-model-pricing.md`). A full hand of 6 costs **$0.0084** — under one $0.01
image, the proportion the design asks for. **Re-measure on any repin.**

### Schema (migration `0049_productive_pandemic`, down file + checksums recorded)

`creator_deal` — one batch. The row IS the queue (`studio_turn` pattern), leased
`FOR UPDATE SKIP LOCKED`, so a fleet needs no advisory lock and a restart mid-deal
resumes. Columns: `id`, `user_id`, `idea_id`→idea CASCADE, `status`
(`queued|done|failed`; `queued` covers "actively dealing"), `cap`, `dealt`,
`attempts`, `next_attempt_at`, `failure`, `created_at`, `updated_at`.

The load-bearing index is **`creator_deal_live_uq`** — partial UNIQUE on
`idea_id WHERE status='queued'`. It is not an optimization: it IS the double-tap
guard AND the per-idea isolation that lets ideas deal in parallel without a lock.

### Contracts encoded

- **No promised count.** `cap` is frozen onto the deal row at enqueue from
  `settings.creatorMaxSuggestions` (read SERVER-side — that is what makes it a
  spend ceiling), so changing the setting mid-deal can't widen a batch.
- **The reserve IS the affordability clamp.** Cards are reserved sequentially
  before any provider call; a wallet covering 3 cards produces exactly 3 holds and
  3 generations, then stops silently. No mid-batch 402, no arithmetic clamp.
- **Dedupe before display**, by name / given name / **2+ shared tags**, normalized
  through `tagKey()` (the app's one tag normalizer). Checked against this idea's
  cards, its cast, and the user's library — and the taken-set is mutated as each
  card lands, with no `await` between check and claim, so siblings in one PARALLEL
  batch dedupe against *each other*. `dropped_dup` is recorded and never charged.
- **Cards run in parallel, each with a distinct `ANGLES[i]` lens.** Not decoration:
  siblings can't see each other, so identical prompts converge and dedupe throws
  the batch away at platform cost.
- **Live updates reuse the app's ONE pattern** — no new mechanism. `idea.dealing`
  rides the existing `GET /api/creator/ideas/[ref]`; slice 4's client polls it with
  `refreshInterval` returning 0 when idle (`use-studio-thread.ts`). `touchIdea` is
  now debounced 60s, or every poll tick would reorder the shelf under the user.

### API

`POST /api/creator/ideas/[ref]/deal` → 202 `{ deal: {id, cap}, estimate }`;
errors use **Shape A** (`{error, code, availableMicro?, requiredMicro?}`) —
`insufficient_balance` 402, `already_dealing` 409, unknown ref 404. The route also
fires the drain detached so the first card starts immediately; the worker loop
(`CHAR_CREATOR_DEAL_INTERVAL_MS`, default 5s, `0`=off) is the restart backstop and
runs the stale reaper. `POST /api/creator/ideas/[ref]/suggestions/[id]/skip`
relabels (never deletes) and returns the fresh detail. **Pick needs no endpoint** —
`startBuild` already marks it `picked` in slice 1's transaction.

`estimate` (`{cap, priceMicro, maxMicro}`) ships on every creator read rather than
from a separate endpoint, so the button's number and the enforced ceiling are read
the same way.

### Also changed (both surfaced by this work)

- **`/api/health` now reports `prompts.unresolved`** — active prompts whose pinned
  model is absent from THIS environment's catalog — and `smoke-release.mjs` fails
  the deploy on it. The per-env catalogs are sops-encrypted and edited separately
  from the code that pins models, so `char-concept` could otherwise ship to prod
  pinned to a model prod has never heard of and fail per call at run time.
  Verified by removing the model from the live catalog and watching it fire.
- **`db-residue-tests.mjs` now excludes any `%:%` subject**, not just `ip:%`.
  `system:prompt-sync` (the boot seed-sync's own audit actor) was being reported
  as test residue; a real user id never contains a colon, so this covers both and
  the next synthetic actor.

### Verified

`test:creator-suggest` 46/46 (new suite, wired into `ci-db-suites.mjs`;
`creator_deal` added to `test-cleanup.mjs`), `test:creator-store` 65/65,
vitest 551/551, `test:guards` 5/5, `test:route-guard` 142/142, `test:inference`
189/189, `test:db-residue` clean, `check:catalog` 17/17, `tsc` + `lint` clean,
migration rollback file present + checksums recorded. The new library-dedupe query
EXPLAIN'd at 200k rows — index scan on `(user_id, added_at DESC)`, no seq scan.

**Live acceptance** (isolated `next dev`, throwaway account, REAL provider): a
6-card hand landed one at a time in 4.5s, `dealing` flipped true→false, the ledger
moved exactly 6 × 1400 µUSD with `held=0` and per-card `baseCostMicro`, and the
seeded rows wiped clean.

`test:billing:invariants` — all five core properties pass (1/2/5, 3, 4). Its four
"no OTHER wallet is drifted" sweeps fail on ONE pre-existing dev account
(`Xsp5ES9f…`, cached 995304 vs summed 984440) whose last ledger write was
2026-08-12 18:08, hours before this work; zero `creator_suggestion` ledger rows
exist on it. Unrelated to this slice, but it is real local drift and worth a look.

### Deploy requirement

`char-concept` must be added to `data/char-models.staging.enc.yaml`
(`npm run catalog:edit -- <file>`) and to whatever prod resolves its catalog from,
before this ships. Note `data/char-models.yaml` is **gitignored** — the dev seed
is local only; the committed shape lives in `data/char-models.example.yaml`.
The smoke gate above blocks the deploy if the model is missing.
**Not done here** — editing an encrypted, deploy-affecting file is an operator action.

### Not verified / open

- No browser pass — there is no UI in this slice.
- The dedupe thresholds (given-name collision, 2-of-3 tag overlap) are a judgment
  call, not a measurement. `dropped_dup` is the audit trail that will say whether
  they are too aggressive; the live run dropped 0 of 6.
- `ANGLES` has exactly 8 entries for a cap of 8. A larger cap would wrap and
  re-use lenses (dedupe would then drop the repeats, unpaid).

## Creator v2 — slice 3: the build pipeline (2026-08-12)

Design: `docs/design_handoff_character_creator/`, slides `03-build` + `04-portrait`
+ `05b-cast`, wireframe §03/04/05b (annotations win) + hi-fi §03/04/05b. Server
only — **no UI** (slices 4-6). Consumes slices 1-2 verbatim. Spec conflict
resolved: lore = **4-8 entries** (slice prompt + hi-fi) over the wireframe's 2-4.

### What shipped

- **The build row IS the queue** (`creator_build` gained `reserve_id`, `charge`,
  `look`, `portrait_model_id`, `portrait_seed`, `lore_book_id`, `lore_entry_ids`,
  `prev_lore`, `attempts`, `next_attempt_at`, `watched_at`; migration
  `0050_wide_maestro`, down + checksums). `src/lib/characters/creator-build.ts`
  leases it `FOR UPDATE SKIP LOCKED` (10-min lease), runs identity → description
  → personality → story → (lore ∥ voice) with the first portrait kicked the
  moment the look line lands, and **resume is re-lease**: a crashed pass
  recomputes remaining work from `sections`. Section states merge via jsonb
  `||` (`mergeSection`) — the slice-1 wholesale `setBuildState` is not used by
  the pipeline, so the runner, a retry and a reroll can never drop each other's
  keys. Card writes go through `updateCharacterCard`'s CAS, so **every landed
  section is a lineage snapshot** — History & revert work day one.
- **Ready = voice landed** (`draft`→`ready` flips mid-pass, portrait still
  rendering — §05b "a card is tappable the moment its Voice lands"). The flip is
  a guarded UPDATE, so notify fires exactly once: kind **`build_ready`**
  (durable inbox row, private-target resolved in `listInbox`, never through the
  published-content resolver), suppressed when `watched_at` (stamped by the
  build-detail poll, 10s-debounced) is within 20s.
- **Money**: flat `CREATOR_BUILD_PRICE_MICRO` per character, first portrait
  INCLUDED. Soft all-or-nothing 402 at POST (`requiredMicro = N × price` — an
  explicit multi-select never silently shrinks); the runner takes ONE reserve
  before its first spend, **anchors the settle the moment the first section
  lands** (so the 15-min wallet reconciler finishes a crashed-but-delivering
  build instead of abandon-refunding it), settles at pass end when anything
  landed, releases when nothing did — `charge='refunded'` on the wire is the
  API "saying so". Retry of a refunded build re-reserves (economically a fresh
  build). Stages + first portrait are platform-paid (`recordInternalTaskUsage`;
  `generateImage` gained a server-only `platformPaid` option that skips
  reserve/settle + the user rate bucket, keeps screening/provenance/concurrency,
  and returns COGS for the settle's `baseCostMicro`).
- **Retry ≠ reroll.** Retry (`POST /api/characters/[id]/sections/[key]/retry`)
  is free: flips the failed section to pending and wakes the pipeline, which
  resumes THROUGH dependents. Reroll (`…/reroll`) runs the SAME
  `creator_build_*` task through **`runTask`** — the wand machinery and its
  per-token pricing verbatim (llm_task_run row, entitlement, wand rate bucket);
  the section is `running` for the duration (busy state + double-tap guard);
  parented from idea + identity + upstream sections, never its own text. Old
  versions restorable: prose via card history, lore via the `prev_lore` stash
  (reroll deletes exactly the build-tracked entry ids — user-added rows are
  untouchable by construction).
- **Portrait batches** (`creator_portrait_batch`, same queue shape): always
  exactly `PORTRAIT_BATCH_SIZE`=2 renders per tap, one live batch per character
  (partial unique index = the double-tap lock), renders are ordinary USER-paid
  generations (failed = refunded by construction), `rate_limited`/`busy` →
  reschedule at Retry-After (never bypass the brake), every render lands in the
  gallery, avatar only by tap (`POST /api/images/[id]/avatar`). First portrait:
  seed minted `randomInt(0, 2^31-1)` + model (`pickStudioModel(studioQuality)`)
  frozen on the build row — faithful rerolls; an unsent seed records -1.
- **Six new TASK_DEFS** (`creator_build_identity/…/_voice`), internal, pinned to
  char-prime, admin-editable prompt rows seeded at boot; structured outputs
  declared once in `creator-schema.ts` (provider schema AND reroll parse
  boundary). **Identity extras** (age/pronouns/hook) live in a new card
  extension `data.extensions.identity` (owner decision) riding every
  snapshot/export.
- Routes: `POST /api/creator/ideas/[ref]/build` {suggestionIds|asWritten} (202 +
  detached kicks; suggestion claim is an atomic dealt→picked UPDATE, rolled back
  on any invalid pick), `GET /api/creator/builds/[ref]` (the sheet's poll target
  — `CreatorBuildDetailWire`; stamps watched), `PATCH …/look`, `POST …/portrait`,
  reroll/retry. Exclusive write during a build: `buildHasExclusiveWrite` 409s
  `PUT /api/characters/[id]`, rename, and history-revert while a pass is
  queued/leased or a text section freshly running. `startCreatorBuildLoop()`
  (`CHAR_CREATOR_BUILD_INTERVAL_MS`, default 5s, documented + compose-forwarded)
  drains builds + batches and reaps stale batches. Erasure + `test-cleanup` +
  `ci-db-suites` extended; ledger label "Character build".

### Price (measured, not guessed)

`CREATOR_BUILD_PRICE_MICRO = 34_000` = 2× the measured 16,665 µUSD clean build
(six stages $0.015415 provider-reported on char-prime/aion-2.0 + image screen +
1,250 µUSD portrait COGS on the standard tier). **Known variance**: an
ultra-tier portrait (~5,000 COGS) puts this at ~1.7× — raise or price by tier if
ultra becomes common. Re-measure on any repin.

### The live finding: reasoning models truncate structured stages

The first live pass failed identity/personality with a silent no-object:
char-prime (aion-2.0) bills its chain of thought as completion tokens and the
JSON never closed inside the stage caps. aion **hard-rejects**
`disableReasoning` ("Reasoning is mandatory for this endpoint"), so the dealer's
fix doesn't transfer; the stage call instead multiplies `maxOutputTokens` by the
catalog's `reasoningReserveMultiplier` — after which all six stages landed
cleanly live.

### Deviations (with rationale)

- **Ready flips at voice, not at pass end** — design authority over the
  stress-review's "one decision point" (§05b is explicit; still single-writer).
- **`POST /api/images/[id]/avatar` is NOT exclusive-write-guarded** — §04 keeps
  avatar picking live while rendering; the idempotent short-circuit + CAS cover
  the mid-pass edge.
- **No `llm_task_run` rows for pipeline stages** (slice-2's documented trade,
  reaffirmed): platform-paid stages must not settle per-token on top of the flat
  price. Rerolls DO write runs. Retry-pass platform costs after the settle are
  not folded into `baseCostMicro` (margin under-report on retries only).
- **As-written builds are born "New character"** — a nameless card fails the
  read boundary (`name: min(1)`); identity renames moments later.
- **BYOK asymmetry** (accepted): flat builds work for everyone; rerolls inherit
  the wand entitlement (BYOK → `tier_restricted`), same as wands today.
- **`FAKE_BUILD_FAIL` is an env knob**, not an idea-text marker — the idea text
  is the immutable reopen key, so a marker there could never let retry succeed.

### Verified

`test:creator-build` 96/96 (new suite, wired into `ci-db-suites`; runs a
throwaway FILE-source char catalog + image roster so CI needs no dev data),
`test:creator-store` 65/65, `test:creator-suggest` 46/46, vitest 551/551 (env
contract forced the `.env.production.example` + compose entries),
`test:route-guard` 148/148, `test:guards` 5/5, lorebook suites (10+14+37),
character suites (28+31+36), `tsc` + `lint` clean, new lease/lookup queries
EXPLAIN'd at 200k rows (all index scans), migration rollback file + checksums.
`test:billing:invariants`: the five core properties pass; its "no other wallet
drifted" sweeps still fail on the SAME pre-existing dev account slice 2
recorded (`Xsp5ES9f…`, delta 10,864) — unrelated, still worth a look.

**Live acceptance** (isolated `next dev`, throwaway account, REAL provider +
REAL Novita): full build over HTTP — sections landed one by one under a curl
poll, lore ∥ voice visibly parallel, ready flipped while lore still ran, 8 lore
entries with trigger keys, portrait rendered + auto-applied as avatar (explicit
seed + checkpoint recorded); per-section retry resumed through dependents after
the reasoning fix; one reroll (−2,495 µUSD per-token debit + llm_task_run row,
siblings untouched); one "2 more" batch (exactly 2 renders, 2 × −2,500 debits,
avatar untouched); ledger exact, zero held reserves; all seeds + blobs + avatar
copies wiped and proven gone. Not verified live: the unwatched-build
notification (suite-covered; every live completion was actively polled).

### Open questions

- The flat price vs portrait-tier variance (above) — price by tier?
- Stage outputTokenCaps are sized for prose + the catalog multiplier; a future
  repin to a heavier reasoner may need cap re-tuning (the admin editor's timing
  warning already covers wall clock).

## Creator v2 — slice 1: conformance re-verification (2026-08-13)

A re-read of the §01 / §02 / §05b **wireframe annotations** (the behavior source
of truth — they win over the hi-fi doc and over pixels) against the shipped data
layer. Audit, not a rebuild: three annotation deviations found and fixed, the
rest confirmed. Migration `0051_ambitious_swordsman` (down file + checksum
recorded).

### What was confirmed conformant (no change)

Verbatim/permanent idea as the lineage root · `""` valid, one per user · atomic
exact-match reopen (`ON CONFLICT (user_id, text) DO UPDATE`, `reopened` decided
by row identity) · suggestion shape with **no portrait column** · lifecycle rows
never deleted, `dropped_dup` never charged · the cast as a GROUP BY reading
names/avatars from the CARD · build row from build start, `draft` = running OR
abandoned, per-section failures in `sections` not `status` · sticky 4|6|8 cap
read server-side (confirmed it is **not** in `ADMIN_SETTING_KEYS`, so
`PUT /api/settings` genuinely accepts it — the "no creator-specific pref
endpoint" decision holds end to end) · userId scoping on every read/write with
both parents validated · `withUser` + zod + short-id-only routes · erasure wired
into `eraseAccountContent`, all five tables in `wipeTestFootprint` in FK order,
`db-residue` covering them by dynamic discovery · §01's "stamped into creator
notes on export/publish" satisfied by slice 3's `ideaStamp`.

Also checked and NOT a gap: `ideaDedupeContext` gives cast members `tags: []`,
but the dealer also runs `libraryDedupeContext` (name + tags from the card) and
the source suggestion carries the tags — cast tag-overlap dedupe works.

### Fix 1 — the shelf is strictly newest-first

§01: "every idea is kept verbatim, **newest first**". The shelf sorted by
`last_opened_at`, so reopening bumped an idea to the top. Now `created_at DESC,
id DESC` (the id tie-break keeps two same-millisecond ideas from swapping
between reads). `last_opened_at` is still stamped and still ships on the wire —
it just no longer decides position, so **reopening never reshuffles the shelf**.
Index swapped to `creator_idea_user_created_idx` to match. `TOUCH_DEBOUNCE_MS`
survives with a new rationale: its old one was sort-churn under polling, it now
only stops a watched idea writing once a second.

### Fix 2 — skip is session-scoped, not permanent

§02: skipped cards "aren't shown again **this session**". The read filter hid
them forever. New nullable `creator_suggestion.skipped_at`, stamped by
`setSuggestionStatus` on every skip; the default read admits a skipped card once
it has aged past `SKIP_SESSION_MS` (30 min). A **window, not a session id** —
nothing in this layer knows about sessions, and a skip is "not this one, right
now", not a verdict. `status` stays `skipped` forever either way, so the
pick-rate signal is untouched and the card stays dedupe material throughout.
An EXPLICIT `statuses:` option is still taken literally (the dedupe context and
the suite depend on exact lifecycle states); only the default read has the
window. The migration backfills `skipped_at = created_at` for existing skips, so
no row is stranded as permanently hidden by a NULL.

### Fix 3 — the polled read is bounded, the counts are not

`GET /api/creator/ideas/[ref]` is the poll target while a deal is in flight, and
the design deliberately makes an idea grow forever ("the 15th character from one
idea costs the same two taps as the 1st") — so the hottest read grew without
bound. `CREATOR_LIST_LIMIT = 60` (in `creator-schema.ts`, client-safe, so slice 4
can render a "showing the latest N" affordance without re-typing it):
`listSuggestions` / `listCast` fetch the newest N `DESC` + LIMIT and reverse into
deal/build order, with a stable id tie-break on the LIMIT boundary. **No new wire
fields** — `detail.idea.castCount` / `suggestionCounts` come from the GROUP BY,
so the count stays honest while only 60 cells cross the wire. `ideaDedupeContext`
passes an explicit 500 instead, so capping the SCREEN never quietly weakens
dedupe. Backward scans on the existing indexes — no new index.

**Slices 4-6 consume this:** the arrays may be a truncated tail; the totals are
the rollup, never `array.length`.

### Findings deliberately left alone (with rationale)

- **A `picked` suggestion whose character was deleted** stays `picked` with
  `characterRef: null`, and the default read still shows it — a card that looks
  built but links nowhere. The annotations don't cover it; **slice 4 owns how
  that cell renders**, and inventing a data-layer rule now would prejudge it.
- **`startBuild` with a DIFFERENT `suggestionId` on an existing lineage** marks
  the new suggestion `picked` while `onConflictDoNothing` keeps the old
  provenance, leaving a `picked` suggestion with no build. Caller-controlled and
  slice 3 never does it; a guard would be code for a caller that doesn't exist.
- **`listIdeas` has no LIMIT.** Same shape as fix 3 but the shelf is not polled
  and ideas accrue at human typing speed, so it is not the same hazard.
- **A `short_id` collision** surfaces as a raw unique violation rather than the
  one retry `short-id.ts` describes (and `ON CONFLICT` targets `(user_id, text)`,
  so it wouldn't be caught there). No call site in the repo retries — creator
  matches the house pattern, and diverging here would be the odd one out.

### Verified

`test:creator-store` **74/74** (was 65 — new cases: strict newest-first order,
reopening does not reorder, aged-out skip re-enters the deck still labelled
`skipped`, re-skip restarts the window, skip stays dedupe material, the list caps
at `CREATOR_LIST_LIMIT` keeping the newest in deal order while the rollup reports
the true total, and a `listCast` limit). `test:creator-suggest` 46/46 and
`test:creator-build` 96/96 both re-run — they consume `listSuggestions`/`listCast`
and were the real regression risk. `tsc --noEmit` + `lint` clean, `test:guards`
5/5 (+ 52 migration checksums, `drizzle-kit check` clean), `test:route-guard`
148/148. Migration applied → `db:rollback` → re-applied, with the column and both
index states verified in `psql` at each step. Both changed queries EXPLAIN'd at
200k rows: the shelf takes `creator_idea_user_created_idx` (index scan), the
suggestion read a **backward** scan on `creator_suggestion_idea_idx` with an
incremental sort — no seq scan, no new index (fragility rule 14).

**Not verified:** nothing in a browser — slice 1 has no UI. The 30-minute skip
window is proven by backdating the row, not by waiting.

### Open questions

- `SKIP_SESSION_MS` is 30 minutes by assertion, not by evidence. If slice 4's
  Suggestions screen turns out to be a longer sitting, raise it.

## Creator v2 — slice 2: conformance re-verification (2026-08-13)

The §01/§02 pass the last commit did for slice 1, now for the **suggestion
dealer**. A re-read of the wireframe annotations (behavior source of truth —
they win over the hi-fi doc and over pixels) plus the hi-fi §01–02 panels,
audited against the shipped dealer. Audit, not a rebuild: **one real annotation
violation** found and fixed, one vacuous test replaced, one owner-approved
guard added. No schema change, no migration, no UI (slice 4 owns that).

### The violation: a re-leased deal dealt a SECOND full cap

§02 / hi-fi §01 are explicit — "charged per suggestion dealt, **never above the
cap**". `runDeal` reserved `deal.cap` cards unconditionally and `dealt` was only
written by `finishDeal`, at the very end. So a runner that died between lease and
terminal write left the row `queued` with `dealt = 0`; once `next_attempt_at`
(pushed out by `LEASE_MS`) came due, `leaseDueDeal` re-leased it and the batch
dealt **another full hand, charged**. Up to ~6 re-leases fit inside the 30-minute
stale window. Slice 2's log claim that "a restart mid-deal resumes" was true only
in the sense that it restarted *from scratch*.

**Fix — the cap belongs to the ROW, not to a pass.** `bumpDealt` stamps
`dealt = dealt + 1` (in SQL, so parallel siblings can't lose an increment) the
moment a card is charged; `runDeal` reserves `cap - dealt` and finishes
immediately when the remainder is gone. Angles continue at `deal.dealt + i`, so a
resumed hand offers fresh lenses instead of re-running the ones that landed. Two
knock-ons, both deliberate: a resumed hand whose wallet has since emptied is
`done` (cards landed), not `failed`; and the `dealt` the row reports is now live
during a deal rather than only at the end — visible in the live run below.

**The counter is the honest half.** Without the per-card stamp the resume would
read `dealt = 0` and be exactly the old bug — `finishDeal`'s end-of-pass write
cannot describe a pass that never ended.

### Fix 2 — a test that could not fail

`parallel: each idea's cards belong only to it` asserted `s.id.length > 0` over
ONE idea's list. Now a real disjointness check of the two ideas' id sets.

### Fix 3 — the per-user brake on dealing (owner-approved, not an annotation)

`POST …/deal` had no rate limit: the only throttles were the wallet gate and the
one-live-deal-per-idea index. That is not enough here, because **a card dedupe
drops is platform-paid and never debited** — an idea farm burns provider spend at
zero user cost, indefinitely, on a wallet that never moves. Reuses the app's ONE
limiter (`checkRateLimit`) on its own `creator_deal` bucket, budgets via `numEnv`
(`CHAR_CREATOR_DEAL_RATE_PER_MIN` 6 / `_PER_DAY` 150), failing open. It lives in
`enqueueDeal`, beside the cap and the balance gate, so a direct API call is
bounded like a tap — and it runs **before** the wallet gate, so refusing costs
nothing. Route maps it to 429 with `Retry-After` in both the header and the body
(the house shape). Env wired into `.env.production.example`, `docker-compose.prod.yml`
and `check:env`'s integer check.

### Also: a silent generation miss is now countable

Found live, pre-existing: `structuredGenerateWithModel` returning **no object**
made `generateConcept` return null with no throw, no `dropped_dup` row, and no
log line — the card just vanished and the hand came up short, after the platform
had already paid for the call. Measured 2 of 6 on char-concept in one run, 3 of 6
in another (complete-looking ~100–130 completion-token responses, far under the
500 cap — so a schema miss, not truncation). One `console.warn` now names it, so
the rate is countable against the `usage_event` rows. **Not fixed here** — no
retry ladder, because "a failed card is dropped, never retried into the user's
bill" is the slice's rule, and the real fix (prompt/schema tuning) needs
measurement, not a guess. See open questions.

### Confirmed conformant, no change

Persist-per-card streaming with no promised count · silent `dropped_dup` ·
dedupe by name / given name / 2+ tag overlap through `tagKey`, against the idea's
suggestions, its cast AND the library, with siblings deduping against each other
in-tick · reserve released on drop/fail, so "charged == dealt" is true by
construction · per-idea isolation and parallel ideas via the partial unique index
`creator_deal_live_uq` · dealing outliving the tab (detached kick +
`startCreatorDealLoop`) · no portrait column on a suggestion · the `estimate`
(cap, price, ceiling) riding every creator read instead of a separate endpoint ·
skip session-scoped and kept as pick-rate data (slice 1's `SKIP_SESSION_MS`).

Checked and **not** a gap: a hold stranded by a dead runner is swept by wallet's
lazy `RESERVE_TTL` expiry, so an abandoned deal cannot permanently eat available
balance.

### Left alone, with rationale

- **`attempts` is write-only.** With the fix the remainder shrinks on every
  re-lease, so the sequence converges on its own; a retry ladder would be code
  for a problem that no longer exists.
- **`dropped_dup` rows stay out of the dedupe context.** A re-proposed twin is
  dropped again, unpaid; the annotation says "deduped against everything already
  dealt", and a dropped card was never dealt.
- **`avoidBlock` clamps the prompt to 40 subjects while dedupe checks 500** — the
  prompt is a hint, the `TakenSet` is the enforcement.
- **The slice-2 entry's `estimate` shape is stale** (`buildPriceMicro` was added
  by slice 3). Corrected here rather than by rewriting that entry.

### Verified

`test:creator-suggest` **59/59** (was 46: the resume cases, the brake, and the
real disjointness check), `test:creator-store` 74/74, `test:creator-build` 96/96,
vitest 551/551, `tsc --noEmit` + `lint` clean, `test:guards` 5/5, `test:route-guard`
148/148. **The resume guard was proven by reverting the fix** — it fails
(`3 dropped`) with the old `deal.cap` loop and passes with the remainder loop.
That assertion is `dropped_dup === 0`, deliberately: a pass that re-ran the whole
cap still LANDS 8 cards (dedupe eats the three it repeats), so the card count
alone cannot tell the two apart.

`test:billing:invariants`: the five core properties pass; the four "no other
wallet drifted" sweeps still fail on the SAME pre-existing dev account slices 2
and 3 recorded (`Xsp5ES9f…`, delta 10,864). `test:db-residue` fails on rows from
OTHER suites in this dev database (`charlore-a/b`, `reroll-repro-user`); this
suite's own footprint was verified zero per table.

**Live acceptance** (isolated `next dev` on :3203, own `NEXT_DIST_DIR`, throwaway
account, REAL provider): `POST /api/creator/ideas/[ref]/deal` → 202 with the
estimate (`cap 6 · ✦ 1400/card · ceiling 8400`), and under a 1 s curl poll the
cards landed **one at a time** — 0→1→2→3→4 with the row's `dealt` climbing in
step (5 polls saw a partial hand). Fewer dealt than the cap, charged less: the
ledger moved exactly 4 × 1400 µUSD with `held = 0` and `dealt = 4 / done` on the
row. The brake was exercised over HTTP on an **unfunded** account (day budget
pinned to 3): 402, 402, 402, then **429 `rate_limited` with `Retry-After: 3600`**
— proving the brake precedes the money gate and costs nothing to refuse. Every
seeded row (two accounts across two runs, incl. an aborted one) wiped via
`wipeTestFootprint` and proven gone table by table.

**Not verified in a browser** — slice 2 has no UI. The resume path is proven by
the suite, not by killing a live process mid-deal.

### Open questions

- **The silent no-object rate** (above): 2–3 of 6 cards on char-concept produced
  no valid object in the live runs, versus 0 of 6 when slice 2 shipped. Worth a
  measured look at the prompt/schema pair before slice 4 puts a user in front of
  a half-empty deck — the design tolerates "fewer may deal", but a third of the
  hand is a product problem, not a rounding error.
- The brake's budgets (6/min, 150/day) are a judgment call sized for a human, not
  a measurement. The `usage_event` rows will say whether a real user ever nears
  them.

## Creator v2 — slice 3: conformance re-verification (2026-08-13)

The §01/§02 pass slices 1 and 2 got, now for the **build pipeline**. A re-read of
the §03 / §04 / §05b **wireframe annotations** (behavior source of truth — they
win over the hi-fi doc and over pixels) plus the hi-fi §03/04/05b panels,
audited against the shipped pipeline. Audit, not a rebuild: **one annotation
contract found half-built** and fixed, one abuse hole closed on the precedent
the owner already approved for the dealer, one comment corrected. No schema
change, no migration, no UI (slice 4 owns that).

### Fix 1 — "restore previous" was written but unreachable for lore

§03 is explicit: "Reroll (↻) is per-section … **Old version kept under the
section's ⋯ ("restore previous")**". Prose sections satisfy that through the
card snapshot chain — every landing and every reroll is a lineage snapshot, so
restoring one is the existing history revert. **Lore is the one section outside
that chain** (real lorebook rows), which is exactly why the reroll stashes the
entries it deletes into `creator_build.prev_lore`.

Nothing read that column. No route, no wire field, no caller — the stash was
write-only, so the affordance it exists to serve could not be built. The suite's
own assertion (`SELECT prev_lore …` is a 4-element array) proved the **column**
and not the **contract** — the same shape as slice 2's "test that could not
fail".

`restoreLore()` + `POST /api/characters/[id]/sections/[key]/restore` (lore only;
a prose key is a 400 that names the history route, because two doors to one
behavior is how they drift). It writes the stashed hand through the SAME
`writeLoreEntries` the reroll uses, which stashes the CURRENT entries in turn —
so **restore undoes itself** and a mis-tap is never a one-way door. Guarded like
a reroll (`build_busy` while a pass owns the card), userId-scoped, and it
generates nothing, so it is free. The sheet learns the ⋯ item is live from a new
`loreRestorable` on the build-detail wire — the one thing slice 4 could not
derive from any other read.

### Fix 2 — the platform-paid build taps had no brake

Slice 2's re-verification closed this hole for dealing: **a cost the wallet does
not bound needs its own limiter**. The build taps have the same shape and were
uncovered:

- build stages and the included first portrait are **platform-paid**;
- a build that lands **nothing is refunded**, so a stage that keeps failing is
  pure provider spend at zero user cost;
- **`retry` is free by design** ("the failure was ours") and runs a fresh
  platform-paid stage on every tap, with nothing metered in between.

So an endlessly-retried failing section, or a farm of as-written builds whose
first stage fails, burned provider money indefinitely on a wallet that never
moved. `checkRateLimit` on its own `creator_build` bucket now bounds both taps
(`CHAR_CREATOR_BUILD_RATE_PER_MIN` 6 / `_PER_DAY` 150 via `numEnv`, failing
open), in the data layer beside the money gates so a direct API call is bounded
exactly like a tap. Both routes map it to 429 with `Retry-After` in the header
and the body (the house shape). Env wired into `.env.production.example`,
`docker-compose.prod.yml` and `check:env`'s integer check.

**Ordering matters and is asserted**: at build start the brake runs BEFORE the
wallet gate (refusing must cost nothing); at retry it runs AFTER the cheap state
guards (a tap we refuse as `invalid_section` never started work, so it must not
consume budget). Rerolls already ride the wand bucket and portrait batches the
image bucket — those two taps needed nothing.

### Fix 3 — a comment that described behavior the code doesn't have

The look route claimed "the in-flight batch keeps the line it started with". The
runner reads `look` when it **leases**, so an edit landing between the tap and
the lease — or before a rate-limited batch finishes its remainder — reaches the
in-flight batch. Left as a `// DESIGN-DEVIATION:` rather than fixed: honoring
§04 literally costs a column and a migration to make the user's own just-typed
edit apply *later* than it does now.

### Confirmed conformant, no change

Stage order identity → description → personality → story → (lore ∥ voice), with
the portrait kicked the instant the look line lands and never blocking · ready =
**voice landed**, mid-pass, portrait still rendering (§05b "tappable the moment
its Voice lands") · every section persisting as it lands, each a lineage
snapshot · failed section visible + one-tap free retry that resumes THROUGH
dependents, everything landed staying · reroll parented from idea + identity,
never its own text, siblings byte-identical, priced as the wands are · exactly 2
renders per priced tap, one batch in flight (the partial unique index), every
render kept, avatar only by tap · price IN the button before every tap
(`buildPriceMicro`, `portraitBatchMicro`), never a confirmation dialog · the
§05b notification end to end — `build_ready` is a real durable inbox row whose
sentence is "«name» is ready", whose href is `chatUrl(shortId)`, resolved by the
PRIVATE branch of `listInbox`, suppressed inside the 20 s watch window.

Checked and **not** a gap: the exclusive-write 409 blocks ✎-edit and ↻ while a
pass is live, which §03's hover legend arguably invites — but the slice's own
contract ("the pipeline has exclusive write until every section lands") is
explicit, both affordances are treated identically, and a quiescent failed build
stays editable.

### Left alone, with rationale

- **Lore is 4-8 entries, the wireframe says 2-4** (in three places). The slice
  prompt and the hi-fi doc both say 4-8; the standing rule elevates annotations
  over the hi-fi doc and over pixels, not over the owner's own brief. Recorded
  by slice 3, unchanged here rather than re-litigated.
- **A pass that lands identity and then fails permanently still settles the flat
  ✦2.** "Refund on total failure" means nothing landed, and the retry that
  finishes the character is free — so the user pays once for work delivered,
  which is the rule as written.
- **`enqueueBuilds` mints a character row per tap before the brake existed** —
  now bounded, but a *funded* user can still create many drafts. That is the
  design ("the 15th character from one idea costs the same two taps as the 1st")
  and each one is paid for.

### Verified

`test:creator-build` **110/110** (was 96 — new: the restore round trip and its
symmetry, restore refused with nothing stashed, `loreRestorable` on the wire in
both states, cross-user restore isolation, and the brake incl. the free retry
sharing the bucket), `test:creator-store` 74/74, `test:creator-suggest` 59/59,
lorebook suites (10 + 14 + 50), character suites (28 + 31), vitest 551/551,
`tsc --noEmit` + `lint` clean, `test:guards` 5/5 (52 migration checksums,
`drizzle-kit check` clean), `test:route-guard` **149/149** (the new route
included), `check:env` 17 ok / 0 errors.

`test:billing:invariants`: the five core properties pass; the four "no other
wallet drifted" sweeps still fail on the SAME pre-existing dev account slices 2
and 3 recorded (`Xsp5ES9f…`, delta 10,864) — unchanged by this work.

**Live acceptance** (isolated `next dev` on :3207, own `NEXT_DIST_DIR`,
throwaway account, **fake inference + fake image**: the model payloads were
proven live when slice 3 shipped — what is new here is two HTTP contracts).
Over curl: a full as-written build ran to `ready`/`settled` with all seven
sections `done` and `loreRestorable: false`; restore refused **409
`nothing_to_restore`** with nothing stashed and **400 `invalid_section`** on a
prose key; a lore reroll flipped `loreRestorable` to true and swapped the four
entries for two; **restore brought the exact four back, and a second restore
returned the two** — the door swinging both ways. The brake (pinned 3/min):
three taps refused on their own merits, then **429 `rate_limited` with
`Retry-After: 60`** in header and body; with a section forced to `failed`, the
**free retry returned the same 429** — the tap that most needed bounding. Ledger
exact: one −34,000 flat build debit (first portrait INCLUDED — no separate image
debit), one −1,920 per-token debit for the single reroll, **zero rows for either
restore**, `held = 0`.

Seeded and removed: one account (`slice3verify-…@example.com`), its idea, build,
character lineage, lorebook + entries, one generated image (blob + avatar copy
deleted), 3 ledger rows, 2 `llm_task_run` rows, 6 `chat_rate_hit` rows, 1
notification — every table verified at 0 afterwards, plus the 3 orphaned
content-addressed `character_card` rows this run minted. (The dev DB's older
orphan-card backlog is pre-existing and was left alone.)

**Not verified in a browser** — slice 3 has no UI. Restore and the brake were
exercised over HTTP against a real server, not only in the suite.

### Open questions

- The build brake's budgets (6/min, 150/day) mirror the dealer's and are a
  judgment call sized for a human, not a measurement — same caveat, same place
  to look (the `usage_event` rows).
- `restoreLore` keeps exactly ONE previous version, matching §03's singular
  "restore previous". If slice 4's ⋯ menu turns out to want a short stack, the
  stash is a jsonb column and can hold a list without a migration.

## Creator v2 — slice 4: Spark + Suggestions screens (2026-08-13)

Design: `docs/design_handoff_character_creator/`, slides `01-spark` + `02-suggestions`,
wireframe §01–02 (annotations win) + hi-fi §01–02 source. **The first UI on the
Creator v2 backend** — slices 1-3 shipped ideas, the dealer and the build
pipeline with zero client code; this puts a user in front of them. Desktop-first
(mobile is slice 7); dead-code deletion is slice 7 too, so `creator-landing.tsx`,
`creator-nominees.tsx`, `stepper.tsx` and most of `creator-mock.ts` are still on
disk, just unreferenced.

### The screen is now a function of the URL

`character-creator.tsx` reads `useSearchParams()` instead of holding a `Screen`
in state, so reload, back/forward and the design's deep links all fall out for
free — and a Build sheet that "is just a render of persisted state" has nothing
to restore:

| URL | Screen |
| --- | --- |
| `/characters/new` | Spark (§01) |
| `?idea=<shortId>` | Suggestions (§02) |
| `?idea=<shortId>&edit=1` | Spark, sentence prefilled ("edit idea") |
| `?idea=<shortId>&view=cast` | Cast — **interim**, slice 6 replaces the body |
| `?build=<characterRef>` | Build — **interim**, slice 5 replaces the body |
| `?blank` | the existing full editor, empty (the §01 side door) |

The two interim panels are deliberate and owner-approved: the URL + poll target
are the parts meant to survive, so slices 5/6 swap a component and change no
caller. The full editor moved from "always rendered under the landing panel" to
"only at `?blank`" — its own machinery is untouched (the avatar suite proves it,
now mounted at `?blank`).

### What shipped

- **`creator-spark.tsx`** — the headline + one textarea (empty is valid), a
  STATIC example pool with ⟳ shuffle (a nudge may not cost money before the
  priced tap), the 4/6/8 segmented cap, the one blue primary, the quiet
  blank-form side door, and the "Your ideas" shelf (stacked cast avatars via
  `/img/<hash>`, verbatim text in quotes, amber ⏳ rollup, `open cast`,
  `＋ more` dealing straight from the row).
- **`creator-suggestions.tsx`** — the streamed 2-col grid (`status === "dealt"`
  only; a picked card is already in the cast), the dashed "another suggestion
  writing…" card while `idea.dealing`, blue border + soft fill + halo + ✓ square
  on selection, the quiet as-written escape hatch, and the bar that counts YOUR
  picks. `buildBarLead()` is exported pure so the money copy is unit-tested.
- **`creator-states.tsx`** — the shared half both screens spend money through:
  the read keys, the green ✦ `Price`, and ONE error→notice mapping. Two screens
  refusing the same way is the point; a second copy is how one loses its gate.
- **`creator-cast.tsx` / `creator-build-panel.tsx`** — the interim panels.
- **`creator-schema.ts`** gained the four response envelopes the client parses
  (`creatorIdeaListWire`, `creatorIdeaCreatedWire`, `creatorDealAcceptedWire`,
  `creatorBuildAcceptedWire`) — zod at the boundary, one declaration, beside the
  payloads they wrap.

Live updates reuse the app's ONE pattern (`useApiQuery` + `refreshInterval`
returning 0 when idle). The cap writes through the existing `PUT /api/settings`,
optimistically, verbatim the `studio-settings-pill.tsx` precedent — the server
re-reads the doc when dealing, so the control cannot widen a batch by lying.

### Two money bugs found by running it, not by reading it

1. **An unloaded price rendered as `$0.00`.** The first browser pass showed
   "Suggest up to 6 · est. ✦ $0.00" for the moment before the estimate landed —
   a `?? 0` fallback that reads as FREE (fragility rule 7 in its most expensive
   form). The price is now `null` until the estimate arrives and the button
   simply says "Suggest characters →"; the build-price clause in the caption is
   omitted rather than zeroed.
2. **The balance gate said "6 images need $0.0084".** `InsufficientBalance` is
   the app's one money-refusal banner and hardcoded the noun; it also priced the
   whole CAP, while the dealer refuses only when the wallet cannot cover ONE
   card (it reserves per card and silently deals fewer). The banner gained a
   `noun` prop (default `"image"`, so every existing call site is unchanged) and
   the creator quotes the server's OWN `requiredMicro`: one suggestion for a
   deal, N characters for a build (that gate really is all-or-nothing).

### Deviations (with rationale)

- **Interim Build + Cast panels** (above) — the alternative was routing to the
  library, which makes a just-started build invisible until slice 5.
- **Shimmer is `animate-pulse`**, not the hi-fi's moving gradient: that is the
  repo's existing skeleton idiom (`creator-nominees.tsx`), and a new keyframe for
  one card is a token nobody else would use.
- **Skips are recorded on the BUILD COMMIT only**, not on "edit idea". The
  annotation says skipped cards "aren't shown again this session", which slice 1
  implements as a 30-minute window — so skipping on every back-navigation would
  empty a deck the user is still browsing. Committing to a build is the moment
  passing over a card means something.
- **The as-written escape hatch carries its price** (`· est. ✦ $0.034`), which
  the wireframe's quiet link does not show. The standing law is "the ✦ figure
  sits IN the button before the tap"; the link keeps its quiet weight.
- **No analytics events.** The v1 creator emits none of its own (only the wand
  funnel, through `CreatorField`), so "keep parity" means adding none — and a new
  event would need a `CLIENT_EVENTS` allowlist edit that nothing yet reads.
- **The shelf's build poll has a 3-minute tail from arrival.** `draft` means
  "building" OR "abandoned" (slice 1's contract), so a poll keyed on it alone
  would spin forever on a dead build; a live build moves inside that window.
- **"Blue" is the app's `primary` token**, which users can re-theme (the QA
  account's accent is teal). The design's blue IS the primary action colour, so
  the token is the faithful mapping — the screen still has exactly one.
- The progressive field-reveal state in `character-creator.tsx`
  (`pendingFields` + its timers) went with the mock whole-character generation
  that drove it; the editor now takes a frozen empty set. Not "deleting dead
  code early" — it is state that became unreachable in this diff.

### Verified

`tsc --noEmit` + `lint` clean · `npm test` 559/559 (65 files) incl. the new
`creator-suggestions.test.tsx` (8 cases: bar disabled and priceless at zero,
names the character at one, `2 ×` the catalog price at two, a selection
surviving a sibling landing, exactly one writing card while dealing and none
after, the build call carrying only the picks while the rest are skipped, and a
402 that keeps the selection). The price assertion was mutation-checked — it
fails when the multiplication is removed. `test:creator-store` 74/74,
`test:creator-suggest` 59/59, `test:guards` 5/5, `test:route-guard` 149/149.

**Live acceptance** (isolated `next dev` on :3211 with its own `NEXT_DIST_DIR`,
REAL provider for dealing + builds, `CHAR_FAKE_IMAGE` for the portrait):
typed an idea → **cards streamed in one at a time** with the writing card
present and then gone (4 of a cap of 6 landed — "fewer may deal", charged for
4) · picks toggled with the bar reading `Build Eamon Lattimer · est. ✦ $0.034`,
`Build 2 characters · est. ✦ $0.068`, and disabled with no price at zero ·
the build fired and routed to `?build=<ref>`, where the stage strip filled
Identity → … → Portrait live and **polling stopped by itself** when the last
section landed, leaving "Start chat →" enabled on `/chat/<shortId>` ·
`open cast` reached the interim cast with a Chat button · **re-typing the same
sentence reopened the same idea** (`i96ramdw6q4v`, ONE shelf row, and the second
hand deduped 2 near-twins unpaid) · the cap survived a reload and the button's
price followed it (8 → ✦ $0.0112) · `?blank` still lands in the full editor ·
and on a zero-balance account the deal refused inline with
"1 suggestion needs $0.0014 — you have $0.00. Nothing was charged." + Top up,
with the typed idea still in the box.

The ledger read exactly `10 × −1400` (charged == dealt across two hands) and
`1 × −34000` for the build, `held = 0`.

**Seeded and removed:** one throwaway account (`creator4-broke@local.dev`,
wiped with `wipeTestFootprint` — 0 rows left) and, on the reusable dev QA
account, 1 idea + 12 suggestions + 2 deals + 1 build + 1 character (deleted
through the product's own `DELETE /api/characters/[id]`) + its lorebook + the
generated portrait + 71 orphaned content-addressed `character_card` rows + 21
avatar blobs + 1 dev blob file + 3 `chat_rate_hit` rows — every one verified at
0 afterwards. **The wallet ledger rows were deliberately KEPT**: the money
genuinely moved (real provider spend), and the ledger is append-only by design.
`test:db-residue` still reports the SAME pre-existing backlog slices 2-3
recorded (`charlore-a/b`, `reroll-repro-user`, older vanished users) — this
pass's user id appears in none of it.

### Open questions

- Slice 2's measured "silent no-object" rate is now a **user-visible** product
  question: this pass dealt 4 of 6 on the first hand. The screen is honest about
  it (nothing promises a count, and the wallet only moved 4 × 1400), but a third
  of the hand quietly missing is worth the prompt/schema measurement slice 2
  asked for.
- A **picked suggestion whose character was deleted** is simply absent from the
  grid (the deck is `status === "dealt"`), which slice 1 left for slice 4 to
  decide. If the Cast grid (slice 6) wants to surface it, it has the row.
- The interim Build panel shows `charge === "refunded"` as a green "you were not
  charged" line. Slice 5 owns where that really belongs.

## Creator v2 — slice 5: the Build sheet + portrait rail (2026-08-15)

Design: `docs/design_handoff_character_creator/`, slides `03-build` + `04-portrait`,
wireframe §03–04 (annotations win) + hi-fi §03–04 source. This replaces the body
of slice 4's interim Build panel with the real sheet: a character sheet that
writes itself, per-section ✎ edit-in-place and violet ↻ reroll, lore rows, voice
with swipeable greetings, and the portrait candidate rail. The URL
(`?build=<characterRef>`) and the poll target are unchanged, exactly as slice 4
promised. Desktop-first; mobile polish is still slice 7 (this pass only fixed an
outright page-level overflow, below). Scope guard held: the edit page is
untouched (`test:character-edit`, 36/36).

### The one backend change: the wire the sheet needs

Everything else was already shipped by slice 3. `creatorBuildDetailWireSchema`
gained five fields, all of them read-only projections `getBuildDetail` already
had in hand:

| Field | Why the sheet cannot work without it |
| --- | --- |
| `lineageId` | `PUT /api/characters/[id]` takes the UUID, and `GET /api/images?characterLineageId=` does too. The wire only had the shortId. |
| `cardId` | the `baseCardId` every ✎ commit must send (CAS). |
| `cardInput` | **the whole card.** `updateCharacterCard` REPLACES the card from the payload, so a one-field ✎ commit that sent only its own field would wipe every field the sheet never shows. |
| `character.avatarHash` | the chosen-candidate predicate on the rail (`hash === avatarHash`). |
| `lore` | §03's removable rows need real, addressable lorebook entries; `loreRestorable` was a boolean only. Filtered to the build's own `lore_entry_ids`: the sheet shows the build's hand, the lore page shows the whole book. |

Candidate images still ride the existing `/api/images` list rather than being
duplicated into this payload — slice 3's decision, unchanged.

### What shipped

- **`use-build-sheet.ts`** — the one stateful hook: three SWR reads, every
  mutation, the pre-reroll stash, the abort-set cleanup. Two rules live here.
  (1) **Exactly one build detail is ever polled** — the active tab's. Polling
  the detail IS the watch heartbeat (it stamps `watched_at`), so fetching a
  sibling's detail would silently kill that sibling's `build_ready`
  notification; tab chips come from the idea read instead, which suppresses
  nothing. (2) **Every mutation path ends in a `mutateDetail(...)`** — the poll
  interval is a function of the cached detail, so a 202 that changes server
  state without touching the cache freezes the sheet mid-build.
- **`creator-build-panel.tsx`** — the orchestrator: tab strip (1 = none, 2–4 =
  tabs with live state chips, 5+ = a link to the Cast grid), stage strip, the
  refunded-charge home, the bottom bar, and newest-landed autoscroll via
  `container.scrollTo` on the sheet's own scroll container (never
  `scrollIntoView`, which drags the page). The first payload only seeds the
  diff, so a reloaded half-built sheet does not jump.
- **`build-identity-block.tsx`** · **`build-section-card.tsx`** ·
  **`build-lore-card.tsx`** · **`build-voice-card.tsx`** ·
  **`build-portrait-rail.tsx`** — the four card costumes and the rail, each
  rendering all of queued / writing / done / failed.
- **`components/ui/swipe-pill.tsx`** — chat's ‹ n/m › pager lifted out of
  `message-row.tsx` and re-imported there, so the greetings pager is the same
  control in a bounded costume ("one implementation, two costumes", §06).
- **The router threshold** — `creator-suggestions.tsx` sent *anything ≥ 2* to
  the Cast grid; §03 wants 2–4 as tabs on the sheet, so it is now `<= 4`.

### Four things the browser pass found that tests did not

The vitest suite mocks `useApiQuery`/`apiSend`, so none of these could surface
there. All four were found driving the real thing and are fixed:

1. **A silently dead ↻ button.** The server refuses a reroll while ANY section
   is running — the still-rendering portrait included (`hasFreshRunning` covers
   all seven; the *edit* gate `buildHasExclusiveWrite` covers only the text
   ones, deliberately, since a reroll and the portrait's avatar-apply both write
   the card). The client swallowed that 409 on the theory that "the refetched
   truth explains itself" — but the truth is invisible in the sheet, so the tap
   just did nothing. 409s from reroll/retry/restore now surface the server's own
   sentence. The ONE 409 still kept quiet is the portrait's `batch_in_flight`,
   because the button already reads "rendering 2… ~15s".
2. **The look line clipped.** An `<input>` cannot wrap, and the real look line
   is three lines wide in a 270px rail (the hi-fi wraps it). It is a `textarea`
   sized from the text now, Enter commits.
3. **A page-level horizontal scroll at 375px** — three tabs at 463px pushed the
   body sideways. The strip scrolls inside itself now (§03's "never scrolling
   tabs" is about the 5+ case routing to Cast, not a phone-width strip of two to
   four).
4. **A poll that never idles.** Inherited from the interim panel: a section that
   is `null` counted as "still coming" forever, so a refunded/abandoned build
   polled at 3s until the tab closed. It now only counts as moving while the
   charge is `null`/`held`.

### Deviations (with rationale)

- **"Restore previous" for prose sections is a client-session stash**, not a
  durable one. `listCharacterHistory` is metadata-only (cardId/version/name/
  label — no field values) and revert is whole-card, so a field-scoped restore
  cannot be rebuilt from history without also reverting its siblings. The stash
  is captured at reroll-fire and PUT back through the same edit path, and
  restore swaps it, so it toggles. Durable, whole-card restore stays in the full
  editor's History; lore keeps its server-side `prev_lore` restore, which
  survives a reload (`loreRestorable`).
- **A second consecutive `edit_conflict` shows a small explicit save button**,
  bending §03's "commits on blur, no save button". The first conflict rebases
  the one-field patch onto the refetched card and retries silently; if that
  loses too, the alternatives are discarding what the user typed or retrying
  forever. Silent data loss is the worse sin.
- **Shimmer is `animate-pulse`**, not the hi-fi's moving gradient — inherited
  from slice 4, still the repo's skeleton idiom.
- **The `~20s` / `~15s` figures are static mock copy.** There is no ETA source;
  they read as the rough promises the design intends, with amber carrying the
  real "in flight" signal.
- **Lore's queued promise says 4–8 entries**, following the hi-fi and slice 3's
  recorded resolution, not the wireframe's 2–4.

### Verified

`npm run typecheck` + `npm run lint` clean · `npm run test:guards` 52/52 ·
`npm test` 588/588 (68 files), including 14 new cases in
`creator-build-panel.test.tsx` (tab rule at 1/2–4/5+, Start-chat gating,
blur-commit payload shape, single-section reroll + restore, free retry, the
portrait button's armed/disabled/priced states) · `npm run test:creator-build`
120/120 with eight new wire assertions (the five new fields, plus the detail
round-tripping its own schema) · `npm run test:character-edit` 36/36 and
`npm run test:character-store` 28/28 (the edit page and the store are untouched).

**Live acceptance** (isolated `next dev` on :3007 with its own
`NEXT_DIST_DIR`, throwaway file-source char roster, `CHAR_FAKE_INFERENCE` +
`CHAR_FAKE_IMAGE`, real DB, real metering, real routes — no provider spend):
picked two suggestions and pressed Build; the router landed on the sheet with a
**tab strip** (the change under test) and both characters assembled. ✎ on
Description committed on blur — the description changed, the card snapshot
advanced, and `creatorNotes` (which the sheet never renders) survived, which is
the whole reason `cardInput` crosses the wire. ↻ on Personality replaced **only**
Personality — the edited Description, the scenario, name, tags and first message
were byte-identical after — and ⋯ → "restore previous" put the old text back.
A seeded failed section rendered the inline "couldn't write this — ↻ retry" and
the retry recovered it with the wallet unmoved (free). The portrait rail showed
the included render as the avatar (blue border + ✓ avatar chip), "↻ 2 more ·
✦ $0.005" priced from the server estimate, disabled to "rendering 2… ~15s"
while the batch ran, then re-armed with two new candidates that did **not**
steal the avatar; tapping one switched it and advanced the card snapshot.
Reopening a resumable DRAFT showed Start chat **disabled** with Voice queued,
and — with no reload — the open page flipped to "✓ Voice & greeting" with Start
chat **enabled** the moment Voice landed. That flip produced **no** notification
row (the sheet's own polling had stamped `watched_at` 32s earlier), while the
same build's earlier unwatched flip did: suppression verified end to end through
the real UI.

**Seeded and removed:** one idea (`SLICE5PASS …`), two suggestions, three
builds/characters, their four-entry lorebooks, and five generated images. All
deleted afterwards through `deleteCharacterCard` / `deleteLorebook` plus the
creator rows; the account is back to `ideas 0, builds 0, suggestions 0,
build_ready notifications 0`, and its only remaining characters/images predate
this session (2026-07-31 → 08-12). The dev wallet keeps a $5 admin credit and
the pass's debits (append-only ledger).

### Second pass: closing what the first pass never exercised

The first browser pass proved the happy paths but left eleven code paths
untouched by any check, because the fake pipeline finishes a build in about a
second and the fixture text is short. An audit found them; all are now closed.

**Twelve more cases** in `creator-build-panel.test.tsx` (26 total): the Voice
editor's index→field mapping (both directions) and its pager clamp when a
reroll shrinks the list; Identity's block-level blur (commits once with
name+tags+identity, and does NOT commit while focus moves between its own
fields); the lore row ✕ (DELETE) and ✎ (PUT with comma-split keys); the reroll
409 surfacing the server's reason; the edit-conflict rebase-retry and its
second-conflict save affordance; the no-editing-while-writing rule; and the
"read all · N chars" clamp. The Voice mapping test was **mutation-checked** —
flipping `i === idx - 1` to `i === idx` in the component makes exactly that
test fail, so it has teeth rather than passing vacuously.

**A second browser pass** covered what only a live server can show, by freezing
a build mid-write in the DB (`story` running, `lore`/`voice` pending, no lease)
instead of racing the pipeline:

- the **writing state** renders as slide 03 does — one amber "· writing…" label
  on Story alone, partial text, two shimmer bars, dashed low-opacity promises
  for the queued sections below;
- **no ✎ or ↻ anywhere** while the pipeline holds the card (0 of each), and
  nine ✎ buttons reappear the moment the sections land;
- **autoscroll** moved the sheet's own container from `scrollTop` 0 → 352 as
  the last section landed, with the page itself unmoved;
- the **look line** committed on blur and persisted (`PATCH …/look`), and the
  edited text is what the "tweak the look" side door then carries into the
  Image Studio prompt box;
- **open full editor** lands on `/characters/<ref>/edit` with the character
  loaded, unchanged by this slice;
- the **5+ rule** live: a five-member cast renders no tabs, just
  "view all 5 in the cast →", with no page overflow.

Seeded and removed again: one idea, five builds/characters, their lorebooks and
images — all purged, leaving the account at `ideas 0, builds 0, suggestions 0,
lorebooks 0, build_ready 0` with only the characters/images that predate this
work.

### Open questions

- **A server restart mid-portrait strands the section.** The first portrait runs
  detached; if the process dies while it is `running`, `quiesce()` has already
  set `next_attempt_at = NULL`, so the build is never leased again and the
  orphan-recovery inside the pass never runs. `expireStalePortraitBatches`
  reaps *batches*, not the included first render. Two builds hit this when this
  pass restarted its server. Harmless in the UI (the sheet keeps showing
  "⏳ rendering"), but it is a stuck row a deploy could create.
- **The library shows no DRAFT label yet** — slice 6 owns library integration,
  so a resumable draft is reachable only by its `?build=` URL today.
- **The fake identity fixture names every character "Maren Voss"**, so a
  multi-tab pass cannot tell the tabs apart by name. Worth varying per build in
  the fake seam when slice 6 exercises the Cast grid.
- Pre-existing, unrelated: `scripts/character-lorebook-tests.ts` tears down with
  `wipeUsers` instead of the shared `wipeTestFootprint`, leaving lorebook rows
  behind (`npm run test:db-residue` flags 11 from 2026-08-14 locally). CI runs a
  fresh database, so it is not blocking.
- **A file can go binary without anyone noticing.** `build-identity-block.tsx`
  shipped with two literal NUL bytes inside what read on screen as
  `tags.join(" ")`; `tsc`, ESLint and the tests were all green, because the code
  was valid — but git classified the file as binary and rendered every diff as
  "Binary files differ", which would have made it unreviewable forever. Caught
  by the committing pass, not by any check we run. The comparison is now an
  explicit element-wise one (no separator, no ambiguity if a tag ever contains
  it). A `grep -rlP '\x00' src/ scripts/` in the guards would catch the next
  one for about a second of CI.

## Creator v2 — slice 6: Ready, the Cast grid & the library shelf (2026-08-15)

Design: `docs/design_handoff_character_creator/`, slides `05-ready` + `05b-cast`
(+ `06-power-user-seams` as the relocation checklist), wireframe §05–06
annotations. The finish line and the shelf: the Build sheet gains an END STATE,
the interim cast list becomes the real grid, and **My characters becomes the one
place every in-flight build is visible** — "no separate jobs queue". Backend was
already complete; the only server work is three read-only projections.

### Ready is the same screen, not a new one

`?build=<characterRef>` is unchanged. When `status` flips to `ready` the sheet
BECOMES §05's card — portrait + "change portrait", the green "✓ saved to your
library" chip, name + italic hook, the first message in real chat treatment, ONE
blue "Start chat →", and the quiet side doors. There is no "Create" button
anywhere, because there is nothing left to submit: the character has existed
since Build start.

The workbench (sections, rail, every ✎/↻) is one tap behind **"change
portrait"**, and the sheet's bottom bar grows a "← back to «name»" to close it
again. Local state, not a URL param — a reload should land on the finish line,
which is exactly what that gives. Tabs are the workbench's zoom level, so Ready
hides them: the §05b cast strip under the card is the design's answer for a
multi-character build, and rendering both would name every sibling twice.

`MessageContent` (the chat room's own component) renders the first message, so
italic narration and amber dialogue are the shipped ones rather than a
re-implementation.

### The Cast grid (§05b)

`creator-cast.tsx` is now the 4-column grid: ready cells carry a portrait, name,
italic hook and the one blue "Chat →"; the card BODY is a stretched link to that
character's Build sheet (edit/reroll live one tap deeper — the lazy 90% never
find them). Still-building cells render a dashed portrait slot with the stage
word, the ✓✓⏳·· strip and a disabled "still building…" that is STATE, not a dead
control. The last cell is the dashed violet "＋ more suggestions on this idea"
card with the green "free to look" and the dedupe caption, dealing through the
SAME `dealIdea` path Spark's shelf row uses and routing to Suggestions, where
picking is priced.

### The library integration

A build early-creates its character, so an in-flight build was ALREADY in the
grid — as a half-written character pretending to be a finished one. Two reads
(`listDraftBuilds` + the existing `listIdeas`) turn that into the truth: a
pending card shimmers with its stage word, says "still building…" and carries the
✓✓⏳·· strip, and its tap goes to the Build sheet instead of into a chat with
someone who has no voice yet. An abandoned build reads **DRAFT — open to
finish**. Above the grid, "Your casts" lists each idea with ≥2 characters
("«idea» · ⏳ 1 building · cast · 5 · open cast · ＋ more").

### What crossed the wire (three read-only projections)

| Field | Why |
| --- | --- |
| `castMember.hook` | the §05b cell's italic line. Read from the CARD (`data.extensions.identity`), never cached creator-side, so a ✎ edit can't leave the grid showing the old one. |
| `castMember.charge` | with `sections`, the other half of `buildIsWriting` — `status: "draft"` alone cannot separate "being written" from "abandoned". |
| `detail.published` | §05's "Publish…" door. A ready sheet stays reachable by URL long after a publish, and the flow's copy is about irreversibility — opening it as a FIRST publish on a live character misstates the one thing that modal exists to make understood. A moderation-REMOVED publication counts as none. |

Three things became single-sourced rather than copied: **`buildIsWriting`**
(creator-schema — the sheet's ✎/↻ gate, the cast cell and the library card now
give one answer), **`CREATOR_STAGE_LABEL`** (moved out of the panel so a server
component can read it), and **`dealIdea`** (creator-states — two buttons that
spend the same money now take it the same way, 409-is-success included).
`BuildStageStrip` deliberately has no `"use client"`: the cast grid renders it in
the browser while /library renders the same cell on the server.

### Two defects the browser pass found

1. **Ready showed a raw `{{user}}`.** The chat room substitutes it with the
   ACTIVE PERSONA's name; the card was rendering the card text verbatim, so the
   one line the whole screen exists to sell read `"Third visit this week,
   {{user}}."`. The page now resolves the persona server-side and passes a
   `viewer` down; the card templates exactly as chat does.
2. **The Cast headline repeated the whole idea twice.** The design writes a
   one-word label ("your lighthouse cast"), which needs a keyword extractor and
   a guess at what an idea is "about". `castLabel()` takes a word-boundary head
   instead — verbatim, no model — and the full sentence stays underneath.

### Deviations (with rationale)

- **No "exports as Chara Card v3 · PNG" chip.** There is no character export
  route in this codebase (import exists; export does not), so the chip would be
  a promise the product cannot keep. The slot shows the lore count instead. Add
  the chip WITH the export, not before it.
- **"Your «a melancholy lighthouse…» cast · 3"**, not "Your lighthouse cast · 3"
  (above).
- **The Cast's "＋ more" routes to Suggestions rather than dealing in place.**
  The cards need a priced Build bar to be picked from, and that bar already
  exists on §02; duplicating it into the grid would be a second money surface.
- **Idea rows appear at castCount ≥ 2.** A one-character idea IS that character,
  already in the grid; a row for it would be noise.
- **The stage caption says "writing their story"**, never "her". The cast read
  carries no pronouns, and guessing them from a name is exactly the mistake this
  codebase refuses to make.

### The fake seam now varies per build (slice 5's open question, closed)

`fakeStageResult` hard-coded "Maren Voss", so every member of a fake-built cast
had the same name — which made the §05b grid, the tab strip and the library's
pending cards unverifiable in a fake pass. The identity fixture now ECHOES the
pitched name/hook out of `vars.concept`, which is what the real template is told
to do ("KEEP that name and sharpen the rest").

### Verified

`npm run typecheck` + `npm run lint` clean · `npm test` 620/620 (69 files),
including 12 new cases in `creator-cast.test.tsx` (the cell's two strong-action
rules, chattable-the-moment-Voice-lands, still-building vs abandoned DRAFT, the
＋ more deal + its 409-is-success + its 402 refusal, `buildIsWriting`'s three
branches, and the strip's glyph counts) and 8 new in `creator-build-panel.test.tsx`
(Ready's chips/name/hook/first-message, exactly one Start chat and where it
points, the side-door hrefs, first-publish vs version N, the workbench toggle
round-trip, the cast strip only for siblings, the portrait-still-rendering line,
and the `{{user}}` substitution). `test:creator-store` 80/80 (+5: the cast wire's
hook/charge, `listDraftBuilds` and its isolation), `test:creator-build` 122/122
(+2: the cast hook equals the card's hook — **mutation-checked**, breaking the
jsonb path fails exactly that assertion — and the unpublished detail's null
publication), `test:creator-suggest` 59/59, `test:public-library-native` 35/35,
`test:character-edit` 36/36, `test:guards` 52/52 + route-guard 149/149.
`npm run db:explain -- --table creator_build --rows 200000` on the library's new
query: **index scan** (`creator_build_user_idx`), 0.018 ms.

**Live acceptance** (isolated `next dev` on :3013 with its own `NEXT_DIST_DIR`,
`CHAR_FAKE_INFERENCE` + `CHAR_FAKE_IMAGE`, real DB, real metering, real routes):
a single build **ended on Ready** with the portrait, both chips, the amber/italic
first message and one blue CTA · **a 5-pick Build landed straight on the Cast
grid**, all five cells in the still-building costume ("⏳ identity…", ⏳·····,
"writing their identity", disabled button), and the grid **flipped to five
"Chat →" cells live, with no reload** · from a two-character cast with one
sibling frozen mid-write, "Chat →" opened `/chat/<ref>` on the ready one, and
after resuming the sibling its **inbox row appeared — "«Aurel Sandoz» is ready"
linking to `/chat/cssjj8xtz37i`** · /library showed the "Your casts" rows
(`⏳ 1 building · cast · 5 · open cast · ＋ more`), a pending card (shimmer +
"⏳ story…" + "still building…" + ✓✓✓⏳··) linking to `?build=…`, and an
abandoned build labelled "DRAFT — open to finish" with "waiting to start".

**Slide 06 sweep** — every relocated capability reached live: `?blank` renders
the full form with all six wands, the Advanced block (system prompt,
post-history, creativity, metadata) and Creator's notes, none of which appear on
Build or Ready · "Lore · 4 entries" → the character's lore page · "Fine-tune in
full editor" → `/characters/<ref>/edit` · "tweak the look →" → the
character-rooted image Studio **with the look line already in the prompt box** ·
"Publish…" → the existing community flow, correctly attributed
("published as Nav QA · @navqastep2") and correctly numbered ("This becomes
version 1") · History & versions lists **7 snapshots** (one per build stage) with
Use/Chat → on each · Import is on the nav and the library's empty state,
untouched. No page-level horizontal scroll at 375px on Ready, the Cast grid or
/library.

**Seeded and removed:** four ideas (`SLICE6…`/`SLICE6ROUTE…`), 15 suggestions,
15 builds/characters, their lorebooks, their generated portraits and the one chat
opened from a cast card — all deleted through `deleteCharacterCard` /
`deleteLorebook`; the account is back to `ideas 0, builds 0, suggestions 0,
lorebooks 0, notifications 0` with only the two characters, two chats and two
images that predate this session. The wallet ledger rows were KEPT (append-only
by design; the metering ran for real).

### Drive-by fix, out of scope

`scripts/character-lorebook-tests.ts` wiped its users on the way IN but never on
the way OUT, so every run left its characters, lorebooks and chats behind — the
backlog `npm run test:db-residue` has been reporting since slice 2. (Slice 5
guessed it used the wrong helper; `wipeUsers` IS the shared sweep, the call was
just missing at the end.) Adding the teardown drops the residue report from six
tables to one.

### Open questions

- The one remaining residue row set is `chat_rate_hit` keyed `ip:<hash>` — the
  anonymous rate-limit bucket, where `user_id` is not a user id at all, so the
  check is arguably reporting a false positive there. Plus one
  `reroll-repro-user` row from 2026-08-13. Both predate this work.
- **The dev database is shared by every dev server.** A leftover `next-server`
  from slice 5's pass on :3007 kept running its own creator-build worker, so
  roughly half of this pass's builds were written by OLDER code — which is what
  made the fake-fixture fix look intermittent for an hour. Draining the queue
  in-process (`runDueCreatorBuilds` in the seed script, with the fake seams set
  BEFORE the imports) is the reliable way to hold a verification pass.
- **A build whose portrait is stranded** (slice 5's known "server restart mid-
  portrait" hole) was hit again here: the seed process exits while the detached
  first render is in flight, leaving `portrait: running` with
  `next_attempt_at = NULL`. Still nothing re-leases it.
- Ready's mobile layout stacks (portrait above the name) rather than §07's
  "portrait slot inline beside the name", and its Start chat is not yet the
  sticky bottom bar §07 asks for. Mobile is slice 7.

---

## Creator v2 — slice 7: mobile, the ledger cut list, dead code (2026-08-15)

Design refs: `docs/design_handoff_character_creator/` slides `07-mobile.png` +
`08-ledger.png`, wireframe §07. Closes the seven-prompt program in
`docs/design_handoff_character_creator/PROMPTS.md`.

Run as part of a **full-program conformance audit** of slices 1-6, so this entry
covers slice 7's own scope plus what that audit found. The audit's method was
deliberately different from the suites': two throwaway accounts driving the real
HTTP stack against a dev server with **real inference and real money**, because
`CHAR_FAKE_*` proves code paths and not payloads (see the fake-seams note in
slice 3).

### The one real defect: builds were failing about half the time

`generateStageObject` had no retry. Measured live against the pinned
`char-prime` (aion-2.0) on 2026-08-15, a stage returns no usable object roughly
**1 call in 9** — sometimes truncated by the reasoning budget, sometimes a
schema miss, sometimes a 36-token non-answer. That is survivable for the DEALER
(a lost card shrinks the hand and is never billed) and fatal for a build: one
miss marks the section failed and `break sequential` abandons every stage after
it.

Measured before the fix, 18 real stage calls: identity 6/8 · personality 2/3 ·
lore 2/3 · description/story/voice 3/3 → **P(all six land in one pass) ≈ 44 %**.
A full real build through the API failed at stage 1 and delivered nothing.

Fix: `STAGE_ATTEMPTS = 3` inside `generateStageObject`, which now wraps a
`generateStageOnce`. Retries are PLATFORM-paid exactly like the first attempt —
the user pays the flat build price once — so this trades a little COGS for the
difference between a sheet that writes itself and one that stalls. Three
attempts take the per-stage miss rate to ~0.1 %.

**Verified live after the fix: 3 of 3 real builds landed all seven sections**,
all `charge=settled`, all `status=ready`. Spend ✦0.109 = 5 × ✦0.0014 +
3 × ✦0.034, matching the ledger exactly.

Only the pipeline retries. A section REROLL still runs through `runTask`, where
the user is metered per token and a silent retry would spend their money twice.

`BUILD_LEASE_MS` 10 → 15 min to cover the realistic worst case with retries
(stages land in 9-17 s). Deliberately NOT the pathological all-timeouts ceiling
(~18 min): the lease is also how long a crashed build waits before a human can
retry it.

### Mobile (§07)

- **Suggestions**: the Build bar is now `sticky` on a phone and the card scrolls
  under it; ordinary flow again from `sm` up. The "cards land one by one…"
  caption moved above the bar so the bar is the last thing in the card.
- **Build**: same treatment for the Start-chat bar. This required **removing
  `overflow-hidden` from the sheet's card** — it would have made that card the
  scroll container and silently turned the bar static. The two children with
  their own background (`rounded-t-2xl` stage strip, `rounded-b-2xl` bottom bar)
  round their own outer corners instead; desktop verified unchanged.
- Both bars reuse the shape `character-form.tsx`'s save bar already uses:
  `bottom-[calc(64px+env(safe-area-inset-bottom))]`, i.e. parked above AppNav's
  mobile tab bar and safe-area aware. Verified at 390 px: `position: sticky`
  with the bar's bottom edge exactly 64 px off the viewport floor.
- Already conformant, left alone: single-column Suggestions (`sm:grid-cols-2`),
  2-col Cast (`grid-cols-2 sm:grid-cols-3 lg:grid-cols-4`), the Build rail
  collapsing under the sheet (`md:grid`), and ≥44 px targets
  (`pointer-coarse:min-h-11` across all seven creator files).

### The §08 cut list — verified, then deleted

Every cut confirmed real before removing the code:

- `creator-landing.tsx`, `creator-nominees.tsx`, `stepper.tsx` — deleted. knip
  had been flagging all three as unreferenced; it now reports **zero** dangling
  creator files.
- `creator-mock.ts` pruned to what the surviving full editor actually uses:
  `LoreDraft`, `mockProposeLore`, `suggestedAvatarPrompt`. Gone with the screens
  that consumed them: `CharacterDraft`, `Nominee`, `NOMINEE_BATCH`,
  `NOMINEE_POOL`, `NOIR`, `mockGenerateCharacter`, `mockGenerateNominees`,
  `mockDraftFromNominee`, `draftFromNominee`.
- `AvatarGenerationModal` is NOT creator-flow code and stays: it mounts only
  inside `reviewBody()` (the full editor / `?blank` side door), and is also used
  by `profile-avatar.tsx`, `character-publish-flow.tsx` and `avatar-rail.tsx`.
  §08's "no avatar generation modal in the creator flow" is satisfied as written.
- No hard-coded hex in any creator v2 file; every ✦ figure resolves from the
  pricing catalog.

### Price-before-spend hole closed

`getBuildDetail` returned `portraitBatchMicro: 0` when the image catalog could
not resolve a model, so "↻ 2 more" rendered **"✦ $0.00"** — a button advertising
free work that the tap then refused with a 503. It is `number | null` now; the
rail disarms the button and reads "price unavailable" instead. Fragility 7/13: a
failed load is its own state, never the free/empty one.

Also removed: two `TEMP-DIAG` `console.error` calls left in `creator-build.ts`
from slice 5's debugging, one of which dumped a raw provider error object beside
the sanitized `reportError`. The no-object case now `console.warn`s with the
token counts, which is the signal that distinguishes a truncation (raise the cap
or the reasoning multiplier) from a refusal.

### What the audit found CLEAN

Worth recording so it is not re-audited:

- **No IDOR.** All 12 creator endpoints 401 anonymous; all 11 owner-scoped paths
  404 for a second account holding the first's *real* refs (idea, deal, build,
  skip, build detail, look, portrait, reroll, retry, restore). The foreign
  `PATCH …/look` never mutated the line, the foreign account was never charged,
  and the owner's own read still 200s afterwards.
- **Money.** `charged == dealt` exactly (5 debits / 5 cards at the flat price),
  the dropped-dup card unbilled, `maxMicro == price × cap`, and
  refund-on-total-failure works — the build that failed at stage 1 settled to
  `charge=refunded` with zero build debits.
- Every route uses `withUser` + an owner-scoped resolver + zod; `test:route-guard`
  and `test:spend-guard` cover the creator with **no** allowlist exemption.
- Erasure and the shared test sweep both carry all five creator tables; a full
  probe run purged to zero rows.

### Round 2 — the rest of §07, and the paths only fake tests had seen

Everything the first pass left open is closed below. The method again was a
REAL-provider, real-money exercise, because the whole point is that the fake
seams could not have caught any of it.

**The stranding hole is fixed at its root, and it was wider than reported.**
Slice 5 logged it as a portrait problem. It is general: ANY exception landing
between `mark(section, "running")` and the terminal mark strands that section —
a rejected card write inside `serialized(...)` throws out of `runTextStage`, and
`runFirstPortrait`'s caller `.catch` swallows the same shape. A stranded section
is not merely stuck, it is unrecoverable by the user: `buildIsWriting` reads
`running` as "still writing" forever (sheet, cast cell and library card all
spin), `retryBuildSection` only accepts a FAILED section, and `quiesce` has
already removed the wake time that would have re-leased it. `runBuild`'s
`finally` now demotes any section still `running` to `failed` before quiescing —
ONE place covering every section rather than a guard per stage. Verified by
forcing a stale `running` mark on a live build and watching it resolve.

**§07's portrait placement, implemented rather than deferred.** Slide 07 puts
the portrait beside the name on both Build and Ready.
- `BuildIdentityBlock` takes an optional `media` slot rendered `md:hidden`
  beside the name; the panel passes a new `BuildPortraitThumb`. It is read-only
  on purpose — a glance at the CURRENT avatar, not a second picker. The real
  rail (candidates, look line, "↻ 2 more") still renders below the sections, so
  nothing is unreachable and no state is duplicated.
- Ready is a row at every width (`flex-row`, portrait `w-1/3 sm:w-2/5` capped at
  200px), side doors centre under the CTA on a phone, and the "side doors" tag
  hides below `sm`.

**Price re-measured, and the earlier worry was wrong.** The audit predicted the
retry would push COGS up ~12% and erode the 2× margin to ~1.84×. Measured
2026-08-15 over three `asWritten` builds (22 LLM calls, $0.044478 total):
**14,826 µUSD LLM + 1,250 µUSD portrait = 16,076 µUSD per build**, so the
unchanged ✦0.034 is **2.11× measured cost** — above policy, not below. Retries
did not move the number materially. `CREATOR_BUILD_PRICE_MICRO` stays at 34,000.

**The dev wallet drift is repaired.** `nav-qa-step2` had a cached balance
10,864 µUSD ahead of its ledger. The ledger is the source of truth and
`balance_micro` is the derived cache, so the cache was set to the ledger sum;
`verifyAllBalanceInvariants` now reports 0 drifted of 7.

### Verified live this round (31 + 7 assertions, real provider)

- **Section reroll** — the only creator path that runs through `runTask` with
  per-token USER metering rather than the flat platform-paid price. Changes its
  own section, leaves siblings untouched, writes an `llm_task_run` row, and is
  billed separately from the build.
- **Lore reroll → "restore previous" → the original hand comes back**, and a
  restore aimed at a prose section is a clean 400 (prose restores through card
  history, which the reroll does append to).
- **✎ edit commit** persists, and a STALE `baseCardId` is a 409 rather than a
  silent clobber.
- **Look-line edit** by the owner persists.
- **Portrait batch**: price disclosed before the tap, 202, a second tap while
  rendering is a 409 (the double-spend guard), exactly 2 new renders delivered,
  and the batch never changes the avatar on its own — tapping a candidate does.
- **Draft resume**: a build knocked back to `voice: pending` is re-leased,
  finishes, flips to ready, and costs NOTHING extra (its charge was already
  settled; the ledger length is unchanged).
- **Notifications**: the build whose sheet was polled throughout was suppressed;
  the sibling nobody looked at produced its `build_ready` row.
- **The failure path, in a browser**: with `CHAR_FAKE_BUILD_FAIL=story`, the
  stage strip shows `! Story` with Lore/Voice still muted-queued, the story card
  reads "couldn't write this — ↻ retry · free — the build price covers it"
  inline (never a full-page error), everything already landed stays, and Start
  chat stays disabled. Restarting without the knob and clicking ↻ landed story,
  then Lore and Voice, flipped the build to ready, and the wallet did not move.

### Open questions

- Nothing outstanding from the audit. The remaining known-unknowns are the
  measurement sample sizes: the ~1-in-9 per-stage miss rate is n=18, and the
  post-fix "all seven sections landed" result is n=6 real builds (3 + 3).

---

# Creator domain rework — cast members, birth-at-ready, the real URL tree (2026-08-19)

Supersedes the URL→screen table in the Creator v2 slice-4 section above (the
query-param machine on `/characters/new`) and slice 6's Ready/Cast/tab
behavior. Owner-driven: the old flow's page identity depended on build status
(the sheet swapped itself for the Ready card when a poll landed, anchored on an
arbitrary "active" character), and the sheet was addressed by the CHARACTER's
ref even though, in the domain, it belongs to the cast.

## The model

- **`creator_cast_member`** (migration 0058, DROP+CREATE of `creator_build`):
  the workflow row gets its own `id` + `short_id` — the `[memberRef]` every
  cast URL carries. `lineage_id` (NOT NULL, UNIQUE) is the member's private
  STORAGE, never its identity; portrait batches re-key to `member_id`.
- **Birth-at-ready**: a lineage is UNBORN while a draft member references it
  (`unbornLineageIds` / `unbornSheetRefs` in creator-store.ts — the ONE
  predicate). Unborn characters are excluded from `listCharacters` (so the
  library, studio picker and name maps inherit it), the chat pages redirect
  their URLs to the member's sheet, and `publishCharacter` refuses them as
  not_found. A lineage with no member row (blank editor, import) is born by
  construction. No character ref or lineage id crosses the creator wire until
  ready.

## The pages (all under the (app) gates; every trim resolves; one canonical URL per resource)

    /characters/new                                  Spark (?from=<ideaRef> prefills)
    /characters/new/blank                            blank full editor
    /characters/ideas                                ideas index (the shelf, moved off Spark)
    /characters/ideas/<ideaRef>                      the idea: nominees, deal / pick / build
    /characters/ideas/<ideaRef>/cast                 the cast — the FINISH LINE
    /characters/ideas/<ideaRef>/cast/<memberRef>     one member's sheet (workbench)

State law: page = f(URL), never f(build status); polls change content, never
the page; every navigation is a click. The cast page's member cards GROW IN
PLACE (writing → full Ready card); there are no tabs, no 4-vs-5 fork, no
`?sheet=1`, and the sheet never swaps itself for a finished-card layout — when
a build lands, its progress chips flip ✓ and "view the finished cast" is the
exit. A member resolved under the wrong idea is a 404 (never a redirect). The
old `?idea=`/`?build=`/`?blank` URLs are gone without redirects (pre-launch,
owner-accepted).

The API tree mirrors the pages under `/api/characters/ideas/…` (the old
`/api/creator/*` and the creator squatters under
`/api/characters/[id]/sections/*` are deleted); the sheet's ✎ card PUT, image
list and avatar apply are member-scoped (`…/card`, `…/portraits`, `…/avatar`).

Companion docs: `docs/features/humane-urls.md` (URL table),
`docs/architecture/data-storage.md` §8 (the birth predicate).

---

## Lightbox step 5 — Canvas-3 §3a: filmstrip + CTA pair (2026-08-22)

Design doc: `Canvas-3.dc.html` frame 3a (frame 1a is the as-built state it
replaces; 2a is the intermediate that introduced the CTA pair). Desktop only —
the mobile scrim/sheet (2a/2b) is untouched.

### Done

**The stage footer is now the gallery filmstrip** (`src/app/(public)/i/[id]/page.tsx`).
The 46px meta bar is gone; in its place a 68px strip of the character's sibling
images (36×48 thumbs, the current one ringed in `--primary`, the rest at 55%
opacity until hover). It renders from the same `listGalleryImages` rows the
‹ › arrows page through — including the creator's hidden ones for them — so
strip and arrows agree by construction, and each thumb is an ordinary `replace`
Link. It only renders when there is more than one image.

**The `3 / 8` counter is gone from desktop.** The strip says it better. The
mobile scrim still carries it (no filmstrip there).

**☆ ↗ ⋯ float on the stage**, top-right, opposite ✕. `FavoriteStar` uses its
existing `overlay` variant; `ShareSheet`/`LightboxMenu` get the ✕ pill's plane
through the `STAGE_FLOAT` child-selector class (their `className` lands on the
wrapper, and `>button` is the trigger only — the popover rows stay untouched).
The ☆/♥ separation is unchanged: private star on the stage, public heart in the
rail, never adjacent.

**Views became a floating pill**, bottom-left of the stage. **18+ moved to the
byline** (desktop only — the mobile scrim's counter pill already carries it, and
two badges on one screen is one too many).

**The rail header is a CTA pair.** The character block now stacks over
`Start chat` + `✦ Open in Studio`, each half-width. Studio generation is rooted
in an OWNED lineage, so the second button takes the same `/start?to=images`
entry Discover's "✨ Generate images" uses: one place that re-runs
auth/18+/onboarding and reuses an existing clone instead of making a second one.

### Deviations

1. **No scroll-into-view for the active thumb** (marked `ponytail:` in code).
   `GALLERY_LIMIT` is 24 and 24 thumbs fit a 1440px stage; below `lg` the strip
   is hidden and in between it scrolls. Worth a client shim only if the cap rises.
2. **The floating ☆ plane is `background/80`** (FavoriteStar's own overlay
   variant) where ↗ ⋯ are `card/90`. Within a point of each other in dark; reusing
   the purpose-built variant beat a fourth plane definition.

### Verified

`/browse` at 1440×900 and 390×844 against a 5-image character: strip renders and
ringed thumb follows navigation, per-image view pill updates, both CTAs resolve
(`/start/<id>` and `/start/<id>?to=images`), 18+ shows once per breakpoint, no
console errors, `/i/<unknown>` still 404s. `npm run typecheck`, `lint`,
`test:guards` and `test:community-urls` clean.

---

## Lightbox step 6 — the image page knows where you came from (2026-08-22)

Three defects from the §3a pass, all one root cause: `/i/<id>` answered ‹ ›, the
filmstrip and ✕ from the CHARACTER's gallery no matter which shelf the reader
had been looking at. Open an image from `/i` and ✕ dropped you on a character
page you had never seen; the arrows paged a set that wasn't on screen a moment
ago. Plus one piece of chrome the owner cut.

### Done

**`?from=` — the shelf rides the URL.** `ImageOrigin` (types.ts) is the closed
set: `character` (absent — a share, an OG click, a notification, the canonical),
`gallery` (with its sort), `tag`, `user` (with the tab's Top | New) and `mine`.
`imageOriginParam` serializes (urls.ts, beside `publishedImageUrl`, which now
takes it), `parseImageOrigin` parses (validators.ts, beside `parseGallerySort`),
and junk falls back rather than 404ing — a mangled `from` is a mangled back
button, not a broken page.

**`image-neighbourhood.ts` — ONE resolver** answers all three questions from one
ordered list, so they cannot drift apart. Each branch runs the SAME read, in the
same order, as the surface it names — `/t/[tag]`'s image half moved into
`listTagImages` so the page and the strip literally call one function (its two
caps moved with it), and the profile's Top | New is reproduced server-side
(stable sort, so ties stay newest-first exactly as the tab has them).

**Fallback is always allowed, failing is not.** The named shelf is validated by
MEMBERSHIP — a list that doesn't contain this image is not this image's shelf,
whatever the URL claimed. Gated-off gallery, unknown handle, signed-out `mine`,
a read that throws, a stale link, an image past a feed cap: all land on the
character gallery. The reader always gets working arrows and a working ✕.

**Emitters**: `/i` (its sort), `/t/[tag]`, the profile images tab (its sort),
and My images' "Published ✓ — view it". `/c/[id]`'s gallery emits nothing,
because the character gallery IS the default.

**The 18+ chip is gone from this page** (owner call): the platform is 18+ by
invariant, so on a page that is one image it marks nothing. The GRIDS keep
theirs — a mixed shelf is where it's a real signal — and the site footer's legal
line is untouched.

**`MY_IMAGES_PATH` moved** from `nav-images.tsx` to `app-urls.ts`: a server
module needed it as a ✕ target, and importing a value from a `"use client"` file
is the export trap. A private page path belonged there anyway.

### Deviations

1. **The profile shelf reproduces Top | New but nothing deeper.** That switch is
   client state (§11.1 — a reorder earns no URL), so the order rides the link
   instead. Any future per-tab filter would have to do the same or accept drift.
2. **`mine` is "my PUBLISHED images"**, not the `/images` library itself — the
   library is mostly unpublished rows that have no `/i/<id>` at all.

### Verified

`/browse` against 8 images / 2 characters / 2 publishers, every shelf: gallery
(strip spans both characters, ✕ → `/i`, sort preserved), character (bare — 4
images, ✕ → `/c/…#gallery`), tag (✕ → `/t/human`), user (✕ →
`/u/<handle>?tab=images`), `mine` signed-in (✕ → `/images`) and `mine` signed-out
+ `from=garbage!!` (both fall back to the character gallery). Paging carries the
shelf. No 18+ on the page at either breakpoint; the counter reads `3 / 8` alone.
Round-trip + fallback unit tests in `validators.test.ts`; `typecheck`, `lint`,
`test:guards`, `test:community-urls` clean.

---

## URL-refactor drift sweep — stale client copies of reshaped responses (2026-08-22)

Trigger: the studio's community browse showed "Couldn't open that character —
try again" on every pick. Root cause was NOT data: commit `a7640b825` (the
humane-ref currency collapse) reshaped `POST …/clone` to `{ref}` and updated
only one of the two hand-typed client copies. The studio's own zod schema still
demanded `{lineageId, shortId}`, so every successful clone failed to parse.
Rule 11's exact failure mode: one wire shape, two declarations, drifted.

Swept every client caller of the refactored families (characters, chats,
studio, personas, imports, wand, usage) against its route's actual response.

### Broken (all fixed)

1. **Studio community browse** (`useCloneAndGo`) — stale `{lineageId, shortId}`
   schema. Now parses the shared `CharacterCloneResponseSchema` and navigates
   on `res.ref`.
2. **Character editor Save** (`character-form.tsx`) — checked the pre-refactor
   `data.characterId`, so EVERY successful save threw "Save failed" (the save
   itself landed; only the client lied). Now keys on `data.ref`, with the shape
   imported type-only from the server's own `CharacterMutationResult` — one
   declaration, erased at build.
3. **Lore section create** (`CharacterLoreSection.tsx`) — stale
   `created:{id}` annotation vs the route's `created:{ref}`. Type-only fix
   (nothing read it yet; the next caller would have gotten `undefined`).
4. **Discover Copy-to-edit** (`character-peek.tsx`) — worked, but only because
   its `<{ref?: string}>` generic was an unvalidated cast (rule 4 hole). Now
   parses the shared schema so the NEXT reshape fails loudly, not silently.

The shared half lives in `lib/validators.ts` (`CharacterCloneResponseSchema`);
the clone route `satisfies` it, so a reshape becomes a compile error in the
route file rather than a runtime failure in whichever client wasn't updated.

### Verified clean (checked caller-by-caller against route output)

Creator create (`{ref, cardId}`), new-chat buttons (`chatToWire` → `id` =
shortId), studio session-pill (`sessionToWire` → `id` = shortId), persona form
(`{persona}`), generate-wand (`runRef`), chat/character import panels (`ref` /
shared import types), usage log (`characterId` is the usage row's own column,
untouched by the refactor), studio summaries (server-filled props, not parses).

### Verified live

Studio → community shelf → Joaquín: lands on `/studio/<ref>/<session>`, no
error. Character editor → edit → Save: "Saved as version 2." banner, PUT 200.
`typecheck`, `lint`, `test:guards`, `test:community-urls` clean.

### Note

The owner offered a DB wipe — declined as pointless: no stored data was stale,
and fresh rows would hit the same parse failures. The reliability fix is the
single-declaration rule, not a reset.

---

## URL-refactor drift sweep, part 2 — the deep audit (2026-08-22)

Four parallel audits over the whole surface the 2026-08-21 refactor could have
desynced: (1) every client response-parse site vs its route's real output,
(2) every request body vs its route's schema, (3) every page link/redirect +
proxy allowlist vs the route tree, (4) `api-urls.ts` ↔ route tree in both
directions incl. HTTP methods and test scripts. ~110 parse sites, ~112 send
sites, ~153 link emitters, 124 API routes, 96 builders. Every finding below was
re-verified by hand before fixing; the key ones were also proven live.

### Broken → fixed (11)

1. **`scripts/context-budget-tests.ts`** read the deleted `api/chat/route.ts` —
   the suite CRASHED (ENOENT), so its 11 ordering invariants on the money path
   (overflow-before-reserve-before-network, tokenizer-preload-before-budget)
   were unenforced. Retargeted to `api/chats/[id]/messages/route.ts`; 113/113.
2. **Set-as-avatar from the editor's image library 400'd every time**
   (`image-library.tsx`): sent `characterLineageRef`, route requires
   `characterRef`. Proven live both directions (old key → 400, new key → 200).
3. **Memory backfill "Build"/"Resume" always failed**
   (`memory-backfill-panel.tsx`): bodyless POST (readJsonBody 400s it) with the
   flag in a query the route never reads — and even past that, resume would
   have re-run the FULL rebuild and re-billed the whole history. Now sends
   `{resume}` as JSON. Fixed the route's wrong "absent body parses as {}"
   comment too.
4. **Chat "(forget: …)" silently did nothing** (`chat-panel.tsx`): deleted by
   the entity's internal uuid; the route resolves short refs only, 404 swallowed
   by the best-effort catch. Now `hit.ref` via `chatMemoryEntityApi`.
5. **Admin risk panel's suspend button could never work** (`risk-review.tsx` ↔
   risk route): the route serialized ledger UUIDs; the ban action, emailFor map
   and adminUserUrl all speak `user.short_id`. Fixed at the WIRE (uuid→ref in
   the route via `userRefsById`), same for **stats** and **integrity** routes —
   admin panels showed raw uuids instead of emails everywhere those rows
   rendered. Live: stats now returns all-short-ref user ids.
6. **Admin promo redemptions paging never moved** (`redemptions-panel.tsx`):
   `?limit=PAGE_SIZE&offset=nextOffset` — literal text, missing `${}`; the
   route's parse fell back to page 1 forever.
7. **Admin models health parse threw on a fresh instance**: route returns
   `{report: null}`, schema said `.optional()`. Now `.nullish()`.
8. **`/c/[id]` Edit link 404'd for a publisher whose private copy is gone**:
   `characterEditorUrl(ref ?? sourceLineageId)` fell back to the UUID no page
   resolves — and both lineage reads return TOMBSTONED rows, so `studioPath`
   had the same latent 404. Now only a LIVE lineage yields refs; owner with no
   live copy gets an empty slot (never a Report menu on their own character).
9. **`/p/[id]` had the identical shape** (`personaEditorUrl(ref ?? uuid)`).
   Now the owner-without-copy falls back to the visitor's Use-persona button
   (with `existingCopyOf` computed for that case too) instead of a 404 CTA.
10. **Cookie-less scrapers bounced to /login** on `/opengraph-image`,
    `/twitter-image`, `/apple-icon`, `/manifest.webmanifest` (extension-less, so
    the matcher's static exemption missed them; not in `isPublic`) — every
    default link unfurl broke and the PWA manifest fetch failed. Allowlisted;
    live: all four 200 without a cookie. Bare `/start` also now 404s cleanly
    instead of the login → post-login-404 dead end.
11. **Memory scene/extract hand-concats** (`chat-panel.tsx`, `memory-drawer.tsx`)
    bypassed their dedicated builders (`chatMemorySceneApi`/`chatMemoryExtractApi`
    had ZERO callers) — the guard-invisible retyped-suffix pattern. Now on the
    builders.

Plus comment-accuracy fixes everywhere a comment named a dead route
(`/api/creator/*`, `/api/characters/create`, `/api/images/generate`,
`/api/community/characters/[id]/publish`, `/api/chat`, the reports.ts lightbox
note, creator-schema's wrong "publish takes the UUID" claim) — stale comments
are how the next drift gets written.

### Verified clean (the answer to "are there more?")

Every other parse site, send site, link emitter, builder and method matched:
all ~30 remaining inline `apiSend<>` generics check out against their routes
(chat wires/session wires/persona/lore/import/wand/usage/billing/settings/
admin-prompts/promo-create/connection), both streaming protocols share one
marker module with their routes, studio sessions POST's `characterId` body key
is old-NAMED but wire-compatible, no retired URL form survives outside
comments, no method mismatches, no script probes dead endpoints, sitemap/
notifications/emails/OG all emit through builders, `PUBLIC_PATHS` has no dead
entries.

### Residue note

Live verification used the QA accounts on an isolated dev server (port 3006,
own dist dir, since torn down): `nav-qa-step2`'s character got a real avatar
apply (a new card version) and Hester Vane a whitespace edit — both QA-owned
test characters.

## My images → `/images/<ref>` — a tile is a link, the filmstrip is your library (2026-08-23)

A tile on My images opened an in-page modal (`ImageLightbox`, React state, no
URL): no address for an image, no back button, and the only URL-bearing image
page — `/i/<id>` — exists for PUBLISHED images alone, while the library is
mostly unpublished rows. Owner decision: every tile becomes a real link to a
new **private viewer**, `/images/<ref>` (`ref` = `generated_image.short_id`,
already the client-visible `GeneratedImageView.id` — `myImageUrl()` in
`app-urls.ts`).

**The shelf is the grid.** The viewer runs the SAME `listUserImages` read as
My images, in the same order, so ‹ › / the filmstrip / the grid cannot disagree
(image-neighbourhood.ts rule 1, without a `?from=`: this page has exactly one
shelf). The `mine` shelf on the public page now takes the library's cap
(`IMAGE_LIST_LIMIT`, was `GALLERY_LIMIT`=24, so a 25th publication silently fell
back to the character gallery). A deep link to an image past the 200-row cap
still renders, as a shelf of one.

**The rail is the owner's twin of the public rail** (owner decision after a
first cut that shipped the stage alone): the same `LightboxRail`, the same
`LightboxFunnelHeader` (shared with `/i/[id]` — Studio door first here, Chat
second, both straight to the OWNED lineage with no `/start` clone hop; a
persona-rooted image gets Studio + Edit persona), then the "made with" zone
(prompt as a native `<details>`, model · price · when, "Reuse this prompt in
Studio →" via the composer's `?prompt=` seed), then the PUBLICATION zone: a
published image mounts the REAL `ReactionBar` + `Comments` against its public
id — one thread, seen and answered from either page — plus Share (of the public
URL only, publish wall) and "View public page →" (`?from=m`); an unpublished one
shows the `PublishImageButton` with the studio's explain-don't-hide posture
(`publicCharacterForLineage` decides `characterPublic` / `imagesAllowed`). This
is the library's job — a creation-centric detail view — where the gallery's is
consumption; a "mine" filter on `/i` was rejected because the public feed can
only ever hold PUBLISHED rows.

**Route split, the `/chats` shape.** `src/app/images/layout.tsx` carries the
three gates once; `(index)/layout.tsx` mounts the full shell, `[ref]/layout.tsx`
the rail — so the viewer keeps the platform's rail beside it exactly as the
signed-in `/i/<id>` does (full-bleed on phones, `AppFooter` skips it via
`isMyImagePage`). The full shell body was extracted into `AppShell`
(`src/components/app-shell.tsx`, the twin of `RailShell`) rather than becoming
a third hand-copy; `(app)/layout.tsx` and `chats/(index)/layout.tsx` now call
it. The stage chrome shared by both viewers — mobile scrim, desktop ✕ + ‹ ›,
the filmstrip — moved out of `/i/[id]/page.tsx` into `lightbox-stage.tsx`;
the filmstrip now lazy-loads thumbs and scrolls the current one into view
(200 thumbs no longer fit a stage).

**History contract** (identical on both viewers): open = push; ‹ › / keys /
swipe / filmstrip = `replace`; ✕ / Esc / swipe-down = `closeLightbox` → back()
when reached client-side, else push(closeHref). The cold-visit check in
`lightbox-close.tsx` was still keyed on the retired `?img=` param and diffed
whole URLs, so a cold load + one ‹ › (which now changes the PATH) sent ✕
`back()` out of the site; it is now `isColdVisit(loadedPathname, herePathname)`
— cold iff the document was loaded inside the viewer's own namespace (`/i/`,
`/images/`) — unit-tested in `lightbox-close.test.ts`.

**The publish wall is a door now (same day, owner report).** Tapping Publish on
an image of an unpublished character showed "…has to be published first. Publish
the character from your library, then come back" — correct (publish wall,
`publicCharacterForLineage` said null; the character genuinely had no
publication) but a dead end with nowhere to go, from every mount. Fixed at the
root in `publish-image.tsx`: `PublishImageProps.publishCharacter` carries the
same props the library's ⋯ menu hands `CharacterPublishFlow`, and the wall
mounts that flow IN PLACE (confirm → §10.2 avatar gate → distinctness gate);
A mount without the props (the studio's batch modal) links to the library
instead. `/images/<ref>` supplies the props from `getCharacterById` + the
session (`nextSeq` 1 — nothing live exists; the server's upsert owns the real
seq).

**…and then ONE confirm, not three (owner: "three modals with waits between
them is awful").** The door version still cost five taps and two round-trips:
wall → character irreversibility modal → refresh → image irreversibility modal
→ refresh. Now `CharacterPublishFlow` takes `alsoPublishImage`: the confirm
step previews BOTH (character card + the image thumb with its screen verdict),
keeps the one setting that needs a decision (the Studio opt-in), lists one
deduplicated consequences list, one "I understand", one button — **Publish
both** — and `publish()` chains the image POST after the character POST with a
single refresh at the end. Two taps, one wait. The §10.2 avatar and H2
distinctness gates are untouched (server refusals, resolved in place as
before). Partial failure is honest and retry-safe: if the image half fails the
error says "<name> is published. The image didn't go through — …" and a retry
skips the character call (`characterDone` ref). Pinned by
`publish-image.test.tsx`: combined confirm, no-props → link, both POSTs in
order, and the retry-only-the-image path. Seen in the combined modal's screenshot and fixed on the way: "Lists Elara
Vossin the Studio's" — Next/SWC drops the LEADING whitespace of a JSX text node
that contains a named entity (`&rsquo;`); the fix is a real `’`, applied to the
three other lines in `src/` with the same `{expr} word … &apos;` shape (admin
models editor, chat import panel, onboarding handle form). Then the second face of the same bug in the same modal — "Anyone can remix
it— make their own" (the node after `</strong>` contains `&ldquo;` further
on) — showed the shape is "any JSX text node with a named entity, after an
element or an expression, across lines", which no line grep catches. So: a
repo sweep (182 entities in 76 files → real characters; `&amp;` → bare `&`,
`&gt;` → `{">"}`) and a static guard, `scripts/jsx-entity-guard.mjs`
(`test:jsx-entities`, in `test:guards`), CLAUDE.md hygiene rule 16.

**Also:** `SelectableThumb`/`ImageGridView` take an optional `href` (a real
`<Link prefetch={false}>`; the studio keeps the button + long-press path); the
sidebar's "Your latest" thumbs open the image itself, and a `MarkImagesSeen`
leaf clears the unseen dot from the viewer too. Not on the rail (yet): Delete /
Set as avatar — the studio viewer still owns those. Docs: `ui-url-inventory.md`
gained the `/images/<ref>` rows and — overdue since the neighbourhood commit —
`from` back in the R7 param table.

**Verified:** `test:images` (owner 200 · foreign/unknown/refused/UUID/garbage
ref 404 · no cross-user ref or hash in the HTML · sibling links + strip thumb ·
✕ → `/images` · logged-out → `/login` · minor → `/eighteen-plus`),
`test:community-images` (the pill → `/i/<id>?from=m` with live tallies, holder
404), `lightbox-close.test.ts`, `test:guards`, lint, typecheck, and a `/browse`
pass (signed-in QA account, 45 images): grid → tile → ‹ › ×2 → ✕ lands on
`/images` with scroll restored and no console errors; cold load → → pages,
✕ pushes `/images`; the public `/i/<id>` cold ✕ pushes `/i`; foreign ref → 404;
desktop = rail beside the stage, 45-thumb strip, no footer; mobile = full-bleed
with the `1 / 45` pill. NOT browser-driven: the pill → public page → ✕ hop (the
QA account has no publication — the pill href is HTTP-verified and the ✕ is the
same `closeLightbox` path the warm case exercised) and a past-cap deep link
(no account with > 200 images). Browse gotcha for next time: after a cold
`goto`, `press` before React's `__reactContainer` marker exists is a no-op, and
a `router.push` to a route the dev server hasn't compiled takes ~1.7 s — poll
the pathname rather than reading it straight after `wait --load`. The round "N"
bubble bottom-left in every mobile dev screenshot is `<nextjs-portal>` — the
Next dev indicator, not the rail shell; it does not ship.

## Chat publishing: the checklist moves INTO the confirm, and the character gets a door (2026-08-23)

Same pain as the image publish, verified: `/chats/<c>/<t>` ⋯ → Publish opened a
"step 1 of 2" gate screen with two rows. The persona row had an inline "Publish
it" (the persona flow, then BACK to the gate, then "Continue →", then the chat
confirm — three modals, two taps of pure ceremony); the character row had **no
action at all** ("isn't in the public catalog, so this chat can't be published
yet") and "Continue →" stayed disabled — a chat on a never-published character
was unpublishable from the room.

**Now:** Publish opens the chat confirm directly. When something is private,
the confirm's preview starts with a "Before it goes live" checklist — the same
two rows, each carrying its door (`PersonaPublishFlow`, and now
`CharacterPublishFlow` via the new `ChatPublishInfo.characterPublish`), each
flipping ✓ in place when its flow returns; the CTA stays muted
(`IrreversibilityModal.confirmDisabled`) until both are ✓ and lights with no
"Continue" tap. Persona case: 3 modals → 2, five taps → four. Character case:
impossible → 2 modals.

**The door is only offered when it would actually open.** The B1 gate is on the
chat's PINNED card, and publishing the lineage makes its CURRENT card the
published version — so `chat-room.tsx` hands the flow props only while the
chat is on the current snapshot; an older snapshot ("switch it to the latest
version — the banner above") and a deleted character get a plain reason and no
button. `nextSeq`/`allowImageGeneration` come from `livePublishedByLineage`, so a
character that is live but edited past its published version republishes as
v(N+1), which is exactly what unlocks the chat.

Pinned by `publish-chat.test.tsx`: no checklist when all public; private
character → door → flow → ✓ → CTA; blocked reason → no door; private persona
door on the same screen. Not done (ceiling): merging the persona/character
consents into the chat's one modal the way the image publish did — three
permanent publishes in one checkbox is a bigger decision than one extra POST.

## Sidebar: the wallet leaves "Your latest" and gets its own row (2026-08-23)

**The bug.** "Your latest" closed with one line: `✨ Generate more` on the left,
the green wallet balance flush right. That is exactly the studio's PRICE idiom —
a green figure on a generate control (`usdFromMicro` exists to put the price ON
the generate button) — so the balance read as "generating costs $1.75". Gestalt
proximity plus a borrowed visual language: the number was unlabelled, sat on an
action's line, and wore the colour that means "cost" everywhere else.

**The fix is separation of concerns, not a tweak.** "Your latest" is content
freshness; money is account state. The balance now lives in the account cluster
as a **`Wallet` row** (`src/components/nav-wallet.tsx`) — label left, quiet
tabular figure right, the same shape the Discord row already uses for its
online count. The LABEL is what makes the number unambiguous. Placement: after
Discord, before Admin/Settings, with the most-specific-wins match lighting
Wallet (not Settings) on `/settings/billing`. The row is a door to the wallet
page, so the figure is never a dead readout; `/settings/billing` is now
`BILLING_PATH` in `lib/app-urls.ts` (the settings tab strip imports it too).

- **Expanded sidebar:** `Wallet ……… $1.75`. Two decimals always (Intl currency);
  sub-cent residue from a $0.0025 render is real but not what a readout is for.
- **Collapsed rail:** the icon only; balance rides in the tooltip
  (`Wallet · $1.75`) and the accessible name (`Wallet — balance $1.75`).
- **Mobile "More" sheet:** the same row, same figure.
- **Unknown balance (first paint, outage):** the row renders WITHOUT a figure —
  never `$0.00` (rule 13). Same SWR key + schema as the studio and the billing
  page, so a top-up anywhere updates the row.
- **"Your latest"** keeps its thumbs, the live spinner and `✨ Generate more`,
  and nothing else. The balance no longer appears only when you happen to have
  images — a side-effect of the old placement that made the wallet vanish for a
  user who had not generated anything yet.

Colour: the figure is muted, not green. Green-on-a-row is the price idiom this
change exists to get away from; a labelled row does not need colour to say
"money". Low-balance amber stays where the shortfall is acted on (the studio's
banner) rather than nagging from the nav.

Guard: `src/components/nav-wallet.test.tsx` (two-decimal format, labelled link
to `BILLING_PATH`, no figure while unknown, rail tooltip).

## Sidebar: engagement-first order + icons that say what the row IS (2026-08-24)

**The reorder.** The primary run interleaved two mental categories — browse
(Discover, Gallery, Favorites) and the daily loop (Chats, My characters,
Studio, My images) — with Favorites landing between two creation surfaces.
Desktop now ranks by frequency × value: **Discover / Chats / My characters /
Studio / My images / Gallery (gated) / Favorites**. The top slots go to the
habit surfaces; the browse extras close the run instead of spending prime
real estate (Discover at `/` is already the browse front door). Studio now
sits directly above My images, its output tray. Implementation: `PRIMARY`
itself is untouched (the chat rail and mobile `TABS` derive from it) — the
old `primaryItems` interleave is gone and `browseItems` renders after the
My images row instead.

**The icon pass.** Three rows swapped so every icon names what the row is:

- **Studio: Palette → Sparkles.** ✨ is the app-wide "AI generates something"
  mark (composer wand, Generate more) — it belongs on the generation door.
- **My images: Sparkles → Images.** It is literally the image library.
- **Gallery: Images → LayoutGrid.** The community browse grid, freeing
  `Images` for the row that owns it.
- **My characters: User → VenetianMask.** A character is the OTHER party you
  talk to; two near-identical person glyphs (User vs Personas' UserCog) were
  the most confusable pair in the nav.

**My images un-violeted.** The row was permanently `text-remix` + semibold — a
library row outshouting Studio, the action above it. It is a standard row now;
violet survives only in the unseen dot + NEW label, so the colour signals
STATE (something finished rendering) rather than existence. The
teach-then-collapse ladder is unchanged.

Mobile (tabs, More sheet) inherits the icon swaps but keeps its layout — a
separate mobile redesign round is planned.

## One sidebar system: the rail unified + overlay expand (2026-08-24)

**The problem.** Immersive pages (chat room, image viewers, studio, lightbox)
forced a visually DISTINCT 52px rail — different width, spacing and brand row
from the 64px rail users get by collapsing the sidebar themselves — and it
could not be opened at all. Against the platforms users live in
(Claude/Midjourney/Notion expand their rails over content; Discord's rail is
ever-present) an inert rail is the nonstandard behavior, and it dead-ended
people away from the money surfaces (Wallet, My images, Gallery). The code
mirrored the inconsistency: `studio/layout.tsx` hand-copied RailShell,
`PublicShell` hand-copied AppShell (and had drifted: sequential awaits, no
DiscordInviteModal), and `app-nav.tsx` held a three-mode ternary forest.

**The fix — one system, three moves.**

1. **One shell definition.** `AppShell` gained `variant`; `RailShell` is now a
   one-liner beside it. `rail-shell.tsx` deleted; studio and PublicShell mount
   the shells instead of copying them (PublicShell's signed-in branch is
   literally `<AppShell>`). A static guard
   (`src/components/app-shell-mounts.test.ts`) fails any direct
   `AppNav`/`AppThemeShell` import outside `app-shell.tsx` — the recurrence is
   now structurally impossible, and the live parity suite
   (`community-share-tests.mjs` §D) asserts both variants at four doors
   including `/studio`.
2. **One sidebar column.** Every desktop rendering — expanded, user-collapsed,
   forced rail, overlay — is ONE `sidebarColumn` helper with knobs
   (`collapsed`, `reduced`, toggle wiring). The 52px special case is gone: the
   rail is the collapsed sidebar's exact visual system, reduced to the PRIMARY
   loop + account. Behavior change for signed-in public pages: they now get
   the (self-gating, frequency-capped) Discord invite ask like every app page.
3. **Overlay expand.** On rail pages the brand mark — the same hover-morph
   affordance the collapsed sidebar already had — opens the FULL sidebar
   floating over the content (w-56, shadow, no scrim): wallet, My images,
   Gallery, bell, Your-latest, account. Closes on navigate / outside click /
   Escape; transient state that never touches the stored collapse preference;
   the covered rail goes `inert`. Rail pages still pay zero wallet/images
   fetches until the overlay first opens.

Rationale trail: the "why two sidebars at all?" audit and the platform-
convention comparison live in the session log; the doc of record is
`docs/architecture/app-shell-and-navigation.md`.
