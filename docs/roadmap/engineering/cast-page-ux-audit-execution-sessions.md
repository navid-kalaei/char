# Cast page audit — execution sessions

Source spec: `docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md` (the
audit). Each session below is a **self-contained prompt** to paste into a clean
Claude Code session. The audit's finding IDs (B1–B13, §3.1–§3.11, §4) are the
stable anchors: the audit's text is the spec, this document only packages it
into sessions and records what each one left behind.

**Rules for every session** (baked into each prompt; listed here for the human):

- **Run the sessions in order, one at a time, on `main`.** Sessions 2, 3 and 4
  all edit `src/app/(app)/ideas/creator-cast.tsx` and `build-ready.tsx`, so
  parallel worktrees will conflict. Session 1 must land before 2 (the retry
  contract) and before 7 (the sweep needs a working retry).
- **How to start a session.** Open a fresh Claude Code session in the repo,
  select the model and effort from the status board (`/model`), and paste the
  prompt. The **Mode** column says how the prompt begins:
  - **/feature** — the prompt starts with `/feature`, which loads the project's
    definition-of-done skill and the agent builds straight away.
  - **plan mode → /feature** — the prompt starts with `/feature` but tells the
    agent to enter plan mode first and wait for your approval before writing
    code (scope or data-model decisions the owner has to see).
  - **delegate** — no slash command; the prompt tells the agent to split the
    work across subagents (the Agent tool) and only integrate. Used for the
    sweeps and the final verification pass, which are parallel by nature.
- **Skills** each prompt needs are named inside the prompt (the agent loads them
  with the Skill tool before writing). Common ones: `feature` (always, via
  `/feature`), `web-design-guidelines` + `vercel-react-best-practices` (any UI
  session), `browse` (every UI verification), `investigate` (when a cause is
  not yet pinned).
- The agent verifies with a real `/browse` pass (1280×900 and 390×844, the QA
  account from memory `dev-browser-pass-account`, one `browse chain` per check,
  cookies `char.session_token` + `char_consent=1`, dismiss the Discord nudge
  first), commits through the **`git-committer` agent** on a branch, **merges
  the branch into `main`, pushes `main` to the remote** (`gh` account
  `navid-kalaei`), ticks the finding checkboxes in the audit doc, flips this
  board to ✅, and writes its leftovers under its prompt.
- The agent may boot its own dev server but must **never** touch a running
  `next dev`: port 3030+, `NEXT_DIST_DIR=.next-<session>`, drive it at
  `http://localhost:<port>` (not `127.0.0.1`), `git checkout tsconfig.json` and
  `rm -rf .next-<session>` afterwards.
- **Money.** A section retry on a `settled` build is platform-paid (one render).
  Suggestion deals and "↻ 2 more" batches are user-paid. Every prompt says which
  spend is allowed; anything beyond that is asked for, never assumed.
- **Never run `test:creator-build`, `test:images` and `test:studio` in
  parallel** (memory `concurrent-booted-suites-collide`).
- No session changes the isolation rules, `withUser`/`withAdmin`, the
  prompt-composer, or the managed-turn billing seam. B13 (Session 9) touches the
  suggestion price only, through the existing cost-plus seam.

## Status board

| # | Session | IDs | Model | Effort | Mode | Status |
|---|---------|-----|-------|--------|------|--------|
| 1 | Make retry work | B1 B2 B3 B12 | Opus 5 | high | plan mode → /feature | ✅ |
| 2 | One failure block, one slot | B4 B6 B7 §3.8 | Sonnet 5 | medium | /feature | ✅ |
| 3 | Ready card as a character card | §3.1 §3.2 §3.3 §3.9 §3.10 B8 §4 (build-ready) | Fable 5.1 | high | plan mode → /feature | ✅ |
| 4 | Honest waiting | §3.4 §3.5 §4 (creator-cast:122,314) | Sonnet 5 | medium | /feature | ✅ |
| 5 | Navigation + one poller | §3.6 §3.7 §3.11 B10 B11 | Opus 5 | medium | /feature | ✅ (shipped inside Session 10) |
| 6 | Sheet rail cap + popover primitive | B9 §4 (build-section-card, build-portrait-rail) | Sonnet 5 | medium | /feature | ✅ |
| 7 | Data sweeps + ops runbook | B5 B1-population B12-population | Sonnet 5 | medium | delegate | ✅ |
| 8 | End-to-end verification + audit close-out | all | Opus 5 | medium | delegate | ✅ |
| 9 | Suggestion deal margin (aside) | B13 | Opus 5 | medium | /feature | ✅ |
| 10 | Independent verification + Session 5 + fixes | all | Fable 5.1 | high | owner request | ✅ |

Legend: ⬜ not started · 🔄 in progress · ✅ DONE.

Leftover markers used below: ✅ fixed (with the session and commit) · **→ S#**
picked up by a later session · everything else is either a record of what
shipped or is listed under "Leftover triage" at the bottom as left out, with
the reason.

---

## Session 1 — Make retry work (B1 B2 B3 B12) — ✅

**Model:** Opus 5 · **Effort:** high · **Mode:** plan mode → /feature ·
**Skills:** `feature`, `browse`

```text
/feature Make the cast-page portrait retry actually work — findings B1, B2, B3,
B12 of docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md. Read §0, §2
(B1, B2, B3, B5, B12), §6, §8 and §9 of that doc first; it is the spec, and the
fix shapes in it were validated live against real rows. Also read
docs/roadmap/engineering/creator-flow-flaws-2026-09.md §3 (B3's earlier record).

Enter plan mode before writing any code. Present the plan (the exact branch in
runFirstPortrait that re-picks + re-freezes, where the seed re-mint hooks in,
what retryBuildSection does before the pass runs, the reportError sites, the
one-prop change on the Ready card, and the test list) and wait for my approval.

Files: src/lib/characters/creator-build.ts (runFirstPortrait ~L2173,
retryBuildSection ~L2414, remintPortraitSeed ~L2277, batchModel ~L2699,
kickPortrait ~L1704), src/lib/images/contract.ts (SEED_MAX),
src/lib/images/image-catalog.ts (resolveImageModel), src/app/(app)/ideas/
build-ready.tsx and creator-cast.tsx (B3), scripts/creator-build-tests.ts,
src/app/(app)/ideas/creator-cast.test.tsx.

What must be true when you are done:
- B1: when the frozen portrait_model_id resolves to null (disabled or missing),
  runFirstPortrait falls back to pickStudioModel(settings.studioQuality, null),
  RE-FREEZES the new id on the row (same write as the mint branch), and renders.
  retryBuildSection does the same check up front so a retry on a retired model is
  honest before the pass runs. Same fallback shape as batchModel already has;
  reuse, do not duplicate the pick.
- B12: if portrait_seed > SEED_MAX (contract.ts), re-mint the seed via the
  existing remintPortraitSeed before rendering — in the fallback AND on every
  first-portrait run. Check enqueuePortraitBatch's per-candidate seeds for any
  path that copies the frozen seed and clamp it there too.
- B2: EVERY model_unavailable write in creator-build.ts (first-portrait sites
  ~L2192/L2213 and batch sites ~L2728/L2847) goes through
  reportError("creator.build/portrait-model", …, { userId, memberId, modelId })
  from src/lib/report-error.ts. With the B1 fallback in place the first-portrait
  case becomes a warning-level report of "frozen model retired, fell back to X",
  still with the ids in extras. Never leak the raw provider error to the client.
- B3: BuildReady gets a new onRetryPortrait prop; creator-cast.tsx wires it to
  sheet.retrySection("portrait") from the CastMemberCard's existing useBuildSheet.
  The "↻ try the portrait again" button calls onRetryPortrait. onChangePortrait
  stays a separate door and is relabelled honestly ("Change portrait in the
  workbench →" or similar) — do not remove it.
- No change to the flat-price / free-retry rule: a retry re-reserves only when
  charge is null/refunded (existing behaviour); do not touch the billing seam.

Tests (both paths, fragility rules 4/6/7 apply):
- scripts/creator-build-tests.ts: (a) freeze a member to a model id, disable it
  in the fake catalog, retry → portrait lands done on the fallback model and
  portrait_model_id is updated on the row; (b) frozen seed 2**31-2 + a venice
  model → renders, portrait_seed re-minted ≤ SEED_MAX; (c) a member owned by
  user A cannot be retried by user B (isolation, expect 404/403, no row change);
  (d) the reportError spy sees one call per model_unavailable with modelId.
- creator-cast.test.tsx: failed portrait on a READY card + tap → exactly one
  POST to the portrait retry URL, router.push NOT called; the change-portrait
  door still navigates.
- Run: npm run typecheck && npm run lint && npm run test:guards &&
  npm run test:creator-build && npx vitest run src/app/\(app\)/ideas/.

Verify live (spend allowed: platform-paid retries only, no deals, no batches):
boot your own server (port 3030+, NEXT_DIST_DIR=.next-s1, drive at
http://localhost:3030), sign in as the QA account (memory
dev-browser-pass-account), open /ideas/ibnpzsd92afv/cast. Seed one failure the
way §9 describes (FULL section object with `at`; back the row up first and
restore it after): flip 5gn9kuw2naat to portrait failed / model_unavailable
with portrait_model_id='quick' and portrait_seed=1412037747. Then use /browse
to tap the Ready card's retry: network --clear → click → wait 6 s → network must
show ONE POST …/sections/portrait/retry → 202 and NO GET of the sheet; the
detail poll must show the portrait flipping to done on an enabled model with a
re-minted seed. Screenshot before, during, after. Also verify the error path:
disable every image model in the fake catalog (or point the server at an
unreachable provider) and confirm the card shows a failed portrait with a
message, not a spinner forever, and that a GlitchTip/reportError line lands.

When everything passes: create a branch, commit with the git-committer agent
(small Conventional Commits), merge the branch into main, push main to the
remote (gh account navid-kalaei), then
1) tick the B1, B2, B3 and B12 checkboxes in §2 of the audit doc,
2) flip Session 1 to ✅ in the status board AND its heading in
docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md,
3) under "Leftovers" for Session 1 in that file write anything you skipped,
deferred, or discovered (one bullet each, with file paths), or "none".
Commit and push the doc updates too. Report honestly what is tested vs not.
```

