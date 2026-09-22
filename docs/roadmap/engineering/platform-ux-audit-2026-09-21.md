# Platform UX audit — user flows, design, ease of use (2026-09-21)

**Status: OPEN — no code is changed yet.** This is the working reference for the
navigation / creator-copy / settings / consent / card-grammar / tag-hygiene rework.
Every finding was observed on a rendered screen (guest and signed-in, desktop and
phone) and then traced to `file:line`; anything code-derived only is marked
*(code-derived)*. Evidence screenshots live in `platform-ux-audit-2026-09-21/`
beside this file. Findings carry stable IDs (N1…, C1…, G1, S1, L1, K1…, T1…) so a
fix session can tick them and a commit message can name them.

Scope: the whole product as a first-time visitor and as a member — Discover, the
character sheet overlay, the chat room, chat history, the creator index, Studio
home, the character library, personas, Settings, billing, signup, and the app
shell that wraps all of them. It does **not** re-audit surfaces that already have
a closed audit (chat room, Discover overlay, cast page — see Related).

Related, and NOT duplicated here:
- `chat-room-design-audit-2026-09.md` — ✅ shipped; the room is judged *good* below and left alone.
- `discover-character-overlay-audit.md` — ✅ shipped; the sheet's stacking/Escape work is done.
- `cast-page-ux-audit-2026-09-16.md` — ⚠ open; the cast page itself. C1–C3 below cover the ideas *index*, not the cast page.
- `creator-flow-flaws-2026-09.md` — the creator's model-side flaws (drift, portraits). Not UI copy.
- `docs/architecture/app-shell-and-navigation.md` — the shell's architecture; N-findings change its content, and it must be updated when they ship.
- `docs/features/discover-page.md`, `docs/features/community-browse.md` — the surfaces K1/T1 touch.

---

## Contents

0. How the surfaces work today (file map) · 1. Method · 2. Verdict · 3. What works
(keep) · 4. Findings N1–N3, C1–C3, G1, S1, L1, K1–K3, T1–T2 · 5. Rework order
(slices) · 6. Invariants every slice must respect · 7. Verification recipe ·
8. Not verified · 9. Evidence queries · 10. Browse-pass notes

Evidence screenshots (`platform-ux-audit-2026-09-21/`, all 1440×900 unless noted):

| File | Shows |
|---|---|
| `discover-guest.png` | First paint as a visitor: the consent modal over a skeleton grid (G1) |
| `guest.png` | Guest Discover after consent — guest sidebar, same catalog (keep) |
| `discover-auth-vp.png` | Signed-in Discover above the fold: 15 sidebar rows, "YOUR LATEST" strip, Settings row clipped (N1, L1) |
| `discover-auth-full.png` | Signed-in Discover full page — grid, the 37-tag card, "Join the Char community" strip (T1) |
| `sheet2.png` | Character sheet overlay `/c/2kbe5cue4ra4` — one primary action (keep) |
| `room.png` | Chat room, desktop (keep) |
| `chats.png` | `/chats` history — tabs, toolbar (keep) |
| `ideas.png` | `/ideas` — "Your ideas", mono subtitle, `⚠ 1 stalled · retry`, `6 more suggestions · ~$0.03` (C1–C3) |
| `studio.png` | Studio home in the rail shell (N2) |
| `library.png` | `/characters` — Continue / Casts / All characters poster grid (K1, K2) |
| `personas.png` | `/personas` — expanded rows, three status chips (K3) |
| `settings.png` | `/settings` opens on the Prompt tab (S1) |
| `billing.png` | `/settings/billing` (keep) |
| `signup.png` | `/signup` (keep) |
| `sidebar-768.png` | 1440×768: strip hidden, nav fits — the L1 bug is height-banded |
| `m-discover.png` | 390×844 Discover — bottom tab bar (keep) |
| `m-room.png` | 390×844 chat room (keep) |
| `m-char.png` | 390×844 character page `/c/[id]` (keep) |

---

## 0. How the surfaces work today (what every finding refers to)

