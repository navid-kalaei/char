# Image Generation Studio — redesign of `/characters/[id]/images`

## Design reference
Open in a browser (self-contained in this folder):
- **`Image Generation Studio Hi-Fi v2.dc.html`** — the layout of record, in the app's dark tokens. Frame "Studio · default" is the target; the smaller frames are the states.
- `Image Generation Studio Wireframes v2.dc.html` — rationale trail; frame **3a** (topmost) is the final wireframe. Earlier frames (2a, 1a–1c) are superseded history — ignore them.

## Goal
Replace the current form-first studio page with a **canvas-first, chat-parity** layout: viewer → filmstrip → docked composer, top to bottom, full width. The image is the hero; the controls are the chat bar, retrained. One component still serves the page; the compact avatar-modal variant (`compact`) keeps its current stacked behavior and is **out of scope** except where shared code moves.

## Context (current code)
- Page: `src/app/(app)/characters/[id]/images/page.tsx` — 960px container, header with `WalletChip`, `CharacterImageStudio`.
- Studio: `src/components/images/image-studio.tsx` — 300px model column + prompt column, result block below the form, wand `autoStart` derivation on mount, `Generate — $price` CTA, sticky mobile CTA.
- Library: `src/components/images/image-library.tsx` — separate "Images" section, `ImageTile`, `ImageLibraryEmpty`, `imageListKey` (shared SWR key).
- States: `src/components/images/image-states.tsx` (`InsufficientBalance`, `GenerationFailed`, `SafetyRefused`, `GenerationProgress`).
- Behavior that must survive unchanged: subject-rooted generation (never blank canvas), membership-validated remembered model (`char.image.model`), queue-more-while-generating (inflight COUNT, per-request abort controllers, no request outlives the component), 402→insufficient / 422→refused / else failed mapping, balance refetch after every outcome, suggested-vs-edited wand distinction + `recordOutcome` at spend time, `?prompt=&model=` reuse entry skipping derivation, publish gate semantics (`publish.characterPublic` explains, never hides).

## Layout (Hi-Fi "Studio · default")

### Page shell
- Full-width main (drop `max-w-[960px]`; content region like `max-w-[1400px] mx-auto`).
- Header: `← Back` · 32px avatar · **"{name} · Image studio"** — **REMOVE `WalletChip`**. No wallet readout anywhere on this page; balance lives in billing settings. Money speaks only in the model chip's price and the insufficient notice.

### 1. Viewer band (the hero)
- Fills available height (`flex-1`, darker wash e.g. `bg-black/30`); image centered, `max-h-[70vh] w-auto`, any aspect ratio, `rounded-xl border shadow`.
- Walks the WHOLE library newest-first (existing `viewId`/`shown` logic): glass chevrons ‹ › at band edges + `{i} / {n}` glass counter pill on the image. Tap image → existing `ImageLightbox`.
- Actions are **always-visible glass chips on the image** (`bg-black/55 border-white/15 backdrop-blur-sm rounded-full`, may dim to ~70% until pointer nears — never hidden): top-right `Set avatar` + `Publish` (existing `PublishImageButton` semantics incl. published→"view it" swap and not-public explainer); **bottom-right, alone: 🗑 delete** in `text-red-300` — destructive never beside constructive. The old action row ("Generate another", etc.) is deleted; there is exactly ONE Generate on the page.

### 2. Filmstrip (the library, in the workflow)
- Slim row between viewer and composer: `Library · {n}` label, 48px `aspect-[3/4]` thumbs (reuse `ImageTile`), shown image ring-highlighted (`ring-2 ring-primary`), horizontal scroll (wheel/drag/swipe) + edge chevron when overflowing.
- One dashed **spinner tile per in-flight generation**, leading the strip (replaces `GenerationProgress` on this page).
- Trailing **"+{overflow}" tile** (dark scrim over the next thumb) opens grid mode. No "All →" text link.
- The separate `CharacterImageLibrary` section below the studio is removed from THIS page (component stays — the editor still uses it).

### 3. Grid mode (in place)
- The "+N" tile swaps the **viewer band** for a scrollable newest-first grid (4-up); header row `← Viewer` + `Library · {n}`. Composer stays docked and live; new images land top-left. Click a tile → back to viewer on that image. Esc returns too.