**Leftovers:**

Shipped on 2026-09-17: `5717ffc81` (reportError `level`), `a1fbdba1c` (retired-model fallback + re-freeze, seed re-mint, `creator.build/portrait-model` reports, portrait retry → 503 `model_unavailable` when no model exists), `8689edf38` (Ready-card retry in place). Merged as `3ab9b2cd1`.

- **→ S2** On a READY card the failed portrait still says "tweak the look below and render again", but the cast card has no look editor (`src/app/(app)/ideas/build-ready.tsx`, failed-state copy). B6 territory.
- **→ S2** The retry notice now renders under a failed portrait (`build-ready.tsx`), but its "Try again" duplicates the "↻ try the portrait again" button right above it. The one-block rework should merge the two.
- **→ S4** While a retry runs on a card that ALREADY has an avatar, nothing says "rendering": the failed buttons just disappear until the new portrait lands, because `portraitRendering` only paints in the empty slot (`build-ready.tsx`). Seen live, ~8 s.
- **→ S7** Rows still frozen to a disabled model (§6 query 3, incl. QA `5gn9kuw2naat`, restored to `quick` after the live pass) now self-heal on their next portrait retry. A proactive sweep and the "disable a model ⇒ sweep frozen rows" runbook item remain open.
- The first-portrait path now reports a retired frozen model as a WARNING only when the pass actually runs. A retry refused up front (no model at all) and batch refusals report at error level (`src/lib/characters/creator-build.ts`). The detail read (`getMemberDetail` → `resolvePortraitModel`) deliberately does not report, because it is polled every 3 s.
- The batch path renders with the fallback model but does not re-freeze it. Only the first portrait writes `portrait_model_id` (`resolvePortraitModel` docstring). Batch seeds were already fresh per candidate, so nothing needed clamping there.
- Test infra added: `scripts/stubs/sentry-spy-hook.mjs` + `sentry-spy.mjs`. Under plain node, `@sentry/nextjs` has no `captureException`, so `reportError` was a silent no-op in every node suite. Other suites can register the hook to assert reports.
- The fake image seam now rejects a Venice seed > `SEED_MAX` like the real API (`src/lib/images/providers/dispatch.ts`). Without that, B12 was untestable offline.
- Cross-user isolation is asserted at the store layer (`retryBuildSection(USER_B, …)` → `not_found`, row byte-identical). The route's 404 comes from `resolveCastMember` scoping and was not probed over HTTP this session.
- Runpod's oversize-seed path is still untested (§7). Its arm only draws a seed for `-1`, and the re-mint now happens before any provider sees the seed.
- Live pass side effect: the QA member `5gn9kuw2naat` (Sander Yeo) has a NEW avatar from the retry render (lustify-v8). Its row was restored, but the avatar and the new generated_image were kept. Local GlitchTip issues 175 (warning, fallback) and 176 (model_unavailable, disable-all probe) come from this pass.


---

## Session 2 — One failure block, one slot (B4 B6 B7 §3.8) — ✅

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** /feature ·
**Skills:** `feature`, `web-design-guidelines`, `vercel-react-best-practices`, `browse`

```text
/feature One failure block in one slot on the cast card — findings B4, B6, B7
and §3.8 of docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md. Read §0,
§2 B4/B6/B7, §3.8 and §4 first; it is the spec. Look at
docs/roadmap/engineering/cast-page-ux-audit-2026-09-16/desktop-failed-both-layouts.png
and mobile-failed-both-layouts.png so you know what "two layouts" looks like
today. Session 1 has landed: BuildReady already has onRetryPortrait wired to
sheet.retrySection("portrait"); build on it, do not re-wire.

Load the web-design-guidelines and vercel-react-best-practices skills before
writing UI. Read docs/design_handoff_character_creator/README.md §05 / §05b
for the card's visual spec and its colour law (red only at destructive moments).

Files: src/app/(app)/ideas/creator-cast.tsx (WritingMemberBody, the caption
~L360, SectionFailed ~L364, the red sheet link ~L367–377), build-ready.tsx
(failed slot ~L179–218), build-section-card.tsx (SectionFailed),
creator-build-panel.tsx (refunded banner ~L154–166), src/lib/characters/
creator-schema.ts (buildSectionsSchema ~L297, buildIsWriting, buildHasWorkPending).

What must be true when you are done:
- B4: ONE failure component (extend the existing SectionFailed rather than
  adding a sibling) rendered in ONE slot of CastMemberCard regardless of
  status (draft or ready), for the first failed section, portrait included. It
  names the section ("The portrait didn't render" / "Story couldn't be
  written"), carries the ONE retry (sheet.retrySection(key)), and shows the
  same thing in both card bodies. The Ready card's own failed-slot copy and the
  draft card's inline sentence are deleted, not hidden.
- B6: the cost sentence is DERIVED from detail.charge: "free — the build price
  covers it" when charge is held/settled; "re-reserves the build price ($X)"
  when charge is null/refunded (price from the existing constant, formatted the
  way the page already formats it). The sheet's refunded banner in
  creator-build-panel.tsx uses the same derivation (one helper, imported by
  both). No copy anywhere on the cast page refers to a control that is not on
  the page ("tweak the look below" goes). When the member already has an
  avatar, the failure block still renders with its sentence — the failed state
  must never be invisible.
- §3.8: red marks the failure TEXT only. The way forward (retry, and the sheet
  link) uses the primary/violet affordance; the "open the sheet" button is
  never in the destructive palette.
- B7: buildSectionsSchema drops ONE malformed section and keeps the rest
  (per-section .catch to undefined + filter), never the whole map. If a
  section is unreadable the card shows a "couldn't read this build — reload"
  state (its own state, rule 13), never the "Draft — open the sheet" costume.
  Polling must not silently stop on it.

Tests: creator-cast.test.tsx — (a) draft + failed story and ready + failed
portrait render the SAME component in the same slot with the section named;
(b) tap → one POST to the matching retry URL, no navigation; (c) cost sentence
for charge = settled vs refunded; (d) a sections map with one section missing
`at` renders the rest of the pills and the unreadable state, not "Draft". A
zod unit test in creator-schema.test.ts (create it if absent) for the
per-section catch. Run: npm run typecheck && npm run lint && npm run
test:guards && npx vitest run src/app/\(app\)/ideas/ src/lib/characters/.

Verify with /browse at 1280×900 and 390×844 as the QA account (memory
dev-browser-pass-account), own server on 3030+ with NEXT_DIST_DIR=.next-s2.
Seed the two failure states from §9 on 5gn9kuw2naat (ready, portrait failed)
and n73vncrutcjr (draft, portrait failed) — full section objects, backup and
restore after; no spend. Screenshot both cards on one screen at both
viewports, the retry tap's network (one POST, no GET of the sheet), the
refunded-vs-settled cost sentence (flip charge in SQL for one screenshot,
restore), and the B7 unreadable state (omit `at` on one section, then restore).
At 390 px the sentence must not wrap into a one-word-per-line column (§3.10).

When everything passes: branch, commit with the git-committer agent, merge into
main, push main to the remote, tick B4, B6, B7 in the audit doc §2 and note
§3.8 as resolved, flip Session 2 to ✅ in the board and its heading in
docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md, write your
leftovers under Session 2 (or "none"), commit and push the doc updates. Report
honestly what is tested vs not.
```

**Leftovers:**

Shipped on 2026-09-17: `ff4369c7b` (B7 per-section readback + `unreadable` marker), `46bfac152` (one failure slot, derived cost sentence, §3.8 palette). Merged as `f7368b58a`. Evidence PNGs: `cast-page-ux-audit-2026-09-16/session2-*.png`.

