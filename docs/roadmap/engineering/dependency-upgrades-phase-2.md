# Phase 2 — Isolated Leaf Majors (detailed execution plan)

_Last updated: 2026-06-24. Companion to [dependency-upgrades.md](../../archive/feature-plans/dependency-upgrades-phase-1.md)._

Five major-version bumps with small, isolated blast radius. Each is researched
against this repo's **actual call sites** (not generic changelogs), so the
required edits below are concrete. **One package per branch, one PR each**, gate
green before moving on.

## TL;DR — what each upgrade actually costs

| # | Package | Bump | Code changes? | Risk |
|---|---|---|---|---|
| 1 | `@huggingface/transformers` | 3.8.1 → 4.2.0 | **None** | None — no embedding drift, no reindex |
| 2 | `sharp` | 0.33.5 → 0.35.2 | **None** | None — verify Docker glibc only |
| 3 | `lucide-react` | 0.460.0 → 1.21.0 | **2 files, 3 icons** | Low — mechanical rename |
| 4 | `js-yaml` | 4.2.0 → 5.1.0 | **1 import + delete 1 .d.ts** | Low |
| 5 | `typescript` | 5.9.3 → 6.0.3 | **tsconfig: 1 required edit** | Low–med — budget a few new errors |

**Suggested order: easiest-verifiable first** → transformers, sharp, lucide,
js-yaml, **typescript last** (TS 6's stricter checking can surface new errors
across the whole tree, so do it when nothing else is in flight to confound it).

### The gate (run after every package)

```bash
npx tsc --noEmit && npx next lint && \
  npm run test:inference && npm run test:validation && \
  npm run test:billing:catalog && npm run test:billing:routing
# transformers step also runs: npm run test:vectors
```

### Rollback

Each step is its own branch off `pre-upgrade-baseline`'s descendant. If a step
goes bad: `git checkout . && git checkout main` (or `git reset --hard` to the
prior green commit). No step depends on another within Phase 2 _except_ that
TypeScript goes last.

---

## 2.1 — `@huggingface/transformers` 3.8.1 → 4.2.0

**Consumer:** `src/lib/memory/embedder.ts` only (local ONNX embedder, `Xenova/all-MiniLM-L6-v2`, 384-dim).

**Research verdict: zero code changes, zero embedding drift.**

- `pipeline("feature-extraction", model)` — signature unchanged; task name still current.
- Output still a `Tensor`; `.tolist()` still returns `number[][]`. `{pooling:"mean", normalize:true}` semantics identical.
- **Critical (vector drift):** default dtype in **Node** resolves to `fp32` in *both* v3 and v4 (`DEFAULT_DEVICE_DTYPE_MAPPING` is identical; Node default device = `cpu` → `model.onnx`). Mean-pool + L2-normalize math is byte-identical. **Stored vectors stay comparable — `vectorIndexedThrough` will NOT trigger re-embedding.** (The "q8 default" in v4 docs is the WASM/browser path only.)
- Keep the `Xenova/...` model id. v4 docs *prefer* `onnx-community/all-MiniLM-L6-v2-ONNX` but it's a recommendation, not a rename — **switching repos would itself force a reindex, so do not switch.**
- `onnxruntime-node` 1.21→1.24 (transitive), ESM/CJS export surface unchanged, dynamic `import()` still works. Tokenizers split into transitive `@huggingface/tokenizers` — nothing to install.

**Steps**
1. `npm i @huggingface/transformers@4`
2. No source edits.
3. Gate **plus** `npm run test:vectors` (and one smoke embed to confirm the cached model reloads — it will).

---

## 2.2 — `sharp` 0.33.5 → 0.35.2

**Consumer:** `src/lib/characters/card-sanitizer.ts` `reencodeImage()` only:
`sharp(bytes,{limitInputPixels,pages:1}).resize({fit:"inside",withoutEnlargement:true}).png({compressionLevel:9}).toBuffer()`.

