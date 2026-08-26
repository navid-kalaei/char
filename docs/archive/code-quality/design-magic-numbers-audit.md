# Design magic-numbers audit

Scan of `src/` (ripgrep over `.tsx`/`.ts`/`.css`) for hardcoded design values —
Tailwind arbitrary-bracket values (`w-[...]`, `text-[...]`, etc.), inline
`style={{}}` objects, and raw CSS — that bypass any shared scale or token.
Counts are match occurrences (effectively one per line in nearly every case).
Not fixed yet — this is the punch list.

## Summary table

| # | Category | Urgency | Occurrences | Tokenize (exact value) | Converge (change values) |
|---|---|---|---|---|---|
| 1 | Arbitrary font sizes | 🔴 High | 461 | ✅ safe | 🔴 reflow/truncation everywhere — batch + visual pass |
| 2 | Border-radius | 🔴 High | 94 | ✅ safe (`rounded-[10px]` **is** `rounded-md` today) | ✅ cosmetic only, can't break layout |
| 3 | Arbitrary sizing (w/h/min/max) | 🔴 High | 244 | ✅ safe | 🔴 highest breakage risk — paired/load-bearing dimensions |
| 4 | Opacity/alpha modifiers | 🟡 Medium | 879 | ✅ but pointless | 🟡 can't break layout; contrast shifts at 879 sites, worst value-per-effort |
| 5 | Spacing (gap/padding/inset) | 🟡 Medium | 51 | ✅ safe | 🟡 gaps/padding mild; positional insets 🔴 |
| 6 | Letter-spacing / line-height | 🟡 Medium | 55 | ✅ safe | 🟡 tracking invisible; leading merges = minor reflow |
| 7 | Inline `style={{}}` raw numbers | 🟡 Medium | ~40 (27 blocks) | ✅ trivial (isolated renderer) | n/a — hoist to constants, keep values |
| 8 | Bespoke box-shadows | 🟡 Medium | 10 | ✅ safe | ✅ cosmetic, 10 sites, eyeball-able |
| 9 | Grid template columns | 🟢 Low | 23 | — | ⛔ legitimate one-offs — leave alone |
| 10 | Hardcoded hex/hsl colors | 🟢 Low | 25 | ✅ trivial | n/a — one Discord constant, exact value |
| 11 | Arbitrary border widths | 🟢 Low | 21 | ✅ safe | 🟡 1.5→2px visible but harmless (border-box) |
| 12 | z-index | 🟢 Low | 2 | ✅ name existing values | ⚠️ don't renumber without checking stacking |
| 13 | Transform scale | 🟢 Low | 5 | ✅ safe | ✅ transforms never reflow |

**~1,910 total instances.**

## Mitigation safety — read before fixing anything

The breakage risk is not per-category; it's per-**operation**. Every fix here
decomposes into one of two moves:

- **Tokenize** — name the existing value and swap the literal for a token with
  the *identical* value (`text-[10.5px]` → `text-2xs` where `--text-2xs:
  0.65625rem`). The compiled CSS is byte-identical, so this is always visually
  safe, in every category. It is also mechanically verifiable: build before and
  after and diff the emitted CSS chunk — identical output proves no visual
  change, no browser pass needed.

  **Amendment (2026-07-30, from the prompt-1 probe builds):** the CSS-text-diff
  check only holds for the *byte-identical* subset (`z-100`, `border-3`,
  `ring-3`, `aspect-3/4`, shadow tokens). Most mappings compile to
  rem/`calc(var(--spacing)*n)` forms that **compute** to the same px at default
  browser font size but differ as text — for those, the verification is a
  zero-pixel screenshot diff at default font size, not a CSS diff. See
  "Verification facts" in `docs/architecture/design-token-mapping.md`; those facts are
  binding on every prompt below.
- **Converge** — collapse near-duplicate values onto fewer steps (10.5px → 10px,
  `/35` → `/40`). This changes rendered pixels by definition and needs visual
  review. Never mix a converge into a tokenize commit — a regression must
  bisect cleanly.

The second axis is what a changed pixel can do:

- **Cosmetic-only** (cannot break layout): radius, opacity, shadows, colors,
  transform scale, letter-spacing. Worst case is "looks slightly different".