| Concern | File | Notes |
|---|---|---|
| App shell (the ONLY mounts of `AppNav`) | `src/components/app-shell.tsx` | `AppShell` (full) / `RailShell` (`variant="rail"`); `guest = !session?.user` at L52. Guarded by `app-shell-mounts.test.ts`. |
| Sidebar + mobile chrome | `src/components/app-nav.tsx` | `PRIMARY` L58-75 · `GALLERY_ITEM` L90 · `STORIES_ITEM` L98 · `FAVORITES_ITEM` L105 · `WORKSHOP` L108-112 · `TABS` (mobile) L117-119 · `MY_IMAGES_ITEM` L124 · `SETTINGS_ITEM` L126 · `ADMIN_ITEM` L127 · `WALLET_ITEM` L130 · `ALL_NAV_ITEMS` L135-145. Not in a const: Notifications = `BellRow` (L254, rendered L720), Discord = `SocialIconLink` (L727-762), Wallet = `WalletRow` (`nav-wallet.tsx`, rendered L768). `tailItems` L556, `browseItems` L565-569. "WORKSHOP" label L696-698 (sheet copy L1123-1125). Desktop column L597-882: nav scroller L646-653 (`overflow-y-auto min-h-0 flex-1`), `flex-1` spacer **inside** the scroller L715, `YourLatestCard` mounted L794-796 **after** `</nav>`, account/auth slot L802-824. Mobile bar L1038-1081, More sheet L1085-1216. |
| "YOUR LATEST" strip | `src/components/nav-images.tsx` L136-206 (`YourLatestCard`) | In-flow flex child; shown only at `[@media(min-height:56rem)]` (L160, comment L155-159 calls the threshold "the tuning knob"). `STRIP_THUMBS = 2` L29. Guarded by `image-strip-guard.mjs` (pending tile leads). |
| Sidebar scroll fade | `src/app/globals.css` L294-316 (`scroll-shadow-y`) | `background-attachment: local` gradient painted over the scroller's last row. |
| Consent gate | `src/components/consent-gate.tsx` | Title L75, six bullets L83-125, buttons L126-133, Terms line L134-140, overlay `z-consent` L71, cookie write L55-59 (`CONSENT_COOKIE` from `lib/auth/consent.ts`), exempt paths L12. Mounted once in `src/app/layout.tsx` L86-91, `open={!consented}` at L70. Helpline copy from `readAdminSettings()`. |
| Footer | `src/components/app-footer.tsx` | `AppFooter` L136; logged-out branch L181+ (link columns L222-223, Discord column L227-271, 18+ paragraph L278-294); signed-in `FooterLegalLine` L94-128. Mounted in root layout L80-85. Tab-bar clearance pinned by `tab-bar-clearance.test.ts`. |
| Settings tabs | `src/app/(app)/settings/settings-tabs.tsx` L8-18 (`TABS`), layout `settings/layout.tsx` L30 | Order: `/settings` Prompt (default, `settings/page.tsx` → `SettingsForm`), Connection, Account, Billing, Usage. Path constants in `src/lib/app-urls.ts` L150-161. |
| Creator index `/ideas` | `src/app/(app)/ideas/page.tsx` → `ideas-index.tsx` (`IdeasIndex`) | h1 L110; mono subtitle L111-114 (hard-coded); `＋ new idea` L116-121 (U+FF0B); `⏳ writing suggestions` L154-158; `⏳ N building` L159-163; `⚠ N stalled · retry` L164-171; `N ready · cast of N` + `Cast` L174-185; `no cast yet — see suggestions` L186-193; deal chip L194-205. Shared label components in `ideas/creator-states.tsx`: `DealMoreLabel` L91-103 (`${count} more suggestions` L94), `RoughPrice` L83-85, `Price` L72-74, `CreatorPriceNote` L110-119, `CreatorCrumbs` L126+. Same `DealMoreLabel` reused in `creator-suggestions.tsx` L334, L664. Tests: `ideas-index.test.tsx` (3 tests incl. a source-reading drift guard that every deal button renders `DealMoreLabel`), `creator-suggestions.test.tsx` L122 asserts `/^6 more suggestions · (~|under )\$/`. |
| Other "stalled" renderers | `src/app/(app)/characters/(index)/page.tsx` L120-128 (cast shelf), `src/components/creator/build-stage-strip.tsx`, `src/lib/characters/idea-shelf.ts` | Vocabulary change must land in all of them. |
| Character library `/characters` | `src/app/(app)/characters/(index)/page.tsx` (server, 470 lines) | h1 L282; `+ Create a character` L297-299 → `IDEA_NEW_PATH`; `ContinueStrip` L324 (`continue-strip.tsx`); `CastShelf` **inline** L84-137; "All characters" + sort chips L328-343 (`LIBRARY_SORTS` L42-46); grid card **inline** L344-467 — whole card is `<Link href={chatUrl(...)}>` L399 (door = chat, L347-350); `CharacterActions` ⋮ (`components/character-actions.tsx`, `absolute right-2 top-2` L286, items L309-425); `CharacterPeekButton` ⓘ (`components/discover/character-peek.tsx` L63) at L394-398; tags raw `c.tags` L356, rendered L424-453 (cap 12 + "+N more"). **No test file.** |
| Discover card | `src/components/discover/discover-card.tsx` (`DiscoverCard` L90, data `DiscoverCardData` L61-88) | Card opens the `/c/` sheet (rule in header comment L3-28); hover `Chat`/`Continue` pill L286-297 (`pointer-coarse:opacity-100`); `TagRow` L342-375 (mono chips, `CARD_TAGS = 3` L44); `CreatorByline` L377-415. **No test file.** |
| Character sheet overlay | `src/app/(public)/@modal/(.)c/[id]/[[...slug]]/page.tsx` → `components/community/route-modal.tsx` + `(public)/c/[id]/[[...slug]]/character-profile.tsx` | Closed audit; keep. |
| Personas `/personas` | `src/app/(app)/personas/(index)/page.tsx` (server, 128 lines) | Rows are inline `<Card>` L50-125; chips `active` L71-75, `default` L76-80, `published · vN` L81-91; `UpstreamOffer` L92-100; `PersonaListActions` L113-118 → `persona-list-actions.tsx` (Edit L71-75, Make active L76-88, Set as default L89-98, Delete L99-107 via **native `confirm()`** L54-57 and **`alert()`** on error L35/L47/L62). **No test file.** A `ConfirmDialog` primitive exists at `components/ui/confirm-dialog.tsx` L32. |
| Tags — key + stoplist | `src/lib/community/types.ts` L350-352 (`tagKey`: lowercase, strip non-alnum), `src/lib/community/tags.ts` L26-41 (`TAG_STOPLIST`), `isBrowsableTag` L44-47, `displayTags` L50-52, `popularTags` L97, `relatedTags` L116 | Stoplist is **display-time only**, applied at: discover page L253, `/i/[id]` L143, `/t/[tag]` L292, `character-profile.tsx` L234, `peek-data.ts` L30. **Not** applied on the library grid (`c.tags` raw). Tests: `tags.test.ts`; `community-browse-tests.mjs` L346/L703 assert a stoplisted tag is not a doorway. |
| Tags — write path | `lib/characters/card-sanitizer.ts` L370 (import passthrough, `MAX_TAGS` L73) · `character-card.ts` L284 · `characters.ts` L221-231 `pickTags`, L395, L556 (lineage override), L745-758 `normalizeTags` (trim + dedupe only), L766-774 `writeCharacterTags` · creator: `creator-schema.ts` L332 (1–3) / L599 (1–6), `creator-build.ts` L1395/L1436/L1731/L2581/L3236 · admin override `public-library.ts` L266-294 + `components/edit-tags-dialog.tsx` · editor vocabulary `characters/tag-chips.tsx`, `lib/characters/tag-catalog.ts` (suggestion set, not a validator) | No stoplist anywhere on the write path. The booru quality vocabulary already exists as a regex in `scripts/evals/validators.ts` L128 (tested `scripts/eval-validator-tests.ts` L153/L271) and is imported nowhere in `src/`. |

---

## 1. Method

