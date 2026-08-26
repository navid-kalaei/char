# Hi-fi design implementation — session prompt pack

This document turns `docs/design_handoff_hifi/` (nine hi-fi design docs) + `docs/archive/design/agent-prompt-hifi-rollout.md`
into **11 self-contained prompts**, each sized for one isolated Claude Code session and one
PR-sized commit. Run them **in order** — prompt 1 creates the tokens and primitives everything
else consumes. Each session ends committed, so the next session starts from real state.

## How to run each session

1. Fresh session in the repo root (`/clear` or a new terminal).
2. Set the model and effort listed for the prompt: `/model <model>` then `/effort <level>`.
3. If the prompt says **plan mode**, start the message with the plan-mode toggle (Shift+Tab
   twice) so the session proposes an approach before editing.
4. Paste the **Common preamble** below, then the prompt.
5. Review the final report + `docs/archive/design/design-implementation-log.md` entry before starting the next one.

### Which "command" to use — the honest mapping

There is no `/goal` or `/plan` slash command in this setup. What exists and what I recommend:

| Mechanism | What it is | When to use here |
|---|---|---|
| **`/feature`** (project skill) | The definition-of-done playbook. It auto-triggers on any feature/component change, so every prompt below effectively runs under it. | Always — no need to type it; it's automatic. |
| **Plan mode** (built-in, Shift+Tab) | Session proposes a plan, you approve before edits. | Prompts 2, 3, 4 — the three surfaces with real behavioral changes and multi-mount traps. |
| **Plain prompt** | Just paste and go. | Everything else — the work is well-specified by the design doc; a plan round-trip adds no safety. |

### Session settings summary

| # | Surface | Model | Effort | Plan mode | Status |
|---|---|---|---|---|---|
| 1 | Tokens + community primitives | Sonnet 5 | high | no | ✅ done |
| 2 | Nav shell (sidebar + mobile tabs) | Opus 5 | high | **yes** | ✅ done |
| 2.5 | Close step 2's gaps (states that never rendered) | Opus 5 | high | no | ✅ done |
| 3 | Chat page (messages, drawer, gallery) | Fable 5 | xhigh | **yes** | ✅ done |
| 4 | Character page `/c/[id]` | Fable 5 | xhigh | **yes** | ✅ done |
| 5 | Chat publishing + story page | Opus 5 | high | no | ✅ done |
| 6 | Persona publishing + `/p/[id]` | Opus 5 | high | no | ✅ done |
| 7 | Identity: handle + `/u/[handle]` | Sonnet 5 | high | no | ✅ done |
| 8 | Retention: gallery, favorites, inbox, tags, OG | Sonnet 5 | high | no | ✅ done |
| 9 | Image studio + money states | Opus 5 | high | no | ✅ done |
| 10 | Admin moderation queue | Sonnet 5 | high | no | ✅ done |
| 11 | Final verification sweep | Opus 5 | high | no | ✅ done |

Status source: `docs/archive/design/design-implementation-log.md` — mark a step done here only once its
section lands there. (Step 1.5, a follow-up to step 1, is also logged and done.)

Rationale: Fable 5 xhigh only where ambiguity × blast radius is highest (chat is the most
behavioral surface; the character page is the anchor everything links to). Opus high where flows
have money/irreversibility semantics. Sonnet high for well-specified restyles — the design doc
supplies exact values, so the work is careful transcription, not judgment.

---

## Common preamble (paste at the top of EVERY session)

