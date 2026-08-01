# Agent prompt — Image Generation Studio redesign (Hi-Fi v2)

You are refactoring the character-rooted image studio to match a finalized hi-fi design. This prompt is self-contained: every layout, state, and style is specified below in **standard Tailwind utilities** — do not invent arbitrary values where a standard class is given.

## Scope

- `src/components/images/image-studio.tsx` — the state machine, page AND modal scale
- `src/components/images/image-library.tsx` — filmstrip, grid, selection
- `src/components/images/image-states.tsx` — empty / arriving / money states
- `src/components/images/avatar-generation-modal.tsx` — compact mode must keep working
- Page mount: `src/app/(app)/characters/[id]/images/page.tsx` → `character-image-studio.tsx`
- Keep `image-studio.test.tsx` and `image-library.test.tsx` passing; update assertions only where the UI legitimately changed.

Reference render: `Image Generation Studio Hi-Fi v2.dc.html` + `assets/grimya.png` (bundled alongside this file) — use only to eyeball, the spec below is authoritative.

## Design language (Tailwind tokens)

- **Fonts:** `font-sans` (system stack) for UI; `font-mono` for prices, counters, tags, meta text. No webfonts.
- **Surfaces:** page/canvas `bg-slate-950`; panels (composer, batch bar, filmstrip tiles) `bg-slate-900`; inputs `bg-slate-950`.
- **Borders:** `border-slate-800` everywhere structural; hairline dividers `border-slate-800/60`.
- **Text:** primary `text-slate-100`; body `text-slate-300`; muted `text-slate-500`; placeholder `text-slate-600`.
- **Primary action:** `bg-blue-500` (matches chat Send exactly), hover `bg-blue-600`.
- **Suggested/AI (the wand):** violet — `border-violet-500/40`, `text-violet-300`, spinner `border-t-violet-400`.
- **Money:** price text `text-green-400 font-mono`; the ONLY unprompted money UI is the amber shortfall banner (`amber-500` family). **Never render a wallet balance readout anywhere.**
- **Glass overlays (on images):** `bg-slate-950/60 border border-white/10 backdrop-blur text-white rounded-full`.
- **Radii:** cards/fields `rounded-xl`, buttons `rounded-lg`, chips/pills `rounded-full`, thumbs `rounded-lg`.

## Layout — one vertical stack, nothing beside anything

Top to bottom: **header → viewer band → filmstrip → composer**. The image is the hero; the composer is the chat bar, retrained.

### Header
`flex items-center gap-3 border-b border-slate-800 px-5 py-3`
- Back link `text-xs text-slate-500 hover:text-slate-300`
- Avatar `h-8 w-8 flex-none rounded-full border border-slate-700 object-cover`
- `<span class="text-sm font-bold text-slate-100">Mirelle <span class="text-xs font-normal text-slate-500">· Image studio</span></span>`

### Viewer band
`relative flex flex-1 items-center justify-center bg-slate-950 px-16 py-6`
- Image card: `relative overflow-hidden rounded-xl border border-slate-800 shadow-2xl shadow-black/50 max-h-[70vh]` — the image caps at ~70vh and takes **any aspect ratio**, not just 3:4.
- Prev/next: `absolute top-1/2 -translate-y-1/2 left-4 / right-4 flex h-10 w-10 items-center justify-center rounded-full bg-slate-950/60 border border-white/10 text-white backdrop-blur`
- Glass actions, top-right of the image: `flex gap-1.5` of pills `inline-flex items-center gap-1 rounded-full bg-slate-950/60 border border-white/10 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur` — **Set avatar**, **Publish**. Always visible: they dim (`opacity-60`), never hide.
- **Delete lives alone in the bottom-right corner** (same glass pill, icon only, `text-red-300`) — destructive never sits beside constructive.
- Position counter, bottom-center: glass pill, `font-mono text-xs` — "3 / 12".

### Filmstrip (the private library)
`flex items-center gap-2 border-t border-slate-800 px-4 py-3`
- Label: `text-xs font-semibold uppercase tracking-widest text-slate-500 mr-1.5 flex-none` — "Library · 12"
- Thumb: `relative aspect-[3/4] w-12 flex-none rounded-lg border border-slate-800 bg-cover bg-center`
- Current image: `border-2 border-blue-500 ring-2 ring-blue-500/25`
- Published thumb gets a tiny glass badge "✓ published" (`font-mono text-xs`, bottom-center).
- Overflow tile: last thumb overlaid `absolute inset-0 flex items-center justify-center bg-slate-950/70 text-xs font-bold text-white font-mono` — "+4". Clicking it swaps the viewer band for the grid (below).
- Trailing chevron button `ml-auto h-8 w-8 rounded-full border border-slate-800 bg-slate-900 text-slate-400`.
- **Queued generations** prepend one spinner tile per image at the strip head: `border-2 border-dashed border-slate-700 bg-slate-900 flex items-center justify-center` containing `h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-700 border-t-violet-400` — the wait lands where the eye already is.

### Composer (mirrors chat's composer exactly)
`flex flex-col gap-3 border-t border-slate-800 bg-slate-900 p-4`

Row 1 — `flex items-end gap-2.5`:
- Prompt field: `relative flex-1 rounded-xl border p-3 text-sm leading-relaxed`
  - **User-typed / focused:** `border-slate-800 bg-slate-950 text-slate-300 focus-within:border-blue-500`
  - **Suggested state** (wand output): `border-violet-500/40 bg-violet-500/5 text-slate-200` plus a floating tag `absolute -top-2 left-3 rounded bg-violet-950 border border-violet-800 px-1.5 py-0.5 font-mono text-xs font-semibold uppercase tracking-wide text-violet-300` — "✨ Suggested". The moment the user types, the border turns blue-family and the tag drops. Violet = the wand's words, blue = the user's own.
