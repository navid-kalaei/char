# Design token mapping — arbitrary values → tokens/utilities

Prompt-1 artifact of the migration plan in
`docs/archive/code-quality/design-magic-numbers-audit.md` ("Mitigation safety"
rules apply). Inventory taken 2026-07-30 by ripgrep over `src/**/*.{tsx,ts,css}`
(`sort | uniq -c`); every replacement below is **value-identical** (tokenize
only — no converge). No source files were changed to produce this document.

**Dispositions** (exactly one per row):

- **(a)** — standard Tailwind utility whose value is *identical* (proof in the
  last column).
- **(b)** — new `@theme` token holding the *exact* current value (font sizes in
  px for now; the rem flip is prompt 5). All proposed tokens are compiled-and
  -verified against this project's Tailwind 4.3.1 + `globals.css` theme (probe
  build via `@tailwindcss/postcss`) — every namespace below actually emits.
- **(c)** — leave as-is (legitimate one-off / idiomatic). OG-route inline
  styles additionally get a plain constants file (Appendix B).

## Verification facts the mappings rest on (all probe-compiled, not assumed)

1. **`--spacing: 0.25rem`** (Tailwind default; this project does not override
   it). Bare spacing utilities accept any multiple of 0.25, so **every integer
   px value maps**: `w-[18px]` → `w-4.5` emits `width: calc(var(--spacing) * 4.5)`
   = 18px at the default 16px root. Fractional steps (`w-4.25`, `py-0.75`,
   `h-52.5`) all verified to emit.
2. **Byte-identical vs computed-identical.** `z-100`, `border-3`, `ring-3`,
   `aspect-3/4`, `shadow-*` tokens emit byte-identical CSS to their arbitrary
   forms. Spacing/radius/font mappings emit `calc(var(--spacing)*n)` / rem-based
   values that **compute** to the same px at default browser font size — the
   prompt-2/3 verification for those rows is the pixel-diff screenshot pass, not
   a CSS-text diff. (The audit's own flagship example `rounded-[10px]` →
   `rounded-md` is in this class: `calc(0.75rem − 2px)` = 10px.)
3. **`text-[12px]` ≠ `text-xs` and `text-[14px]` ≠ `text-sm`.** The named
   utilities also emit `line-height: var(--tw-leading, var(--text-xs--line-height))`;
   the arbitrary values set font-size only. Mapping to the defaults would
   silently add a line-height → **not** value-identical. Both get custom tokens.
   A custom `--text-N` token *without* a `--text-N--line-height` companion emits
   font-size only (probe-verified) — safe.
4. **`leading-<bare number>` is spacing-based in v4**: `leading-1.7` would emit
   `line-height: calc(var(--spacing) * 1.7)` = **6.8px**, not unitless 1.7.
   Unitless line-heights therefore use hyphen-named tokens (`--leading-1-7`),
   never bare numbers. Corollary: `leading-[15px]` *does* map to bare
   `leading-3.75` (15px). Watch the dot-vs-hyphen footgun in review.
5. **`border-<bare>` accepts integers only** — `border-3` emits 3px
   (byte-identical); `border-1.5` emits nothing. 1.5px/4.5px use the
   `--border-width-*` namespace (probe-verified, sided variants included);
   ring uses `--ring-width-*` (probe-verified, emits
   `0 0 0 calc(1.5px + var(--tw-ring-offset-width))` — same as `ring-[1.5px]`).
6. **Color tokens + `/n` modifiers** compile to
   `color-mix(in oklab, <color> n%, transparent)` behind an `@supports` guard —
   same rendered alpha as `hsl(var(--x)/0.n)` in every color-mix-capable browser
   (2023+); the no-support fallback is the solid color. Accepted, noted.