```text
You are implementing one step of a visual redesign that makes this app exactly match the hi-fi
designs in docs/design_handoff_hifi/. Read docs/design_handoff_hifi/README.md first — file map,
design tokens, color semantics. Then read docs/archive/design/design-implementation-log.md (the running per-step
log) — earlier steps record deviations, open questions and primitives you are expected to
consume rather than rediscover; if a logged deviation or open question belongs to YOUR surface,
resolve it in this step and say so. The design docs are standalone HTML: read the .dc.html SOURCE to
lift exact values (hsl, spacing, radii, font sizes), and open it in a browser via the /browse
skill at file:///Users/navid/typescript/loob/docs/design_handoff_hifi/<file> to see frames
rendered (the folder needs its sibling support.js and assets/ — the art is gitignored but is
present on this machine; frames render as empty tiles if it ever goes missing).

Ground rules (from docs/archive/design/agent-prompt-hifi-rollout.md — binding):
- Functionality is already correct; only visuals change. Never invent/remove/reorder behavior
  unless a design annotation explicitly says so. Monospace captions under frames are
  requirements and WIN over the mock pixels. If a design conflicts with a real technical
  constraint, keep the behavior, match the look, leave a `// DESIGN-DEVIATION:` comment.
- Tokens, never hex. Every color maps to a CSS var in src/app/globals.css. New semantic colors
  are added as tokens once (both :root and .dark blocks), then used via classes.
- Color semantics are law (README §Color semantics): one blue primary action per surface;
  amber = irreversibility/pending; red ONLY at the destructive/severe moment; green =
  success/money/"not charged"; violet = remix + AI wand; gold square ☆ private favorite vs
  round blue ♥ public reaction, never adjacent.
