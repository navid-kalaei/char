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

1. **No photographic avatars in the chip or in comment rows** (`attribution-chip.tsx`,
   `comments.tsx`). `Attribution`/`CommentView` carry no avatar hash, and the one
   place that could supply one — `attributionUsers()` in `lib/community/profiles.ts`
   — would need a provenance-verified read (plus an EXPLAIN at scale, rule 14) and a
   field threaded through eight call sites. That is a data-layer change, and step 1
   is a restyle; the app's initials avatar renders instead. **This is the single
   biggest visual gap to the doc** and is cheap to close as its own change.
2. **The mobile irreversibility/report modal is a full-height sheet, not a
   bottom-rising one.** That shape belongs to the shared `ui/modal.tsx` shell, which
   every modal in the app uses; changing it there is a shell decision (step 2), not
   a primitive one. The doc's *content* rules (stacked full-width buttons, muted CTA,
   grab-handle-style header) are implemented.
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

1. Chip avatars: confirm the intent is the **profile avatar** (§10.2 picked image)
   with initials as fallback — and that a legacy (handle-less) creator shows initials
   too. That answer is what unblocks deviation 1.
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
