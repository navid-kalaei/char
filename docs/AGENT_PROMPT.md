# AGENT_PROMPT.md — implement the hi-fi designs in the loob codebase

Copy everything below into your coding agent, with the `design_handoff_hifi/` folder available in or next to the repo.

---

You are implementing a visual redesign of this Next.js app (Tailwind v4 + shadcn, the "Char" product). The target designs live in `design_handoff_hifi/` — nine standalone HTML documents plus `README.md`. Read `design_handoff_hifi/README.md` FIRST; it defines the file map, design tokens, and color semantics. Then open each `*.dc.html` in a browser (keep the folder together — they need `support.js` and `assets/`) and read its source: every frame is plain inline-styled HTML, so exact values (hsl tokens, spacing, radii, font sizes) can be lifted directly from it.

## Ground rules

1. **Functionality is already correct; visuals are not.** The designs were built to match the app's existing flows and data 1:1. Do not invent, remove, or reorder functionality unless a design's annotation explicitly says so (e.g. Nav doc: "Clear messages is REMOVED"). When a mock and its monospace annotation caption disagree, the caption wins. When a design conflicts with a real technical constraint, keep the behavior, match the look, and leave a `// DESIGN-DEVIATION:` comment explaining why.
2. **Tokens, never hex.** Every color in the mocks maps to an existing CSS var in `src/app/globals.css` (`.dark` block): bg `222 24% 7%`→`bg-background`, `222 22% 10%`→`bg-card`, `222 18% 14%`→`bg-secondary`/`bg-muted`, `222 18% 18%`→`bg-accent`/`border-border`, `217 91% 60%`→`primary`, `220 9% 64%`→`muted-foreground`, `34 92% 62%`→`--chat-quote`, sidebar `222 24% 6%`→`--sidebar`. New semantic colors that appear repeatedly (remix violet ~`265 60-75%`, success green ~`145 55%`, gold favorite ~`45 90% 60%`) should be added as tokens in globals.css once, then used via classes — never inline literals.
3. **Color semantics are law** (README §Color semantics): one blue primary action per surface; amber = irreversibility/pending; red only at the destructive/severe moment; green = success/money/"not charged"; violet = remix + AI wand; gold square ☆ = private favorite vs round blue ♥ public reaction (never adjacent).
4. **Reuse existing components.** `src/components/ui/*` (Button, Card, Modal, Avatar…), `src/components/community/*` (reaction-bar, attribution-chip, irreversibility-modal, comments, tombstone, share-sheet, remix-badge…), `src/components/discover/*`, lucide icons. Restyle them to match the mocks rather than forking new components. The mocks deliberately reuse the same primitives across all nine docs — your code should too.
5. **Placeholder content stays out.** Art in `assets/` is mock-only; real data supplies avatars/images. Model names, prices, counts, and story copy in the mocks are placeholders — bind to live data. Reaction glyphs (♥ ✧ ★ ✿ ♪ ☾ ✦) are placeholder art per the design; implement the closed 7-set with these glyphs for now behind one constant.
6. **Interaction specs to honor everywhere:** ≥44px mobile targets; publish/destructive CTAs render disabled (muted) until the agree checkbox is checked; sticky primary CTAs (character page Start-chat bar, mobile Save bars); empty states are single teaching cards with one action, never skeleton runs; tombstones keep their slot in lists.

## Order of work (dependency-sorted; one PR-sized change each)

1. **Tokens + primitives** — add the new semantic tokens; restyle the Community primitives (`Community Hi-Fi.dc.html`): attribution chip, reaction bar, irreversibility modal template, tombstone/report, comments. Everything else consumes these.
2. **Nav shell** (`Nav Hi-Fi.dc.html`) — sidebar + mobile tabs per its README-style spec and the IMPLEMENTATION SPEC block at the bottom of the doc (behavioral contracts — read verbatim). Targets `src/components/app-nav.tsx`, `src/app/(app)/layout.tsx`.
3. **Chat page** (Nav doc frames 4a-4f, 5b) — message treatment (open prose + amber dialogue for the character, pill for the user), memory drawer revision (4e/4f), gallery panel (10a-10c, 11a-11b). Targets `src/app/chat/chat-room.tsx`, `message-content.tsx`, `memory-drawer.tsx`.
4. **Character page** (`Character Page Hi-Fi.dc.html`) — the anchor surface; hero/gallery/chats/highlights/versions/lineage/comments, states, lightbox, image publish modal, remix gate, remix badge + stacking.
5. **Publishing flows** (`Chat Publishing Hi-Fi.dc.html`, `Persona Publishing Hi-Fi.dc.html`) — modals, read-only story page, fork flow, owner states, persona page + update offers. Targets `src/components/community/*-publish-flow.tsx`, `fork-chat.tsx`, `(public)/s|p` routes.
6. **Identity** (`Profile and Handle Hi-Fi.dc.html`) — handle step (onboarding), /u/[handle] visitor+own, tabs, share sheet.
7. **Retention surfaces** (`Retention Surfaces Hi-Fi.dc.html`) — Stills gallery + lightbox, favorites, notifications inbox, tag browse, OG cards (safe + blurred 18+).
8. **Image studio** (`Image Generation Studio Hi-Fi.dc.html`) — studio, wand states, money states (failed/refused = refunded and SAY so), private library, inline avatar modal. Targets `src/components/images/*`.
9. **Admin moderation** (`Moderation Queue Hi-Fi.dc.html`) — desktop-only, inside /admin; queue, detail, blast-radius confirms, audit log.

## Working method per step

- Diff the mock against the current screen side by side; enumerate deltas (layout, spacing, color, copy, states) before coding.
- Implement desktop + mobile + every state shown for that surface (empty, error, gated, signed-out, tombstoned) — states are half the design.
- After each step, verify: no hard-coded hex; active/hover states use `transition-colors`; pathname-prefix active matching in nav; keyboard/Esc handling on modals and lightboxes; existing tests still pass (`scripts/` has per-feature test suites — run the relevant ones).
- Keep a running `DESIGN_IMPLEMENTATION.md` log: per surface — done / deviations / open questions for the designer.

Do not batch multiple steps into one changeset. Start with step 1 and report the delta list for step 2 before touching it.
