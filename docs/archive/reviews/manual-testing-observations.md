# Manual testing observations

Running log from owner-driven manual testing. Each entry: what was observed,
what the code actually does today, and the likely mitigation.

Started 2026-07-29.

## Status at a glance

| # | Finding | Status |
| --- | --- | --- |
| 1 | Character description unreachable from Discover | open (design) |
| 2 | "Most loved"/"Most chats" sorts invisible | open (design) |
| 3a | Context ⓘ popover opened downward off-viewport → bad scroll | ✅ **fixed** |
| 3b | Context ⓘ in the wrong place (wrapped under Send) | ✅ **fixed** |
| 4 | No visible way to reach the character sheet in chat | open (design) |
| 5 | Persona creation has no wands / avatar generator / design | open (build) |
| 6 | Wireframe coverage vs. implementation | open (needs audit) |
| 7a | ⓘ inset 12px vs. Send's flush edge | ✅ **fixed** |
| 7b | Send 4px shorter than the input | ✅ **fixed** |
| 7c | Full-bleed hairline vs. capped composer | ✅ **fixed** (replaced by a fade) |
| 7d | Long imported character names in the placeholder | open (judgment) |
| 8 | No way to see/generate character images from chat | open (build) |
| 9 | Gallery hidden from the sidebar below 24 images | open (owner call) |
| 10 | Chat titles are a verbatim slice of the first message | open (judgment) |
| 11 | Images stuck in the loading skeleton forever | ✅ **fixed** + test |
| 12 | Context popover stuck on "Counting…" forever | ✅ **fixed** |
| 13 | "Today's spotlight" pick looks arbitrary | open (judgment) |

---

## 1 — Character description not reachable from Discover

**Observed.** Browsing `/` (Discover), there's no way to read a character's
description before starting a chat.

**Code today.** It exists: `CharacterPeekButton`
(`src/components/discover/character-peek.tsx`) opens a dialog with the untrimmed
description, personality, scenario, traits and tags. On a card it renders as a
small glass ⓘ circle at `bottom-2 right-2`; the rest of the tile is one
stretched `<Link>` straight into chat (`discover-card.tsx:176`).

**So this is discoverability, not absence.** Candidate causes to check at
runtime before deciding a fix:

- the ⓘ glyph is too quiet / too small to read as "see the profile" — it's a
  bare icon with no label, sitting on a busy art scrim;
- `peek` is `undefined` for some cards (built by `buildCharacterPeek`,
  `peek-data.ts`) — then no trigger renders at all;
- on touch, the ⓘ hit area may be under the recommended minimum next to the
  card's stretched link, so taps fall through into chat.

**Mitigation direction.** Verify which of the three it is with a `/browse` pass
(desktop + coarse pointer), then either give the trigger a label/affordance or
fix the missing-peek path. Don't build a second description surface.

---

## 2 — No "most loved" / "most chatted" filters on Discover

**Observed.** Discover offers no way to sort by loved or by chat volume.

**Code today.** Both exist in the sort registry
(`src/lib/discover/discover-rank.ts`): `DISCOVER_SORTS` includes `loved`
("Most loved", by reaction count) and `chats` ("Most chats", by chats started),
alongside `recommended` / `popular` / `recent` / `newest` / `az`. They're
rendered by `DiscoverToolbar` as a native `<select>` (`discover-toolbar.tsx`,
`aria-label="Sort characters"`), which on mobile shares the second row with the
other controls.

**So again discoverability, not absence.** The likely problem is that a native
`<select>` labelled only by `aria-label` reads as chrome — the options are
invisible until opened, so "Most loved" never advertises itself. Contrast with
the section chips, which are visible affordances.

**Mitigation direction.** Surface the sorts as visible controls (chips/segmented
control, or at minimum a visible "Sort:" label showing the current value) rather
than adding new ranking code — the ranking already works and is unit-tested
(`discover-rank.test.ts`).

**Note:** the two are related. Both findings are the same shape — real
functionality parked behind a control the eye skips. Worth reviewing the whole
Discover toolbar/card chrome in one pass instead of patching each.

---

## 3 — Chat context ⓘ: opening it wrecks the layout, and it sits in the wrong place — ✅ FIXED 2026-07-29