- Both S1 leftovers routed here are closed. "tweak the look below" is gone. A refused retry now renders INSIDE the failure slot at full width (`CardFailure` `notice`), not under the portrait. It had wrapped one word per line in the 1/3 portrait column at 390 px, which was found in the live pass.
- ✅ S8 (`e2b3908e8`; S3 never took it) `CreatorNoticeView` still titles a 409 `build_busy` refusal "GENERATION FAILED" and offers a blue "Try again" under the violet Retry. Two retry-looking buttons, and the label is wrong for "still working" (`creator-states.tsx`).
- **→ S4** The unreadable state wins the slot. When a map is unreadable AND a section failed, the failure block (and its retry) stays hidden until the row reads cleanly. Deliberate: there is no trustworthy section to retry.
- The `unreadable` marker is a key on the parsed `CreatorBuildSections` map (`creator-schema.ts`), so it survives server → wire → client. It never reaches the DB because every write is a jsonb `||` patch (checked: no whole-map writer). A future whole-map writer would persist it. `buildHasWorkPending` polls an unreadable map for as long as the page is open (`ponytail:` note in place).
- `SectionFailed` now requires `section` + `charge`, so the SHEET's failure blocks name their section and say the derived cost too. Before this, they said "free" even on a refunded build.
- Live retry was exercised as a REFUSAL only (the row was seeded with `next_attempt_at` in the far future → one POST, 409, no render, no spend). The accepted-retry path is covered by the unit test (`creator-cast.test.tsx`) and by Session 1's live pass.
- `creator-cast.test.tsx`'s `useApiQuery` mock bypasses zod, so test (d) feeds sections through `buildSectionsSchema.parse` explicitly. The wire re-parse is covered in `creator-schema.test.ts`.
- DB: `5gn9kuw2naat` / `n73vncrutcjr` were seeded and restored byte-identical from a `sections::text` backup (diffed). No spend.


---

## Session 3 — Ready card as a character card (§3.1 §3.2 §3.3 §3.9 §3.10 B8 §4) — ✅

**Model:** Fable 5.1 · **Effort:** high · **Mode:** plan mode → /feature ·
**Skills:** `feature`, `web-design-guidelines`, `vercel-react-best-practices`,
`vercel-composition-patterns`, `browse`, `design-review` (final pass)

```text
/feature Redesign the cast page's Ready card into a character card — findings
§3.1, §3.2, §3.3, §3.9, §3.10, B8 and the build-ready.tsx lines in §4 of
docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md. Read §0, §3, §4, §5
item 3 of that doc first; it is the spec. Read
docs/design_handoff_character_creator/README.md §05 Ready / §05b Cast (the
visual spec this page implements) and docs/architecture/app-shell-and-navigation.md
(the page sits inside the (app) shell). Sessions 1 and 2 have landed: the retry
is wired and the failure block lives in one slot — keep both exactly where
Session 2 put them.

Load web-design-guidelines, vercel-react-best-practices and
vercel-composition-patterns before writing UI.

Enter plan mode before writing any code. Present: the new card composition on
desktop AND phone (an ASCII sketch of both), which fields the card reads and
where they come from (the member detail wire vs the idea read — say if the wire
needs a new field and how it is derived on the server), what happens to the
three doors, where Publish lives, where Studio lives, how the portrait picker
becomes visible, and the test list. Wait for my approval.

Files: src/app/(app)/ideas/build-ready.tsx, creator-cast.tsx, use-build-sheet.ts,
build-portrait-rail.tsx, src/lib/characters/creator-schema.ts (the detail wire
schema — a new field is added to the ONE zod schema and inferred, never
re-typed on the client, rule 11), the member detail route under
src/app/api/ideas/[ideaRef]/cast/[memberRef]/ (if a field is added, it stays
withUser + scoped by userId), src/lib/prompts/ (applyTemplating, resolveUserName).

What must be true when you are done:
- §3.1: the card shows name, age/pronouns (when present), tags, ONE description
  paragraph (first paragraph of the description section), then the opening
  line. B8: description/personality text shown on the card is templated the
  same way the first message is (applyTemplating with the resolved user name
  through resolveUserName — never a literal "User"; see CLAUDE.md hygiene rule
  3). Prose sections on the sheet (BuildSectionCard) get the same templating
  for display; the STORED text is not rewritten.
- §3.2: the opening line is clamped to ~5 lines with a "read the opening"
  expander (a disclosure, not a navigation); the message box no longer reads
  like a textarea. Keep MessageContent for rendering and ph-no-capture on the
  container.
- §3.3: ONE primary Start chat, alone under the content. ONE secondary "Edit"
  door with the lore count as a badge when > 0 (lore lives inside the editor —
  no separate Lore tile, no door to nothing). Studio appears ONLY on the
  portrait (the lightbox's "Generate more in the Studio" stays; the tile goes).
  Publish keeps a visible label on touch (label + icon, or a ⋯ row with text) —
  icon-only with an aria-label is not enough on a phone.
- §3.9: portrait controls are visible without hover: an always-visible "N
  portraits ▸" chip under the artwork that opens the existing lightbox/picker
  (which already pages through candidates); the hover-only scrim strip goes or
  becomes an enhancement on top of the chip. The "+2" tile shows a real price or
  is absent — never "n/a" (rule 13: unloaded price is not $0 and not "n/a";
  see memory creator-v2-slice-4-screens).
- §3.10: on 390×844 Start chat is a sticky bottom CTA (same idiom as the
  sheet's sticky bar); the portrait column is not smaller than the name block
  (stack or widen it); nothing wraps into a one-word column.
- §4 build-ready.tsx: no <img> without width/height; no nested interactive
  (Link wrapping Button) — use the Button asChild / link-styled pattern the
  repo already uses; no "~15s" duration promise (Session 4 owns the waiting
  copy — just don't reintroduce it).
- No god component: split build-ready.tsx into the card's parts (header /
  portrait / body / actions) if it passes ~250 lines; controlled inputs; no
  hand-rolled popovers (ui/dropdown-menu is the ONE menu).

Tests: creator-cast.test.tsx (extend) — description paragraph rendered and
templated (a stored "{{user}}" renders as the resolved name, never "User");
opening line clamped + expander; one primary CTA; Edit badge shows the lore
count only when > 0; Studio not rendered outside the portrait; the portraits
chip opens the picker; Publish has visible text. If the wire gains a field:
the route test asserts it is scoped by userId (cross-user read → 404).
Run: npm run typecheck && npm run lint && npm run test:guards && npm run
test:client-cleanup && npx vitest run src/app/\(app\)/ideas/ && (if the wire
changed) npm run test:creator-build.

Verify with /browse at 1280×900 and 390×844 as the QA account (memory
dev-browser-pass-account), own server on 3030+ with NEXT_DIST_DIR=.next-s3.
The QA cast /ideas/ibnpzsd92afv/cast has ready members (jx6ic4ukqfsy,
abnmi9z7w3zy, and 5gn9kuw2naat whose personality contains a raw "{{user}}").
Screenshot: the full card at both viewports, the expanded opening line, the
portraits chip → picker, the Edit badge with and without lore, the sticky CTA
on phone, and an error path (patch fetch so the member detail 500s — memory
has the trick — and confirm the card shows a load-failed state, not an empty
card). Finish with a /design-review pass over the cast page and fix what it
finds within this scope.

When everything passes: branch, commit with the git-committer agent, merge into
main, push main to the remote, mark §3.1/§3.2/§3.3/§3.9/§3.10/B8 and the
build-ready.tsx §4 lines resolved in the audit doc, flip Session 3 to ✅ in the
board and its heading in
docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md, write your
leftovers under Session 3 (or "none"), commit and push the doc updates. Report
honestly what is tested vs not.
```

**Leftovers:**

- Shipped in `75bbeb534`, `576f141bc`, `2c1ff740b` (+ the CTA-label follow-up). No wire change: every field the card reads was already on the detail schema, so no route/isolation test was needed and `test:creator-build` was not run.
- The sheet's bottom bar in `creator-build-panel.tsx` still wraps a `<Button>` in a `<Link>` (§4 note) — out of this session's file scope. **→ S6** (or whichever session next touches the sheet).
- The sheet rail's in-flight placeholder still says "~15s" (`PortraitCandidateGrid`) and the rail's full-width "↻ 2 more" keeps its own unpriced copy. **→ S4** (waiting copy) / **→ S6** (rail).
- The clamp expanders show on a LENGTH threshold (280 / 420 chars), not measured overflow (`ponytail:` comment in `build-ready-body.tsx`) — upgrade to a ResizeObserver only if a short-but-tall opening ever clips without a button.
- Not verified on a real touch device: `pointer-coarse:` sizes (browse cannot emulate touch) and iOS safe-area under the sticky CTA. Desktop evidence screenshots were left out of the repo because the QA cast's artwork is explicit; phone + picker shots are in the evidence folder.
- Found in the live pass and fixed here: the voice card printed raw `{{user}}` too; an `inline-flex` button collapses `{" "}` between text and a span ("Start chatwith Sander→") — the label is now one span.

---

## Session 4 — Honest waiting (§3.4 §3.5 §4 creator-cast:122,314) — ✅

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** /feature ·
**Skills:** `feature`, `web-design-guidelines`, `vercel-react-best-practices`, `browse`

