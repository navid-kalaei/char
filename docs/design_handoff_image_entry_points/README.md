# Handoff: Image Generation — Entry Points

## Overview
Wires the existing image-generation studio into the rest of the app through four "doors": the chat surface (filmstrip + gallery button + composer image mode), the sidebar (My images + latest strip), the Discover browse cards (carousel + hover chip + context menu + gallery peek), and the character page reachable from Discover. The studio itself already exists (see `design_handoff_image_studio`); this package is only about how users find it, see results, and return.

## About the Design Files
`Image Gen Entry Points Hi-Fi.dc.html` is a **design reference created in HTML** — open it in a browser (keep `support.js` and `assets/` beside it). It is not production code. Recreate the frames in the target codebase (Next.js + Tailwind v4 + shadcn) using its existing components and tokens. Every frame is inline-styled HTML: exact hsl values, spacing, radii, and font sizes can be lifted from the source. Monospace captions under each frame are behavioral specs — when a mock and its caption disagree, the caption wins.

## Fidelity
**High-fidelity.** Built on the shipped dark tokens (`globals.css` `.dark`): bg `222 24% 7%`, card `222 22% 10%`, secondary/muted `222 18% 14%`, border/accent `222 18% 18%`, primary blue `217 91% 60%`, muted-fg `220 9% 64%`. Violet `258` is the generation identity (already tokenized as the remix/wand violet). Recreate pixel-perfectly with tokens — never hard-coded hex/hsl.

## Frames (badge ids in the doc)

### Gap 4 — Chat: the gallery previews itself
- **4a+4b (desktop chat)** — the portrait band in the chat's left column ends in a **live filmstrip**: newest 3 thumbs + a `+N` overflow tile. Any thumb opens the existing in-chat gallery panel on that image; the `+N` tile IS the view-all (no label row). A finishing render slides into slot 1 with violet ring (`258 60% 62%`, 2px + 3px glow) and a `NEW` tag. Header: labeled **▤ Gallery `N`** door (violet outline style) beside Memory; an 8px violet dot on its corner marks unseen finished images, clears on open. Composer: **✨ Image** button left of the field — labeled pill while the field is empty, icon-only once typing starts or after the user's 3rd generation; tooltip "Generate an image" always. One generate button per screen: the filmstrip is read-only.
- **4c (mobile)** — 44px glass pill bottom-right of the art header: `▤ N` + 22px live thumb of the newest image. Tap → full-screen gallery. ✨ keeps its seat left of the field; mobile gets a **one-time coach mark** ("Make an image of this scene") on first chat-open — dismisses on tap-anywhere, never returns after first generation.

### Gap 2 — Composer image mode
- **2a** — tapping ✨ flips the send bar in place: field refills with a scene-derived prompt, violet border + "✨ FROM THIS SCENE" tag (typing turns it blue and drops the tag); Send's seat becomes **Generate** (same size, blue); settings pills (count, model + green price) sit under the field; `esc returns to chat — draft kept`. Nothing navigates away.
- **2b** — **moment nudge**: after scene-setting turns (location/outfit/action), max once per ~10 turns, a violet "✨ Visualize this moment" pill appears in the thread flow above the composer (never a toast); ✕ snoozes the session; tap → 2a pre-filled with that moment.
- **2c** — results land as a **centered system card in the thread**: image pair, violet ring = the pick, "✨ generated · saved to your gallery" caption, actions ↻ Regenerate / Use as portrait / ⤓ / **✨ Another** (same prompt, new roll). Auto-saved to the user's library and the filmstrip slot 1.

### Gap 1 — Sidebar
- **1a** — nav item **✨ My images** (violet text) → the studio grid (cross-character library; distinct from the community `/gallery`). Unseen-renders **dot** (8px violet): first two appearances pair it with a tiny `NEW` label, then bare dot; tooltip "New images since your last visit"; clears on open. **Your latest** card above the profile row: newest 2 thumbs + live spinner slot while a batch renders; thumbs deep-link; "✨ Generate more" → studio composer; quiet green wallet balance. Collapsed rail: icons only — the ✨ icon carries the same dot; no content thumbs.

### Gap 3 — Discover
- **3a (card)** — idle card: portrait, name, tagline, **creator byline** (16px avatar + `by @handle`, always visible; tap → `/u/[handle]`; handle underlines on hover). The portrait is a **carousel**: hover/swipe cycles the newest gallery shots; a dots + count pill at bottom-center is the gallery's whole footprint — tapping it opens the peek (3b). Hover: card border goes primary-blue 50%, the name takes link treatment (blue `217 91% 72%`, underline, →) → `/c/` page, and a compact blue **Chat** chip fades in — the card's only button. Right-click / long-press menu: Start chat · View gallery ·N · ✨ Generate images · ─ · View creator · Save for later.
- **3b (peek overlay)** — overlay, not a page (esc/click-out returns to same scroll). Header: 28px avatar + name (link treatment → `/c/`), `N images · by @handle`, ✕. 4-col grid of 3:4 thumbs, last tile `+N`; any thumb → lightbox. Footer, two equal exits in this order: **✨ Generate images** (violet outline) then **Start chatting** (blue primary, right = primary position). Generate opens the studio with the character loaded and their gallery as the reference strip.

### Gap 5 — Discover → character page
- **5a** — same card as 3a plus: on hover the name is the door to `/c/[slug]`; menu gains **View character** directly under Start chat, everywhere the card appears.
- **5b** — same peek as 3b; the `/c/` page door is the **avatar + name in the header** (no "View full character page" footer row). Same footer button order as 3b: Generate images left, Start chatting right.

## Interactions & Behavior
- Discoverability ladder (system note in the doc): labeled ✨ pill → icon-only after typing or 3 generations → persistent tooltip → mobile one-time coach mark. The NEW label on the sidebar dot follows the same teach-then-collapse ladder (drops after followed twice).
- One blue primary per surface (Send / Chat / Start chatting / Generate-as-Send). Violet 258 everywhere generation appears. Money appears exactly twice, quiet + green: model chip price, sidebar balance.
- All unseen-dots clear on open of their surface. Carousel on cards: hover-cycle desktop, swipe mobile; dots cap at 4 + count.
- Hit targets ≥44px on mobile.

## State Management
- Per-user: generation count (for the ✨ label collapse), coach-mark seen, sidebar NEW-label follow count, last-visit timestamps for unseen dots (per chat + global).
- Per-chat: unseen finished renders (header dot + filmstrip NEW ring), in-flight batch (spinner states in sidebar strip + filmstrip).
- Nudge throttle: scene-setting trigger, max 1 per ~10 turns, session snooze on ✕.

## Assets
`assets/*.png` are mock-only placeholder art — real data supplies all portraits/thumbs. Counts, prices, names, and copy are placeholders; bind to live data.

## Files
- `Image Gen Entry Points Hi-Fi.dc.html` — all frames (this package)
- `support.js`, `assets/` — needed to open the HTML locally
- Related packages: `design_handoff_image_studio` (the studio itself), `design_handoff_hifi` (global tokens, nav, chat).