**Research verdict: no code changes.** Every option we use is unchanged and
un-deprecated across 0.34/0.35. Removed APIs in this range (`failOnError`,
`paletteBitDepth`, deprecated sharpen props, `jp2k`→`jp2`) — we use none.

**Operational checks (non-code):**
- **Node floor rose to ≥20.9.0 in 0.35.0** — Node 24 satisfies it. ✓
- **Docker:** prebuilt linux binaries need **glibc ≥ 2.26** (any current `node:20`/`node:24` official base is fine — confirm we're not on something ancient like Debian Stretch). Ensure the image installs prebuilt binaries (it does) — 0.35.0 removed the auto source-compile `install` script, which is irrelevant unless forcing a from-source build.
- **PNG output:** no encoding defaults changed. Bundled libvips rose to 8.18.3, so exact compressed bytes *may* differ (identical decoded image). **If any test asserts an exact PNG byte-hash, regenerate that fixture.**

**Steps**
1. `npm i sharp@0.35`
2. No source edits.
3. Gate. Then a card-import/sanitize smoke (the sanitizer path) — verify a real character card round-trips.
4. Verify the Docker build still resolves prebuilt binaries (next deploy / a local `docker build`).

---

## 2.3 — `lucide-react` 0.460.0 → 1.21.0

**Consumers:** 24 import sites, 41 unique icons. **Only 3 icons break** (deprecated
aliases removed in v1.0), across **exactly 2 files** (verified):

| Old (ours) | New | File(s) |
|---|---|---|
| `AlertCircle` | `CircleAlert` | `src/components/auth/auth-ui.tsx` |
| `CheckCircle2` | `CircleCheck` | `src/components/auth/auth-ui.tsx` |
| `MoreVertical` | `EllipsisVertical` | `src/components/character-actions.tsx` |

⚠️ **`CheckCircle2` → `CircleCheck`, NOT `CircleCheckBig`** — the old `check-circle-2`
alias maps to `circle-check` (plain check-in-circle). Verify the glyph visually
after swapping. The other 38 icons are canonical and unaffected (incl. lookalikes
`Loader2`, `Maximize2`, `Trash2`, `ShieldAlert`, `MessagesSquare` — all still valid).

**Other 1.0 notes:**
- Build is now ESM+CJS only (UMD dropped) — Next bundles fine, no action.
- **Icons now default to `aria-hidden="true"`.** Grep for icon-only interactive controls; any that relied on the icon for its accessible name now needs an explicit `aria-label`. (Low likelihood here, but worth one pass.)
- No import-path / tree-shaking change; React 18 still supported (no React 19 requirement).

**Steps**
1. `npm i lucide-react@1`
2. Edit the 2 files — change **both** the import identifier **and** the JSX tag for each of the 3 icons (6 occurrences total).
3. Verify: `grep -rn 'AlertCircle\|CheckCircle2\|MoreVertical' src/` returns **zero hits**.
4. Quick a11y grep for icon-only buttons.
5. Gate + a visual check of the auth page and the character-actions menu (`/design-review` or `/browse`) — `tsc` won't catch a wrong glyph.

---

## 2.4 — `js-yaml` 4.2.0 → 5.1.0

**Consumer:** `src/lib/billing/char-catalog.ts` + hand-written `src/types/js-yaml.d.ts`.
`yaml.load(raw,{filename})` (lines 220, 418), `yaml.dump(obj,{lineWidth:100,noRefs:true})` (line 424).

**Research verdict: 3 small changes.** `load`/`dump` and our options
(`filename`, `lineWidth`, `noRefs`) all survive v5 unchanged. The real break is
the **dropped ESM default export**.

**Required changes**
1. **`char-catalog.ts:17`** — default import breaks (no default export in v5). Swap to a namespace import so every `yaml.*` call below stays unchanged:
   ```ts
   - import yaml from "js-yaml";
   + import * as yaml from "js-yaml";
   ```
2. **Delete `src/types/js-yaml.d.ts`** — v5 ships its own bundled types; our ambient decl now conflicts and falsely declares a `default` export that masks the break.
3. **`package.json`** — bump to `^5.1.0`. (No `@types/js-yaml` involved; no Node floor.)

**Behavior shifts — no code change needed, but know them:**
- v5 default schema is YAML-1.2 `CORE_SCHEMA`: **merge keys `<<` are off by default** (our `char-models.yaml` doesn't use them; also closes a prototype-pollution CVE), and `yes/no/on/off` parse as **strings** not booleans (we only use `true`/`false`). 
- `load('')` now **throws** instead of returning `undefined` — flows into our existing fail-loud / non-cached error path, fine.
- `dump` output may reformat cosmetically (rewritten dumper, but defaults aim for back-compat); self-consistent via our re-validate + round-trip.

**Steps**
1. `npm i js-yaml@5`
2. Apply the import swap + delete the `.d.ts`.
3. Gate, emphasis on `npm run test:billing:catalog` + `test:billing:routing` (the catalog parse/dump path). Optionally test an admin catalog edit round-trip (load→dump→reload).

---

## 2.5 — `typescript` 5.9.3 → 6.0.3  _(do LAST)_

**Gate tool itself** (`tsc --noEmit`). Toolchain compatible: typescript-eslint
8.62 supports `<6.1.0` (TS 6.0.3 OK, no warning), eslint-config-next & Next 14
have no TS upper bound. **6.0 is still the classic JS `tsc`** (the Go/native
rewrite is 7.0) — run it exactly as today.

**Required tsconfig edit**
- TS 6 changes the `types` default to `[]` (was: auto-discover all `@types/*`).
  We have no `types` field, so ambient `@types/node` globals (`process` — used
  ~84×, `Buffer`, etc.) would vanish → "Cannot find name 'process'". **Add:**
  ```jsonc
  "types": ["node"]
  ```
  (React/pg come in via `import`, so only the ambient node globals need declaring.)

**Recommended tsconfig edits**
- **Remove `"baseUrl": "."`** — deprecated in 6.0, *removed* in 7.0. Our `paths`
  (`@/*` → `./src/*`) are already relative and resolve without it. (Alternative:
  keep it + add `"ignoreDeprecations": "6.0"`, but removing now de-risks the 7.0 jump.)
- **Optional:** drop `"dom.iterable"` from `lib` (now an empty stub folded into `lib.dom.d.ts`).

**Expect a handful of NEW errors** (source-level, not config) from:
- stricter generic / **generic-JSX function-expression** checking (most likely spot, we're TSX-heavy),
- reduced `this` context-sensitivity (mostly removes errors, can shift inference).
None of the headline 6.0 *removals* touch us — no `import...assert`, no
`downlevelIteration`/`outFile`, no AMD/UMD/SystemJS. `skipLibCheck:true` shields
us from new errors inside dependency `.d.ts`.

**Steps**
1. `npm i -D typescript@6`
2. tsconfig: add `types:["node"]`; remove `baseUrl`; (optional) drop `dom.iterable`.
3. `npx tsc --noEmit` → triage the handful of new errors (expect a few `.tsx` callbacks, not a wall).
4. Full gate. Then run the **complete** `test:*` suite before merging — TS 6 is the broadest-reach Phase 2 change.

---

## Progress checklist

- [ ] 2.1 transformers 4 — bump, `test:vectors`, gate
- [ ] 2.2 sharp 0.35 — bump, Docker/glibc check, gate
- [ ] 2.3 lucide-react 1 — 3-icon rename in 2 files, visual check, gate
- [ ] 2.4 js-yaml 5 — namespace import + delete `.d.ts`, gate
- [ ] 2.5 typescript 6 — tsconfig `types:["node"]` (+ remove baseUrl), triage new errors, full suite