### 4. Multi-select (filmstrip AND grid)
- No select button/mode: hovering a thumb reveals a corner checkbox (long-press on touch). First tick summons a batch bar (filmstrip: replaces the strip's footer row; grid: bottom bar): `{n} selected` · **Publish {n}** (primary) · Delete (secondary). `Set as avatar` appears ONLY at exactly 1 selected — at 2+ it leaves the bar entirely (not disabled).
- No Done button: unticking the last checkbox or Esc dismisses. Delete confirms with the count. Already-published thumbs keep a small ✓ badge and are skipped by batch publish, not blocked. Batch publish drives the existing publish flow per image with shared metadata entry (extend the dialog to accept a list if cheap; otherwise iterate sequentially with one progress affordance).

### 5. Composer (docked bottom, chat parity)
- Two layers on `bg-card`:
  - **Field row**: auto-growing textarea (1→~4 rows) + **`Generate` button beside its right edge, bottom-aligned — the exact `Button` shape/size of chat's Send** (`h-11`; mobile: 44px circle with ✦, like chat's ArrowUp circle). Label is just "Generate" — **no price on the CTA**.
  - **Settings row** below, right-aligned but **stopping short of Generate's column** (right padding ≈ button width — proximity without mis-taps): `✨ Rewrite prompt` pill (violet, `text-remix`) · model chip `"{model} · $0.02 ▾"` (opens the roster as a popover — the 300px `ImageModelPicker` column is gone; price shown here ONLY, `text-success`) · count stepper `− {n} images +` (**default 2, min 1, max 10**; remember last count in localStorage beside the model key, membership/range-validated).
- Wand/prompt states keep the existing colors: violet border + `✨ SUGGESTED` tag while the text is the wand's, blue border once edited; `recordOutcome` still fires at Generate time.
- **Kill `autoStart` derivation**: the field arrives EMPTY with placeholder + an inline `✨ Suggest a prompt` chip (violet) inside the field's right edge; the metered derivation runs only on tap, never on page load. `?prompt=` reuse still pre-fills and shows no chip. (Update the open-question-29 handling: no auto-derive means no mount-time 402.)
- A press queues **{count} generations** (loop the existing single-image POST; each request keeps its own abort controller + spinner tile; inflight is a count as today). Generate stays live during flight.
- Mobile: composer sticky above the tab bar — keep the offset as an **inline style** (`bottom: calc(64px + env(safe-area-inset-bottom))`), NOT a Tailwind arbitrary value (Turbopack class-mangling bug noted in the current file).

### 6. States (Hi-Fi small frames)
- **Insufficient** (`{count} × price > balance`, or server 402): amber notice **replaces the settings row in place** — "{n} images need $X — you have $Y. Nothing was charged." + `Top up` button. Generate renders muted (existing `disabled:bg-muted` treatment). Dropping the count re-enables instantly. Reuse `InsufficientBalance` restyled to this seat.
- **Failed / refused**: keep `GenerationFailed` / `SafetyRefused` semantics, rendered above the settings row.
- **Empty library (first visit)**: teaching card owns the viewer band — ✨ glyph, "No images of {name} yet", "Portraits in her style, from $0.02 an image. Suggest writes the first prompt for you — start below ↓". Replaces `ImageLibraryEmpty` on this page. No filmstrip row when empty.
- **First press from empty**: skeleton spinner tiles render on the canvas itself (where the images will land), then resolve.
- **Batch delivered (count ≥ 2)**: the viewer shows the arrivals **side by side** (compare view) with per-image `Set avatar` / `Publish` buttons and a lone bottom-right 🗑 each; "keep either, both, or neither" — doing nothing keeps both (already saved). Single-image presses land in the normal viewer.

## Tailwind mapping (all values in the hi-fi resolve to existing tokens)
`bg-background` (frame) · `bg-black/30` (canvas wash) · `bg-card`/`bg-card/60` (composer) · default `border` token · CTA = chat Send: `bg-primary shadow-lg shadow-primary/25` · wand/suggested = `remix` (`border-remix/35 bg-remix/[0.05] text-remix`) · price `text-success` · amber = existing insufficient palette · glass = `bg-black/55 border-white/15 backdrop-blur-sm rounded-full` · thumbs `aspect-[3/4] rounded-9 ring-primary` · pills `h-9 rounded-full border bg-card`. No new tokens, no custom CSS beyond the inline sticky offset.

## Out of scope — do NOT touch
- The avatar-generation modal (`compact` mode) UX, the publish dialog internals (beyond optional batch entry), pricing/billing APIs, `/api/images` shapes (looping N singles is fine), moderation/explicit semantics, the character editor's library strip.

## Acceptance
- No wallet chip on the page; price appears exactly once (model chip) plus the amber notice when short.
- One Generate; chat-Send parity desktop and mobile (44px circle ✦, sticky above tab bar).
- Count stepper 1–10 default 2; a press with count N shows N spinner tiles and delivers a compare view at N≥2.
- Field never auto-derives on load; Suggest chip runs the wand on tap; suggested/edited border colors + run-log outcomes unchanged.
- Filmstrip = library (shared SWR key, no duplicate fetch); +N tile opens in-place grid; viewer chevrons walk the library both modes.
- Multi-select via hover/long-press checkboxes; batch bar with Publish N / Delete; Set as avatar only at exactly 1; no Done button.
- Existing tests for queueing, 402/422/failure mapping, abort-on-unmount, model membership validation stay green; `?prompt=&model=` reuse still works.