- Own `next dev` on `localhost:3030` (`NEXT_DIST_DIR=.next-qa`), dev database, and
  `CHAR_FAKE_INFERENCE="prompt=1;completion=1;cost=0;reply=test"` — every model
  reply on screen is the synthetic one; no real inference, no spend.
- Guest pass: fresh context, `/` (consent modal), `char_consent=1`, `/`, `/signup`.
- Signed-in pass as the `seed:visual` fixture (`visual-rich@local.dev`, verified,
  persona "Wren" published) via the curl sign-in + cookie trick in the
  dev-browser-pass memory. Surfaces listed in the screenshot table.
- Viewports 1440×900 (the common laptop), 1440×1050, 1440×768 (for L1), 390×844.
- Every screenshot taken after `wait --networkidle` + 2.5 s and with 0 skeleton
  pulses left (the first two captures were skeletons — see §10).
- Sidebar geometry measured with `getBoundingClientRect` (§9 has the script).
- Tag rows pulled from `published_character ⋈ character_card` (§9).

## 2. Verdict

The core loop — **find a character → open the sheet → Start chat → chat** — is
clear, art-forward and, on the phone, better than most competitors. The weakness
is the periphery. The sidebar carries fifteen nouns, the creator index speaks in
internal vocabulary set in monospace, Settings opens on SillyTavern knobs, and the
first pixel a visitor sees is a six-paragraph consent wall. None of these are
deep; all of them are the first thing a new user meets. Two real defects ride
along: the sidebar clips its own Settings row on 900-px-high screens (L1), and a
character ships a 37-tag image prompt as its public taxonomy (T1).

## 3. What works — keep, and don't regress

| Surface | Why it works | Evidence |
|---|---|---|
| Discover | A real storefront: hero, dense grid, search with example terms, sort select, Surprise me, "Jump back in". Guest gets the same page with a guest sidebar + two auth buttons. | `discover-auth-full.png`, `guest.png` |
| Character sheet | One dominant action (Start chat); Remix, Share, favourite, React and stats secondary. | `sheet2.png`, `m-char.png` |
| Chat room | Portrait panel, readable transcript, Memory badge, live `≈381 / 8.2k` readout, "Speaking as Wren", honest condensed-memory notice with Details. Mobile: art header, About chip, back arrow. | `room.png`, `m-room.png` |
| Chat history | Conversations / Drafts / Archived tabs, one toolbar (search · sort · time). | `chats.png` |
| Billing | Balance, 30-day spend line, four presets, stated min/max. | `billing.png` |
| Signup | Discord first, email second, Turnstile, the 18+ rule stated once. | `signup.png` |
| Mobile shell | Bottom tab bar (Discover · Chats · Characters · Studio · More) with `TAB_BAR_PX` clearance pinned by test. | `m-discover.png` |
| Visual system | One dark palette, consistent chips, real hierarchy. | all |

Regression bars for the slices below: none of these screenshots may lose an
element; the Discover card keeps its hover/coarse `Chat` pill; the chat room is
untouched.

---

## 4. Findings

Each finding: **Observed** (what the screen shows) → **Where** (`file:line`) →
**Why** (the mechanism) → **Target** (the shape to build) → **Done when**
(acceptance) → **Guards** (what to run / add).

### N. Navigation taxonomy

#### N1. The sidebar has fifteen rows and four image-or-feed nouns with no boundary

