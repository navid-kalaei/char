# Creator — one idea page (2026-09-22)

**Status: PROPOSAL, nothing built.** A design note from the 2026-09-22
conversation about the cast page's back button. It records the problem, what
main already has, what the parked branch `creator/takes-grid` built, and the
recommended shape of the change, so it can be picked up later.

Wireframe (Claude Design canvas, today / branch / proposal side by side):
https://claude.ai/artifact/UqzbDBtK6LuJDqJehDVwqS

Related: `cast-page-ux-audit-2026-09-16.md` (§3.6 breadcrumbs, §3.7 "More
suggestions" leaves the page — both "resolved" by labelling, not by fixing the
flow) and the branch's own record, `creator-takes-grid-2026-09-18.md`, which
exists only on that branch.

---

## 1. The problem

The trigger was a small question: the cast page's back control (the
`Ideas › “idea” › Cast` breadcrumb) lands on the idea page, which feels
obsolete once a cast exists. The link is correct for the two-page design, but
the two-page design is the flaw.

**Two pages own one idea.**

| Page | Route | Owns | Cannot |
|---|---|---|---|
| Idea page | `/ideas/[ideaRef]` (`creator-suggestions.tsx`) | the sentence (h1), the suggestion deck, pick, the Build bar, a strip of built faces | show a built character properly |
| Cast page | `/ideas/[ideaRef]/cast` (`creator-cast.tsx`) | the built characters (Ready card, writing card, filmstrip, in-place sheet) | pick or build |

What that costs the user:

- **The idea page is a wizard step, not a place.** After a build the deck is
  usually empty (picked cards are built, the rest skipped), so the page is
  the sentence, a face strip and an empty-deck prompt. Yet the cast crumb and
  the cast page's "＋ more" both send you back to it. Breadcrumbs should
  encode location, not process history.
- **One task, one round trip.** "＋ more" on the cast page deals, then
  navigates to the idea page to pick; Build navigates back to the cast page.
  The audit's §3.7 fix was to caption the button ("N new suggestions, on the
  idea page"), which admits the problem rather than removing it.
- **Two doors per row.** The ideas index links both the idea page and
  "open cast" on each row; Spark lands on the idea page for "Suggest" and on
  the cast page for "Create as written". The user has to learn which page is
  "the idea".

## 2. What main already has (keep all of it)

Work since the branch point (`84c3882e2`, 2026-09-18) that lives in the files
the branch deletes:

- **The Ready card** — one geometry across writing → landing → ready
  (`aa29043d3`, tests `95e73604c`): `build-ready.tsx`, `build-ready-body.tsx`,
  `build-ready-portrait.tsx`, `build-portrait-rail.tsx`. Description, opening
  line, the portrait filmstrip and picker, the ↻ 2 more durable batch.
- **The sheet opens in place from the Ready card** (`1caaee0cc`).
- **The cast page's one poller** — the `?watch=1` idea read with the
  dealing / building / idle cadences, the single failure slot with in-place
  retry, honest "parked" waiting (`creator-cast.tsx`; audit §3.11, B4).
- **Spark's three-action hierarchy and "create as written"** (`3eb7ade41`,
  `fa929c17b`), the price copy (`b2fe1ecfb`, `095ce47fa`).
- **`IdeaSentence`** — the ONE renderer for an idea's sentence (quotes and
  "from" as CSS, `{{user}}` resolved) on every surface (2026-09-22,
  uncommitted on `fix/cast-idea-subtitle` at the time of writing).
- **The desire block** on the card and in the composer (`284ec31ab`).
- Migration numbering: main has `0091_chat_publish_optional_persona.sql`.

## 3. What the parked branch has (`creator/takes-grid`, 2026-09-18)

Four commits, never merged, typecheck/lint/suites green at the time. Parked
because the owner did not like the built result. Diagnosis agreed on
2026-09-22: **the flow was right, the card was wrong.**

