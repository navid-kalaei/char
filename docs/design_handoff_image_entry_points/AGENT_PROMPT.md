# AGENT_PROMPT.md — implement the image-gen entry points in the loob codebase

Copy everything below into your coding agent, with `design_handoff_image_entry_points/` available in or next to the repo.

---

You are wiring the existing image-generation studio into the rest of this Next.js app (Tailwind v4 + shadcn, the "Char" product). The target designs live in `design_handoff_image_entry_points/`. Read its `README.md` FIRST — it maps every frame, spec, and state. Then open `Image Gen Entry Points Hi-Fi.dc.html` in a browser (keep the folder together) and read its source: every frame is inline-styled HTML, so exact values can be lifted directly.

## Ground rules

1. **The studio already exists — do not rebuild it.** This work is entry points only: chat filmstrip + gallery door + composer image mode, sidebar item + latest strip, Discover card carousel + menu + peek. Reuse the shipped studio, gallery panel, and lightbox; these surfaces link INTO them.
2. **Tokens, never hex.** All colors map to existing CSS vars in `src/app/globals.css` (`.dark`): bg `222 24% 7%`→`bg-background`, `222 22% 10%`→`bg-card`, `222 18% 14%`→`bg-secondary`, `222 18% 18%`→`border-border`, `217 91% 60%`→`primary`, `220 9% 64%`→`muted-foreground`. Violet 258 = the generation identity — use the existing wand/remix violet token; if none exists, add one token, never inline literals. Green price/balance uses the success token.
3. **Captions are law.** The monospace note under each frame is the behavioral spec; when mock and caption disagree, the caption wins. The SYSTEM NOTE block at the bottom of the doc defines the discoverability ladder and color rules — implement verbatim.
4. **One blue primary per surface; one generate button per screen.** The chat filmstrip is read-only; ✨ lives only in the composer. In peek footers the violet Generate sits LEFT, blue Start chatting RIGHT (primary position).
5. **Copy is exact.** "✨ Image", "✨ Generate images" (never gendered — no "her/him"), "My images", "Your latest", "✨ Visualize this moment", "✨ Another", tooltip "Generate an image", "New images since your last visit".
6. **Placeholder content stays out.** `assets/` art, counts (14, +11, +6), prices, and names are mocks — bind to live data.
7. **≥44px mobile targets; overlays close on esc/click-out and restore scroll; unseen-dots clear on open.**

## Order of work (one PR-sized change each)

1. **Composer image mode** (2a + 2c) — ✨ button states (labeled → icon-only ladder), in-place flip to image mode, Generate-as-Send, in-thread result card with Another/Regenerate/Use-as-portrait. Targets `src/app/chat/chat-room.tsx`, composer + message components, `src/components/images/*`.
2. **Chat gallery surfaces** (4a/4b/4c) — filmstrip under the portrait band (+N tile → gallery panel), header ▤ Gallery door + unseen dot, mobile art-header pill + coach mark.
3. **Sidebar** (1a) — My images nav item + dot/NEW ladder, Your latest strip with live spinner, collapsed-rail dot. Targets `src/components/app-nav.tsx`.
4. **Discover cards + peek** (3a/3b, 5a/5b) — carousel portrait + dots/count pill, hover Chat chip + name-link to `/c/`, creator byline → `/u/[handle]`, right-click/long-press menu, gallery peek overlay. Targets `src/components/discover/*`.
5. **Moment nudge** (2b) — scene-setting trigger, 1-per-~10-turns throttle, session snooze.

## Working method per step

- Diff the mock against the current screen; enumerate deltas before coding.
- Implement desktop + mobile + every state shown (empty gallery, in-flight batch, unseen dots, first-run ladder states).
- Verify after each step: no hard-coded hsl/hex; tooltips and keyboard handling on overlays; existing tests pass.
- Keep a running `DESIGN_IMPLEMENTATION.md` log: per surface — done / deviations / open questions.

Start with step 1 and report the delta list for step 2 before touching it.
