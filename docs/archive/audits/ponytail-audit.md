# Ponytail audit — over-engineering & duplication

Whole-`src` scan (435 files, ~62.7k lines) for over-engineering only — not
correctness, security, or perf. Verdict: **disciplined codebase**; findings are
duplication and dead residue, not sprawl. Work items are checkboxes, ranked
biggest-cut-first within each batch.

Verify after every batch: `npx tsc --noEmit` + `npm run lint`, plus the touched
`test:*` suite. Sibling to `docs/archive/code-quality/code-fragility-audit.md`.

Estimated total: **~300 lines, −1 dep** (cva, debatable).

---

## Batch 1 — pure dedup, zero behavior change (~120 lines, near-risk-free)

No logic moves; each is a straight extract-and-import.

- [ ] **`isSafeId` copied 5×** → extract one helper into `@/lib/db/id-set-store`,
  import it, delete the copies. *(flagged by two hunters independently)*
  - `src/lib/chat/chat-archive.ts:13`
  - `src/lib/chat/chat-trash.ts:13`
  - `src/lib/characters/character-archive.ts:13`
  - `src/lib/characters/character-trust.ts:25`
  - `src/lib/characters/publish-map.ts:21`

- [ ] **`Field` label-wrapper defined byte-identically 3×** → `character-form-sections.tsx:13`
  is already a superset; make that one shared, delete the copies.
  - `src/app/(app)/settings/settings-form.tsx:475`
  - `src/app/(app)/personas/persona-form.tsx:300`
  - `src/app/(app)/connection/connection-form-fields.tsx:61`

- [ ] **`Checkbox` label-wrapper defined identically 2×** → one shared component
  (can also absorb ~10 raw inline `type="checkbox"` sites).
  - `src/app/(app)/personas/persona-form.tsx:309`
  - `src/app/(app)/characters/character-form-sections.tsx:39`

- [ ] **`estimateTokens` is a pure pass-through** (`return countTokens(text, model, explicit)`,
  identical signature) → drop it, point its 10 callers at `countTokens`.
  Keep `estimateMessage(s)Tokens` — they add the `+4` overhead.
  - `src/lib/prompts/tokens.ts:21`

- [ ] **Duplicate type defs re-declared instead of imported:**
  - `CharacterOption` / `AnalyzedFile` → import from `src/lib/chat-import/commit.ts:33,38`
    — `src/app/(app)/import/chat-import-panel.tsx:19,37`
  - `SecretState` → import from `@/lib/connection/connection-types`
    — `src/lib/connection/secrets.ts:21`
  - `ModelInfo` → import the shared one from `connection-types.ts`
    — `src/lib/connection/connection.ts:15`

- [ ] **`revalidate: 300` hardcoded in all 4 discover files** (the 5-min TTL is
  meant to agree — fragility rule 3) → name `DISCOVER_REVALIDATE_SEC` once, import.
  - `src/lib/discover/discover-segments.ts:72`
  - `src/lib/discover/discover-trending.ts:89`
  - `src/lib/discover/discover-popularity.ts:49`
  - `src/lib/discover/discover-engaging.ts:75`

- [ ] **Dead exports — delete:**
  - `describeJobKind()` — exported, zero references in src or scripts. `src/lib/memory/memory-jobs.ts:200`
  - `selectEntries` / `SelectOptions` back-compat re-export — comment admits hot
    path imports `./lorebook-matching` directly; zero importers. `src/lib/lorebooks/lorebooks.ts:30`

- [ ] **Un-export ~16 module-internal symbols** (used only within their own file;
  surface trim, ~0 net lines): `buildSystemParts`, `computeFixedTokens`,
  `selectHistoryWindow`, `selectLoreEntries`, `skipDetail`, `clientIp`, `hashIp`,
  `VECTOR_BATCH`, `MAX_ATTEMPTS`, `backoffMs`, `MemoryEntitySchema`,
  `AuthoredLoreEntrySchema`, `AuthoredLoreBookSchema`, `BalanceDrift`,
  `SanitizedCardObject`, `MemoryJobStatus`, `MaybeExtractArgs`, `CanonSeed`.
  *(Verify with knip that each has no cross-file/test importer before un-exporting.)*

- [ ] **Fold `vector-store.ts` into `vector-memory.ts`** — `nativeInsert` /
  `nativeQuery` / `nativePurge` each have exactly one caller (the matching
  wrapper); the `native*` prefix is a fossil of the dead ST-vs-native strategy.
  Fold the try/catch into each caller.
  - `src/lib/memory/vector-store.ts:22`