- **Generate**: `h-11 flex-none rounded-lg bg-blue-500 px-6 text-sm font-semibold text-white shadow-lg shadow-blue-500/25 hover:bg-blue-600 disabled:bg-slate-800 disabled:text-slate-500 disabled:shadow-none` — same size, shape, and seat as chat's Send. Disabled until the field has text.

Row 2 — settings, `flex items-center justify-end gap-5 pr-28` (the pills stop short of Generate's column — near it, never under it). Chip base: `inline-flex h-9 flex-none items-center rounded-full border border-slate-800 bg-slate-900 px-4 text-xs font-medium text-slate-300`:
- `✨ Rewrite prompt` chip: base + `text-violet-300`
- Model chip: "Realistic · **$0.02** ▾" — price `font-mono text-green-400`; this green price is the only money mention in the resting UI.
- Count stepper: chip-shaped `inline-flex h-9 items-stretch overflow-hidden rounded-full border border-slate-800 bg-slate-900 divide-x divide-slate-800` — `−` / "2 images" (`px-3 text-xs font-semibold text-slate-100`) / `+`.

## States (all must exist)

1. **Empty library (first visit — nothing charged).** The canvas shows a teaching card: `flex flex-col items-center gap-2.5 py-9 text-center` — dashed wand square `flex h-12 w-12 items-center justify-center rounded-xl border-2 border-dashed border-slate-700 text-lg text-violet-300` (✨), title `text-sm font-bold text-slate-100` "No images of Mirelle yet", sub `font-mono text-xs text-slate-500` "Portraits in her style, from $0.02 an image." The prompt field holds placeholder text + an inline chip `ml-auto h-8 rounded-full border border-violet-800 bg-violet-950 px-3 text-xs font-semibold text-violet-300` — "✨ Suggest a prompt". **The wand is a metered task: it runs only on the user's tap, never auto-fires on page load.** Generate stays disabled.

2. **First press, empty library.** No filmstrip yet, so skeletons render on the canvas itself: per image, `aspect-[3/4] w-36 rounded-lg border-2 border-dashed border-slate-700 bg-slate-900 flex flex-col items-center justify-center gap-2` — violet-top spinner + `font-mono text-xs text-slate-500` "arriving…". When done, the newest image opens in the viewer; the rest land in the filmstrip.

3. **Insufficient balance (the ONLY unprompted money UI).** The amber banner replaces the settings row, in place: `flex items-center gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-400` — "2 images need **$0.04** — you have **$0.01**. Nothing was charged." (amounts `font-mono font-bold`) + `ml-auto rounded-lg bg-blue-500 px-3.5 py-1.5 text-xs font-semibold text-white` "Top up". Generate goes disabled; dropping the count so it's affordable re-enables it instantly and dismisses the banner.

4. **Failed / refused generation.** Refunded — and the UI **says so** in the error copy.

5. **Multi-select (implicit).** Hovering a thumb reveals a checkbox `absolute left-1 top-1 h-4 w-4 rounded border-2 border-white/50 bg-slate-950/40 opacity-0 group-hover:opacity-100`; checked: `bg-blue-500 border-0 text-white opacity-100` (✓) and the thumb gets `border-2 border-blue-500`. The first tick summons a batch bar `flex items-center gap-2.5 border-t border-slate-800 bg-slate-900 px-4 py-2.5`: `font-mono text-xs font-semibold text-slate-100` "3 selected" · `ml-auto rounded-lg bg-blue-500 px-4 py-2 text-xs font-semibold text-white` "Publish 3" · `rounded-lg border border-slate-800 px-3.5 py-2 text-xs text-slate-200` "Delete". Unticking the last (or Esc) dismisses the bar — no Done button. "Set as avatar" (secondary style) rides the bar **only at exactly 1 selected**. Publish opens the existing publish flow once with all selected.

6. **Grid view ("+N").** The grid swaps the viewer band in place — header bar `flex items-center gap-2.5 border-b border-slate-800 px-4 py-2.5` with a "← Viewer" secondary button, the Library label, and `ml-auto font-mono text-xs text-slate-500` "newest first · scrolls"; tiles `grid grid-cols-4 gap-2.5 p-3.5`, each styled like a filmstrip thumb (selection + spinner + published badge all apply). **The composer stays docked and live below.** Clicking a tile returns to the viewer on that image.

7. **Mobile (`max-sm`).** Same vertical stack. Generate becomes chat's circular mobile send: `h-11 w-11 flex-none rounded-full bg-blue-500 text-white shadow-lg shadow-blue-500/30 flex items-center justify-center` (44px hit target, never smaller). Settings chips shrink to `h-8 px-3 text-xs` in a horizontally scrollable row. The composer sticks above the tab bar (`sticky bottom-0` + safe-area padding). Result actions move into a tap-to-open lightbox.

## Hard rules

- No wallet readout anywhere; money speaks only via the model chip's green price and the amber shortfall banner.
- The ✨ wand (suggest/rewrite) is metered — user-initiated only, never on mount.
- Generate = chat's Send in size, shape, and seat beside the field, both breakpoints.
- Delete is never adjacent to Publish/Set-avatar — opposite corner (viewer) or far side (batch bar).
- Glass overlays on images are always visible — dim, never hide.
- `compact` mode (avatar modal) keeps its single "Use as avatar" result action and must still mount the same component.
- Preserve all existing data flow, metering, and API calls — this is a presentation refactor, not a behavior rewrite (the only behavioral additions: multi-select batch bar, in-place grid, canvas skeletons).