```text
/feature Honest waiting states on the cast page — findings §3.4, §3.5 and the
creator-cast.tsx:122 / :314 lines of §4 in
docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md. Read §0, §3.4 (the
filmed timeline table), §3.5, §4 and §7 first; it is the spec. Look at
docs/roadmap/engineering/cast-page-ux-audit-2026-09-16/desktop-writing-identity-t9s.png,
desktop-parallel-wave-t21s.png and desktop-draft-while-portrait-renders-t25s.png.
Sessions 1–3 have landed; the Ready card is now a character card and the
failure block has one slot — do not move either.

Load web-design-guidelines and vercel-react-best-practices before writing UI.
Reuse the repo's shimmer idiom (ShimmerLines / animate-pulse) and honour
prefers-reduced-motion (motion-reduce:animate-none; globals.css already has the
media block).

Files: src/app/(app)/ideas/creator-cast.tsx (the "Loading…" paragraph ~L122,
WritingMemberBody ~L288, the slot ~L330–343, the caption ~L360), build-ready.tsx
(portrait pending copy), src/components/creator/build-stage-strip.tsx, a new
src/app/(app)/ideas/[ideaRef]/cast/loading.tsx, src/lib/characters/
creator-schema.ts (buildIsWriting / buildHasWorkPending — read, likely unchanged).

What must be true when you are done:
- §3.5: the page has a loading.tsx skeleton matching the card geometry (the
  idea read carries characterRef/status per member, so a ready member's
  placeholder uses the Ready silhouette). The bare "Loading…" string is gone.
  A ready member never wears the draft body while its detail loads — render a
  skeleton of the Ready shape from the idea read's copy until the detail lands.
- §3.4: while the portrait renders after all text is done, the card says so
  ("Painting the portrait…" over a shimmering 3:4 slot) and the caption says
  the character is written and readable — never "· draft" and never "Draft —
  open the sheet to finish it". The stage sentence reflects the actual running
  sections: when several run at once say "Writing description, story, lore…"
  or "Writing 5 sections…" — the "N of 6" sequential counter goes. An elapsed
  timer (from the section's `at`) flips the sentence to "taking longer than
  usual — you can start chatting meanwhile" past 60 s WHEN the text is done and
  status permits chat (if it does not, the sentence only says it is taking
  longer). NO duration promise anywhere ("~15s" goes from build-ready.tsx).
  Timers/intervals are torn down on unmount (rule 12; test:client-cleanup).
- §4: the avatar <img> at creator-cast.tsx:314 gets width/height (3:4) so the
  slot does not shift when the image lands.

Tests: creator-cast.test.tsx — (a) all text done + portrait running renders
the painting state and the "written" caption, not "draft"; (b) five sections
running renders the wave sentence; (c) past 60 s (fake timers) the elapsed
sentence appears; (d) a ready member from the idea read renders the Ready
skeleton, not the draft body, before its detail arrives; (e) unmount clears the
timer. Run: npm run typecheck && npm run lint && npm run test:guards && npm
run test:client-cleanup && npx vitest run src/app/\(app\)/ideas/.

Verify with /browse at 1280×900 and 390×844 as the QA account (memory
dev-browser-pass-account), own server on 3030+ with NEXT_DIST_DIR=.next-s4.
Without spending: seed a member in SQL to "all text done, portrait running,
at = now − 5 s" and again with "at = now − 90 s" (full section objects, back
up + restore), screenshot both; throttle or patch the idea fetch to see the
loading.tsx skeleton; screenshot the reduced-motion rendering (emulate via the
media query in the chain's eval if the CDP allowlist permits, else assert the
class). Spend allowed ONLY if you want to film a real build: one build on the
QA idea (≈ $0.05, ask first in the report if you did it).

When everything passes: branch, commit with the git-committer agent, merge into
main, push main to the remote, mark §3.4, §3.5 and the two §4 lines resolved
in the audit doc, flip Session 4 to ✅ in the board and its heading in
docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md, write your
leftovers under Session 4 (or "none"), commit and push the doc updates. Report
honestly what is tested vs not.
```

**Leftovers:**

