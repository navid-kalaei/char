# README — Image lightbox redesign (`/c/[id]?img=…`)

Redesign of the published-image lightbox on the public character page. Replaces the current boxed §04 lightbox (bordered card inside the page shell, chrome overlapping the art, 8-job rail).

## Files
- `Image Lightbox Hi-Fi.dc.html` — the target design, app dark tokens. Open in a browser (keep this folder together). All frames are inline-styled HTML; lift exact values from source.
- `Image Lightbox Wireframes.dc.html` — structure + the "what's broken today" diagnosis. Reference only.
- `assets/` — mock art; never ship.

## Frames
- **1b · Desktop** — split stage + rail. Stage (near-black, fills viewport): art centered with ZERO chrome on it; ✕ top-left and ‹ › float on the backdrop; a 46px stage footer owns counter `4 / 23` · views · 18+ chip · ☆ ↗ ⋯. Rail (300px, card bg): pinned funnel header (character thumb + name + tags line + primary **Start chat**), byline row (`published by @handle · age`), reaction bar row, then **comments fill all remaining height** with the composer pinned bottom.
- **2a · Mobile viewer** — full-bleed art; top scrim: ✕ left, `4 / 23 · 18+` pill center, ☆ ⋯ right; swipe pages, swipe-down dismisses. Bottom sheet peeks with the funnel row + reaction row (1b's rail header verbatim, 44px targets).
- **2b · Mobile sheet up** — drag up → sheet becomes 1b's rail: funnel pinned, reactions, comments + pinned composer. Tap the art → back to peek. Sheet position persists while paging.

## States (unchanged surfaces, keep them)
- Tombstoned image (moderation / publisher-removed) — existing `Tombstone` treatment.
- Visitor vs publisher vs character creator: ⋯ menu = Download · Report (not the publisher) · Hide from page (creator only) · Delete (publisher only; red only on confirm step). No inline manage buttons.
- Hidden image: keep the "Hidden from this character's page…" note, moved into the ⋯ menu area or under the byline — never a standing rail section.
- Signed-out: reactions/☆/comment prompt sign-in with `returnTo`, as today.

## Anatomy → existing code
- `ImageLightbox` in `src/app/(public)/c/[id]/[[...slug]]/page.tsx` (~line 1349) — the surface to restyle. It stays a **server-rendered view of the character page keyed by `?img=`** (no route, no client overlay).
- Keep: `LightboxKeys` (← → Esc), `FavoriteStar`, `ShareSheet`, `ReportMenu`, `ReactionBar`, `Comments` (shared mount), `AttributionChip`, `TagChip`, `ImageHideToggle`, `DeletePublishedImage`, view counting, prev/next sibling logic.