- **Layout-affecting** (can actually break the page): sizing, spacing, font
  sizes, line-height, grid. Font-size changes reflow text — wraps, truncated
  labels, overflowing chips. Sizing is the most dangerous of all because
  dimensions are often *paired* across components (the 64px chat rail vs.
  content offsets, the `-mx-8` mobile gotcha, `app-nav.tsx`'s 19 values):
  changing one side of an implicit agreement silently misaligns the other.
  Tokenizing those pairs is the CLAUDE.md fragility-rule-3 fix ("two sites must
  agree → derive one from the other") applied to CSS.
- **z-index** is its own case: can't break layout, but renumbering can break
  *stacking* (modals/toasts). Name the existing values; don't renumber blind.

**Recommended order:** 10 → 7 → 2 → 12 first (effectively risk-free, ~160
instances; radius alone is a sed-able win). Then 13 / 8 / 6 / 11. For 1, 3, 5:
exact-value tokenization pass first (safe), value convergence later as a
separate batched task with a `/browse` visual pass per batch. Category 4:
converge only obvious clusters (35/40, 85/90) or skip. Category 9: leave alone.

Note on px → rem (category 1): converting `text-[10.5px]` to an exact-rem token
(0.65625rem) is pixel-identical at default browser settings and closes the
accessibility gap — the rendering only diverges when a user has changed their
browser font size, which is the point, not a regression.

## Category descriptions

### 1. Arbitrary font sizes — 461, 🔴 High
`text-[10.5px]`, `text-[11.5px]`, `text-[9.5px]`, `text-[13.5px]`,
`text-[8.5px]`, `text-[15.5px]` — no type scale exists at all. About 160 of
the 461 are half-pixel values, which reads as hand-tuned-by-eye rather than
deliberate. All are raw `px`, not `rem`, so they don't respect a user's
browser font-size preference — an accessibility gap, not just a style one.
Worst offenders: `src/app/(public)/c/[id]/[[...slug]]/page.tsx` (44),
`src/app/chat/[id]/publish-chat.tsx` (33), `src/app/(public)/s/[id]/[[...slug]]/page.tsx` (28).

### 2. Border-radius — 94, 🔴 High
`rounded-[10px]` alone appears 56 times; `rounded-[9px]` 14 more.
`globals.css` already defines `--radius: 0.75rem`, and `--radius-md` is
`calc(var(--radius) - 2px)` = **exactly 10px** — so all 56 `rounded-[10px]`
are literally `rounded-md` today: a pixel-identical find-replace. Cheapest
fix on the list. (`rounded-[9px]` → `rounded-sm` is 8px, a 1px cosmetic
shift — radius can never break layout.)

### 3. Arbitrary sizing — 244, 🔴 High
`w-[...]` (91), `h-[...]` (63), `max-w-[...]` (34), `min-w-[...]` (18),
`max-h-[...]` (14), `min-h-[...]` (11), `size-[...]` (13). One-off pixel
dimensions on cards/avatars/rails instead of a shared spacing scale.
`src/components/app-nav.tsx` alone accounts for 19 of these.

### 4. Opacity/alpha modifiers — 879, 🟡 Medium
Tailwind's slash syntax (`bg-black/40`, `text-white/70`) is valid usage, not
a hack — but 20+ distinct alpha steps are in play (`/2 /4 /5 /8 /10 /15 /20
/25 /30 /35 /40 /50 /55 /60 /70 /80 /85 /90 /95`), meaning there's no
converged "scrim / muted / hover" token set — each component picks its own
alpha by feel.

### 5. Spacing — 51, 🟡 Medium
`gap-[...]`, `py-[...]`, `pb-[...]`, `top-[...]`, `bottom-[...]` etc. — ad
hoc margins/padding instead of the standard 4px scale.

### 6. Letter-spacing / line-height — 55, 🟡 Medium
`tracking-[0.08em]`, `tracking-[0.09em]`, `tracking-[0.06em]`,
`tracking-[0.04em]`, `tracking-[0.01em]`, `leading-[1.7]`, `leading-[1.6]` —
near-duplicate values that read like 2–3 intended tracking/leading levels,
each typed out separately at every call site instead of named once.

### 7. Inline `style={{}}` raw numbers — ~40 across 27 blocks, 🟡 Medium
Concentrated in `og/[kind]/[id]` OG-image routes (`fontSize: 132`,
`gap: 28`, `marginTop: 26`, etc.) plus a handful of `safe-area-inset`
paddingBottom hacks elsewhere. Satori/`ImageResponse` can't use Tailwind, so
some raw numbers are inherent to that renderer — but there's no shared
constants file for OG layout, so each route reinvents its own font sizes
and gaps independently.

### 8. Bespoke box-shadows — 10, 🟡 Medium
`shadow-[0_12px_34px_rgba(0,0,0,.45)]` and similar — every shadow is a
hand-typed recipe with its own blur/spread/alpha. Classic missing
"elevation" scale (e.g. `shadow-sm/md/lg` tuned once).

### 9. Grid template columns — 23, 🟢 Low
`grid-cols-[...]` — low count, mostly legitimate one-off layouts that don't
recur elsewhere.

### 10. Hardcoded hex/hsl colors — 25, 🟢 Low
`text-[#5865F2]`, `bg-[#4752C4]` — almost entirely Discord's brand color,
repeated across `share-sheet.tsx` / `fork-chat.tsx` instead of one shared
constant. Small count, trivial fix.

### 11. Arbitrary border widths — 21, 🟢 Low
`border-[1.5px]`, `border-[3px]`, `border-[4.5px]` — small blast radius.

### 12. z-index — 2, 🟢 Low
`z-[100]`, `z-[60]` — tiny count, but arbitrary z-index is exactly the kind
of thing that causes an undebuggable stacking-context bug later. Worth a
shared scale even at 2 instances.

### 13. Transform scale — 5, 🟢 Low
`scale-[1.02]`, `scale-[1.03]`, `scale-[1.12]` — micro-interaction tuning,
low risk as-is.

## Agent prompt plan — executing the migration

Run these as separate agent sessions, in order. The safety invariant threaded
through all of them: **every replacement is value-identical** (standard
Tailwind class only where the value coincides exactly; otherwise a new
`@theme` token holding the exact current value). Never snap a value to a
different step — that's the "converge" operation and is out of scope here.

### Prompt 1 — inventory + mapping table ✅ DONE (2026-07-30)

Output: **`docs/architecture/design-token-mapping.md`** — 213 rows, every distinct value
with count and disposition, plus the probe-verified "Verification facts" that
the prompts below depend on, Appendix A (the 58 `@theme` tokens, exact
values), and Appendix B (the OG constants plan). The traps it caught — each
would have shipped a visible break if mapped naively:

- `text-[12px]`/`text-[14px]` must NOT become `text-xs`/`text-sm` — the named
  utilities also emit a line-height companion; the arbitrary forms don't.
- Bare `leading-<number>` is **spacing-based** in v4 (`leading-1.7` = 6.8px,
  not unitless 1.7) — unitless leadings use hyphen-named tokens
  (`leading-1-7`); `leading-[15px]` conversely maps to bare `leading-3.75`.
- `border-1.5` is invalid (bare border widths are integer-only) — 1.5px goes
  through a `--border-width-*` token.
- All `tracking-[0.01em]`/`[0.02em]` uses are the **negative** form
  (`-tracking-[...]`) — replacements keep the `-` prefix.

### Prompt 2 — theme tokens + verification harness
**Model: Sonnet 5 · effort: medium.** Small, well-specified build work.

> Read `docs/archive/code-quality/design-magic-numbers-audit.md` and the
> approved `docs/architecture/design-token-mapping.md` — its "Verification facts" section
> is binding. (1) Add the tokens from the mapping table's **Appendix A** to
> the `@theme inline` block in `src/app/globals.css`, values verbatim —
> change nothing else in that file. (2) Write
> `scripts/check-design-tokens.mjs` (wired as `npm run check:design-tokens`):
> it compiles a probe page containing EVERY replacement class from the
> table's (a) and (b) rows through `@tailwindcss/postcss` against the real
> `globals.css`, and asserts each utility appears in the output — include the
> odd-looking ones (`w-4.25`, `py-0.75`, `leading-3.75`, `-tracking-1`,
> `rounded-t-20`, `rounded-br-4`, `border-1-5`, `ring-1-5`,
> `aspect-1200/630`, `max-w-page-wide`). Tailwind v4 silently emits nothing
> for an unknown utility, so a typo'd class means silently unstyled UI; this
> script is the tripwire every later batch runs. (3) With `/browse` at a
> fixed viewport and default browser font size, capture baseline screenshots
> of: Discover `/`, a `/c/[id]` character page, a chat, `/s/[id]`,
> `/u/[handle]`, and `/login` (the Discord button exercises the brand-color
> rows). Also save one `/og/[kind]/[id]` response image as the OG baseline.
> Gotchas: Turbopack can serve a stale `globals.css` after `@theme` edits —
> clear the build dir of YOUR isolated test server (separate port +
> `NEXT_DIST_DIR`, per dev-server etiquette in CLAUDE.md); never touch the
> live dev server or its `.next`. Commit the tokens separately from the
> tooling/screenshots.

### Prompt 3 — per-batch codemod (run once per batch, N substituted)
**Model: Sonnet 5 · effort: low.** Deliberately mechanical — the prompt
forbids judgment; low effort keeps it from "improving" things. Run the
batches **in the order of the table below** (cosmetic-only first,
layout-affecting last; categories 4 and 9 are skipped per the audit;
category 7 has its own prompt after this one). Paste once per batch, filling
in the batch line.

> Read `docs/archive/code-quality/design-magic-numbers-audit.md` and
> `docs/architecture/design-token-mapping.md`. Apply the mapping for **batch N: <category
> name>** only, as a mechanical global find-replace of the exact literal
> strings in that category's (a)/(b) rows — no per-site judgment, no value
> changes, no drive-by cleanups, no edits outside this batch. Hard rules:
> (1) rows marked (c) are untouchable — every `calc()`, `env(safe-area…)`,
> percentage, and viewport-unit class stays exactly as it is;
> (2) never edit comments, docs, or test files — the mapping doc's fact 7
> lists strings that look like classes but live in comments/tests
> (`tab-bar-clearance.test.ts` statically guards one of them);
> (3) replace the full class token exactly: negative forms keep their prefix
> (`-tracking-[0.01em]` → `-tracking-1`) and variant prefixes stay attached
> (`sm:bottom-[84px]` → `sm:bottom-21`);
> (4) values the table marks as paired on one element are replaced in the
> same commit (`min-w-[15px]` + `leading-[15px]` on the app-nav badge);
> (5) never "improve" a mapping: `text-[12px]`/`text-[14px]` become
> `text-12`/`text-14`, NEVER `text-xs`/`text-sm` (the named utilities add a
> line-height), and unitless leading becomes the hyphen token
> (`leading-1-7`), NEVER bare `leading-1.7` (spacing-based → 6.8px line
> height, visibly breaks text).
> Then verify: `npx tsc --noEmit`, `npm run lint`, `npm run
> check:design-tokens`, and a `/browse` screenshot pass of the key pages
> diffed against the baselines — the pixel diff must be **zero** at default
> browser font size (every replacement is value-identical; any non-zero diff
> is a codemod bug: stop and report it, don't patch around it). Commit as
> one commit for this batch only. Report what was replaced, what was
> intentionally left, and the verification results honestly.

Batch order, and what breaks if a replacement in it is wrong (this is the
blast radius to check, not an expected outcome — a correct batch changes
zero pixels):

| Batch | Mapping-doc section | If wrong, what breaks |
|---|---|---|
| 1 | Cat. 10 — colors | Cosmetic only. Discord CTAs (share-sheet, fork-chat, auth) and the After Dark chips change tint — eyeball both surfaces. |
| 2 | Cat. 2 — radius | Cosmetic only; radius cannot break layout. |
| 3 | Cat. 12 — z-index | Stacking, not layout: consent gate must stay above everything; open the consent modal and the memory-drawer action overlay to confirm. |
| 4 | Cat. 13 + "beyond the audit" (a)-rows | Transforms/filters never reflow. A wrong `aspect-*` stretches card art — instantly visible on Discover and the share-sheet preview. |
| 5 | Cat. 8 — shadows | Cosmetic. `shadow-halo-3` must keep its `shadow-primary/20` companion class on the same element. |
| 6 | Cat. 6 — tracking/leading | Tracking is invisible-risk; a leading typo (dot instead of hyphen) reflows every paragraph it touches — the zero-pixel diff catches it. |
| 7 | Cat. 11 — border widths | ~1px cosmetic; a typo'd `border-1-5` makes the border vanish (tripwire catches the unknown class first). |
| 8 | Cat. 1 — font sizes (460 sites, largest batch) | Reflow/truncation everywhere if a token value drifts — values are exact, so the risk is typos: tripwire + zero pixel diff are the guard. Split by directory if the diff gets unwieldy; still one commit per sub-run. |
| 9 | Cat. 5 — spacing | The (c) safe-area rows are load-bearing for the mobile tab bar — untouchable. `bottom-[68px]`/`sm:bottom-[84px]` → `bottom-17`/`sm:bottom-21` are tab-bar-clearance agreements: value-identical, so safe, but verify the chat CTA bar on a mobile viewport. |
| 10 | Cat. 3 — sizing (biggest typo surface) | Paired/load-bearing dimensions (chat rail, app-nav, avatars). Swaps are value-identical, but verify every key page + a mobile viewport before committing. |

### Prompt 3b — OG constants hoist (category 7)
**Model: Sonnet 5 · effort: low.** A hoist, not a find-replace — hence its
own prompt. Blast radius is social embeds only; no app page can break.

> Read `docs/architecture/design-token-mapping.md` **Appendix B**. Create
> `src/app/og/og-styles.ts` exporting the exact current values, and refactor
> `src/app/og/[kind]/[id]/route.tsx`, `src/app/opengraph-image.tsx`, and
> `src/app/apple-icon.tsx` to import shared numbers instead of re-typing
> them — hoist only, zero value changes; a number used once in one route may
> stay local. Do NOT converge near-duplicates (63/62/60 stay three
> constants). Verify: `npx tsc --noEmit`, `npm run lint`, then re-fetch the
> baseline OG image and compare against the saved baseline — identical
> inputs must render identically; any visual diff is a bug, stop and
> report. One commit.

### Prompt 4 — regression guard
**Model: Sonnet 5 · effort: medium.** One static-guard script in the existing
`test:route-guard` style.

> Read the "Mitigation safety" section of
> `docs/archive/code-quality/design-magic-numbers-audit.md` and
> `docs/architecture/design-token-mapping.md`. Add a `test:design-tokens` static guard
> (grep-based, like `test:route-guard`) that fails when a new arbitrary
> design bracket (`-[<number>px]`, `-[<number>rem]`, `tracking-[...]`,
> `rounded-[...]`, etc.) appears in `src/`, with an explicit allowlist file
> seeded from the mapping table's (c) rows (safe-area/`calc()` classes,
> percentages, viewport units, `grid-cols-[...]`, the one-off gradients,
> `rounded-[inherit]`, `content-['']`, `[animation-delay:...]`, the em/rem
> one-offs) — the allowlist is exact strings, not patterns, so a new
> arbitrary value can't hide behind an old exemption. Opacity `/n` modifiers
> are not brackets and stay out of scope. Wire it into `npm run
> test:guards`. Prove the guard both ways before committing: it must PASS on
> the current migrated `src/`, and it must FAIL when you temporarily plant a
> violation (e.g. a `text-[10px]` in a scratch component) — a guard that
> never fires is worse than none; revert the plant. Add a line to
> `CLAUDE.md`'s hygiene list pointing at the token scale.

### Prompt 5 — px → rem flip (the accessibility fix, optional but recommended)
**Model: Sonnet 5 · effort: low.** A handful of one-line token edits; the
review is visual, not intellectual.

> In `src/app/globals.css`, convert the 22 `--text-*` font-size tokens added
> by the token-mapping migration from px to their exact rem equivalents
> (÷16, keep full precision: `--text-10-5: 10.5px` → `0.65625rem`). Token
> names keep their px meaning by design — do not rename. One commit, token
> block only — call sites don't change. Verify with `npm run
> check:design-tokens` plus a `/browse` pass at default browser font size
> (must be pixel-identical) and note that behavior under a user-enlarged
> browser font size now scales — that divergence is the point of the change,
> not a regression.

### Prompt 6 — scale convergence (separate project, needs a human eye)
**Model: Fable 5 (or Opus 5) · effort: high — and interactive, not fire-and-forget.**
Only after everything above: merging near-duplicate steps (10.5 vs 11px,
0.08 vs 0.09em, collapsing alpha steps, the 63/62/60 OG font sizes, snapping
the `1.15rem` Discord icon to `size-4.5`) is a *design decision* with
visible output. Post-migration it's a one-line token edit per experiment
with one visual review — do it with a design-review pass per change, not as
a batch codemod. This is the "converge" operation the safety section warns
about; it was deliberately excluded from every prompt above.