7. **Comment artifacts excluded from counts** (matched the grep but are not
   live classes): `from-[hsl(var(--ad-from))]` / `to-[hsl(var(--ad-to))]` +
   `max-w-[min(...)]` + `grid-cols-[repeat(...)]` (globals.css comments),
   `from-[…]`/`to-[…]` (discover-toolbar comment), `pb-[max(14px,env(…))]` /
   `pb-[calc(26px+env(…))]` (app-nav comments), `bottom-[calc(64px+env(…))]`
   (image-studio comment). The audit's per-prefix sizing counts also
   double-counted substrings (`min-w-[` matches `w-[`); counts below are exact
   per full utility.

   **Correction (2026-07-30, prompt-2 execution):** the
   `tab-bar-clearance.test.ts` comment (and this doc's own quoting of it) is
   *not* harmless like the others — `@source not "**/*.md"` only excludes
   markdown inside `src/app/`, not `docs/`, so a `pb-[calc(N px +
   env(safe-area-inset-bottom))]`-shaped placeholder with a non-numeric `N`
   crashes the whole Tailwind build the moment any scanned file (`.ts`, `.md`,
   anywhere in the repo) quotes it contiguously — this doc doing so was itself
   a live incident, fixed by spacing the placeholder out in both files. Keep
   any future `<N>`-style placeholder non-contiguous in prose.
8. Prompt-2 execution note: after adding `@theme` tokens, Turbopack can serve a
   stale `globals.css` — `rm -rf .next` before verifying (known issue).

---

## Category 1 — arbitrary font sizes (460 live)

All (b): no default matches safely (fact 3). Tokens are px now; prompt 5 flips
the token *values* to exact rem (names keep their px meaning by design).

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `text-[8px]` | 2 | (b) | `--text-8: 8px` → `text-8` | no default = 8px |
| `text-[8.5px]` | 1 | (b) | `--text-8-5: 8.5px` → `text-8-5` | |
| `text-[9px]` | 25 | (b) | `--text-9: 9px` → `text-9` | |
| `text-[9.5px]` | 14 | (b) | `--text-9-5: 9.5px` → `text-9-5` | |
| `text-[10px]` | 113 | (b) | `--text-10: 10px` → `text-10` | |
| `text-[10.5px]` | 77 | (b) | `--text-10-5: 10.5px` → `text-10-5` | probe-verified: emits font-size only |
| `text-[11px]` | 90 | (b) | `--text-11: 11px` → `text-11` | |
| `text-[11.5px]` | 31 | (b) | `--text-11-5: 11.5px` → `text-11-5` | |
| `text-[12px]` | 2 | (b) | `--text-12: 12px` → `text-12` | **not** `text-xs` (fact 3) |
| `text-[12.5px]` | 32 | (b) | `--text-12-5: 12.5px` → `text-12-5` | |
| `text-[13px]` | 35 | (b) | `--text-13: 13px` → `text-13` | |
| `text-[13.5px]` | 11 | (b) | `--text-13-5: 13.5px` → `text-13-5` | |
| `text-[14px]` | 5 | (b) | `--text-14: 14px` → `text-14` | **not** `text-sm` (fact 3) |
| `text-[14.5px]` | 1 | (b) | `--text-14-5: 14.5px` → `text-14-5` | |
| `text-[15px]` | 8 | (b) | `--text-15: 15px` → `text-15` | |
| `text-[15.5px]` | 2 | (b) | `--text-15-5: 15.5px` → `text-15-5` | |
| `text-[17px]` | 6 | (b) | `--text-17: 17px` → `text-17` | |
| `text-[19px]` | 1 | (b) | `--text-19: 19px` → `text-19` | |
| `text-[21px]` | 1 | (b) | `--text-21: 21px` → `text-21` | |
| `text-[22px]` | 1 | (b) | `--text-22: 22px` → `text-22` | |
| `text-[26px]` | 1 | (b) | `--text-26: 26px` → `text-26` | decorative quote glyph, `c/[id]` page |
| `text-[27px]` | 1 | (b) | `--text-27: 27px` → `text-27` | |
| `text-[0.85em]` | 1 | (c) | leave | inline-code in chat markdown (`message-content.tsx`) — em-relative to the surrounding message text by design; a static token can't express it |

## Category 2 — border-radius (94)

`--radius: 0.75rem` (12px) → `rounded-sm/md/lg` = 8/10/12px in this project.

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `rounded-[10px]` | 56 | (a) | `rounded-md` | `--radius-md = calc(var(--radius) − 2px)` = 12px − 2px = **10px** |
| `rounded-[9px]` | 14 | (b) | `--radius-9: 9px` → `rounded-9` | probe-verified |
| `rounded-[7px]` | 8 | (b) | `--radius-7: 7px` → `rounded-7` | |
| `rounded-[11px]` | 4 | (b) | `--radius-11: 11px` → `rounded-11` | |
| `rounded-[5px]` | 3 | (b) | `--radius-5: 5px` → `rounded-5` | |
| `rounded-t-[20px]` | 3 | (b) | `--radius-20: 20px` → `rounded-t-20` | sided variants consult the same namespace (probe-verified) |
| `rounded-br-[4px]` | 2 | (b) | `--radius-4: 4px` → `rounded-br-4` | default `--radius-sm` (0.25rem = 4px) is **overridden** to 8px here, so 4px has no standard name |
| `rounded-[14px]` | 1 | (b) | `--radius-14: 14px` → `rounded-14` | |
| `rounded-[22px]` | 1 | (b) | `--radius-22: 22px` → `rounded-22` | |
| `rounded-br-[3px]` | 1 | (b) | `--radius-3: 3px` → `rounded-br-3` | |
| `rounded-[inherit]` | 1 | (c) | leave | idiomatic overlay-matches-parent |

## Category 3 — arbitrary sizing (166 live)

Audit said 244; the delta is substring double-counting (fact 7). All px/rem
rows are (a) via the bare spacing scale (fact 1: class number = px ÷ 4).
Percentages, viewport units, and `calc()` stay (c) — no Tailwind namespace
holds them and each is a one-off proportion.

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `w-[26px]` | 5 | (a) | `w-6.5` | 26 ÷ 4 = 6.5 |
| `w-[18px]` | 3 | (a) | `w-4.5` | |
| `w-[17px]` | 3 | (a) | `w-4.25` | probe-verified fractional |
| `w-[52px]` | 2 | (a) | `w-13` | |
| `w-[34px]` | 2 | (a) | `w-8.5` | |
| `w-[22px]` | 2 | (a) | `w-5.5` | |
| `w-[104px]` | 1 | (a) | `w-26` | |
| `w-[92px]` | 1 | (a) | `w-23` | |
| `w-[84px]` | 1 | (a) | `w-21` | |
| `w-[72px]` | 1 | (a) | `w-18` | |
| `w-[38px]` | 1 | (a) | `w-9.5` | |
| `w-[30px]` | 1 | (a) | `w-7.5` | |
| `w-[15px]` | 1 | (a) | `w-3.75` | |
| `w-[400px]` | 1 | (a) | `w-100` | |
| `w-[340px]` | 1 | (a) | `w-85` | |
| `w-[330px]` | 1 | (a) | `w-82.5` | |
| `w-[300px]` | 1 | (a) | `w-75` | |
| `w-[290px]` | 1 | (a) | `w-72.5` | |
| `w-[180px]` | 1 | (a) | `w-45` | |
| `w-[1.15rem]` | 1 | (c) | leave | Discord icon (`auth-form.tsx`), paired with `h-[1.15rem]` — 18.4px is off the 0.25-step grid; snapping to `size-4.5` is a converge decision |
| `w-[85%]` `w-[78%]` `w-[72%]` `w-[70%]` `w-[62%]` `w-[55%]` `w-[52%]` | 1 each | (c) | leave | skeleton-shimmer proportions; percentages have no token namespace (fraction forms like `w-17/20` exist but read worse — not proposed) |
| `w-[calc(100%-1.25rem)]` | 1 | (c) | leave | `calc()` per audit rules |
| `h-[18px]` | 9 | (a) | `h-4.5` | |
| `h-[26px]` | 5 | (a) | `h-6.5` | |
| `h-[17px]` | 3 | (a) | `h-4.25` | |
| `h-[120px]` | 3 | (a) | `h-30` | |
| `h-[88px]` | 2 | (a) | `h-22` | |
| `h-[150px]` | 2 | (a) | `h-37.5` | |
| `h-[104px]` | 2 | (a) | `h-26` | |
| `h-[72px]` | 1 | (a) | `h-18` | |
| `h-[52px]` | 1 | (a) | `h-13` | |
| `h-[50px]` | 1 | (a) | `h-12.5` | |
| `h-[42px]` | 1 | (a) | `h-10.5` | |
| `h-[30px]` | 1 | (a) | `h-7.5` | |
| `h-[22px]` | 1 | (a) | `h-5.5` | |
| `h-[15px]` | 1 | (a) | `h-3.75` | |
| `h-[110px]` | 1 | (a) | `h-27.5` | |
| `h-[140px]` | 1 | (a) | `h-35` | |
| `h-[210px]` | 1 | (a) | `h-52.5` | |
| `h-[21rem]` | 1 | (a) | `h-84` | 21rem ÷ 0.25rem = 84 |
| `h-[1.15rem]` | 1 | (c) | leave | pair of `w-[1.15rem]` above |
| `size-[22px]` | 6 | (a) | `size-5.5` | |
| `size-[26px]` | 2 | (a) | `size-6.5` | |
| `size-[52px]` | 1 | (a) | `size-13` | |
| `size-[46px]` | 1 | (a) | `size-11.5` | |
| `size-[34px]` | 1 | (a) | `size-8.5` | |
| `size-[30px]` | 1 | (a) | `size-7.5` | |
| `size-[18px]` | 1 | (a) | `size-4.5` | |
| `min-w-[18px]` | 5 | (a) | `min-w-4.5` | |
| `min-w-[720px]` | 2 | (a) | `min-w-180` | |
| `min-w-[640px]` | 2 | (a) | `min-w-160` | |
| `min-w-[920px]` | 1 | (a) | `min-w-230` | |
| `min-w-[560px]` | 1 | (a) | `min-w-140` | |
| `min-w-[260px]` | 1 | (a) | `min-w-65` | |
| `min-w-[240px]` | 1 | (a) | `min-w-60` | |
| `min-w-[220px]` | 1 | (a) | `min-w-55` | |
| `min-w-[150px]` | 1 | (a) | `min-w-37.5` | |
| `min-w-[15px]` | 1 | (a) | `min-w-3.75` | app-nav badge; **paired with `leading-[15px]`** (same element) — replace together |
| `min-w-[16rem]` | 1 | (a) | `min-w-64` | |
| `min-w-[10rem]` | 1 | (a) | `min-w-40` | |
| `min-h-[44px]` | 3 | (a) | `min-h-11` | 44px tap-target |
| `min-h-[120px]` | 2 | (a) | `min-h-30` | |
| `min-h-[520px]` | 1 | (a) | `min-h-130` | |
| `min-h-[420px]` | 1 | (a) | `min-h-105` | |
| `min-h-[300px]` | 1 | (a) | `min-h-75` | |
| `min-h-[160px]` | 1 | (a) | `min-h-40` | |
| `min-h-[130px]` | 1 | (a) | `min-h-32.5` | |
| `min-h-[80px]` | 1 | (a) | `min-h-20` | |
| `max-w-[640px]` | 2 | (a) | `max-w-160` | no `--container-*` step equals 40rem, so spacing form |
| `max-w-[280px]` | 2 | (a) | `max-w-70` | |
| `max-w-[16rem]` | 2 | (a) | `max-w-64` | |
| `max-w-[110rem]` | 2 | (b) | `--container-page-wide: 110rem` → `max-w-page-wide` | `public-header.tsx` + Discover page — the 110rem ceiling **must agree** with `--container-list: min(96vw, 110rem)`; a named token makes the pairing visible (fragility rule 3), where `max-w-440` would hide it |
| `max-w-[960px]` | 1 | (a) | `max-w-240` | |
| `max-w-[560px]` | 1 | (a) | `max-w-140` | |
| `max-w-[260px]` | 1 | (a) | `max-w-65` | |
| `max-w-[230px]` | 1 | (a) | `max-w-57.5` | |
| `max-w-[220px]` | 1 | (a) | `max-w-55` | |
| `max-w-[19rem]` | 1 | (a) | `max-w-76` | |
| `max-w-[18rem]` | 1 | (a) | `max-w-72` | |
| `max-w-[92%]` `max-w-[88%]` `max-w-[85%]` `max-w-[78%]` `max-w-[72%]` | 2 each | (c) | leave | chat-bubble / media proportions (percentage — see `w-[%]` rationale) |
| `max-w-[70%]` `max-w-[45%]` | 1 each | (c) | leave | same |
| `max-w-[calc(100vw-1rem)]` | 5 | (c) | leave | `calc()` per audit rules |
| `max-w-[calc(100vw-2rem)]` | 1 | (c) | leave | |
| `max-h-[70vh]` | 4 | (c) | leave | viewport-relative one-offs (modals/sheets) |
| `max-h-[82vh]` | 2 | (c) | leave | |
| `max-h-[92dvh]` `max-h-[85vh]` `max-h-[85dvh]` `max-h-[78vh]` `max-h-[60vh]` `max-h-[50dvh]` `max-h-[45vh]` | 1 each | (c) | leave | |
| `max-h-[160px]` | 1 | (a) | `max-h-40` | |

## Category 4 — opacity `/n` modifiers (904 live)

All **(c)** — the slash syntax is idiomatic Tailwind; the audit's own
recommendation is converge-later-or-skip, which is out of scope for this pass.
Inventoried for completeness (counts are uses of that alpha step across all
color utilities):

| Step | `/5` | `/6` | `/7` | `/8` | `/10` | `/12` | `/15` | `/20` | `/25` | `/30` | `/35` | `/40` | `/45` | `/50` | `/55` | `/60` | `/65` | `/70` | `/75` | `/80` | `/85` | `/90` | `/95` |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Count | 22 | 4 | 1 | 10 | 96 | 6 | 58 | 49 | 13 | 59 | 23 | 143 | 5 | 70 | 12 | 79 | 1 | 126 | 4 | 40 | 42 | 33 | 8 |

## Category 5 — spacing (48 live)

Same spacing-scale rule as category 3.

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `py-[3px]` | 8 | (a) | `py-0.75` | 3 ÷ 4 = 0.75 (probe-verified step) |
| `gap-[3px]` | 5 | (a) | `gap-0.75` | |
| `py-[5px]` | 2 | (a) | `py-1.25` | |
| `px-[11px]` | 2 | (a) | `px-2.75` | |
| `py-[9px]` | 1 | (a) | `py-2.25` | |
| `py-[2px]` | 1 | (a) | `py-0.5` | |
| `py-[11px]` | 1 | (a) | `py-2.75` | |
| `px-[18px]` | 1 | (a) | `px-4.5` | |
| `p-[3px]` | 1 | (a) | `p-0.75` | |
| `pl-[26px]` | 1 | (a) | `pl-6.5` | |
| `pl-[22px]` | 1 | (a) | `pl-5.5` | |
| `pb-[5px]` | 1 | (a) | `pb-1.25` | |
| `pb-[18px]` | 1 | (a) | `pb-4.5` | |
| `pt-[72px]` | 1 | (a) | `pt-18` | |
| `ml-[38px]` | 1 | (a) | `ml-9.5` | |
| `gap-[18px]` | 1 | (a) | `gap-4.5` | |
| `top-[22px]` | 1 | (a) | `top-5.5` | |
| `top-[18px]` | 1 | (a) | `top-4.5` | |
| `bottom-[68px]` | 0 | — | — | gone (2026-09-28): every docked mobile bar uses `bottom-(--tab-bar-clearance)` from `globals.css`, guarded by `tab-bar-clearance.test.ts` |
| `bottom-[84px]` | 1 | (a) | `bottom-21` | same element, `sm:` variant |
| `bottom-[18px]` | 1 | (a) | `bottom-4.5` | |
| `pb-[max(0.5rem,env(safe-area-inset-bottom))]` | 4 | (c) | leave | safe-area per audit rules |
| `pb-[max(0.75rem,env(safe-area-inset-bottom))]` | 2 | (c) | leave | |
| `pb-[max(1rem,env(safe-area-inset-bottom))]` | 1 | (c) | leave | |
| `pt-[max(0.5rem,env(safe-area-inset-top))]` | 1 | (c) | leave | |
| `pb-[calc(72px+env(safe-area-inset-bottom))]` | 2 | (c) | leave | guarded by `tab-bar-clearance.test.ts` — codemods must not touch |
| `bottom-[calc(64px+env(safe-area-inset-bottom))]` | 0 | — | — | gone (2026-09-28): replaced by `bottom-(--tab-bar-clearance)` (it sat ~4 px under the 68 px bar, VT-034) |
| `pt-[8vh]` `pt-[10vh]` | 1 each | (c) | leave | viewport-relative one-offs |

## Category 6 — letter-spacing / line-height (55)

Tracking token names = hundredths of an em. Note: **all** `0.01em`/`0.02em`
uses are the *negative* form (`-tracking-[0.01em]`) — the negative utility
prefix composes with tokens (`-tracking-1`).

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `tracking-[0.08em]` | 13 | (b) | `--tracking-8: 0.08em` → `tracking-8` | probe-verified |
| `tracking-[0.09em]` | 9 | (b) | `--tracking-9: 0.09em` → `tracking-9` | |
| `tracking-[0.04em]` | 7 | (b) | `--tracking-4: 0.04em` → `tracking-4` | |
| `-tracking-[0.01em]` | 6 | (b) | `--tracking-1: 0.01em` → `-tracking-1` | negative form at every site |
| `tracking-[0.06em]` | 4 | (b) | `--tracking-6: 0.06em` → `tracking-6` | |
| `tracking-[0.05em]` | 2 | (a) | `tracking-wider` | default `--tracking-wider: 0.05em` — exact |
| `-tracking-[0.02em]` | 1 | (b) | `--tracking-2: 0.02em` → `-tracking-2` | negative form (positive 0.025em ≠ `tracking-wide`'s value here, and 0.02 ≠ 0.025 anyway) |
| `leading-[1.7]` | 4 | (b) | `--leading-1-7: 1.7` → `leading-1-7` | hyphen name required — bare `leading-1.7` is spacing-based (fact 4) |
| `leading-[1.6]` | 4 | (b) | `--leading-1-6: 1.6` → `leading-1-6` | |
| `leading-[1.65]` | 1 | (b) | `--leading-1-65: 1.65` → `leading-1-65` | 1.65 ≠ `leading-relaxed` (1.625) |
| `leading-[1.5]` | 1 | (a) | `leading-normal` | default `--leading-normal: 1.5` — exact |
| `leading-[1.45]` | 1 | (b) | `--leading-1-45: 1.45` → `leading-1-45` | |
| `leading-[15px]` | 1 | (a) | `leading-3.75` | 15px = 3.75 × 4px (fact 4 corollary); paired with `min-w-[15px]` on the app-nav badge |
| `leading-[0.4]` | 1 | (c) | leave | decorative squished quote glyph (`c/[id]` page, `aria-hidden`) — a one-off visual trick, not a text style |

## Category 7 — inline `style={{}}` raw numbers (~40 in OG/icon routes)

All **(c)** per the audit — Satori/`ImageResponse` can't use Tailwind. The fix
is a plain constants module (Appendix B), not tokens. The remaining inline
styles in app components are **dynamic values** (computed bar widths in
`admin/analytics/charts.tsx` + `admin/billing/platform-overview.tsx`, drag
transforms in `image-lightbox.tsx`, selection coords in
`memory-selection-toolbar.tsx`, staggered `animationDelay` in
`discover-feed.tsx`, textarea `minHeight` from a rows prop in
`creator-field.tsx`, theme swatches in `app-theme-shell.tsx`) or
`env(safe-area-inset-*)` expressions (`app-nav.tsx`, `modal.tsx`,
`reaction-bar.tsx`, `use-persona.tsx`, `character-hero-ctas.tsx`,
`s/[id]` page) — all legitimately dynamic, no action.

## Category 8 — bespoke box-shadows (9 recipes)

All (b) — the missing elevation scale. `--shadow-*` tokens are probe-verified,
including ones carrying live `var()` and the colorless halo (byte-identical
emission, still composes with `shadow-primary/20`). Names are proposals; rename
in review at will — values are exact.

| Current | Count | Disp. | Replacement | Site |
|---|---|---|---|---|
| `shadow-[0_12px_34px_rgba(0,0,0,0.45)]` | 2 | (b) | `--shadow-pop: 0 12px 34px rgba(0, 0, 0, 0.45)` → `shadow-pop` | profile-avatar |
| `shadow-[0_20px_50px_rgba(0,0,0,.55)]` | 1 | (b) | `--shadow-modal: 0 20px 50px rgba(0, 0, 0, 0.55)` → `shadow-modal` | share-sheet |
| `shadow-[0_16px_40px_rgba(0,0,0,0.45)]` | 1 | (b) | `--shadow-float: 0 16px 40px rgba(0, 0, 0, 0.45)` → `shadow-float` | image-studio |
| `shadow-[0_4px_12px_rgba(0,0,0,0.5)]` | 1 | (b) | `--shadow-pop-sm: 0 4px 12px rgba(0, 0, 0, 0.5)` → `shadow-pop-sm` | profile-avatar |
| `shadow-[0_4px_16px_-4px_hsl(var(--ad-to)/0.5)]` | 1 | (b) | `--shadow-ad-glow: 0 4px 16px -4px hsl(var(--ad-to) / 0.5)` → `shadow-ad-glow` | discover-toolbar (After Dark) |
| `shadow-[0_2px_10px_-2px_hsl(var(--ad-to)/0.5)]` | 1 | (b) | `--shadow-ad-glow-sm: 0 2px 10px -2px hsl(var(--ad-to) / 0.5)` → `shadow-ad-glow-sm` | discover-toolbar |
| `shadow-[0_0_0_3px]` | 1 | (b) | `--shadow-halo-3: 0 0 0 3px` → `shadow-halo-3` | `c/[id]` timeline dot — colorless recipe, color supplied by adjacent `shadow-primary/20` (byte-identical, probe-verified) |
| `shadow-[0_0_0_3px_hsl(var(--success)/0.1)]` | 1 | (b) | `--shadow-halo-success: 0 0 0 3px hsl(var(--success) / 0.1)` → `shadow-halo-success` | onboarding handle-form |
| `shadow-[#5865F2]` | 1 | (b) | `shadow-discord-brand` (color token, category 10) | resolves as shadow *color* since no `--shadow-discord-brand` recipe exists |

## Category 9 — grid template columns (22 live)

All **(c)** per the audit — legitimate one-off layouts. Inventoried:
`grid-cols-[1fr]` ×3, `grid-cols-[auto_1fr]` ×2, `grid-cols-[300px_1fr]` ×2,
`grid-cols-[1fr_320px]` ×2, `grid-cols-[1fr_260px]` ×2,
`grid-cols-[1fr_200px]` ×2, `grid-cols-[0fr]` ×2 (the animated-collapse trick,
paired with `transition-[grid-template-columns]`), and ×1 each:
`grid-cols-[minmax(220px,300px)_96px_78px_minmax(0,1fr)_108px_96px]`,
`grid-cols-[minmax(0,1fr)_auto]`, `grid-cols-[minmax(0,1fr)_392px]`,
`grid-cols-[1fr_auto]`, `grid-cols-[1fr_auto_1fr]`, `grid-cols-[10rem_1fr]`,
`grid-cols-[1.4fr_0.8fr_1fr]`.

## Category 10 — hardcoded hex/hsl colors (23 live)

Two constants: Discord brand blurple + its hover. Note the existing themed
`--color-discord` (`227 58% 55%`) is a *different* value — converging onto it
is a later design decision, out of scope. (The After Dark tokens — `--ad-from`/`--ad-to`,
`ad-accent`, `shadow-ad-glow*`, `bg-after-dark` — were deleted with the toggle on
2026-09-12; their rows below are historical.) The `--ad-to` rows ride the existing
After-Dark variables; the token name deliberately avoids `from`/`to` substrings
(see the `bg-after-dark` JIT-hazard comment in globals.css — that hazard is
about var names inside *arbitrary values*, but no reason to court it).

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `text-[#5865F2]` | 5 | (b) | `--color-discord-brand: #5865F2` → `text-discord-brand` | Discord brand blurple |
| `bg-[#5865F2]` | 2 | (b) | `bg-discord-brand` | same token |
| `border-[#5865F2]` | 1 | (b) | `border-discord-brand` | |
| `ring-[#5865F2]` | 1 | (b) | `ring-discord-brand` | |
| `shadow-[#5865F2]` | 1 | (b) | `shadow-discord-brand` | listed in cat. 8 too |
| `bg-[#4752C4]` | 1 | (b) | `--color-discord-brand-hover: #4752C4` → `bg-discord-brand-hover` | Discord hover blurple |
| `bg-[#4752c4]` | 1 | (b) | `bg-discord-brand-hover` | same value, lower-case spelling — own row per merge-nothing rule; same token |
| `text-[hsl(var(--ad-to))]` | 4 | (b) | `--color-ad-accent: hsl(var(--ad-to))` → `text-ad-accent` | probe-verified |
| `border-[hsl(var(--ad-to)/0.4)]` | 2 | (b) | `border-ad-accent/40` | color-mix ≡ alpha 0.4 (fact 6) |
| `border-[hsl(var(--ad-to)/0.7)]` | 1 | (b) | `border-ad-accent/70` | |
| `bg-[hsl(var(--ad-to)/0.2)]` | 1 | (b) | `bg-ad-accent/20` | |
| `bg-[hsl(var(--ad-to)/0.15)]` | 1 | (b) | `bg-ad-accent/15` | |
| `bg-[hsl(var(--ad-to)/0.1)]` | 1 | (b) | `bg-ad-accent/10` | |
| `bg-[hsl(var(--ad-to)/0.06)]` | 1 | (b) | `bg-ad-accent/6` | `/6` modifier already in use elsewhere in the codebase |
| `bg-[radial-gradient(circle_at_center,transparent_55%,hsl(var(--background))_100%)]` | 1 | (c) | leave | one-off vignette; promote to an `@utility` only if it recurs |
| `bg-[linear-gradient(to_top,rgba(0,0,0,0.92),rgba(0,0,0,0.5)_26%,transparent_60%)]` | 1 | (c) | leave | one-off scrim |

## Category 11 — arbitrary border widths (25 incl. ring)

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `border-[1.5px]` | 19 | (b) | `--border-width-1-5: 1.5px` → `border-1-5` | bare `border-1.5` is **invalid** (fact 5); namespace probe-verified |
| `ring-[1.5px]` | 2 | (b) | `--ring-width-1-5: 1.5px` → `ring-1-5` | separate namespace, same conceptual value — a deliberate duplicate pair, note for review |
| `border-l-[3px]` | 2 | (a) | `border-l-3` | byte-identical: `border-left-width: 3px` |
| `border-[3px]` | 1 | (a) | `border-3` | byte-identical |
| `ring-[3px]` | 1 | (a) | `ring-3` | probe-verified emission |
| `border-[4.5px]` | 1 | (b) | `--border-width-4-5: 4.5px` → `border-4-5` | image-model-picker selected state |

## Category 12 — z-index (2)

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `z-[100]` | 1 | (a) | `z-100` | byte-identical: `z-index: 100` (consent-gate — sits above everything by design; value unchanged) |
| `z-[60]` | 1 | (a) | `z-60` | byte-identical (memory-drawer overlay) |

## Category 13 — transform scale (5) + other filters

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `scale-[1.02]` | 2 | (a) | `scale-102` | `--tw-scale-*: 102%` ≡ 1.02 |
| `scale-[1.12]` | 2 | (a) | `scale-112` | |
| `scale-[1.03]` | 1 | (a) | `scale-103` | |
| `grayscale-[0.5]` | 2 | (a) | `grayscale-50` | `grayscale(50%)` ≡ `grayscale(0.5)` (probe-verified both emit) |
| `saturate-[1.18]` | 1 | (a) | `saturate-118` | `saturate(118%)` ≡ 1.18 |

## Beyond the audit's categories (found by the full sweep)

| Current | Count | Disp. | Replacement | Proof / note |
|---|---|---|---|---|
| `aspect-[3/4]` | 6 | (a) | `aspect-3/4` | byte-identical: `aspect-ratio: 3/4` (probe-verified) |
| `aspect-[1200/630]` | 1 | (a) | `aspect-1200/630` | byte-identical; the OG-image ratio (share-sheet preview) — also mirror the 1200/630 pair in the Appendix B constants |
| `transition-[width]` | 1 | (c) | leave | property-list transition, idiomatic |
| `transition-[grid-template-columns]` | 1 | (c) | leave | pairs with `grid-cols-[0fr/1fr]` collapse trick |
| `object-[center_20%]` | 1 | (c) | leave | one-off art crop (chat header) |
| `content-['']` | 1 | (c) | leave | idiomatic pseudo-element |
| `[animation-delay:150ms]` `[…:200ms]` `[…:300ms]` `[…:-100ms]` `[…:-200ms]` | 5 | (c) | leave | arbitrary *properties* (not values) for staggered/typing animations — idiomatic |

---

## Appendix A — consolidated new `@theme` tokens (the (b) set)

Exact values, ready for prompt 2. 22 font + 9 radius + 7 tracking + 4 leading +
8 shadow + 4 color + 3 border/ring + 1 container = **58 tokens**.

```css
/* font sizes — px today; prompt 5 converts values to exact rem, names keep px meaning */
--text-8: 8px;        --text-8-5: 8.5px;
--text-9: 9px;        --text-9-5: 9.5px;
--text-10: 10px;      --text-10-5: 10.5px;
--text-11: 11px;      --text-11-5: 11.5px;
--text-12: 12px;      --text-12-5: 12.5px;
--text-13: 13px;      --text-13-5: 13.5px;
--text-14: 14px;      --text-14-5: 14.5px;
--text-15: 15px;      --text-15-5: 15.5px;
--text-17: 17px;      --text-19: 19px;
--text-21: 21px;      --text-22: 22px;
--text-26: 26px;      --text-27: 27px;

/* radius (px = name); joins the existing sm/md/lg = 8/10/12px */
--radius-3: 3px;  --radius-4: 4px;  --radius-5: 5px;  --radius-7: 7px;
--radius-9: 9px;  --radius-11: 11px; --radius-14: 14px;
--radius-20: 20px; --radius-22: 22px;

/* tracking (hundredths of an em); 0.01/0.02 are used via the negative prefix */
--tracking-1: 0.01em; --tracking-2: 0.02em; --tracking-4: 0.04em;
--tracking-6: 0.06em; --tracking-8: 0.08em; --tracking-9: 0.09em;
/* (0.05em → tracking-wider, standard) */

/* leading (unitless; hyphen names required — see fact 4) */
--leading-1-45: 1.45; --leading-1-6: 1.6;
--leading-1-65: 1.65; --leading-1-7: 1.7;

/* shadows (elevation names are proposals; values exact) */
--shadow-pop: 0 12px 34px rgba(0, 0, 0, 0.45);
--shadow-pop-sm: 0 4px 12px rgba(0, 0, 0, 0.5);
--shadow-modal: 0 20px 50px rgba(0, 0, 0, 0.55);
--shadow-float: 0 16px 40px rgba(0, 0, 0, 0.45);
--shadow-ad-glow: 0 4px 16px -4px hsl(var(--ad-to) / 0.5);
--shadow-ad-glow-sm: 0 2px 10px -2px hsl(var(--ad-to) / 0.5);
--shadow-halo-3: 0 0 0 3px;
--shadow-halo-success: 0 0 0 3px hsl(var(--success) / 0.1);

/* colors */
--color-discord-brand: #5865F2;
--color-discord-brand-hover: #4752C4;
--color-ad-accent: hsl(var(--ad-to));

/* border/ring widths */
--border-width-1-5: 1.5px;
--border-width-4-5: 4.5px;
--ring-width-1-5: 1.5px;

/* page width — must stay in agreement with --container-list's 110rem ceiling */
--container-page-wide: 110rem;
```

Note on `.55` vs `0.55`: `shadow-[0_20px_50px_rgba(0,0,0,.55)]`'s token above
writes `0.55` — numerically identical, normalized spelling.

## Appendix B — OG/icon constants file plan (category 7's (c) fix)

One plain module (suggested: `src/app/og/og-styles.ts`) exporting the shared
numbers; the three Satori renderers import instead of re-typing. Distinct
values in play today:

- **Canvas:** 1200×630 (both OG routes; also the `aspect-[1200/630]` preview
  and `next`'s `size` export), 180×180 (apple-icon).
- **fontSize:** 132, 120, 63, 62, 60, 40, 34, 32, 30.
- **gap:** 57, 28, 18, 16, 14 · **marginTop:** 26, 20, 14, 10.
- **padding:** 64, 63, 50, `"14px 34px"` · **borderRadius:** 999, 16 ·
  avatar box 303, badge 50.
- **letterSpacing:** `-0.03em`, `-0.04em`, `0.08em`.

Near-duplicates (63/62/60, 64/63) are candidates for prompt-6 convergence,
**not** this pass — the constants file hoists exact current values only.

---

## Roll-up

| Disposition | Rows | Instances |
|---|---|---|
| (a) standard utility, identical value | 95 | ~248 |
| (b) new `@theme` token, exact value | 58 rows → 58 tokens | ~613 |
| (c) leave as-is | 60 | ~1,020 (904 of which are `/n` opacity) |

Byte-identical (a) rows (`z-*`, `border-3`/`border-l-3`/`ring-3`, `aspect-*`)
can be CSS-diff-verified; all other (a)/(b) rows are rem-vs-px
computed-identical and verify via the prompt-2 screenshot pixel-diff at default
browser font size.
