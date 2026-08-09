# AGENT_PROMPT.md — implement the image-lightbox redesign in the loob codebase

Copy everything below into your coding agent, with `design_handoff_lightbox/` available in or next to the repo.

---

You are redesigning the published-image lightbox (`/c/[id]?img=…`) in this Next.js app (Tailwind v4 + shadcn, the "Char" product). The target designs live in `design_handoff_lightbox/`. Read its `README.md` FIRST — it maps every frame, state, and existing component. Then open `Image Lightbox Hi-Fi.dc.html` in a browser (keep the folder together) and read its source: every frame is inline-styled HTML, so exact values can be lifted directly.

## Ground rules

1. **Restyle, don't rearchitect.** The lightbox is the `ImageLightbox` function in `src/app/(public)/c/[id]/[[...slug]]/page.tsx`. It stays a server-rendered VIEW of the character page keyed by `?img=` — no new route, no client-side overlay library. Keep `LightboxKeys`, sibling prev/next logic, view counting, and the tombstone branch exactly as they are.
2. **Reuse the shared components** — `FavoriteStar`, `ShareSheet`, `ReportMenu`, `ReactionBar`, `Comments`, `AttributionChip`, `TagChip`, `ImageHideToggle`, `DeletePublishedImage`. This change moves and restyles their mounts; it does not fork them.
3. **Tokens, never hex.** Colors map to CSS vars in `src/app/globals.css` (`.dark`): stage `222 24% 4%`→`bg-sidebar` (or the darkest plane token), bg `222 24% 7%`→`bg-background`, `222 22% 10%`→`bg-card`, `222 18% 14%`→`bg-secondary`/`border-border`, `217 91% 60%`→`primary`, `220 9% 64%`→`muted-foreground`.
4. **The layout contract (desktop, frame 1b):** the lightbox view fills the viewport — no `max-w-5xl` shell, no bordered card. Art carries ZERO chrome: no pills or buttons overlap it. ✕ top-left and ‹ › float on the backdrop; counter · views · 18+ · ☆ ↗ ⋯ live in a 46px stage footer; the 300px rail is funnel header (pinned) → byline row → reaction row → comments (all remaining height, composer pinned). One blue primary on the surface: **Start chat**.
5. **⋯ menu owns management:** Download · Report (hidden for the publisher) · Hide from this page (character creator) · Delete (publisher; red only on the confirm step). Delete the current inline manage row. Keep ☆ (private save) and ♥ (public reaction) never adjacent — ☆ is in the stage footer, ♥ in the rail.
6. **Mobile (frames 2a/2b, `max-lg`):** full-bleed art; top scrim with ✕ / counter+18+ pill / ☆ ⋯; swipe pages, swipe-down dismisses; bottom sheet peeks with funnel + reactions and drags up to reveal comments with pinned composer; tap art → peek; sheet position persists while paging. ≥44px targets. Sheet is `bg-card` — no white surfaces.
7. **Captions are law.** The monospace annotations beside each frame are the behavioral spec; when mock and caption disagree, the caption wins.
8. **Placeholder content stays out.** `assets/` art, "Amara Sterling", @mika, counts (4/23, 88, 12, 9, 1.2k) are mocks — bind to live data.

## Order of work (one PR-sized change each)

1. **Desktop stage + footer** — full-viewport layout, chrome off the art, stage footer with counter/views/18+/☆ ↗ ⋯, ⋯ menu consolidation.
2. **Desktop rail** — pinned funnel header, byline + reaction rows, comments filling remaining height with pinned composer.
3. **Mobile viewer + bottom sheet** — scrim, swipe paging (touch), sheet peek/expanded states.
4. **States pass** — tombstone, hidden note, publisher/creator/visitor menus, signed-out returnTo paths.

## Working method per step

- Diff the mock against the current `ImageLightbox`; enumerate deltas (layout, spacing, color, copy, states) before coding.
- Verify after each step: no hard-coded hsl/hex; Esc/arrow keys still page via `LightboxKeys`; `?img=` URLs still resolve, share, and canonicalize; existing tests pass.
- Keep a running `DESIGN_IMPLEMENTATION.md` log: done / deviations / open questions.

Start with step 1 and report the delta list for step 2 before touching it.