**Observed** (`discover-auth-vp.png`): Discover · Chats · My characters · Studio ·
My images · Gallery · Stories · Favorites · WORKSHOP: Personas · Lorebooks ·
Import · Notifications · Discord · Wallet · Settings. A newcomer cannot tell
**Studio** (make images) from **My images** (my generated images) from
**Gallery** (`/i`, everyone's published images) from **Stories** (`/s`,
everyone's published chats), nor **Chats** (mine) from **Stories** (public).
Measured: 15 anchor rows at 1440×900 (§9 script output `navItems`).

**Where**: `app-nav.tsx` — `PRIMARY` L58-75, `MY_IMAGES_ITEM` L124 /
`MyImagesRow` L671-679, `browseItems` L565-569 (`GALLERY_ITEM` L90,
`STORIES_ITEM` L98, `FAVORITES_ITEM` L105), `WORKSHOP` L108-112, BellRow L720,
Discord L727-762, WalletRow L768, `tailItems` L556. Labels are in the same file
(`label:` fields); the mobile `TABS` L117-119 derive from `PRIMARY`.

**Why**: every feature slice added its own row (Gallery 5c, Stories 6c, My images
2c, Favorites 6a) and the shell never had a consolidation pass. The `NavItem`
type has an `also:` array (used for `/ideas` under My characters, L70), so
nesting a route under a parent row is already supported.

**Target** (a proposal — the owner picks the final list; this is the shape):

| Row | Route | Absorbs |
|---|---|---|
| Discover | `/` | — |
| Chats | `/chats` | Stories as a **tab or chip inside** `/s`-aware Chats? No — Stories is public content, so it moves under Discover instead (see below). |
| Characters | `/characters` | `/ideas` (already `also:`), Favorites (`/favorites` as a filter chip on Discover **or** a tab on `/characters`) |
| Studio | `/studio` | **My images** (`/images` becomes Studio's "Your images" tab / door; the `NEW` badge moves with it) |
| Community | `/i` + `/s` | Gallery and Stories as two tabs of one public browse page, or two rows under a "COMMUNITY" group label — the point is they read as *other people's* content, distinct from Chats/My images |
| WORKSHOP: Personas · Lorebooks · Import | unchanged | — |
| Notifications · Wallet · Settings | unchanged (tail) | Discord stays as an icon link |

That yields 8–9 rows plus the tail. Group labels ("COMMUNITY" next to
"WORKSHOP") cost nothing and answer the "whose content is this" question.

**Done when**: (a) ≤ 10 rows above the tail at 1440×900 with the strip shown;
(b) each of Gallery / Stories / My images / Favorites is reachable in ≤ 2 clicks
from the sidebar and its URL is unchanged (`GALLERY_PATH`, `STORIES_PATH`,
`/images`, `/favorites` — no route moves); (c) the mobile More sheet (L1085-1216)
mirrors the same list — it is fed by the same arrays, so it should follow for
free — verify on `m-discover.png`'s More; (d) the guest sidebar (`guest.png`)
still shows Discover, Chats, My characters, Studio, Gallery, Stories, Discord,
Create account, Sign in per `app-nav.test.tsx:71`; (e) `docs/architecture/app-shell-and-navigation.md`
updated.

**Guards**: `npm test -- app-nav` (`app-nav.test.tsx` — the guest-shell tests
will need their expected lists updated, not deleted), `test:community-urls`
(no hand-built paths — use `GALLERY_PATH`/`STORIES_PATH`/`chatUrl` etc.),
`test:image-strips` (the strip's tile order), `test:z-layers`,
`app-shell-mounts.test.ts` (do not add a second `AppNav` mount), and a `/browse`
pass of the three states (guest / member / admin: admin adds `ADMIN_ITEM`).

#### N2. Studio is a "make things" surface but sits outside WORKSHOP

**Observed**: Studio is the 4th primary row; Personas/Lorebooks/Import are under
WORKSHOP. Both groups are "tools I use to make my content".

**Where**: `PRIMARY` L74 vs `WORKSHOP` L108-112.

**Why**: Studio is a habit surface (the daily loop) and was promoted to the top
four deliberately (comment L557-563). That is defensible; the *label* is the
problem — "Studio" alone doesn't say images.

**Target**: keep the row position (it feeds the mobile tab bar), rename the label
to something that names the output ("Image studio" is the plain option; the
mobile tab keeps "Studio" via the `TABS` relabel mechanism at L117-119).

**Done when**: sidebar label names images; mobile tab unchanged; `title`
metadata on `/studio` matches. Trivial, but ship it with N1.

#### N3. "My characters" leads to `/ideas` for the creator flow and `/characters` for the library

**Observed**: the row highlights on both `/characters` (`library.png`) and
`/ideas` (`ideas.png`). The two pages have different chrome (`CreatorChrome` card
vs full-width library) and different headings ("My characters" vs "Your ideas").

**Where**: `PRIMARY` L70 `also: [creatorIdeasUrl()]`; `characters/(index)/page.tsx`
L84-137 (`CastShelf`, the only link from the library to `/ideas`).

**Why**: the creator was re-homed under `/ideas` (creator rework, 2026-08-19) and
the library grew a "Your casts" shelf as the bridge, but the two still read as
two products. Not a bug — a seam. Fix is copy, not routing: the `/ideas` heading
should say what it is *in the library's words* (C1 covers it).

### C. Creator index vocabulary (`/ideas`)

Owner vocabulary is already decided (creator-vocabulary memory, 2026-09): the
nouns are **idea / suggestion / character**, the verbs **Suggest / Create**, `~`
only on estimates, prices shown only where an action costs money. The page does
not yet read that way.

#### C1. The heading and subtitle are internal prose in monospace

**Observed** (`ideas.png`): "Your ideas" over
`every sentence you've typed, newest first — an idea is a shelf you can grow forever`
in 11-px mono. A visitor doesn't know what a "shelf" is or why sentences are listed.

**Where**: `ideas-index.tsx` L110 (h1), L111-114 (subtitle, hard-coded, `font-mono`).

**Target**: sans-serif subtitle in product words, one sentence. Something like
*"Every idea you've started. Open one to get more suggestions or create a
character."* Whatever the final copy, it names the two verbs the page offers.
The `＋ new idea` button (L116-121) uses full-width U+FF0B; use the same `+` and
button style as `+ Create a character` on the library (L297-299) — one
"new thing" button grammar across the two pages (N3).

**Done when**: no `font-mono` on prose in `ideas-index.tsx`; the subtitle passes
a read-aloud test with no undefined noun; the heading/button grammar matches
`/characters`.

#### C2. Status rows are terminal output: `⚠ 1 stalled · retry`, `1 ready · cast of 2`, `⏳ 2 building`

**Observed**: three mono 10-px status fragments per idea, with emoji glyphs as
icons and `stalled` as the user-facing word for "a build failed".

**Where**: `ideas-index.tsx` L154-193; the same `stalled` word in
`characters/(index)/page.tsx` L120-128 (cast shelf on the library),
`components/creator/build-stage-strip.tsx`, `lib/characters/idea-shelf.ts`.

**Why**: the copy was written as a status line for the owner during the creator
build-out and never got a product pass; mono + emoji is the "status" costume
throughout the creator (the cast audit §3.4 found the same amber-mono pattern
on the cast page).

**Target**: one `IdeaStatus` presentation (a small component next to
`DealMoreLabel` in `creator-states.tsx` so it is single-sourced, per fragility
rule 3): sans-serif, lucide icons instead of `⚠`/`⏳`, product words —
*"1 character ready · 2 in cast"*, *"1 failed · Retry"*, *"Writing
suggestions…"*, *"2 characters being written"*. `stalled` → *failed* (the cast
audit already recommends not painting failure as destructive red — reuse its
warning treatment, `build-section-card.tsx`). The library's cast shelf imports
the same component.

**Done when**: the word `stalled` appears in no user-facing string (grep `src/`
for `stalled` — remaining hits must be code identifiers or comments); the status
fragment is one component used by both the ideas index and the library cast
shelf; `ideas-index.test.tsx` gains a case that the failed state renders the
Retry door.

#### C3. The deal chip prices a click the user didn't ask for: `6 more suggestions · ~$0.03`

**Observed**: every idea row carries a violet chip with a price. Owner rule: `~`
only on estimates (it is one — fine), price only where the action costs money
(it does — fine). What's off is *weight*: the chip reads as the row's primary
action, above the `Cast` door, and it's the only priced thing on the page.

**Where**: `ideas-index.tsx` L194-205 (`DealMoreLabel` from `creator-states.tsx`
L91-103, `RoughPrice` L83-85 in `font-mono font-bold text-success`).

**Target**: keep `DealMoreLabel` as the ONE label (the drift guard in
`ideas-index.test.tsx` and `creator-suggestions.test.tsx` L122 depend on it);
demote the chip to a secondary button (outline, sans price in bold-green mono —
the price can stay, in the muted foreground); the row's primary door is the idea
itself (open it) with `Cast` second. This is presentation only — no change to
`dealIdea()` or the 409 contract.

**Done when**: `creator-suggestions.test.tsx` L122 regex still passes (label text
unchanged); on `ideas.png` re-shot the first thing the eye lands on in a row is
the idea sentence, not the price.

### G. The consent gate

#### G1. Six paragraphs before the first pixel

**Observed** (`discover-guest.png`): the modal is the first paint for every
visitor. Six bold-lead paragraphs, two buttons, a Terms line. The footer
(`app-footer.tsx` L278-294) repeats the "AI-generated fiction / 988" content on
every public page, and signup (`signup.png`) repeats the 18+ rule again.

**Where**: `consent-gate.tsx` L83-125 (bullets), mounted `layout.tsx` L86-91.

**Why**: the bullets were written to the legal reference
(`docs/operations/legal-compliance-action-plan.md`) and each has a reason to
exist. The question is *how many need to be inside the modal* versus one line
that links to the full statement.

**Target**: this is an **owner decision with legal input**, not an engineering
call. The engineering-safe version: keep the 18+ affirmation, the "AI fiction,
not real people" line and the helpline in the modal; move the "good state of
mind / step away / follow the law" paragraphs to a linked `/terms` section or a
"Read the full notice" disclosure inside the modal (collapsed by default). The
overlay stays `z-consent`, the cookie contract stays, `autoFocus` stays on Enter.

**Done when**: the owner has signed off the reduced copy against the legal
plan; the modal fits a 390×844 viewport without scrolling (`overflow-y-auto`
on L71 currently saves it); `test:z-layers` passes; the ConsentGate exemption
list (L12) unchanged.

### S. Settings

#### S1. `/settings` opens on the Prompt tab (author's note depth, role-at-depth, stop strings)

**Observed** (`settings.png`): the default tab exposes SillyTavern-grade knobs
first. Account / Billing — what a consumer opens Settings *for* — are third and
fourth.

**Where**: `settings-tabs.tsx` L8-18 (`TABS` order; `/settings` = Prompt),
`settings/page.tsx` L13 (`SettingsPage` → `SettingsForm`).

**Why**: Prompt was the original and only settings page; the others were added
around it (Connection was a bare `/connection` root until the URL redesign,
comment L10-13).

**Target**: reorder to **Account · Billing · Connection · Usage · Advanced**
where "Advanced" is the current Prompt form. Two routing options:
1. *Least change*: keep `/settings` rendering the Prompt form but make the
   **tab list** start with Account and make the sidebar `SETTINGS_ITEM`
   (`app-nav.tsx` L126) point at `/settings/account`. Nothing moves; `/settings`
   remains a valid URL.
2. *Cleaner*: `/settings` → 308 to `/settings/account` and the Prompt form
   moves to `/settings/advanced`. Requires an `app-urls.ts` constant, a
   redirect (use `permanentRedirect` in `settings/page.tsx`), and the URL
   inventory (`docs/architecture/ui-url-inventory.md`) updated; `test:community-urls`
   will fail on any hand-typed `/settings/advanced`.

Option 1 is the ponytail choice. Take 2 only if the owner wants the URL to say
"advanced".

**Done when**: opening Settings from the sidebar lands on Account; Prompt is
last and labelled Advanced; the `SettingsTabs` active-match (L27-30, exact for
`/settings`) still highlights correctly on every tab; `npm run test:route-guard`
(no new route without a gate — the `(app)` layout gate covers it).

### L. Layout defect

#### L1. The sidebar clips its own Settings row between ~896 px and ~1000 px of viewport height

**Observed** (`discover-auth-vp.png`, every desktop shot): at 1440×900 the
Settings row is cut off at the bottom and the scroll fade paints over it, so it
reads as "the strip overlaps Settings". At 1440×768 (`sidebar-768.png`) and
1440×1050 everything fits.

**Measured** (§9 script):

| Viewport h | nav scroller (client / scroll) | Settings row | strip | Clipped |
|---|---|---|---|---|
| 900 | 566 / 579 px | 612–649 | 644–829 | **yes, 13 px** |
| 1050 | 716 / 716 px | 750–786 | 794–979 | no |
| 768 | 627 / 627 px | 660–697 | hidden | no |

**Where**: `nav-images.tsx` L160 — the strip's own gate is
`[@media(min-height:56rem)]` = **896 px**, so it switches on with 4 px of
headroom; comment L155-159 says the number was tuned against the *admin* sidebar
and "remeasure if the nav gains rows" — rows were added since (My images,
Gallery, Stories, Favorites). `app-nav.tsx` L646-653: the `<nav>` is the only
`flex-1 min-h-0` child, the strip (L794) and the account card (L802) are in-flow
siblings without `shrink-0`, so once the strip appears the nav loses ~185 px and
its tail scrolls under the fold; the `flex-1` spacer at L715 is *inside* the
scroller, so it cannot pin the tail cluster. `globals.css` L294-316
`scroll-shadow-y` then paints the fade over the last visible row.

**Why it wasn't caught**: `app-nav.test.tsx` mocks `nav-images` (the strip is
`null` in jsdom) and no test measures the column; browse passes were run at
1280×900 / 390×844 (see the cast and overlay audits) — 1280×900 has the same
bug, it was just never looked at.

**Target** (pick one; the first is the lazy correct one):
1. Raise the strip's threshold to what the nav actually needs today. With the
   current 15 rows the tail clears at ~1000 px, so `min-height: 63rem`
   (1008 px). **Or** — better, and what N1 buys — shrink the nav to ≤ 10 rows
   and re-measure; the 56 rem gate may then be right again.
2. Make the strip yield structurally: render it *inside* the scroller as the
   last child (after the `flex-1` spacer), so it can never push Wallet/Settings
   under the fold — it scrolls with them instead. This removes the magic
   threshold entirely and keeps the strip on short screens. Check the
   `image-strip-guard.mjs` still finds the strip's tile order.

Either way: add the measurement to a test. A jsdom test can't measure layout,
so this is a `/browse` check in the verification recipe (§7) — or a static
guard that the strip's `min-height` gate ≥ a constant derived from
`ALL_NAV_ITEMS.length × ROW_PX + chrome`, which would at least fail when a row
is added without re-tuning.

**Done when**: at 1440×900 and 1280×900 the Settings row's `bottom` ≤ the nav
scroller's `bottom` with the strip visible (script in §9 returns
`settings.bottom <= scrollers[0].rect.bottom`), and the strip still shows at
1440×1050.

