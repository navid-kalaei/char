# Hi-fi design implementation log

One section per step of the `docs/design_handoff_hifi/` rollout (order per
`docs/AGENT_PROMPT.md`): what landed, what deviates and why, what the designer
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
2. "Hidden by creator" (§04's fourth label): today only a *character creator* can
   hide a *published image* from one gallery. Should the hidden image's slot show a
   tombstone to the creator in the management view, or vanish for everyone but them?
   The label exists; nothing renders it yet.
3. The doc's §02 pill glyph colour: inside a pill the glyph inherits the pill's
   colour (grey at rest, blue when yours) while the picker shows the per-glyph hue.
   Implemented that way — confirm it is deliberate and not an artifact of the mock.
4. Reaction glyph semantics: the six old reactions were mapped
   ❤️→♥, 🔥→✦, 😂→✧, 😭→☾, 😳→✿, 👀→♪. `★` (fav) is new. Confirm the mapping is
   acceptable, since it silently re-labels existing reactions.
5. Sort/segmented controls get ≥44px only on coarse pointers (a 44px-tall Top/New
   toggle on desktop would dwarf the header). Confirm that reading of the mobile
   target rule.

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
- **Not verified in the browser:** the coarse-pointer bottom-sheet picker and the
  `pointer-coarse:` 44px targets — headless Chromium can't be put into
  `(pointer: coarse)` (the CDP touch-emulation method is not on browse's allowlist).
  Both are code-reviewed and typechecked only.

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

- The common preamble in `docs/design-implementation-prompts.md` now tells every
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
7. **Chart series colours.** `/admin/analytics` has no design doc and currently
   picks amber/emerald/violet as arbitrary series colours. If admin analytics is in
   scope for the redesign it needs a small categorical palette of its own.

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
10. **Frame 4a draws a 52px rail with a home icon, 2a a 64px rail with a compass.**
    Assumed 4a is shorthand (deviation 4). Step 3 owns frames 4a–4f and will
    re-read it; if the chat rail really is meant to be narrower and differently
    ordered than the collapsed sidebar, it needs its own frame.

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
- **Not verified in the browser:** the Gallery entry (its launch flag + 24-image
  volume gate are off in this dev DB, so `showGallery` is false — the code path
  is the same `SidebarLink`/`SheetLink` as Favorites, which was verified), the
  Discord *count* badge in the sidebar and sheet (the widget returns null here,
  so only the no-count branch rendered), and the unread bell badge (no
  notifications). Coarse-pointer behaviour is still unverifiable headlessly, as
  in step 1.
- **Dev-DB residue:** the throwaway `nav-qa-step2@local.dev` user (handle
  `navqastep2`, one character added to its library by the `/start` flow) is still
  in the dev database. Later sessions should reuse it rather than signing up again.

### Gaps carried out of step 2 → owned by prompt 2.5

The unverified list above is not "we ran out of time" — each item needs data this
dev database doesn't have, or a harness capability `/browse` lacks. They are
collected into **Prompt 2.5** in `docs/design-implementation-prompts.md`, to run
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