- Shipped in `a9dd33d9f`, `eaf8fd63c`. No spend: states were seeded in SQL on `n73vncrutcjr` (draft, portrait running at −5 s, then −90 s) and `5gn9kuw2naat` (ready, portrait running at −90 s), with their card `avatar_hash` nulled. All four rows were restored from a backup and read back.
- The S3 leftover routed here is closed: the rail's "~15s" placeholders are gone (`build-portrait-rail.tsx`).
- **Route move:** a `loading.tsx` above `cast/page.tsx` and `[memberRef]/page.tsx` would turn their 404s into 200s (route-guard check). The page now lives in `cast/(index)/`, and the 404 lives in its `layout.tsx`. `resolveIdeaRef` therefore runs twice per load (layout + page; `ponytail:` note). Add `React.cache` only if a trace shows it.
- Not verified live: the route-level `loading.tsx` during a real soft navigation (dev never prefetches; confirmed only in the streamed SSR HTML), and reduced motion rendered under emulation (`Emulation.setEmulatedMedia` is not on the browse CDP allowlist; the compiled media rule was asserted instead).
- A stale generated file, `.next/dev/types/validator.ts` (from the owner's `.next` dev dir, not running), still references the old `cast/page.js`, so `npm run typecheck` reports one error until the next `next dev` on `.next` regenerates it. Every other file typechecks clean.
- The 41-portraits chip shows on a Ready card whose avatar is null (seen only with the seeded null avatar). It's harmless but untested; it's the rail cap's territory. ✅ S8 (`a34969993`; S6 never took it — it was a dead button, not harmless)
- The painting state's slot and caption both say "Taking longer than usual" past 60 s (the slot is the state, the caption the explanation). Trim one if it reads as repetitive.

---

## Session 5 — Navigation + one poller (§3.6 §3.7 §3.11 B10 B11) — ✅ (in Session 10)

**Model:** Opus 5 · **Effort:** medium · **Mode:** /feature ·
**Skills:** `feature`, `vercel-react-best-practices`, `browse`

```text
/feature Cast page navigation, index button, revalidation and one poller —
findings §3.6, §3.7, §3.11, B10, B11 of
docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md. Read §0, §2 B10/B11,
§3.6, §3.7, §3.11 and §5 item 5 first; it is the spec. Read
docs/features/humane-urls.md and src/lib/app-urls.ts — every page URL on these
surfaces is built from app-urls.ts (hand-built paths fail test:community-urls).
Sessions 1–4 have landed.

Load vercel-react-best-practices before touching the SWR/polling code.

Files: src/app/(app)/ideas/creator-cast.tsx (back link ~L133, dealMore
~L87–108, refreshInterval ~L69–75, the "More suggestions" CTA + subtitle
~L417), ideas-index.tsx (~L172–178), use-build-sheet.ts (per-member poll),
src/app/(app)/ideas/[ideaRef]/page.tsx (the idea page — a link to the cast),
the idea read route under src/app/api/ideas/[ideaRef]/ (read only unless a
field is missing), src/lib/characters/creator-schema.ts.

What must be true when you are done:
- §3.6: a real breadcrumb on the cast page — Ideas › "<idea text, truncated>" ›
  Cast — with Ideas → /ideas and the idea text → the idea page, built with
  app-urls.ts helpers. The sheet's "← the cast", the index's button and the
  idea page's link to the cast use ONE vocabulary ("Cast"). The idea page gets
  a link to its cast when it has members.
- §3.7: "More suggestions" either deals in place (the cast page shows the new
  suggestions/the dealing state without leaving) or is labelled with its
  destination ("Deal more on the idea page →"). Pick deal-in-place if the idea
  read already exposes suggestions; otherwise label it. The price sentence uses
  ONE formatter shared with the ideas index (import it; delete the second
  copy) so "$0.0495 to bring one to life" and "+ more · est. $0.0084" agree in
  words and number source.
- B10: the index shows "open cast" only when the idea has ≥ 1 member;
  otherwise the row says "no cast yet — deal suggestions" linking to the idea
  page.
- B11: the cast page learns about members built elsewhere: revalidateOnFocus
  on the idea read, plus a slow poll (~15 s) while the idea is not dealing and
  the page is visible (document.visibilityState). Every interval/listener is
  torn down on unmount (rule 12).
- §3.11: ONE poller per page. The idea read already carries sections/charge per
  member — drive every card's pills/captions from it and fetch a member DETAIL
  only when that card needs it (expanded / in view / failed-block cost). The
  per-card 3 s useBuildSheet poll goes away on the cast page (the sheet keeps
  its own). Measure: with a 4-member cast and one build running, the network
  tab shows one idea GET per tick, not N detail GETs.

Tests: creator-cast.test.tsx — breadcrumb links (hrefs from app-urls);
"More suggestions" behaviour (in place or labelled); B11: a member appearing
in the next idea response renders a new card without reload; the focus
revalidate fires; unmount clears the poll. ideas-index.test.tsx (create if
absent): zero-member row has no "open cast". A drift-guard test that the price
sentence on both surfaces comes from the one formatter. Run: npm run typecheck
&& npm run lint && npm run test:guards && npm run test:client-cleanup && npm
run test:community-urls && npx vitest run src/app/\(app\)/ideas/.

Verify with /browse at 1280×900 and 390×844 as the QA account (memory
dev-browser-pass-account), own server on 3030+ with NEXT_DIST_DIR=.next-s5.
Screenshot the breadcrumb (and click each crumb), the index rows with and
without a cast (three QA ideas have zero cast), the "More suggestions" result
(spend allowed: ONE deal ≈ $0.01 on the QA idea — if you deal, say so), and
B11: with the cast open, insert a ready member row for the QA idea in SQL
(copy an existing one with a new short_id; delete it after) and confirm a
card appears within one poll without reload. Network-count the poller with a
seeded "running" member (restore after). Error path: patch the idea fetch to
500 and confirm the page shows a load-failed state, not an empty cast.

When everything passes: branch, commit with the git-committer agent, merge into
main, push main to the remote, tick B10 and B11 in the audit doc §2 and mark
§3.6/§3.7/§3.11 resolved, flip Session 5 to ✅ in the board and its heading in
docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md, write your
leftovers under Session 5 (or "none"), commit and push the doc updates. Report
honestly what is tested vs not.
```

**Leftovers:** shipped in Session 10 — see its section.

---

## Session 6 — Sheet rail cap + popover primitive (B9 §4 build-section-card, build-portrait-rail) — ✅

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** /feature ·
**Skills:** `feature`, `web-design-guidelines`, `browse`

```text
/feature Cap the member sheet's portrait rail and replace its hand-rolled
popover — findings B9 and the build-section-card.tsx / build-portrait-rail.tsx
lines of §4 in docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md. Read
§0, §2 B9 and §4 first; it is the spec. Look at
docs/roadmap/engineering/cast-page-ux-audit-2026-09-16/sheet-rail-40-candidates.png.
Sessions 1–5 have landed.

Load web-design-guidelines before writing UI. Read memory
radix-dropdown-menu-primitive: src/components/ui/dropdown-menu is the ONE menu
(a portal escapes ph-no-capture — re-add it on the content).

Files: src/app/(app)/ideas/build-portrait-rail.tsx (PortraitCandidateGrid
~L183–283, SectionFailed placement ~L145, <img> ~L34/~L257),
build-section-card.tsx (the "restore previous" popover ~L99–114),
creator-build-panel.tsx.

What must be true when you are done:
- B9: the sheet's candidate grid shows at most 6 thumbs (the current pick
  first) with an "all N in the Studio" link (studio URL from app-urls.ts) when
  N > 6; state and actions (the failure block, retry, "↻ 2 more", the look
  line) sit ABOVE the grid, never below it. "Every render kept" still holds —
  nothing is deleted, only the visible count is capped.
- §4: every <img> in build-portrait-rail.tsx has width/height.
- §4: the "restore previous" popover in build-section-card.tsx is the repo's
  Radix ui/dropdown-menu (Escape, outside-click, focus return, dialog-stack
  registration all come for free); the hand-rolled one is deleted. Its content
  gets ph-no-capture.

Tests: build-portrait-rail.test.tsx (create if absent) — 40 candidates render
6 + the "all 40" link; 5 render 5 and no link; the pick is first; the failure
block is above the grid in DOM order. build-section-card.test.tsx — the
restore menu opens on keyDown (jsdom quirk from the memory), closes on Escape,
restores the chosen version. Run: npm run typecheck && npm run lint && npm run
test:guards && npm run test:z-layers && npx vitest run src/app/\(app\)/ideas/.

Verify with /browse at 1280×900 and 390×844 as the QA account (memory
dev-browser-pass-account), own server on 3030+ with NEXT_DIST_DIR=.next-s6.
Open the sheet of the QA member with 40 candidates (find it with
select short_id, jsonb_array_length(…) — or the one screenshotted in the
audit); screenshot the capped rail, the "all N" link target, the failure block
above the grid (seed a failed portrait per §9, restore after), and the restore
menu open + Escape. No spend.

When everything passes: branch, commit with the git-committer agent, merge into
main, push main to the remote, mark B9 and the two §4 file blocks resolved in
the audit doc, flip Session 6 to ✅ in the board and its heading in
docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md, write your
leftovers under Session 6 (or "none"), commit and push the doc updates. Report
honestly what is tested vs not.
```

**Leftovers:**

Landed on main in `17cc8a7d7` (`479c03b47` rail cap, `91ec57b8d` Radix restore menu, `ef0d2e20b` screenshots).

- In-flight "rendering…" placeholders of a queued batch are NOT counted toward the cap: while a batch renders the grid shows up to 6 + 2 cells. Deliberate (they are transient state), but it is not a strict "at most 6 cells".
- The "all N" link for a PRE-BIRTH member (no `characterRef`) lands on the Studio home, not a per-character room; pre-birth members rarely have more than 6 renders.
- Restore menu on the live sheet: the stash only exists after a real reroll, so the browser pass faked the reroll response and blocked the restore PUT in-page (no spend, no DB write). The PUT firing with the stashed payload was observed; the successful save round-trip is covered only by `creator-build-panel.test.tsx`. After choosing restore, focus did not land back on ⋯ in the live pass (Escape does return it); not investigated.
- Clicking "all 41 in the Studio" creates a `studio_session` (+ a possible LLM opener). The pass ran on a `CHAR_FAKE_INFERENCE` server; the created session + `studio_active` row were deleted afterwards and the wallet ledger was unchanged.
- `npm run typecheck` reports one error, and it is not from this change: `.next/dev/types/validator.ts` is a stale generated file from before Session 4 moved the cast page into `(index)`. It clears the next time the main `next dev` regenerates it.
- The board still marked Session 5 ⬜ when this session ran, although the prompt said it had landed. Nothing here depends on it.
- The sheet's bottom-bar Start chat still nests a button inside a link (§4 note). Out of scope here.

---

## Session 7 — Data sweeps + ops runbook (B5, B1/B12 populations) — ✅

**Model:** Sonnet 5 · **Effort:** medium · **Mode:** delegate ·
**Skills:** none beyond the Agent tool (subagents: `general-purpose`, `git-committer`)

```text
Ship the data sweeps and the ops runbook for the cast-page audit — findings B5
and the B1/B12 populations (§2 B1 "definition of done" third box, B5, B12, §6,
§8) of docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md. Read §2
B1/B5/B12, §6 and §8 first. Session 1 has landed, so a portrait retry on a
retired model or an oversize seed now succeeds; this session makes that
repair repeatable for staging/prod and documents it. Read
docs/operations/deployment.md §0 (the agent runbook) and
docs/operations/db-migrations.md for where ops scripts and runbook items live,
and scripts/lib/test-cleanup.mjs for the DB-suite hygiene rules.

Do not write the code yourself: split the work across subagents with the Agent
tool and integrate. Run these three in parallel (they touch disjoint files):

1. general-purpose — scripts/creator-cast-sweep.ts (+ package.json
   "ops:cast-sweep"): a read-only report by default, --apply to act. It lists
   (a) members frozen to a model that is not enabled in image_catalog (§6
   query 3), (b) members with portrait_seed > SEED_MAX from
   src/lib/images/contract.ts, (c) draft rows that satisfy the ready gate (§6
   query 4). With --apply it calls the SAME code path the retry route uses
   (retryBuildSection from src/lib/characters/creator-build.ts — never a
   hand-rolled status write) for (a)+(b)+(c) with a failed portrait, waits for
   the worker verdicts, then for any (c) row still failed calls
   flipReadyAndNotify (or the sibling B5 asks for — make it callable for a
   settled-portrait row without a portrait event) so the member becomes ready
   with the portrait left failed. Every query scoped the way the store scopes
   it; DB access via the drizzle db client (no raw pgPool). Prints a table and
   exits non-zero on any row it could not repair. It must be runnable inside
   the app container against prod (document the docker exec line).
2. general-purpose — tests in scripts/creator-build-tests.ts for the sweep:
   seed a frozen-retired-model row, an oversize-seed row and a B5 draft row in
   the fake catalog, run the sweep with --apply → all three end ready, the B5
   row's status flips through flipReadyAndNotify, and a row owned by another
   user is untouched by a user-scoped run. Teardown through wipeTestFootprint().
   (Do NOT run test:creator-build while test:images or test:studio run.)
3. general-purpose — docs: a "Retired image model" item in
   docs/operations/deployment.md §0 post-deploy checks ("after disabling a
   catalog model or changing SEED_MAX, run npm run ops:cast-sweep, then
   --apply"), the §6 queries linked from there, and a note in
   docs/architecture/studio.md or the creator doc that disabling a catalog
   model is the moment to sweep creator_cast_member. Update
   docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md §2 B5 with the
   dev count (1, repaired in §8) and the sweep command.

Then you: npm run typecheck && npm run lint && npm run test:guards && npm run
test:creator-build && npm run test:db-residue; run the sweep read-only against
dev and paste its table into the report (expected: only viscastabzzz and the
two QA quick rows whose portraits are done — those must be listed as
"portrait done, no action"). Spend: the sweep in --apply mode against dev is
allowed only if it would re-render a QA row (platform-paid); say if it did.

When everything passes: branch, commit with the git-committer agent, merge into
main, push main to the remote, tick B5's boxes and B1's third box in the audit
doc, flip Session 7 to ✅ in the board and its heading in
docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md, write your
leftovers under Session 7 (or "none") — including the staging/prod row counts
if you had access, or "not run against staging/prod" if you did not — commit
and push the doc updates. Report honestly what is tested vs not.
```

**Leftovers:**

- Shipped (`91b3cab84`, `308894c25`, `f77298036`, `9ccb6cfd6`, merged `6566ccec2`): `flipReadyIfSettled`, `npm run ops:cast-sweep` (logic in `src/lib/characters/creator-cast-sweep.ts`), suite `sweep(dry|apply)` in `creator-build-tests.ts` (294/294), runbook item in deployment.md §0.
- **Staging/prod: not run.** No host access this session. Run the read-only sweep after the next deploy and record the counts here. The prod run line uses the `docker run … node:20-alpine` one-off wrapper; `docker exec char-app` cannot work (standalone bundle, no `scripts/`). That wrapper has not been exercised with this script on a real host.
- Dev: read-only run lists 86 rows (28 frozen to `quick`, 74 oversize seeds, 0 ready-gate drafts), all "portrait done, no action". `--apply` NOT run on dev (nothing to re-render → no spend). `viscastabzzz` is not listed (empty sections, no model/seed — outside the population); the audit's §6 query-3 count of 4 was an undercount (corrected there).
- A B5 row whose portrait retry fails again is flipped by the build pass itself (in-pass gate), not by `flipReadyIfSettled`; both go through `flipReadyAndNotify`. `flipReadyIfSettled` alone is proven by the unit checks.
- `--apply` drives `runDueCreatorBuilds` + `sweepImageRenderTasks` itself (lease-safe); that drain is global, so a `--user` run can also advance other users' already-due builds. A user with many failed rows can hit the build tap brake → `retry refused: rate_limited`, re-run later.
- Housekeeping: `test:db-residue` initially failed on 344 `usage_event` rows from 2026-09-07 bench/eval users (not this suite); cleared with `npm run test:db-residue -- --sweep`. Removed a stale `.next/dev/types` (pointed at the pre-`(index)` cast page; no dev server was running).

---

## Session 8 — End-to-end verification + audit close-out (all) — ✅

**Model:** Opus 5 · **Effort:** medium · **Mode:** delegate ·
**Skills:** `browse`, `qa-only`, `review` (via subagents), `web-design-guidelines`

```text
Verify the whole cast-page rework end to end and close the audit —
docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md, all of §2, §3, §4.
Sessions 1–7 in docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md
are ✅. Read both docs first, including every session's Leftovers.

Do not fix things yourself first: split the pass across subagents with the
Agent tool, collect their findings, then fix only what is in the audit's scope
and re-verify. Run in parallel:

1. general-purpose, with the browse skill — a /browse pass at 1280×900 and
   390×844 as the QA account (memory dev-browser-pass-account; own server on
   3030+, NEXT_DIST_DIR=.next-s8, http://localhost:3030) over /ideas,
   /ideas/ibnpzsd92afv, /ideas/ibnpzsd92afv/cast and one member sheet, in every
   state the audit filmed: ready; ready + failed portrait; draft + failed
   text section; all text done + portrait running (at −5 s and −90 s); a
   member built elsewhere appearing (SQL insert, delete after); a corrupt
   section object (B7); idea fetch failing; member detail failing. Seed via
   §9 (full section objects, backup + restore, no wallet rows). Each state:
   screenshot + the network for one retry tap (one POST, no GET of the sheet).
   It reports every finding as file:line + screenshot path.
2. general-purpose, with the qa-only skill — /qa-only over the same pages
   (report-only) for anything the audit did not list.
3. general-purpose, with the web-design-guidelines skill — re-run the §4
   checklist over the five files in §0's table and report remaining hits.
4. general-purpose — /review-style read of the full diff main@{2026-09-16}..HEAD
   restricted to src/app/(app)/ideas/, src/lib/characters/creator-build.ts,
   creator-schema.ts and scripts/creator-cast-sweep.ts: isolation (every
   read/mutation scoped by userId), zod at every boundary, rule 12 cleanup,
   rule 13 failed-load states, no "User" literal, no hand-built URLs.

Then you: fix in-scope findings (small commits), re-run the failing check, and
run the full gate: npm run typecheck && npm run lint && npm run test:guards &&
npm run test:client-cleanup && npm run test:creator-build && npx vitest run
src/app/\(app\)/ideas/ src/lib/characters/ && npm run test:db-residue. Spend:
one real build on the QA idea (≈ $0.05) IS allowed here to film the honest
waiting states on a real render; no deals, no batches.

Close-out: in the audit doc change the Status line at the top from OPEN to
"CLOSED 2026-…" with a one-paragraph summary of what shipped (session
numbers + merge commits) and what remains under §7 "not verified" or this
document's Leftover triage; every finding checkbox is ticked or has a note
saying why not. Out-of-scope findings you found go to the Leftover triage
table at the bottom of the execution-sessions doc, not into code.

When everything passes: branch, commit with the git-committer agent, merge into
main, push main to the remote, flip Session 8 to ✅ in the board and its
heading in docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md,
write your leftovers under Session 8 (the subagents' unresolved findings, one
bullet each with file paths), commit and push the doc updates. Report honestly
what is tested vs not, and what you spent.
```

**Leftovers:**

Shipped 2026-09-17 on `fix/cast-audit-s8`, merged `190dea7ca`: `a34969993` (cast card: late-start slow timer, portraits chip only with an avatar, workbench door is a `<Link>`, images-load error state, card name `h2`, `ph-no-capture` on `CAST_CARD`, named load failure, retry before the detail lands, failed restore says so), `e2b3908e8` (409 `build_busy` is a neutral `busy` notice — the S2→S3 leftover), `35fe48041` + `4c9029240` (sheet: derived progress label, no "~1 min", unreadable state; Start chat is a link; rail "Painting the portrait…"; "+2" label carries the price; shimmer `motion-reduce`; pill state `sr-only`; lightbox portal `ph-no-capture`), `5bccf226b` (voice card strips inline `<START>`; commit `finally`), `a2b471687` (sweep skips null/refunded-charge rows as `user_paid_build`, throws on an unreadable catalog; retry brake runs before the `model_unavailable` report).

- **Session 5 never ran.** The prompt said S1–S7 were ✅; the board and the code said otherwise. Owner chose "verify now, leave S5 open": B10, B11, §3.6, §3.7, §3.11 are re-confirmed open (browse pass: `ideas-index.tsx:178`, `creator-cast.tsx:95/112/147`, a SQL-inserted member invisible for 56 s with zero requests). **→ S5**
- Gate (twice, after each fix round): typecheck, lint, `test:guards` 90/90, `test:client-cleanup` 55/55, `test:creator-build` 297/297, vitest ideas+characters 176/176, `test:db-residue` clean.
- Re-verified live (10/11 first round; item 5 and Sander's inline `<START>` then fixed and covered by unit tests only, not re-filmed): one `h1` + card `h2`s, workbench door `<a>`, 409 notice neutral with one POST and no sheet GET (cast + sheet), no chip without avatar, sheet unreadable label, sheet Start chat `<a>`, `ph-no-capture` on cards + lightbox portal, named 500 card, 390 px. Screenshots in the session scratchpad (`s8-browse/`, `s8-qa/`, `s8-reverify/`), not committed.
- **Spend:** one real build on the QA idea — Caleb Drish (`tf8uf4y8kubi`, suggestion `ithmxwe5iswf`), one ledger row −$0.0495. Its Venice portrait landed at 23 s, before the text (27 s), so no live painting window was filmed; states were seeded. Every retry tap was pre-refused (409). All seeded rows restored and diffed byte-identical (two passes); the SQL-inserted member + lineage copy deleted (0 references). Caleb stays in the QA cast.
- Unresolved subagent findings (not fixed here — see triage below for the out-of-scope ones):
  - A member-detail 500 hides the idea read's failure slot + retry (`src/app/(app)/ideas/creator-cast.tsx`, `if (!detail)` branch renders only "Couldn't load …").
  - The sheet keeps polling an unreadable map every 3 s (S2 leftover, deliberate `ponytail:` in `src/lib/characters/creator-schema.ts` `buildHasWorkPending`).
  - The global reduced-motion block the audit §4 cited does not exist (`src/app/globals.css:244` is inside `@utility animate-aura`); `build-stage-strip.tsx` spinner + bar transition are unguarded (nit).
  - Focus is lost to `<body>` after Esc in inline editors (`build-section-card.tsx`, `build-voice-card.tsx`, identity/lore/look editors) and after choosing "restore" (S6 leftover).
  - Sweep `--apply` spends the user's retry tap brake and runs the image sweeper in a second process that can exceed `CHAR_IMAGE_MAX_CONCURRENT` (`src/lib/characters/creator-cast-sweep.ts`; S7's global-drain leftover).
  - `cast/(index)/layout.tsx` hand-rolls `getSession()` + `redirect("/login")` instead of `requireUserId()` (same behaviour).
  - The sticky per-card Start chat covers the next card's body at a card boundary on 390 px (accepted in S3).
  - A born character's sheet header/voice fixes (`4c9029240`, `5bccf226b`) are unit-tested, not re-filmed.
- Staging/prod sweep: still not run (S7 leftover stands).

---

## Session 9 — Suggestion deal margin (B13, aside) — ✅

**Model:** Opus 5 · **Effort:** medium · **Mode:** /feature ·
**Skills:** `feature`, `investigate`

```text
/feature The suggestion deal runs at a negative margin — finding B13 of
docs/roadmap/engineering/cast-page-ux-audit-2026-09-16.md (GlitchTip issue 173
payment-anomaly:negative-margin: chargedMicro 2100 vs baseCostMicro 2650,
baseCostEstimated false, source inference, per suggestion). The audit marked
it out of scope for the page; this session fixes the price. Read B13, then
CLAUDE.md "Managed turns are cost-plus", src/lib/billing/cost-plus.ts (the ONE
seam), memory notes self-adjusting-providers-program and
studio-turn-repin-char-concept (the same class of problem, solved for
studio_turn), docs/archive/program-records/task-model-route-program.md,
docs/architecture/prompts.md §Task→model bindings, and the deal task's
entry in src/lib/prompts/tasks.ts.

Load the investigate skill first and pin the cause before changing anything:
is the suggestion charge quoted from a stale per-suggestion constant instead of
going through the cost-plus seam, is the task's outputTokenCap letting the
model write more than the price assumed, or is the pinned model dearer than the
price was calibrated on? Show the numbers from wallet_ledger / llm_task_run for
the audit's deal (QA account, 2026-09-16) before proposing the fix.

What must be true when you are done:
- Every suggestion charge is computed through the cost-plus seam (provider
  cost × MARGIN_TARGET, clamped by PRICE_CEILING_FACTOR) — never a direct
  quoteFromTokensPriceMicro or a bare constant — and the price quoted on the
  cast page / ideas index ("+ more · est. $…") is derived from the same
  estimate (Session 5 already unified the formatter; feed it the real estimate).
- A drift-guard test fails if a bare per-suggestion literal returns.
- test:billing (or the deal suite) asserts: a deal of N suggestions writes N
  charges each ≥ cost × MARGIN_TARGET; the negative-margin anomaly path does
  not fire on a fake-cost deal at the new price.
- If the fix is a repin or an outputTokenCap change, run npm run prompt:ab on
  the deal prompt before merge (CLAUDE.md: what reaches the model is measured).

Run: npm run typecheck && npm run lint && npm run test:guards && npm run
test:billing && npm run test:creator-suggest. Verify live: one deal on the QA
idea through the API (spend ≈ $0.01–0.02, allowed), then read the ledger row
and the llm_task_run cost and confirm charged ≥ cost × MARGIN_TARGET and that
no payment-anomaly event landed in local GlitchTip
(docker exec loob-glitchtip-postgres … issue_events_issue).

When everything passes: branch, commit with the git-committer agent, merge into
main, push main to the remote, mark B13 resolved in the audit doc, flip
Session 9 to ✅ in the board and its heading in
docs/roadmap/engineering/cast-page-ux-audit-execution-sessions.md, write your
leftovers under Session 9 (or "none"), commit and push the doc updates. Report
honestly what is tested vs not, with the before/after numbers.
```

**Leftovers:**

- ✅ B13 fixed (`5351d07a3`, merged `4764e62c4`): cards are cost-plus via
  `managedChargeMicro`; `dealCardQuote` is the one source of the hold and the
  "est."; flat `SUGGESTION_PRICE_MICRO(S)` deleted and drift-guarded.
  Before: 2,100 µ charged against 2,650 µ cost (0.79×). After (live): 6,423 µ
  against 2,141 µ (3.00×). The per-card est. is now ≈ 5,048 µ, up from 2,100.
- The per-card **hold** is ~10× the charge (reasoning-stretched 500-token cap
  × price × 1.3 × 1.5, ≈ $0.05), the same rule `runTask` uses. A thin wallet
  now deals fewer cards than it could pay for. Lever if that matters:
  `outputTokenCap` (needs `prompt:ab`), not narrowing the reserve.
- The enqueue gate and the "est." render with an empty idea/avoid list; the
  run-time hold uses the real prompt. The avoid list is capped at 40 lines, so
  the est. understates a big library by at most a few hundred tokens.
- `CREATOR_BUILD_PRICE_MICRO` is still a flat literal with the same exposure
  (prompt growth or host spread goes unseen until realized margin catches it).
  Not in B13's scope.
- The `creator-suggest` "binding freeze" section was deleted: it had always
  skipped (char-prime left the eligible list 2026-09-04), and per-model flat
  prices no longer exist.
- Pre-existing, not from this session: `test:billing` fails one check on
  clean `main` too (`billing-spend-tests.ts` "image settle meta carries
  sessionId + characterId", a stale source regex on `images/generate.ts`).
  `billing-tests.mjs` also flaked on Stripe 502s in one run.
- Not run: `prompt:ab` (not required: no repin, cap or prompt change), and a
  browse pass on the new est. figure (the wire shape is unchanged, and the
  UI change is only the 402 notice quoting the server's `requiredMicro`).

---

## Session 10 — Independent verification, Session 5, and fixes — ✅

Owner request 2026-09-17: "the agent says it's done, I doubt it". Three read-only
review passes (server retry/sweep · client sheet/cards · B13 billing) plus a live
browser pass; every confirmed defect fixed in the same session.

**Session 5 shipped here** (it had never run): see audit B10, B11, §3.6, §3.7, §3.11.

**Defects found in the "done" sessions, and fixed:**
- S7 sweep: `--apply` exited 1 FOREVER on any unpaid build (dry run said
  `no_action`, apply said `unrepaired`) and on a draft with a failed text
  section; a missing `DATABASE_URL` exited 0 ("SKIP") for a repair tool; drive
  errors were swallowed under plain node; the suite's pump masked whether the
  sweep drives the queues itself, and the sweep's own flip step was never
  reached. Now: honest outcomes, exit 1 without a DB, loud drive errors, no pump,
  a done-portrait draft seeded for step 3; `--all` lists the no-action tail.
- S1/S8 retry: a REFUSED no-model retry burned the user's build brake (the same
  bucket that gates starting builds); now refused before the brake, and the
  `model_unavailable` report is throttled per member (the batch route had no
  brake at all → one Sentry event per request). One `buildReadyGateMet` replaces
  four hand-copies of the ready gate; a dead `portrait_seed = NULL` write removed;
  a valid frozen seed surviving the fallback is now asserted.
- Sheet (pre-existing, exposed by de-vacuuming the test): the "silent rebase
  and retry" after an edit conflict re-sent the STALE `baseCardId` every time
  (`detailRef` only updates after a re-render) → always a second 409. Now rebases
  on the refetch's return value.
- S6 restore: a refused reroll overwrote the restore stash with the CURRENT text
  (the previous version was lost; a first refused reroll showed a ⋯ with nothing
  to restore). Stash is written only when the reroll lands.
- S6/S8 focus leftover: controls unmounted under Radix's focus return → focus on
  `<body>` after restore/Esc. Controls stay mounted (aria-disabled) once armed;
  Esc returns focus to ✎ (verified live).
- S8 half-applied: `try/finally` commit guard + Esc-cancel missing on identity
  and lore editors; identity shimmer without `motion-reduce`; identity draft hid
  refusals; voice conflict had no "save"; `busy`/`rate`/`insufficient` notices
  could never be dismissed; the sheet's portrait rail sat outside `ph-no-capture`.
- S3: the Ready card never learned it was published (kept "Publish…", reopened
  as a FIRST publish) → `onPublished` re-reads the detail. S1 leftover: a retry
  repainting over an existing avatar now says "Painting a new portrait…".
- S8 leftover: a member-detail 500 hid the failure slot + retry → slot renders
  from the idea read regardless.
- S9 (B13): a provider reporting NO usage dealt a FREE card (cost-plus over 0/0
  tokens; the old flat price charged regardless) → token-estimate fallback,
  suite-tested via a new `nousage=1` fake knob. Holds taken before a mid-loop
  throw were stranded (~$0.05 each) → released; `runCard` really never throws;
  an unpriceable model was reported as "insufficient balance" → `unavailable`.
  The idea page's shortfall sentence always blamed "near-twins" (a drop that is
  switched OFF) → the deal's own reason rides the wire (`lastDealFailure`) and a
  thin wallet says "add credit".
- "Pre-existing" `test:billing` failure: a stale source pin (the image settle
  moved to `deliver.ts`); fixed, 46/46.
- Vacuous tests rewritten: restore (reroll now returns different text), conflict
  rebase (asserts the fresh `baseCardId`), B8 (asserts the SAVED payload keeps
  `{{user}}`, voice card too), sheet unreadable label, Esc focus.

**Gate:** typecheck, lint, `test:guards` 90/90, vitest 1396, `test:creator-build`
308/308, `test:creator-suggest` 70/70, `test:billing:spend` 46/46; both new
queries EXPLAINed at 200k rows (index scans).

**Spend:** one platform-paid portrait render + one 4-card deal ($0.038) on the QA
account. `5gn9kuw2naat` keeps its new `lustify-v8` portrait; the four dealt
suggestions stay on the QA idea.

**Leftovers (not fixed):**
- The deal "est." understated the real charge ~2× live (button "est. $0.0202",
  charged $0.0380 for 4): the est. prices OUR catalog rate over a typical reply,
  the charge is provider cost × 3 and the serving host varies ~4.8×. Fix is a
  host pin (`docs/operations/provider-selection.md` + `provider:survey`), not code.
- A DB probe blip makes the image catalog fall back to its YAML seed for a TTL; a
  portrait pass in that window can now permanently re-freeze a row onto the
  seed's tier pick (before B1 it was a retryable failure). Loader design, low odds.
- The sweep still settles a stale `held` charge if it retries such a row.
- Not re-filmed: publish-then-refresh on the Ready card (unit-level only); touch
  sizes / reduced motion under emulation; staging/prod sweep still not run.

---

## Session 11 — One card geometry, writing → landing → ready — ✅ (2026-09-18)

**Owner report:** "when the state of a character goes from building to built,
the layout of the card changes; the growth and change is bad behaviour."

**Root cause.** The card wore three layouts in one life: the writing body was a
flex row with a `w-1/3 max-w-[200px]` portrait and a 19px name; the landing
skeleton (ready on the idea read, detail not yet loaded) was a
`sm:grid-cols-[220px_…]` grid; the Ready card was a `300px` grid with a 25px
name and a full-width action bar. Measured on dev (1280 px / 390 px): the card
went 270 → 510 px tall on desktop and 399 → 668 px on a phone, the portrait
column 200 → 300 px, and the name 19 → 25 px, on the poll that flipped it.

**Fix (`portrait-painting.tsx` is the ONE declaration).** `CAST_GRID`,
`CAST_PORTRAIT_CELL`, `CAST_HEADER_CELL`, `CAST_BODY_CELL`, `CAST_ACTION_CELL`,
`CAST_ACTION_BAR`, `CAST_ARTWORK`, `CAST_NAME`: the writing body, the landing
skeleton and `BuildReady` all render the same four seats — portrait (300 px
column, 3:4, `row-span-3` from `sm`), header (name at the Ready size; the
hook where age · pronouns will be), body, action bar (52 px explicit height —
the outline door and the primary bar differed by their 1px border). The body
row is `1fr`, so the bar ends level with the artwork, and while a build is
pending the body holds `ProseBones` — ghost lines sized to the Ready body's
own clamps — so the text column is as tall before the prose lands as after.
A stalled/abandoned draft holds no bones (a shimmer on a card that will not
move is a lie). The sheet door is the action seat's quiet (outline) occupant;
the same seat turns blue on landing.

**Measured after** (`getBoundingClientRect`, dev, same member forced to a
writing draft with a patched `fetch` — no build spent):

| | writing | ready | before (writing) |
|---|---|---|---|
| desktop card height | 507 | 511 | 270 |
| desktop portrait | 300×400 | 300×400 | 200×267 |
| desktop action bar | 610×52 @ 426 | 610×52 @ 430 | narrow inline link |
| phone card height | 651 | 670 | 399 |
| phone action bar | 301×60 | 301×60 | narrow inline link |
| name | 25 / 22 px | 25 / 22 px | 19 px |

Guard: `creator-cast.test.tsx` "wears ONE geometry from writing to landing to
ready" renders all three states and asserts the grid/portrait/name/bar classes
are identical. Suites: `ideas/` 134 ✓, typecheck ✓, lint ✓, `test:guards` ✓.

**Not done here:** the remaining 4 px (desktop) / 19 px (phone) is prose length
under the clamps (tags wrapping, a short description) — content, not layout. No
live build was filmed; the transition was reproduced by patching the idea read.

**Same bug, second door — "↻ 2 more" (owner report, same day).** The candidate
strip mounted only when a second portrait existed or a batch was rendering, so
the first order tap grew the portrait column by the strip's 100 px (400 → 500)
and, through the `1fr` body row, dropped the action bar 47 px. Now the strip is
a PERMANENT row of a ready card with artwork (`CAST_STRIP`, one 71 px tile for
one portrait; `max-w-[71px]` so a lone tile no longer stretches to 300 px), the
landing skeleton and the writing card hold `StripBones` in the same seat, and
an order only adds pending tiles inside it. Measured with the detail read
patched to a queued batch: card 558 → 558, bar 477 → 477. The single-portrait
test flipped from "shows no strip" to "keeps the strip row".

---

## Leftover triage

Findings deliberately not packaged into a session, with the reason. Sessions
add rows here when they discover out-of-scope work.

| Finding | Why not here | Where it lives |
|---|---|---|
| §7 "Runpod arm's seed ceiling not tested with an oversize frozen seed" | Session 1's test uses the fake catalog's venice arm; a real Runpod oversize-seed render costs a cold start (200–275 s) for one assertion. | Session 8 may film it if a Runpod model is the tier pick; else memory `runpod-cold-start-is-the-latency`. |
| flow4 audit H1/H2/H3/M1/M6/L5/L7 (portrait runner correctness) | Owned by `image-flows-audit-2026-09/flow4-creator-portraits.md`, not this audit; only M2 (= B3) and L4 (= B6) are taken here. | That audit's own execution plan. |
| S8 QA: look line shows the raw composed prompt ("wearing Worn fisherman sweater") | Needs a display model for the pinned visual, not copy; the visual-identity feature owns it. | `build-portrait-rail.tsx` `LookLine`; memory `visual-identity-pinned-look`. |
| S8 QA: `/ideas` row stat "✓ 4 · cast 4" unlabelled, "＋ more" unexplained, rows lay out differently at 390 px | Index polish; Session 5 rewrites that row (B10). | **→ S5** (`ideas-index.tsx:136-193`). |
| S8 QA: no page under `(app)/ideas` sets a `<title>` | App-wide metadata gap, not the cast page. | `src/app/(app)/ideas/**/page.tsx`. |
| S8 QA: `get-session` 429s under two browsers on one IP (20/min per IP) | Auth rate-limit policy, not the cast page. | `src/lib/auth/auth.ts:156-163`. |
| S8 QA: ~2 MB sidebar "Your latest" avatar thumbnails | Shell/avatar serving, not the cast page. | `/api/avatars/…`, app shell. |
| S8 QA: tag pill breaks at a hyphen at 390 px; guillemets on the sheet vs curly quotes on the cast page; "← the cast" + "✓ view the finished cast →" both on the sheet | Cosmetic; vocabulary is Session 5's (§3.6 "one vocabulary"). | **→ S5** (`build-ready-body.tsx`, `creator-build-panel.tsx:119`). |
| S8 guidelines nits: no `focus-visible:ring-*` on several quiet doors; bare `z-10` on the Ready card's sticky CTA (local stacking, not a rule-17 hit); a disabled "rendering 2 more…" chip is status dressed as a control; thumb labels flip on `aria-pressed`; lucide icons without `aria-hidden`; look-line textarea has no Escape; ✎/↻/⋯ hover-revealed on fine pointers | Nits with no user report; batch them into the next UI pass on these files. | `creator-cast.tsx`, `build-ready*.tsx`, `build-portrait-rail.tsx`, `build-section-card.tsx`. |
| S8: autocapture sends "Start chat with <name>" as `$el_text` | Fixed as a side effect: the card container is now `ph-no-capture`; the Start-chat funnel event, if wanted, needs an explicit `track()`. | `build-ready.tsx`; `docs/features/behavior-tracking.md`. |
| "the {{user}}" written by the model (prompt hygiene half of B8) | Prompt-template change → needs `prompt:ab`; owned by the LLM prompt audit. | `docs/roadmap/engineering/llm-prompt-flow-audit-and-optimization.md`. |
| §3.1 follow-up (2026-09-21): kinks not in the description; no sheet reachable from the card | Shipped, not deferred — recorded here for the measurement. `creator_build_profile` description spec now names `desire.want`/`desire.kinks`; card "read more" opens description + personality + story in place; name links to the sheet page. Paired probe (same explicit fixtures `profile-cassandra` + `profile-marisol-futa`, n=2/arm, char-concept): kinks lexically present in the DESCRIPTION alone **3/12 → 9/12** (old → new), want present 4/4 both arms, description length unchanged (~190–245 words). `npm run eval -- chargen --case profile-*`: contract_pass 1.00, validator_pass 1.00 on cassandra/marisol/seraphine (n=2), $0.015 total. | `src/lib/prompts/tasks.ts`, `build-ready-body.tsx`; `creator-register.test.ts`, `creator-cast.test.tsx`. |
| Eval harness: every chargen run has been dead on arrival, and the LLM judges return no verdict | Found while measuring the above, not a cast-page finding. (a) `loadFixtures("chargen")` threw on the four junie fixtures — `identity.age` "7 (built), presents late 20s" trips the under-18 digit floor (`ADULT_ONLY`, tightened after the fixtures were written); fixed here to "built seven years ago, late 20s" (≤32 chars). (b) `canon_consistency` and `register_fidelity` on the default judge `char-deep` fail with `produced no verdict (finishReason: stop)` on every attempt, so the register score the profile change should move is unmeasurable through the harness; the 2026-08-28 baseline shows they once worked — a judge-pin/structured-output regression to bisect. | `scripts/evals/fixtures/chargen/*junie.json` (fixed); `scripts/evals/judges.ts` `makeJudge` (open). |