| Commit | What |
|---|---|
| `e120a1c8f` | `ANGLES` → `{ label, brief }[]`; the dealer stamps `creator_suggestion.angle` (migration numbered 0091 — **collides with main's 0091**, renumber to 0092); the wire carries it; a lens eyebrow on every card |
| `c44c9d035` | `take-card.tsx` + rewritten `creator-suggestions.tsx`: ONE grid of "takes" (dealt / building / built, same cell in deal order), the idea read becomes the watch read and the only poller, **Build does not navigate**, "＋ more" deals in place, the Build bar only while there is something to pick |
| `b8696aada` | cast route + `creator-cast.tsx` + `build-ready*.tsx` deleted; the sheet mounts at `/characters/[id]` for creator-built characters (`memberSheetRefs`), form editor behind `?form=1`; `creatorIdeaCastUrl` / `castMemberUrl` removed |
| `d535cfc6e` | decision record + URL docs |

Why it missed (the wireframe's red pins):

1. **The built tile is thin.** An 80 px 3:4 portrait, name, hook, Start chat,
   Edit. None of the Ready card's description, opening line, portraits,
   filmstrip or picker — everything §2 has since built.
2. **Three cell types in one grid.** A built tile is about half the height of
   a dealt card, so rows go ragged.
3. **Older suggestions have no lens label** (no backfill), so a mixed hand
   looks inconsistent.
4. The pre-checked hand was kept (owner decision), so a first tap could build
   six characters.

State today: a trial merge against main conflicts in `creator-cast.tsx`,
`creator-suggestions.tsx` + test, the `build-ready*` files, the migrations
journal/checksums and `docs/README.md`. The dev database does **not** have
the `angle` column (checked 2026-09-22).

## 4. The proposal — one home per idea, main's cards

Keep the branch's flow. Replace its one grid with **two sections, each with
its own grid and card geometry**, so built work never shares a row with a
pick.

```
Ideas › “the sentence”                      (back = the index)
h1  “the sentence”      ✎ Edit idea

CAST · N            what this idea has created so far
[Ready card] [Ready card] [writing card]     ← main's cards, as they are today
                                              (filmstrip, picker, sheet in place)
PICK WHO TO CREATE · N       [3][6][9]  ＋ more · est. ✦ X
[suggestion] [suggestion] [dropped]           ← today's deck + the lens eyebrow
                                              new cards land here, in place
──────────────────────────────────────────── sticky
2 of 3 picked · Drop all      [ Create Wren and Cass · ✦ $0.10 → ]
                                              Build stays on the page; the
                                              picked cards appear as writing
                                              cards in the Cast section
```

Rules:

- **One page**: `/ideas/[ideaRef]` is the idea's home. The cast route becomes
  a redirect to it. The member sheet stays where it is
  (`/ideas/[ideaRef]/cast/[memberRef]`) for now — moving it to the editor URL
  was the branch's separate fourth decision and can wait.
- **One poller**: the cast component's watch read and cadences become the
  page's single read; the suggestions read folds into it.
- **Build never navigates**: post, mutate the idea read, the picked cards flip
  to writing cards in the Cast section on the next poll (the branch's logic and
  tests).
- **"＋ more" deals in place** (the deck already does this).
- **Crumbs**: page `Ideas › idea`; sheet `Ideas › idea › name`.
- **Doors**: the index gets one door per row; Spark lands on the idea page for
  both buttons.
- **Section order**: Cast above the deck once anything is built; deck first
  (or the empty-deck prompt) while the cast is empty.

### Salvage from the branch

- `e120a1c8f` (lens label) — cherry-pick, renumber the migration to 0092,
  regenerate the snapshot/journal/checksums.
- From `c44c9d035`: the "Build does not push" and "retry never navigates" test
  cases; the no-navigation Build handler; the empty-grid copy if wanted.

### Leave behind

- `take-card.tsx` and the one-grid layout.
- The sheet-at-editor-URL move (`b8696aada`) — revisit separately.

## 5. Rough file list (main)

Change: `ideas/creator-suggestions.tsx` (+test) — gains the Cast section and
the single poller; `ideas/creator-cast.tsx` (+test) — its card rendering moves
into that section, the page wrapper goes; `ideas/creator-states.tsx` — crumbs
without the Cast hop; `ideas/ideas-index.tsx` (+test) — one door;
`ideas/creator-spark.tsx` — both landings → the idea page;
`ideas/creator-build-panel.tsx` — "← back" targets; `[ideaRef]/cast/(index)/*`
→ redirect; `lib/app-urls.ts` — retire `creatorIdeaCastUrl` (keep
`castMemberUrl`); `lib/characters/creator-deal.ts` + `creator-schema.ts` +
`db/schema/creator.ts` + migration 0092 — the lens label.

Guards to run: `test:route-guard`, `test:community-urls`, `test:client-cleanup`,
`test:image-strips`, `test:jsx-entities`, `test:creator-suggest`,
`test:creator-store`; vitest under `src/app/(app)/ideas/**`; a `/browse` pass
at 1280 and 390 with a built cast, a building member with a seeded failed
section (retry in place, no navigation), and an idea with no cast yet.

## 6. Open decisions (owner)

- Deck first while the cast is empty, Cast first otherwise — confirm.
- Rename the library's "Your casts" strip to "Your ideas" (the branch did).
- Whether the sheet ever moves to the editor URL.
- The pre-checked hand of six on a first tap (unchanged since the branch's §7).