### K. Card grammar

#### K1. Two card grammars for the same object (Discover poster vs library poster)

**Observed** (`discover-auth-full.png` vs `library.png`): Discover's card shows
name, blurb, 3 tags, byline, and a hover/coarse **Chat** pill; the library card
shows an ⓘ button top-left, a ⋮ menu top-right, the name, "1 chat / No chats
yet", up to 12 tags, and **no visible primary action** — the whole card is a
link to chat, but nothing on it says so.

**Where**: `discover-card.tsx` L90-415 (a component) vs
`characters/(index)/page.tsx` L344-467 (inline JSX in a server page).

**Why**: the two were built in different programs (Discover redesign vs the
library) and the rule "what does tapping a card do" was set per-surface: Discover
opens the sheet, the library opens chat (L347-350 comment). Both rules are
right for their surface; the *affordance* is what differs.

**Target**: give the library card the same visible pill (`Chat` / `Continue`,
`pointer-coarse:opacity-100`) as Discover, at the same position, and cap its
tags at the same `CARD_TAGS = 3` (the remaining tags belong in the ⓘ peek and
the editor). Do **not** merge the two cards into one component with booleans —
the shell-of-rules is different (sheet vs chat, ⋮ vs none). Share the pill and
the tag row instead: lift `TagRow` (L342-375) and the pill (L286-297) out of
`discover-card.tsx` into `components/characters/` and import them in both.