---

## Batch 2 — shared modal (~100 lines, one behavior surface)

Hand-rolled modal boilerplate (`createPortal` + Escape keydown +
`document.body.style.overflow` lock + backdrop/`stopPropagation`) repeated
**verbatim in 7 dialogs**.

- [ ] Extract one `<Modal>` component (or a `useModalOverlay` hook), or use native
  `<dialog>`. Migrate the 7 dialogs one at a time.
  - `src/components/ui/confirm-dialog.tsx:41`
  - `src/components/ui/image-lightbox.tsx:25`
  - `src/components/discover/age-gate-modal.tsx:35`
  - `src/components/discover/character-peek.tsx`
  - `src/components/discord-invite-modal.tsx`
  - `src/components/model-picker-dialog.tsx`
  - `src/app/chat/character-details.tsx`

> Changes rendered DOM → needs a `/browse` open / close / Escape / backdrop pass
> per dialog. Migrate + verify one before doing the rest.

---

## Batch 3 — ST-residue prune (needs schema + form + a test touch)

Real feature removal — confirm nobody depends on custom-headers BYOK first.

- [ ] **Remove `custom_include_headers` / `custom_include_body` end-to-end** — the
  direct-AI-SDK `buildModel` never reads them (dead ST-era plumbing). Prune:
  payload emit → `GeneratePayload` schema field → the `CUSTOM_FIELDS` textareas.
  - `src/lib/connection/connection.ts:64-67`

- [ ] **Remove speculative azure fields** (`azure_base_url` / `azure_deployment_name`
  / `azure_api_version`) — assembled into the payload + declared in
  `GeneratePayload`, but `buildModel`'s azure case throws "not wired yet" before
  reading them.
  - `src/lib/connection/connection.ts:69-73`
  - `src/lib/inference/provider.ts:83-85`

> Architectural note (not a mechanical cut): `connection.ts`'s `buildGenerateBody`
> builds an ST-shaped dict that `provider.ts` immediately re-parses into AI SDK
> params. Collapsing `ConnectionSettings → ST-body → GeneratePayload → AI SDK`
> into one step is a real simplification but a sizeable refactor.

---

## Debatable / low value

- [ ] **`class-variance-authority`** — one `cva()` call in the whole tree; a
  variant-map object + template literal replaces it. Removes 1 dep but adds ~8
  lines. A wash — only worth it if trimming deps has independent value.
  `src/components/ui/button.tsx`

---

## Verified NOT cuttable (checked — leave them)

- **All 4 tokenizer deps are live** — distinct `resolveTokenizerId` branches:
  `js-tiktoken` (o200k/cl100k), `llama3-tokenizer-js` (llama-3.x),
  `llama-tokenizer-js` (llama-1/2 fallback), `mistral-tokenizer-js` (mistral/mixtral/codestral).
- **`usehooks-ts`** earns 3 hooks across 23 sites (`useIsClient` ×12,
  `useLocalStorage` ×8 with non-trivial cross-tab sync, `useSessionStorage` ×3).
- `qrcode` (2FA), `js-yaml` (catalog + moderation), `@huggingface/transformers`
  (embedder), `clsx`+`tailwind-merge` (standard `cn()`), all markdown plugins —
  each imported and reachable.
- **Env flags** (`CHAR_*`, rate limits, fake-inference seams) — all read with
  defaults and consumed; no dead toggles. `TRIM_SOURCES` alive via its derived
  `TrimSource` type.
- **`memoryCombinedPass`** — a full second code path shipped OFF-by-default
  pending an A/B probe. Biggest raw-volume delete candidate, but deliberately
  built, tested, and gated. Revisit only if the A/B never runs.
- **`chat-panel.tsx`** (676 lines) — a god component worth splitting, but no safe
  mechanical extraction to name. `src/app/chat/[id]/chat-panel.tsx`
- **`CharPanelDeps` + `realDeps`** — DI seam with one production impl, exists so
  the plain-node (non-vitest) test can inject fakes. Justified. `src/lib/connection/char-panel.ts:20`
- **`api-client.ts` / `use-api-query` / `use-async-action`** — each replaces ~26
  hand-rolled call sites. `email/send.ts`, `looksLikeImage`, `checkPublicUrl`,
  `isPrivateAddr` — all legit multi-caller or test-only exports.