- Reuse and restyle existing components (src/components/ui/*, community/*, discover/*, lucide);
  never fork parallel copies.
- Mock art/copy/prices/counts are placeholders — bind to live data; never ship assets/.
- ≥44px mobile targets; publish/destructive CTAs disabled (muted) until agree-checkbox checked;
  sticky primary CTAs where shown; empty states = single teaching card with one action, never
  skeleton runs; tombstones keep their slot.

Working method:
1. Diff the mock against the current screen side by side and write out the full delta list
   (layout, spacing, color, copy, states) BEFORE editing any code.
2. Implement desktop + mobile + EVERY state shown (empty, error, gated, signed-out, tombstoned)
   — states are half the design.
3. Verify: npx tsc --noEmit, npm run lint, npm run test:guards, plus the suites named in the
   task. Then a /browse pass against a dev server: compare each changed screen to its design
   frame at desktop AND a ~390px mobile viewport, and exercise at least one error/empty state.
   Never touch a running `next dev` — confirm where it actually is with
   `ps aux | grep "next dev"` first: it is normally **:3001** (`next dev --webpack -p 3001`),
   and **:3000 on this machine belongs to a different project**, so probing 3000 for Char
   returns another app's JSON. If no server is up, boot your own on another port with an
   isolated NEXT_DIST_DIR. If new globals.css tokens don't show up, Turbopack is serving stale
   CSS — restart the server with a fresh dist dir, don't debug it.
   Signing in: don't drive the login form. POST /api/auth/sign-in/email with curl, take the
   `char.session_token` cookie from the response, and set it (plus `char_consent=1`, which
   dismisses the 18+ gate) inside ONE `browse chain` invocation per check — the browse daemon
   restarts on some heavy navigations and separate calls lose the session mid-pass. A throwaway
   dev account exists for this; if you don't have its password, sign one up once and say so in
   your report. Seeded database rows MUST be deleted afterwards, and the report must say what
   was seeded and prove it is gone.
4. Append a section to docs/archive/design/design-implementation-log.md (create if missing): surface — done /
   deviations (each with its DESIGN-DEVIATION rationale) / open questions for the designer.
5. Report honestly what was verified in the browser vs. only by tests/reading. Then commit the
   work (the git-committer agent) as one or few atomic commits. Do not push.
```

---

## Prompt 1 — Semantic tokens + community primitives ✅ DONE (2026-07-29)

**Model:** Sonnet 5 · **Effort:** high · plain prompt

```text
STEP 1 of the redesign: design tokens + the shared community primitives. Design doc:
docs/design_handoff_hifi/Community Hi-Fi.dc.html (plus README §Design tokens).

Scope:
1. Add the NEW semantic tokens to src/app/globals.css — remix violet (~265 60-75%), success
   green (~145 55%), gold favorite (~45 90% 60%) — in both the :root (derive a readable light
   variant) and .dark blocks, wired as Tailwind color vars like the existing --online /
   --chat-quote. Grep first to confirm they don't already exist under another name. Every place
   currently inlining these hues switches to the token.
2. Restyle the shared primitives to match the doc exactly: src/components/community/
   attribution-chip.tsx, reaction-bar.tsx (closed 7-glyph set ♥ ✧ ★ ✿ ♪ ☾ ✦ behind ONE
   constant), irreversibility-modal.tsx (amber ! header template), tombstone.tsx (dashed
   border + ⌀ + the four label variants), report-modal.tsx, comments.tsx + comment-forms.tsx,
   favorite-star.tsx (gold square ☆). Restyle in place — every later surface consumes these.

Do NOT touch page layouts yet — later steps own their surfaces. Verify per the preamble; the
/browse pass should check the primitives live on / (discover), a /c/[id] page, and /s/[id]
story page (reactions, comments, attribution, a tombstoned item if one exists — otherwise note
it as unverified). Run `npm test` for the component test files next to anything you touched.
```

## Prompt 2 — Nav shell: sidebar, rail, mobile tabs ✅ DONE (2026-07-29)

**Model:** Opus 5 · **Effort:** high · **plan mode**

```text
STEP 2 of the redesign: the navigation shell. Design doc:
docs/design_handoff_hifi/Nav Hi-Fi.dc.html — read its IMPLEMENTATION SPEC block at the bottom
verbatim; those behavioral contracts override anything inferred from the mock pixels.

Scope: desktop sidebar (224px, collapsible to 64px icon rail), grouping (daily use / WORKSHOP /
account), mobile bottom tabs + More sheet, active-state treatment (pathname-PREFIX matching),
Discord badge, Discover footer. Targets: src/components/app-nav.tsx and its three mounts —
src/app/(app)/layout.tsx, src/components/public-shell.tsx, src/app/chat/layout.tsx (forced
variant="rail"). CLAUDE.md warns the shell is mounted in THREE places — every change must land
consistently in all three; check each mount explicitly and say so in your report.

Behavioral deltas the spec authorizes (these are the ONLY behavior changes): the ⋯ chat menu
contents become exactly [Connection & model…, Edit character, Rename chat, Download chat
(.jsonl), Delete chat] — "Clear messages" is REMOVED including clearCurrent() and its confirm
in chat-menu.tsx; no back button on desktop chat; no message counts / "auto-saves" text in chat
headers. Chat page INTERNALS (messages, drawer, gallery) are step 3 — don't restyle them here.

Verify per the preamble. /browse must cover: signed-in (app) pages, a signed-out public page
(PublicHeader variant), the chat rail variant, mobile bottom tabs + More sheet at ~390px, and
active-state highlighting when navigating between sections. Run npm run test:client-cleanup and
npm run test:route-guard.
```

## Prompt 2.5 — Close step 2's gaps (states that never rendered) ✅ DONE (2026-07-29)

**Model:** Opus 5 · **Effort:** high · plain prompt

Why this exists: step 2's shell matched its frames, but three of its states could not be seen
because the dev database has no data for them, one possible bug was spotted and deferred, and
two cross-file numbers are unpinned. Each item below is small and has a pass criterion — the
point is to empty step 2's "unverified" list before the surface steps pile more on top.

```text
STEP 2.5 of the redesign: close the gaps step 2 left open. This is a VERIFY-AND-FIX session,
not a restyle — the nav shell already matches its frames, and re-litigating its layout is out
of scope. Design doc: docs/design_handoff_hifi/Nav Hi-Fi.dc.html (frames 2a, 2b, 4a, 4c).
Read the "Step 2" section of docs/archive/design/design-implementation-log.md FIRST — its Verification list names
exactly what went unverified, and your job is to turn every line of it into either "verified,
here is the evidence" or "cannot be verified, here is precisely why".

Five independent items, each with a pass criterion. A blocked item must not stop the others.

1. THE THREE NAV STATES THAT HAVE NEVER RENDERED, because this dev database has no data for
   them. For each: seed the minimum rows or env, render it, read the COMPUTED value back (not
   just "it looks right"), then delete what you seeded and prove the count is zero again.
   a. Gallery entry — gated by `galleryNavVisible()` (src/lib/community/gallery.ts: the
      CHAR_GALLERY launch flag AND a live-published-image volume threshold; read the real
      predicate, don't assume the number). PASS: the entry renders directly after Discover in
      the expanded sidebar, in the collapsed rail, and in the mobile More sheet; it lights while
      you stand on /gallery; and it disappears again once the gate is false.
   b. Discord online count — `getDiscordOnlineCount()` returns null here, so only the no-count
      branch has ever painted. Force a number. PASS: the expanded sidebar row shows the
      --online dot plus the count, the collapsed rail shows its corner dot, and the More sheet
      row reads "N online".
   c. Unread bell badge — seed notification rows for your user. PASS: the sidebar row shows the
      count pill, the rail shows the primary-coloured dot, the mobile header shows the numeric
      badge, and above nine it reads "9+". Check the badge BEFORE opening /inbox — that page
      marks everything read on render, which is also why the bell link is prefetch={false}.

2. THE DESKTOP PORTRAIT ART. In step 2's browser pass the chat page's left PortraitPanel
   rendered its scrim, name and tags but NO image, while the same avatarPath painted correctly
   in the mobile art header on the same machine. Decide whether that is a real bug or a
   screenshot-timing artifact of the fade-in. Start at src/components/fade-in-image.tsx (it
   recently took a fix for a cached image leaving the skeleton pulsing) and
   src/app/chat/[id]/chat-header.tsx. PASS: either a fix plus a screenshot showing the art, or a
   written explanation of why it was a false alarm. Do not restyle the panel — step 3 owns it.

3. OPEN QUESTION 10 — the chat rail's width. Frame 4a draws a 52px rail with a home icon; frame
   2a draws the collapsed sidebar at 64px with a compass. Step 2 shipped 64px on the reading
   that 4a is an abbreviated sketch and there should be ONE rail. Open both frames in the
   browser and settle it. PASS: question 10 is marked closed in DESIGN_IMPLEMENTATION.md with
   the reasoning, and if the answer is 52px, say so rather than implementing it — that is
   step 3's surface.

4. A DRIFT GUARD for the mobile tab bar vs its clearance. AppNav's fixed bottom bar and
   AppFooter's `max-lg` bottom padding are two literals in two files that MUST agree: if the bar
   grows past the clearance it covers the legal micro-footer, and nothing currently fails when
   someone changes one. Pin it the way this codebase pins cross-file constants (CLAUDE.md
   fragility rule 3 — derive one from the other, or add a drift-guard test that fails when the
   literals diverge). PASS: a test that goes red if you edit one side alone. Prove it by
   editing one side, watching it fail, and reverting.

5. COARSE-POINTER TARGETS. The `pointer-coarse:` 44px rules (step 1's reaction-picker sheet,
   step 2's More-sheet rows) have never been verified: headless Chromium cannot be put into
   (pointer: coarse) through the /browse tool allowlist. Either find a way to prove them, or add
   a jsdom assertion that the classes are present on the right elements. PASS: the item is
   recorded as closed-by-test in the log so later sessions stop re-listing it as unverified.

Constraints: no redesign. If you spot a mismatch against a frame, log it and fix it only when it
is a one-line class change; anything bigger belongs to the step that owns that surface. Do not
touch chat page internals (messages, drawer, gallery) — that is step 3.

Verify per the preamble, plus npm run test:client-cleanup and npm run test:route-guard. Append a
"Step 2.5" section to docs/archive/design/design-implementation-log.md that rewrites step 2's unverified list item
by item, and state plainly which of the five items you could not close. Commit; do not push.
```

## Prompt 3 — Chat page: message treatment, memory drawer, gallery ✅ DONE (2026-07-30)

**Model:** Fable 5 · **Effort:** xhigh · **plan mode**

```text
STEP 3 of the redesign: the chat page internals. Design doc: docs/design_handoff_hifi/Nav
Hi-Fi.dc.html, frames 4a–4f, 5b, 10a–10c, 11a–11b, and its IMPLEMENTATION SPEC block (binding
contracts: display-only character art, the character-sheet field allowlist, mobile lightbox,
swipe counter on LAST reply only with advance-past-newest = immediate new generation, desktop
hover action bar vs mobile long-press sheet with 44px targets, "Hide from story" label,
composer never locks, credit-notice rules).

Scope: message treatment (character = open prose + amber --chat-quote dialogue; user = pill),
the chat column layout (icon rail · portrait panel · chat column per the shipped chat-room
redesign), memory drawer REVISED per frames 4e/4f, gallery panel per 10a–10c/11a–11b, character
sheet + mobile full-image lightbox per the spec. Targets: src/app/chat/chat-room.tsx,
src/app/chat/[id]/* (chat-panel.tsx, message-row.tsx), src/components/message-content.tsx,
src/components/memory-drawer.tsx, and the gallery/lightbox components they use.

Two things earlier steps deliberately left for you. (1) The token sweep skipped these files:
src/app/chat/[id]/chat-credit-notice.tsx, chat-truncation-notice.tsx and chat-header.tsx (the
memory button's lore-error dot), plus src/components/memory-drawer.tsx, still use raw amber-*
palette classes where the --warning token now exists — convert them as part of this step, and
note that --warning (irreversibility/pending) is a DIFFERENT token from --chat-quote (dialogue
amber), even though their dark values coincide. (2) If step 2.5 left open question 10 (the chat
rail is 64px, matching frame 2a's collapsed sidebar, while frame 4a sketches 52px), close it
here — you own frames 4a-4f.

This is the most behavioral surface — where the spec and current behavior already agree, change
ONLY presentation. Enumerate the delta list per frame before coding, and split work into
reviewable chunks (messages → drawer → gallery → sheet).

Verify per the preamble. Run `npm test` (message-content.test.tsx, memory-drawer.test.tsx) and
the chat-related test:* suites in package.json (swipes, chat actions, client-cleanup). /browse:
a real chat with streaming reply, swipe counter advance, hover actions desktop, long-press
sheet + horizontal swipe at ~390px, memory drawer open/edit, gallery panel + lightbox
open/Esc/swipe-dismiss, and one error state (e.g. failed send banner).
```

## Prompt 4 — Character page `/c/[id]` ✅ DONE (2026-07-30)

**Model:** Fable 5 · **Effort:** xhigh · **plan mode**

```text
STEP 4 of the redesign: the character page — the anchor surface. Design doc:
docs/design_handoff_hifi/Character Page Hi-Fi.dc.html (largest doc; every frame + caption).

Scope: hero (sticky Start-chat bar), about, gallery, public chats, highlights, versions,
lineage & remixes, comments; every state (owner vs visitor, signed-out, tombstoned, empty
sections); lightbox; image publish modal; remix distinctness gate; remix badge + "+N variants"
stacking. Targets: src/app/(public)/c/[id]/[[...slug]]/page.tsx and the community components it
composes (remix-badge, publish-image, image-masonry/tile, comments, reaction-bar — already
restyled in step 1, so consume them; if a primitive needs a variant, extend it, don't fork).

Remember /c/[id] is public: PublicShell dual-state (signed-in shell vs logged-out header) must
both match the design. The lightbox here is a VIEW of the same published-image data as the
Stills gallery — restyle the shared component, not a page-local copy.

Verify per the preamble. Run npm run test:route-guard and the community/publish test:* suites
touching this page. /browse across user states (logged-out, signed-in non-owner, owner) at
desktop + ~390px: sticky Start-chat bar, gallery lightbox keyboard/Esc, image publish modal
agree-gate (CTA disabled until checked), remix gate, a tombstoned/empty section, comments.
```

## Prompt 5 — Chat publishing flow + story page ✅ DONE (2026-07-30)

**Model:** Opus 5 · **Effort:** high · plain prompt

```text
STEP 5 of the redesign: chat publishing. Design doc:
docs/design_handoff_hifi/Chat Publishing Hi-Fi.dc.html.

Scope: the publish flow (irreversibility modal — amber template from step 1, anonymous option,
persona gate), the read-only story page /s/[id], the fork flow, owner states (badges, manage,
tombstone confirm). Targets: src/components/community/character-publish-flow.tsx is NOT this —
the chat publish flow + fork-chat.tsx + src/app/(public)/s/* are. Publishing here is
one-publication-forever: the modal copy must carry that irreversibility exactly as the captions
state. No behavior changes — publish/fork logic, anonymity, and freeze semantics stay as
implemented; only visuals and copy move to match.

Verify per the preamble. Run the chat-publishing/fork test:* suites and npm run
test:route-guard. /browse: full publish flow (CTA disabled until agree checked), the published
story page signed-out AND signed-in, fork flow, owner manage + tombstone confirm, and one gated
state (persona gate or already-published).
```

## Prompt 6 — Persona publishing + `/p/[id]` ✅ DONE (2026-07-30)

**Model:** Opus 5 · **Effort:** high · plain prompt

```text
STEP 6 of the redesign: persona publishing. Design doc:
docs/design_handoff_hifi/Persona Publishing Hi-Fi.dc.html.

Scope: persona publish modal, the /p/[id] page (versions), "Use this persona" stateful CTA,
update offers (v2→v3 and the edited 3-way), tombstone + empty states. Targets:
src/components/community/persona-publish-flow.tsx, use-persona.tsx, src/app/(public)/p/*.
Version/update-offer logic stays as implemented — restyle the states the design shows and match
the captions' copy.

Verify per the preamble. Run the persona test:* suites and npm run test:route-guard. /browse:
publish modal agree-gate, /p/[id] signed-out and signed-in, the Use-persona CTA in each state
the design shows (not yet used / in use / update offered), and a tombstoned persona.
```

## Prompt 7 — Identity: handle step + `/u/[handle]` ✅ DONE (2026-07-30)

**Model:** Sonnet 5 · **Effort:** high · plain prompt

```text
STEP 7 of the redesign: identity surfaces. Design doc:
docs/design_handoff_hifi/Profile and Handle Hi-Fi.dc.html.

Scope: the onboarding handle step with ALL inline states (checking / available / taken /
invalid / network-failure — note src/app/onboarding/handle-form.tsx already models a failed
check as its own submittable state per fragility rule 13; keep that, style it), /u/[handle] in
visitor AND own modes, profile tabs, the share-sheet component (src/components/community/
share-sheet.tsx — shared; restyle once). Handle rules and the set-once semantics don't change.

Verify per the preamble. Run the handle/profile test:* suites. /browse: onboarding handle step
exercising available + taken + invalid inline states, /u/[handle] as visitor (signed-out) and
as the owner, each profile tab, share sheet open/copy.
```

## Prompt 8 — Retention surfaces: Stills, favorites, inbox, tags, OG ✅ DONE (2026-07-30)

**Model:** Sonnet 5 · **Effort:** high · plain prompt

```text
STEP 8 of the redesign: retention surfaces. Design doc:
docs/design_handoff_hifi/Retention Surfaces Hi-Fi.dc.html.

Scope: the "Stills" gallery (src/app/(public)/gallery + community/image-masonry/image-tile —
the lightbox is the same shared component as the character page's; restyle once), private ☆
favorites page (src/app/(app)/favorites, gold square from step 1, never adjacent to ♥),
notifications inbox (src/app/(app)/inbox — it marks itself read; don't change that), tag browse
(src/app/(public)/t/*), and the OG link-preview cards — safe + blurred 18+ variants — via the
ONE /og/[kind]/[id] route. Empty states are single teaching cards with one action.

Verify per the preamble. Run the gallery/favorites/inbox test:* suites and npm run
test:route-guard. /browse: Stills + lightbox, favorites with items and empty, inbox unread→read,
tag browse; for OG cards fetch the /og/[kind]/[id] image URLs directly and view both the safe
and blurred-18+ renders.
```

## Prompt 9 — Image Generation Studio + money states ✅ DONE (2026-07-30)

**Model:** Opus 5 · **Effort:** high · plain prompt

```text
STEP 9 of the redesign: the image studio. Design doc:
docs/design_handoff_hifi/Image Generation Studio Hi-Fi.dc.html.

Scope: studio screen, wand prompt states (violet ✨), the money states — insufficient balance
(amber), failed = NOT charged, refused = NOT charged, both saying so explicitly in green per
the captions — private library, and the inline avatar modal. Targets: src/components/images/*
(image-studio.tsx, image-library.tsx, avatar-generation-modal.tsx, image-states.tsx,
image-model-picker.tsx) and src/components/generate-wand.tsx. Billing/refund behavior is
already correct — this step changes what the states LOOK like and the exact copy; the
"you were not charged" line is a design requirement, keep it bound to the real refund outcome.

Verify per the preamble. Run `npm test` for image-studio.test.tsx + image-library.test.tsx and
the images test:* suites. For the /browse pass use the fake seam to exercise money states
without spending: CHAR_FAKE_IMAGE (and the refusal/failure variants documented in
docs/ or the env example) on your own dev server — capture insufficient / failed / refused /
success, the wand states, the private library, and the inline avatar modal.
```

## Prompt 10 — Admin moderation queue ✅ DONE (2026-07-30)

**Model:** Sonnet 5 · **Effort:** high · plain prompt

```text
STEP 10 of the redesign: the admin moderation queue — desktop-only internal tool. Design doc:
docs/design_handoff_hifi/Moderation Queue Hi-Fi.dc.html.

Scope: queue list, report detail, blast-radius confirms (red only at the destructive moment;
the confirm must state the cascade counts as the captions do), audit log. Targets:
src/app/(app)/admin/moderation/*. Admin gating (withAdmin/requireAdmin + 2FA) and the 7a
removal-cascade engine do not change — visuals and copy only. Desktop-only: no mobile work.

Verify per the preamble (skip the mobile viewport). Run npm run test:route-guard and the
moderation test:* suites. /browse as an admin (2FA-enrolled) against your own dev server:
queue with open reports, detail view, a blast-radius confirm (cancel it — don't execute a
removal against real data unless a seeded/test row exists), audit log. If no admin session or
seed data is available, say exactly which states went browser-unverified.
```

## Prompt 11 — Final verification sweep ✅ DONE (2026-07-30)

**Model:** Opus 5 · **Effort:** high · plain prompt

Outcome: three fixes — `/library`'s empty-state CTA row overflowed 390 px by 33 px (the only
horizontal-overflow defect in the app), the AI wand's insufficient-balance banner was neutral
where the pack assigns amber, and `/og/[kind]/[id]/route.tsx` exported `size`/`contentType`
(an `opengraph-image.tsx` convention that a Route Handler's generated types reject — a latent
TS2344). Open question 6 (decorative violet) closed; the rest are designer calls, carried
forward. One new open question: the studio shows two "out of credit" notices at once on a
zero-balance wallet. Full detail + the final status table: the "Final sweep" section of
`docs/archive/design/design-implementation-log.md`.

```text
FINAL STEP: verify the whole redesign, fix only what the sweep finds. Inputs:
docs/design_handoff_hifi/ (all nine docs), docs/archive/design/design-implementation-log.md (the per-step log —
re-check every recorded deviation and open question).

1. Static: npx tsc --noEmit, npm run lint, npm run test:guards, npm test, npm run
   test:route-guard. Grep src/ for hard-coded hex/hsl colors that should be tokens, and for
   assets/ leakage from the design pack.
2. Cross-surface consistency: the shared primitives (reaction bar, attribution chip,
   irreversibility modal, tombstone, share sheet, lightbox) must render identically on every
   surface that mounts them; the app shell must match across its three mounts; ☆ vs ♥ never
   adjacent; one blue primary per surface.
3. Run the /qa skill (or /browse systematically) across: discover, chat, character page,
   both publish flows, /u/[handle], gallery/favorites/inbox/tags, image studio, admin
   moderation — desktop + ~390px, including per-surface error/empty/gated states, keyboard/Esc
   on every modal and lightbox, and transition-colors on hover/active states.
4. Then run the /design-review skill for a designer's-eye pass on spacing/hierarchy drift.

Fix findings, re-verify, finish docs/archive/design/design-implementation-log.md with a final status table
(surface / matches design / deviations / unverified), and commit. Report honestly — list
anything that remains unverified or deliberately deviates.
```

---

## Notes

- **Order is a dependency chain**: 1 (tokens/primitives) → 2 (shell) → 3–10 (surfaces, any
  order after their primitives exist, but the listed order matches docs/archive/design/agent-prompt-hifi-rollout.md) → 11.
- **Never batch two prompts into one session** — the per-step delta-list + browse-verify loop is
  what keeps quality; a mega-session skips it under context pressure.
- **Browser state prerequisites**: prompts 4–10 need signed-in/owner/admin sessions in the
  /browse browser. Have test accounts ready (regular, owner-of-content, 2FA-enrolled admin);
  /setup-browser-cookies can import a real session if the dev-login path is awkward.
  - The reusable dev account (`nav-qa-step2@local.dev`) **cannot reach `/admin`**: granting
    `role='admin'` also demands 2FA, and an enrolled account's email sign-in returns a
    `twoFactorRedirect` instead of a session. Step 10's way through, reusable by prompt 11: seed
    a throwaway admin over HTTP and forge its TOTP the way `scripts/moderation-queue-tests.mjs`
    does (`/api/auth/two-factor/enable` → parse the `totpURI` → HMAC the code →
    `/api/auth/two-factor/verify-totp`), then read `char.session_token` off the jar. Delete the
    account afterwards.
  - Admin surfaces render under the **user's theme accent**, so `--primary` selection states are
    not literally blue (a female-themed admin gets pink). That is the app's convention, not
    drift — don't "fix" it in the sweep.
- **If a session stalls or a prompt proves too big**, split at the scope bullets — each bullet
  is independently shippable against the same design doc.
- **Browse-pass gotchas** (each of these cost the sweep real time; the whole programme is done,
  but these still apply to any future browse verification of this app):
  - **`/chat/[id]` takes the CHARACTER id (the lineage id), not the chat id.** `page.tsx` passes
    the segment straight through as `characterId`. Handing it a real chat id 404s, which reads
    like a broken page rather than a wrong URL.
  - **Never `wait --networkidle` on the chat page.** It holds a connection open, so idle never
    arrives, the 15 s wait expires, and the whole `browse chain` aborts — losing the session
    cookies set earlier in that chain. Wait on a selector instead.
  - **Warm a route with `curl` before pointing the browser at it.** A cold webpack compile takes
    5–80 s here, well past `goto`'s 15 s timeout; the resulting failure looks like a hung daemon.
  - **Headless Chromium paints stale compositor tiles.** Phantom UI shows up in screenshots —
    the sweep chased an avatar apparently overlapping the mobile Discover tab and a mangled
    sidebar account card, both of which were absent from the DOM. When a screenshot disagrees
    with `elementsFromPoint` / `getBoundingClientRect`, believe the DOM.
  - **A full-page screenshot displaces `position: fixed` elements**, so sticky CTAs and the
    mobile tab bar land mid-page. Use `screenshot --viewport` to judge anything fixed.
  - **Dismiss the Discord invite modal first** — it intercepts clicks on `/library`, so menus
    silently fail to open.
  - **The dev server rewrites `tsconfig.json`**, appending its `NEXT_DIST_DIR` type globs. That
    is how the OG route's latent TS2344 surfaced. Revert the file when you finish, and treat a
    new error there as real rather than as noise from the include.