**Done when**: on `library.png` re-shot every card shows a `Chat`/`Continue`
pill on hover and always on coarse pointers; tag chips per card ≤ 3; the ⓘ
peek still exists; `character-actions.tsx` untouched; a new
`characters/(index)/library-card.test.tsx` (or extending an existing vitest
file) asserts the href rule (resume chat vs new chat) and the pill label.

#### K2. The library grid renders raw tags — the one surface with no stoplist

**Observed** (`library.png` + DB row): `c.tags` is rendered as-is, up to 12
chips + "+N more". The same character on Discover gets `displayTags` (stoplist)
and a cap of 3.

**Where**: `characters/(index)/page.tsx` L356 `const tags = c.tags;`, L424-453.

**Target**: `displayTags(c.tags)` from `lib/community/tags.ts` (it is pure and
already imported by five other surfaces). Falls out of K1's shared `TagRow`.

#### K3. Personas are expanded rows with three status chips and native `confirm()` / `alert()`

**Observed** (`personas.png`): each persona is a full-width card with the whole
bio expanded (the second one is four paragraphs), three chips (`active`,
`default`, `published · v1`) in three colours, and a row of text buttons. Delete
uses the browser's `confirm()`; failures `alert()`.

**Where**: `personas/(index)/page.tsx` L50-125 (inline cards, chips L71-91),
`persona-list-actions.tsx` L54-57 (`confirm`), L35/L47/L62 (`alert`).

**Why**: personas predate the community program's dialog primitives.
`ConfirmDialog` (`components/ui/confirm-dialog.tsx` L32) and the toast/notice
patterns exist now; the page never adopted them.

**Target**: (a) clamp the bio to ~3 lines with a "more" disclosure (the sheet
already has this pattern: `character-profile.tsx` "more" link — reuse the
approach); (b) two chips maximum: `active` and `default` are both state, so
render one chip with the highest state ("active · default" when both), and keep
`published · vN` as the link it already is; (c) replace `confirm()` with
`ConfirmDialog` (it registers on the dialog stack — Escape then behaves) and
`alert()` with the inline error pattern used by `persona-list-actions`'s
siblings (e.g. the notice component in `creator-states.tsx`). The 18+ replay
rule applies: persona text is user content, so the list container keeps
`ph-no-capture`.

**Done when**: no `confirm(` / `alert(` in `src/app/(app)/personas/`; a
`persona-list-actions.test.tsx` covers Make active / Set as default / Delete
(confirm then DELETE, cancel then no request) and the error path renders inline;
`npm run test:client-cleanup` clean.

### T. Tag hygiene

#### T1. A character's public tags are a 37-term image prompt