**Observed.** In `/chat/[id]`, clicking the info icon next to the chat shifts the
layout and introduces a bad scroll. The icon's own position is also wrong — it
renders alone on a line below the Send button (see screenshot in the session:
a lone ⓘ under the right edge of Send).

**Code today.** This is `ContextInfoButton` (`src/components/token-count.tsx`),
mounted in the composer hint row at `chat-panel.tsx:849-867`.

Two separate defects, both real from reading the markup:

**3a — the popover opens downward from the bottom of the viewport.**
The panel is `absolute right-0 z-20 mt-1 w-60 …` (`token-count.tsx:~215`),
i.e. it drops *below* its trigger. But the trigger lives in the composer, which
is pinned to the bottom of an `h-dvh` chat layout — so a ~150px panel is placed
past the bottom edge, extending the scroll container. That is the "awful
scroll". It should open *upward* (`bottom-full mb-1`) or be portaled/collision-
aware like the other dialogs. Cheapest correct fix: flip to `bottom-full mb-1`
— the trigger is always at the viewport bottom on this surface, so no collision
logic is needed.

**3b — placement contradicts its own design intent.**
The component's doc comment says it is "sized to sit beside the chat ⋯ menu",
but it is actually mounted in the composer's hint row, which is
`flex-wrap items-center` with the button pushed by `ml-auto`. When the hint text
("Enter to send…" + "Speaking as …") is long enough to fill the row, the button
wraps to a line of its own under Send — exactly what the screenshot shows. So
either move it to the chat header next to ⋯ (matches the comment, and matches
where a user looks for chat info), or drop `flex-wrap` / give the hint text
`min-w-0 truncate` so the button can't wrap.

**✅ Resolution (2026-07-29).** Moved the trigger out of the composer into BOTH
chat headers — beside `MemoryButton`/⋯ in the desktop header
(`chat-panel.tsx`, the `lg:flex` header) and into the mobile art-header scrim
(`controls`), with a new optional `className` on `ContextInfoButton` so it takes
the scrim treatment its siblings use.

Relocating fixed 3a *and* 3b without touching the popover's own classes: the
panel is `absolute … mt-1` (opens downward), which is wrong from a
bottom-pinned composer and correct from a header. The anchor was the bug.

One gap the move exposed and closed: the composer hint row is `sm:flex` while
the desktop header is `lg:flex`, so mounting only in the desktop header would
have lost the button between 640–1024px. Mounted in both, it is now present at
every width — previously it did not render at all below 640px.

---

## 4 — No visible way to reach the character description from the chat panel

**Observed.** While chatting, there's no apparent way to read the character's
description.

**Code today.** It exists — `CharacterSheet` (`chat/[id]/character-sheet.tsx`),
opened via `setSheetOpen(true)` from exactly two triggers (`chat-panel.tsx:495`
and `:504`):