**Observed** (`discover-auth-full.png` bottom-right card; DB row in §9): Vivienne
Marchetti's tags are `masterpiece, best quality, absurdres, 1girl, solo, mature
female, … candlelight` — the booru positive prompt, verbatim. Discover shows the
first three: **masterpiece · best quality · absurdres**. Each is also a live
doorway `/t/masterpiece` because `isBrowsableTag` only knows the 14-entry
`TAG_STOPLIST` (`tags.ts` L26-41), which has no image-quality terms.

**Where**: write path — `card-sanitizer.ts` L370 passes a V2 card's `tags[]`
through (this card was imported; the creator's schema bounds tags to 1–6 and
would not produce 37); `characters.ts` L745-758 `normalizeTags` trims and dedupes
only. Read path — `tags.ts` stoplist (display-time). The right vocabulary
already exists: `scripts/evals/validators.ts` L128 has the
`score_N | source_* | masterpiece | best quality | absurdres | highres | 8k …`
regex with tests.

**Why**: SillyTavern cards routinely carry the image prompt in `tags[]` (the
card creator tooling does it), and Char's stoplist was built from ST's *system*
tags (`tavern`, `oai`, `v2alternategreetings`…), not from image-prompt noise.

**Target** — two halves, both in `lib/community/tags.ts`:
1. **Stoplist the quality vocabulary at display time** (closes every surface at
   once, including `/t/[tag]` doorways): add the quality/score/source terms to
   `TAG_STOPLIST` or, better, a second predicate `isPromptBoilerplate(key)` that
   `isBrowsableTag` also consults — ported from the eval regex (move the regex
   into `src/lib/` so `scripts/evals/validators.ts` imports it from there; one
   source, per fragility rule 3).
2. **Drop it on the write path too** so it never lands in a row: `normalizeTags`
   (`characters.ts` L745-758) filters with the same predicate. Import stays
   lossless for everything else. Existing rows are cleaned by a one-off script
   (`scripts/ops/…`, pattern: `ops:cast-sweep`) that rewrites
   `character_card.card.data.tags` / `published_character.tags_override`.

Also **T1a** *(code-derived)*: the catalog mixes `snake_case`
(`toxic_relationship`, `power_imbalance`) and `kebab-case` (`taboo-family`,
`uncanny-cheer`) — two producers (imports vs the creator). `tagKey` strips both
to `toxicrelationship`, so *browsing* already merges them; only the *display*
spelling is inconsistent. Cheap fix: `displayTags` renders through one spelling
(replace `[_-]` with a space or a hyphen). Decide the spelling once.

**Done when**: `/t/masterpiece` is a 404 / not a doorway; Discover, the sheet,
the peek, `/i`, `/t` and the library show no quality tags on the Vivienne row;
`tags.test.ts` gains cases for `masterpiece`, `best quality`, `absurdres`,
`score_9`, `source_anime`, `highres`, `8k`; `community-browse-tests.mjs`'s
"stoplisted tag is not a doorway" case (L346/L703) is extended with one
quality term; the one-off sweep has been run on dev and its row count
reported.

#### T2. Discover's first impression is one genre, shown unfiltered to guests

**Observed** (`guest.png`): 13 published characters; the first row a visitor
sees is bodyguard-obsession, two "taboo-family" cards, a countess. That's the
dev seed, but the mechanism is real: the guest grid is the same ranked grid as
the member's with no SFW-for-anonymous layer.

**Where**: `(public)/(discover)/page.tsx`; the legal plan already tracks
"SFW-for-anonymous" as a Tier-2 item (`legal-resilience-plan.md`, ONE SFW
resolver). **This finding is a pointer to that plan, not a new item** — when
that resolver ships, the guest Discover consumes it; nothing to do here except
not build a second gate.

---

## 5. Rework order (slices for a fix session)

Each slice is one `/feature` session: read the playbook, branch, ship with its
guards, tick here. Estimates are for one agent session.

| # | Slice | Findings | Touches | Size |
|---|---|---|---|---|
| 1 | **Sidebar fits** | L1 | `nav-images.tsx` L160 (threshold) or `app-nav.tsx` L646-800 (structural); §7 measurement | S |
| 2 | **Tag hygiene** | T1, T1a, K2 | `lib/community/tags.ts`, `lib/characters/characters.ts` L745-758, move the regex out of `scripts/evals/validators.ts`, one-off sweep script, `tags.test.ts`, browse tests | S–M |
| 3 | **Creator index copy** | C1, C2, C3, N3 | `ideas/ideas-index.tsx`, `ideas/creator-states.tsx` (new `IdeaStatus`), `characters/(index)/page.tsx` L84-137, `build-stage-strip.tsx`, `idea-shelf.ts`; tests in `ideas-index.test.tsx` | M |
| 4 | **Settings order** | S1 | `settings/settings-tabs.tsx`, `app-nav.tsx` L126 | S |
| 5 | **Navigation consolidation** | N1, N2 | `app-nav.tsx` (arrays + labels + group headers), `app-nav.test.tsx`, `docs/architecture/app-shell-and-navigation.md`; re-measure L1 after | M |
| 6 | **Library card = Discover card affordance** | K1 | lift `TagRow` + pill from `discover-card.tsx` into a shared module, use in `characters/(index)/page.tsx` L344-467; new test | M |
| 7 | **Personas page** | K3 | `personas/(index)/page.tsx`, `persona-list-actions.tsx` + test | S–M |
| 8 | **Consent copy** | G1 | owner + legal decision first; then `consent-gate.tsx` L83-125 | S (after decision) |

Order rationale: 1 and 2 are defects visible on every screen and touch nothing
else; 3 is the biggest ease-of-use win per line changed; 4 is trivial; 5 is the
largest change and should land after 1 so the strip threshold is re-measured
once, not twice; 6–7 are consistency; 8 waits on a decision.

Owner decisions needed before the slices that need them:
- **N1**: the final row list and whether Gallery/Stories become one page or one
  group. (Proposal in N1's table.)
- **S1**: option 1 (tab order only) or option 2 (URL moves).
- **G1**: which paragraphs stay in the modal (legal input).
- **T1a**: one tag spelling for display.

---

## 6. Invariants every slice must respect (from `CLAUDE.md`, restated for this work)

- **One shell.** `AppNav` is mounted only from `src/components/app-shell.tsx`
  (`app-shell-mounts.test.ts`). Nav changes are made in `app-nav.tsx` once; the
  sidebar, the collapsed rail, the mobile bar and the More sheet all read the
  same arrays — never fork a list.
- **URLs come from builders.** Any path in JSX goes through `src/lib/app-urls.ts`
  / `src/lib/community/urls.ts` / `src/lib/api-urls.ts` (`test:community-urls`
  fails a hand-typed `/characters`, `/ideas`, `/settings/...`).
- **z-index from the ladder, Escape from the stack.** No bare `z-50`; dialogs
  use `ConfirmDialog`/the three dialog hooks (`test:z-layers`,
  `dialog-stack.test.tsx`). K3's `confirm()` replacement must go through them.
- **No named HTML entities in JSX text** (`test:jsx-entities`) — C1/C2 copy
  uses real `’ … —` characters.
- **Single-source strings.** `DealMoreLabel` stays the one deal label; the new
  `IdeaStatus` is the one status fragment; the tag predicate lives in
  `lib/community/tags.ts` and the eval script imports it.
- **User content is masked.** Persona bios, character blurbs and tags on any new
  container get `ph-no-capture`; no user text in `aria-label`/`alt`.
- **Client cleanup.** Any new effect/listener in a client component returns a
  destructor (`test:client-cleanup`).
- **Gates.** No new route group. Everything here lives under `(app)` or
  `(public)`, whose layouts already carry the gates. S1 option 2 adds a route
  under `(app)/settings` — same layout, no new gate needed, but run
  `test:route-guard`.
- **Isolation.** The tag sweep script scopes nothing by user (it is a
  content-hygiene sweep over cards, not user data), but it must not touch
  `tags_override` rows an admin set on purpose — log and skip rows where the
  override contains no boilerplate.

---

## 7. Verification recipe (for each fix session)

1. `npm run typecheck && npm run lint && npm run test:guards`.
2. `npm test -- <touched vitest files>`; for slice 2 also
   `npm run test:community-browse` (needs `CHAR_GALLERY_NAV_MIN=24`, see the
   browse memory) and `npm run test:character-store`.
3. Boot an own dev server (`NEXT_DIST_DIR=.next-qa … -p 3030`, fake inference
   on) and sign in with the curl cookie trick as `visual-rich@local.dev`.
4. Re-shoot the screenshots the slice touches at **1440×900 and 390×844** (plus
   1280×900 for slice 1/5) after `wait --networkidle` + 2.5 s, and diff by eye
   against `platform-ux-audit-2026-09-21/`. Drop the new shots beside the old
   with a `-after` suffix.
5. Slice 1/5 — run the §9 measurement script at 900, 1000 and 1050 px and
   assert `settings.bottom <= scrollers[0].rect.bottom` with the strip visible.
6. Slice 2 — run the §9 tag query before and after the sweep; open
   `/t/masterpiece` and expect no doorway.
7. Slice 3 — `grep -rn "stalled" src/` and justify every remaining hit.
8. Guest state: clear `char.session_token` **and** `char.session_data`, reload,
   confirm the guest sidebar still matches `app-nav.test.tsx:71`.
9. Error path for anything with a fetch (K3, C3): patch `window.fetch` per the
   browse memory, confirm the inline error renders and nothing `alert()`s.
10. `git checkout tsconfig.json` before committing (own-server dist-dir trap);
    `rm -rf .next-qa`.

## 8. What was NOT verified

- Real model replies (fake inference throughout) — the chat room's *content*
  quality is out of scope.
- The full signup → email verify → onboarding → handle path as a new account.
- A live top-up (Stripe sandbox) and the studio's in-sheet payment.
- A Studio generation (the room, the queue, the pending tile).
- Admin surfaces and the admin sidebar (`ADMIN_ITEM`); L1's threshold was tuned
  against the admin list, which is one row longer — re-measure as admin too.
- Accessibility beyond what's visible (focus order, SR labels) — a
  `web-design-guidelines` pass per slice is the right time.
- Whether the seed catalog's genre skew reflects staging/prod (T2 is a pointer
  either way).

## 9. Re-runnable evidence

**Sidebar geometry** (browse `eval` file; run at each viewport):

```js
(()=>{const r=e=>{if(!e)return null;const b=e.getBoundingClientRect();return {top:Math.round(b.top),bottom:Math.round(b.bottom),h:Math.round(b.height)}};
const settings=[...document.querySelectorAll('aside a')].find(a=>a.textContent.trim().startsWith('Settings'));
const label=[...document.querySelectorAll('aside *')].find(e=>/YOUR LATEST/.test(e.textContent)&&e.children.length<6&&e.textContent.length<40);
const strip=label?label.closest('div'):null;
const scrollers=[...document.querySelectorAll('aside *')].filter(e=>/auto|scroll/.test(getComputedStyle(e).overflowY)).map(e=>({rect:r(e),scrollH:e.scrollHeight,clientH:e.clientHeight}));
const navItems=[...document.querySelectorAll('aside nav a')].map(a=>a.textContent.trim().replace(/\s+/g,' ').slice(0,30));
return JSON.stringify({vh:innerHeight,settings:r(settings),strip:r(strip),scrollers,navItems});})()
```

Output on 2026-09-21 at 1440×900: `settings 612–649`, `strip 644–829`, nav
scroller `70–636` (client 566 / scroll 579), 15 nav items.

**Published tags** (dev DB, via `docker exec char-postgres psql -U char -d char`):

```sql
select pc.public_id,
       coalesce(cc.card->'data'->>'name', cc.card->>'name') as name,
       coalesce(pc.tags_override::text, (cc.card->'data'->'tags')::text, (cc.card->'tags')::text) as tags