- **Desktop (lg+):** the ENTIRE portrait art column is one `<button>`
  (`chat-header.tsx:16-69`, comment: "The WHOLE panel is one button … no other
  affordance"). Its only visual hint is a 14px `ChevronRight` next to the name.
- **Mobile (< lg):** the name on the art header's bottom scrim
  (`chat-header.tsx:122`).

**Why it fails.** A full-height piece of character art reads as decoration, not
as a control. There's no hover state, no cursor cue mentioned, no label — a
3.5px chevron beside the name is doing all the signalling for a 300–400px
column. The mobile trigger is worse: tapping a name is not a known idiom for
"open the profile".

**Mitigation direction.** Don't add a second sheet — add signal to the existing
trigger: a hover/focus treatment on the portrait panel (scrim lift + an explicit
"View profile" affordance appearing on hover), and on mobile an actual labelled
control rather than the bare name. This is the same class of problem as #1 and
#2 and should be fixed in the same pass.

---

## 5 — Persona creation has none of the AI affordances, and diverges from the design

**Observed.** Creating a persona should have the AI generation functionality —
the magic wands, generate-from-short-description — plus the avatar generator.
The whole layout also diverges from the Claude Design wireframes.

**Code today.** `src/app/(app)/personas/persona-form.tsx` (336 lines) is a plain
controlled form: name, description `<Textarea>` + `CharCount`, prompt-position
select, and an avatar `<input type="file">` ("Upload avatar"). No wand, no
generation, no studio entry point. Unlike Discover/#1–#4, this functionality is
genuinely **absent here**, though the machinery exists elsewhere:

**5a — no wands (needs a new task, not just wiring).**
`useGenerateWand` (`src/components/generate-wand.tsx`) is generic and is already
mounted on the character form (6 wands) and the image studio. But every text
task in `LLM_TASKS` (`src/lib/prompts/tasks.ts:14`) is character-shaped —
`enhance_description`'s template literally opens "improve a character
description for a roleplay chat character". A persona is the *user's own* self-
insert, so it needs its own registry entry (e.g. `enhance_persona_description`,
and a persona equivalent of generate-from-short-description). Per the
established pattern, **registry entry + form wiring is the whole diff** — the
wand component, entitlement probe, metering and admin surface are all done.

**5b — avatar generator exists but is not mounted here.**
`PersonaAvatarModal` (`src/components/images/avatar-generation-modal.tsx:218`)
is the ready-made persona-rooted wrapper, backed by the
`image_prompt_from_persona` task, and it applies the result via
`POST /api/images/:id/avatar` with `{ personaId }`. Today it is mounted in
exactly ONE place: `persona-publish-flow.tsx`. So a user can only generate a
persona avatar while *publishing*, not while creating. Mounting it beside the
"Upload avatar" button in `persona-form.tsx` is a small diff — the modal, the
task, the byte-copy crossover (§10.3) and the endpoint all exist.

**5c — layout diverges from the design.**
Expected. The Claude Design community wireframes covered persona *publishing*
("Persona Publishing Wireframes.dc.html", slice 3a) — never persona
*creation*. `persona-form.tsx` predates that work and never got the treatment
the character creator got (the 4-screen AI creator, `characters/new/`). So the
divergence isn't a regression; the screen was simply never redesigned.

**Mitigation direction.** Treat persona creation as its own small slice: add the
two persona text tasks, mount `PersonaAvatarModal`, and restyle the form to
match the character creator (which is the in-repo reference for what an
AI-assisted creation screen looks like here). Check whether a persona-creation
wireframe should be commissioned in the Claude Design project first — it may be
cheaper to mirror `characters/new/` than to design a new screen.

---

## 6 — The Claude Design wireframes don't appear to be reflected across the pages

**Observed.** Overall impression from the manual pass: the wireframes aren't
reflected in the implementation on all pages.

**What the wireframes actually cover.** Per `docs/archive/community/plan.md`
§Wireframes, nine files exist in the Claude Design project
(`c180029b-17a7-4723-8a29-1c993d599cef`) — and every one of them is scoped to
the **community program**:

| File | Covers |
| --- | --- |
| `Community Wireframes.dc.html` | shared component library (attribution chip, reaction bar, irreversibility modal, tombstones, comments) |
| `Profile and Handle Wireframes.dc.html` | handle step + public profile |
| `Persona Publishing Wireframes.dc.html` | persona **publish** flow + persona page |
| `Chat Publishing Wireframes.dc.html` | publish modal, read-only page, fork |
| `Character Page Wireframes.dc.html` | character page, image publish, remix gate |
| `Retention Surfaces Wireframes.dc.html` | gallery, favorites, inbox, tag browse, OG/share |
| `Moderation Queue Wireframes.dc.html` | admin queue, detail, cascade confirms |
| `Nav Wireframes.dc.html` | app nav incl. community sidebar entries |
| `Image Generation Studio Wireframes.dc.html` | studio, money/safety states, private library, avatar modal |

**So the divergence splits into two very different problems:**

**6a — surfaces that never had a wireframe (expected divergence).**
Everything predating the community program was never designed in Claude Design:
persona create/edit (#5c), the character create/edit form, connection, settings,
onboarding, billing, admin (outside the moderation queue). These *cannot* match
a wireframe — none exists. The reference for what "right" looks like on these is
whatever in-repo surface got the newest treatment (`characters/new/`, the chat
room redesign), not the wireframes.

**6b — surfaces that DO have a wireframe but may have drifted (real risk).**
The community pages listed above. Whether they actually match has never been
verified end-to-end: each slice was built against its own wireframe at build
time, but nothing has re-checked them since, and later slices edited earlier
surfaces (Discover became UGC in 5a, browse chrome changed in 6c, share/OG in
slice 8). Drift here would be a genuine regression.

**Mitigation direction.** Don't act on the global impression — split it:

1. **Verify 6b before assuming it.** Fetch the wireframe files via the
   `DesignSync`/claude_design MCP (`get_file`, per plan.md §Wireframes — note
   `list_projects` shows nothing for this project) and do a page-by-page compare
   with a `/browse` pass. That yields a concrete list, not an impression.
2. **Decide the 6a question once:** either commission wireframes for the
   pre-community app surfaces, or declare `characters/new/` + the chat room the
   house style and bring the older forms to it. Doing neither is what produces
   the "nothing matches" feeling.

This is the single highest-leverage item in this document — findings #1, #2, #4
and #5c are all arguably symptoms of it.

---

## 7 — Chat composer: input, Send and the context ⓘ are misaligned; the whole strip reads badly — ✅ MOSTLY FIXED 2026-07-29

**Observed.** On desktop the message input and the context ⓘ are not aligned,
and the composer generally looks bad (screenshot: wide viewport, input + Send +
hint row + a lone ⓘ floating right).

**Code today.** `chat-panel.tsx:810-867`. Four concrete, measurable defects —
this is the same region as #3, but these are pure layout, independent of the
popover bug:

**7a — the ⓘ is inset 12px from the right edge; Send is not.**
The row and the hint row share one container (`mx-auto w-full lg:max-w-4xl`),
so they *should* align. But the ⓘ is `<Button variant="ghost" size="sm">`, and
`size="sm"` is `h-9 rounded-md px-3` (`ui/button.tsx:19`). That `px-3` pushes
the 16px glyph 12px inward, while Send's right edge IS the container edge. Net:
the icon reads as hanging loose, not aligned to anything. Fix: `-mr-3` on the
wrapper, or an `IconButton` sized to align optically.

**7b — Send is 4px shorter than the input.**
Textarea is `min-h-[44px]`; Send is `h-11 w-11 … sm:h-10` — 44px on mobile,
**40px** from `sm` up. The row is `items-end`, so on desktop the button sits
bottom-aligned and visibly short against the taller input. Either make the
desktop button `sm:h-11` or drop the textarea to 40px; they were clearly
intended to match (the code comment says "min-h matches the send button
height" — it stopped being true when the `sm:h-10` variant was added).

**7c — the full-bleed hairline vs. the capped composer.**
The `border-t` strip spans the entire column (`chat-panel.tsx:810`) while the
input inside is capped at `lg:max-w-4xl` and centred. At 2xl the result is a
long rule with a small floating composer in the middle and dead space either
side. Either cap the rule to the same width or let the composer breathe wider.

**7d — the placeholder truncates on a long character name.**
`placeholder={`Message ${characterName}…`}` (`chat-panel.tsx:821`) renders
"Message Sugar Mommy First Date | Greta…" — cut mid-name. Character names carry
long scenario-style titles, so this will truncate routinely. Use the short name,
or just "Message…".

**✅ Resolution (2026-07-29).**

- **7a** — gone with #3: the button left the hint row entirely, so the `px-3`
  inset no longer sits next to Send's flush edge. The hint row now carries hint
  text only.
- **7b** — Send is `h-11` at every breakpoint; `sm:h-10` deleted. The comment
  claiming "min-h matches the send button height" is true again.
- **7c** — the `border-t` was **removed**, not re-scoped. Replaced by a 40px
  gradient at the bottom of the transcript (`pointer-events-none absolute
  inset-x-0 bottom-0 h-10 bg-linear-to-t from-background to-transparent`), so the
  thread dissolves into the composer instead of being cut by a rule.
  Rationale: a hairline reads as two stacked panels, and the mismatch (full-bleed
  rule, `max-w-4xl` composer) got worse the wider the screen. Every mainstream
  chat UI (ChatGPT, Claude, iMessage) uses a fade, and this codebase already uses
  exactly this gradient-scrim idiom in the art header and character sheet.
  Considered and rejected: showing the rule only when scrolled — `atBottom`
  already exists (`chat-panel.tsx:262`) so it was nearly free, but it answers a
  question the reader doesn't have and would flicker during streaming.
- **7d** — STILL OPEN, and the original diagnosis was wrong. The placeholder is
  not CSS-truncated; the trailing "…" is our own template, and the imported
  card's *name* really is "Sugar Mommy First Date | Greta". So the fix is
  display-trimming long imported names (composer placeholder and anywhere else a
  name is inlined), not a placeholder change. Owner judgment call.

---

## 8 — No way to see or generate character images from the chat page

**Observed.** While chatting there is no way to view the character's images or
generate new ones.

**Code today.** True — the chat surface has zero image affordance. The image
studio exists as a full page at `/characters/[id]/images`
(`characters/[id]/images/page.tsx` → `CharacterImageStudio`), but nothing in
`/chat/[id]` links to it. Everything chat offers is:

- **Chat menu (⋯)** → "Edit character" → `/characters/[id]/edit`
  (`chat-menu.tsx:221`). The editor then links onward to the studio
  (`edit/page.tsx:100`, `studioHref`).
- **Character sheet footer** → "Open in editor →" (`character-sheet.tsx:171`).
- The sheet's avatar opens an `ImageLightbox` — but of the **avatar only**
  (`character-sheet.tsx:180`), not the character's image library.

So reaching the studio from a chat is: open ⋯ → Edit character → find the studio
link on the editor page. Three navigations, and the middle one is an *editing*
screen — the wrong mental model for "show me pictures of her".

Worth noting the linking surfaces that DO exist: the public character page links
straight to the studio (`c/[id]/page.tsx:291`), and `ImageStudio` already
supports a `compact` mode used by the avatar modal — so an in-chat drawer or
modal is a mount, not a build.

**Mitigation direction.** Two candidate mounts, both cheap:

1. **Character sheet** — add an images section/tile grid to the sheet (it
   already reads character data and already has a lightbox), with a "Generate"
   entry into the studio. This fits the sheet's job: "everything about who this
   is".
2. **Chat menu** — a direct "Images…" item beside "Edit character".

Recommend both: the menu item for the direct path, the sheet section so images
are *visible* rather than only reachable. Note this compounds #4 — if the sheet
itself is hard to find, putting images in it doesn't fix discoverability alone.

---

## 9 — The Gallery should be visible in the sidebar

**Observed (owner call, 2026-07-29).** With `CHAR_GALLERY=on`, `/gallery` is
reachable by URL but the sidebar entry is absent. It should be visible.

**Code today.** `galleryNavVisible()` (`src/lib/community/gallery.ts:207`)
requires TWO gates, and only the first is the launch flag:

1. `galleryEnabled()` — `CHAR_GALLERY`, now on.
2. `GALLERY_NAV_MIN_IMAGES = 24` live published images — implemented as
   `LIMIT 1 OFFSET 23` over `published_image` filtered by `imageLive()`. With 0
   published images it returns false, so `AppNav` renders without the entry
   (`app-nav.tsx:379` — Gallery is the one conditional nav item).

The 24 threshold was an owner decision on 2026-07-28, rationale in the file:
"a permanent nav slot leading to four images teaches the visitor the surface is
empty" (24 = one full desktop masonry screen, 4×6).

**The conflict.** That rationale is about a *public launch*; it also hides the
surface from the operator during dogfooding, and at $0.02/image reaching the
threshold costs ~$0.48 of real spend before the nav entry ever appears. So the
gate is doing something reasonable in production and something unhelpful in dev.

**Mitigation options** (owner to pick):

- **a. Drop the threshold entirely** — keep only `CHAR_GALLERY` as the gate.
  Simplest; the flag alone then means "the gallery is a place".
- **b. Make the threshold an env-backed number** via `numEnv`
  (`src/lib/env-flags.ts`, per fragility rule 2) — default 24, set 0 locally.
  Keeps the launch behaviour, unblocks dev, no code edit per environment.
- **c. Leave it and accept the URL-only path in dev.**

Recommend **b** — it preserves the reasoning behind the original owner call
while making the surface visible where it needs to be tested. Note the constant
is currently a bare `export const`, so any of these is a small diff.

---

## 10 — Chat titles are a verbatim slice of the first message, not a summary

**Observed.** Question raised 2026-07-29: does the chat title get autogenerated
from the first message?

**Code today.** Yes, but mechanically — there is no LLM involved.
`deriveTitle()` (`src/lib/chat/chats.ts:314`) takes the first **user** message,
collapses whitespace and truncates at 60 chars (`slice(0, 57) + "…"`); with no
user message yet it returns `"New chat"`. It is called from `appendMessage`
behind `if (!chat.title)` (`chats.ts:1104`), so it fires once on the first
message and never re-runs. Manual rename lives at `chats.ts:1441`; clearing the
title (`:1512`) is what allows a re-derive.

**Why it reads badly.** The title is a literal slice of whatever the user typed
first, and real openers are "hey" / "ok" / "continue" — so most chats end up
titled with a filler word, permanently, since the guard makes it write-once. It
never improves as the story develops.

**Notable:** there is NO `generate_chat_title` in `LLM_TASKS`
(`src/lib/prompts/tasks.ts`), even though all the machinery exists — task
registry, metering, entitlement gating, admin prompt management. Adding one is
the same "registry entry + one call site" diff as the wands (#5a).

**Mitigation options** (owner to pick):

- **a. LLM-generated title** — a real `generate_chat_title` task. Best result,
  but it is a metered call per chat (real money per conversation) and should
  fire after ~4 turns, not on message one, to have anything to summarise.
- **b. Better mechanical derivation** — keep it free, but re-derive at turn ~4
  from the first *assistant* reply, which is far more descriptive than "hey".
- **c. Leave it** and rely on manual rename.

Recommend **b** unless titles are considered a headline surface — it removes the
"hey" problem at zero marginal cost.

---

## 11 — Images stuck in the loading skeleton forever — ✅ FIXED 2026-07-29

**Observed.** Imported a character, clicked "Start chat" from the import page,
landed in the chat room — the character portrait pulsed in its loading skeleton
and never appeared.

**Root cause.** A hydration race in `src/components/fade-in-image.tsx`.
`FadeInImage` renders the `<img>` at `opacity-0` behind an `animate-pulse`
skeleton until `loaded` flips, and `loaded` only ever flipped from the `onLoad`
handler. But the browser fetches the image while the SSR'd HTML parses, so on a
local server with the blob right there it is routinely **already `complete`
before React hydrates and attaches that handler** — the event never fires and
the skeleton pulses forever over an invisible image.

The data was fine: 10 lineages, 10 cards, 10 `character_avatar` blobs, all
correctly linked. Nothing was wrong with the import.

**Scope — this was NOT only the chat portrait.** `FadeInImage` backs six
callers: chat header, character sheet, and all three Discover surfaces (card,
resume row, peek). Any of them could freeze whenever an image won the race
against hydration. Fixing the shared component covered all six; no caller passes
its own `ref`, so nothing was shadowed.

**Fix.** Re-check `complete` on mount:

```tsx
const ref = React.useRef<HTMLImageElement>(null);
React.useEffect(() => {
  if (ref.current?.complete) setLoaded(true);
}, []);
```

`complete` is also true for a *failed* load, which is the outcome we already
want there (clear the skeleton, let `onError`'s fallback show), so no extra
branch.

**Test.** `src/components/fade-in-image.test.tsx`, 4 cases (already-complete,
genuinely pending, normal `onLoad`, `onError`). Verified it catches the bug:
with the fix stashed, the already-complete case fails.

---

## 12 — Context popover stuck on "Counting…" forever — ✅ FIXED 2026-07-29

**Found by** sweeping for other instances of #11's class (state that only clears
from an event which may never fire).

**Root cause.** `ContextInfoButton` (`src/components/token-count.tsx`) fetched
`/api/tokens/context` and swallowed failures with `catch { /* keep the last good
reading */ }`. On a *first* load there is no last good reading: `data` stayed
`null` and the popover rendered "Counting…" forever. Same stuck-loading symptom
as #11, and a violation of CLAUDE.md rule 13 ("a failed load is its own state,
never the empty/negative one").

**Fix.** Added a `failed` flag set on `!res.ok` and on throw (both guarded by
the sequence check), cleared on success. Renders "Couldn't load the context
breakdown." with `role="alert"` — but only when there is no reading at all, so a
later hiccup still shows the last good count.

### What the sweep found CLEAN

Recorded so the next person doesn't redo it:

- **Other `onLoad`-driven state** — none. `FadeInImage` was the only one.
- **Stuck busy/pending flags** — every `setBusy/setPending/setSaving/
  setSubmitting(true)` in the codebase resets via `finally` or an explicit catch.
  `remix-character.tsx` and `fork-chat.tsx` deliberately don't reset on success
  (navigation unmounts them; re-enabling would invite a double submit) and say so.
- **Silent `catch {}` in client components** — 10 hits, 9 deliberate and sound
  (clipboard denial, best-effort sign-out, auth-neutral responses, OS share
  dismissal). Only `token-count.tsx` was wrong.
- **Media/iframe load events, `matchMedia`, observers** — nothing at risk;
  `useCoarsePointer` uses `useSyncExternalStore`, which has no race by
  construction.

**Left alone deliberately.** `useTokenCounts` (same file, ~line 56) also
swallows failures, but it backs an auxiliary "123 tokens" badge that simply stays
absent. Surfacing an error there would add noise on every hiccup for no decision
the user can act on.

---

## 13 — "Today's spotlight" seems to have no logic behind it; feels random

**Observed (2026-07-29).** The 2×2 spotlight tile on Discover doesn't appear to
be chosen by any logic — it seems like a random pick.

**Code today.** It is NOT random, but the logic is thin —
`src/app/(public)/(discover)/page.tsx:254-277`:

1. Pool = admin-**featured** characters (`featured_at` on the catalog row),
   falling back to the **entire SFW catalog** when nothing is featured.
2. Pool is sorted by character id, and the pick is
   `dayNumber % poolLength` — a deterministic daily rotation, stable within a
   day, advancing at UTC midnight.

**Why it reads as random anyway.**

- On this instance nothing is featured, so the fallback is live: the pool is
  the whole catalog and the "curation" is id-sort + day-mod — arbitrary by
  construction. There is no quality/popularity signal in the pick at all.
- The pool's *membership* shifts the modulus: any publish, unpublish, or
  removal reindexes the rotation, so the spotlight can jump mid-cycle for no
  visible reason.
- Id-sort order has no meaning to a human, so consecutive days' picks share
  nothing — indistinguishable from random to an observer.

**Mitigation options** (owner to pick):

- **a. Feature some characters** — the intended editorial layer already exists
  (`featured_at`, set from the admin publish surface); the fallback only runs
  because it's unused. Zero code.
- **b. Rank the fallback** — when nothing is featured, pick from the top-N by
  the existing `recommended`/`popular` ranking (`discover-rank.ts`) instead of
  the raw catalog, so the tile always shows something with a signal behind it.
- **c. Leave it** — accept arbitrary rotation until featuring is in use.

Recommend **a** now (it's the designed mechanism) and **b** as the small code
fix if instances without an active admin curator are the norm.

---

## Cross-cutting theme (as of observations 1–13)

Three findings are identical in kind: **the feature is built, tested, and
reachable — but its trigger is invisible.** Peek ⓘ on Discover cards, the sort
`<select>`, and the portrait-panel button all rely on the user guessing that
something is clickable. Worth treating as one design workstream ("make the
existing affordances legible"), not three tickets.

The rest resolve to design coverage (#5, #6): screens built before or outside
the wireframe program, with no agreed house style to fall back on.

**Functional bugs found: three** — #3a (popover opening downward off the
viewport bottom), #11 (images frozen in the loading skeleton), #12 (context
popover frozen on "Counting…"). All three are fixed.

#11 and #12 share a root shape worth naming, because it will recur: **a UI state
that can only be cleared by an event that is not guaranteed to arrive.** #11's
never-fired `onLoad`, #12's swallowed fetch failure. The systemic defence
already exists in CLAUDE.md — rule 13, "a failed load is its own state, never
the empty/negative one" — and both bugs were rule-13 violations. The sweep in
#12 confirms the rest of the codebase honours it.

**Nothing in this document turned out to be a claim of work that wasn't done.**
The community slices ledger checked out against `git ls-tree main` (all 8 slices
present); the invisible-affordance findings are all real, shipped, tested code.
The recurring gap is discoverability and design coverage, not correctness.