from published_character pc
join character_card cc on cc.card_id = pc.card_id
where pc.removed_at is null;
```

2026-09-21 result: 13 rows; `kzqgdg9p5cic` (Vivienne Marchetti) = 37 tags
beginning `masterpiece, best quality, absurdres, 1girl, solo, …`; the rest are
5–28 tags mixing `snake_case` and `kebab-case`.

**Boilerplate hunt across all cards** (for the sweep's dry run):

```sql
select cc.card_id, t
from character_card cc, jsonb_array_elements_text(coalesce(cc.card->'data'->'tags', cc.card->'tags', '[]')) t
where lower(t) ~ '^(masterpiece|best quality|absurdres|highres|8k|score_\d|source_\w+)';
```

## 10. Browse-pass notes for the next session

- The first two screenshots of the pass were pure skeletons: `goto` returns
  before Suspense resolves. Always `wait --networkidle` then a 2.5 s eval delay,
  and check `document.querySelectorAll('[class*=animate-pulse]').length === 0`
  before shooting.
- The `char_consent=1` cookie must be set on the origin *before* the real
  navigation, otherwise every shot is the consent modal.
- A Playwright `click` on a Discover card only *hovered* it once (the "Chat"
  pill appeared, no navigation); the second attempt with
  `a[href='/c/…']:visible >> nth=0` opened the sheet. Confirm with the
  `[role=dialog]` probe before screenshotting.
- The `Rendering…` pill that appeared over the account cell in one shot
  (`sheet.png`, not kept) was the studio's in-flight status toast, not a layout
  bug — it clears when the pending image settles.
- Everything else in the dev-browser-pass memory (session_data cookie, nudge,
  own-server origin, tsconfig trap) still applies.
