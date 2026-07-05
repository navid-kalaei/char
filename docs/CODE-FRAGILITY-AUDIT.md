# Code fragility audit — Char / loob

> Generated 2026-07-05 from an eight-track investigation. **Part 1** (Tiers 1–4)
> covers hardcoded prompts/strings, magic numbers, model/config coupling, and
> fragile switch/enum. **Part 2** (Tiers 0, 5–8, below) covers concurrency/atomicity,
> type-safety escape hatches, error/async fragility, and isolation/multi-replica.
> Every item has a `file:line`, why it's fragile, and a concrete fix.
>
> This is a checklist — tick items as you land them. Keep the "why" when you write
> the commit message so the fix doesn't get "simplified" back into a smell later.

> ## ✅ FIXED 2026-07-05 — was: FIX FIRST, a live security bug
>
> **Cross-user destructive IDOR in `deleteLineage`** (`character-store.ts:461-471`) —
> two of the three deletes are **not** scoped by `userId`, so any authenticated user
> can `DELETE /api/characters/<lineageId>` for a lineage they don't own and wipe its
> version history + labels. Realistic target: any **published** character (its
> lineageId is exposed in Discover / clone / `/start`), so one request destroys its
> history for everyone and breaks snapshot resolution for chats pinned to it. Full
> detail + fix in **Tier 0** below. Do this before any of the refactors.

## What is already good (don't "fix" these)

- **Catalog layer** — model ids (`char-extract`, `mistralai/mistral-nemo`) live only
  in `data/char-models.yaml`; code resolves them via `char-catalog.ts` accessors
  (`resolveExtractionModel()`, `char-catalog.ts:356`) with **loud** load-time
  validation. This is the pattern the rest of the code should imitate.
- **`inference/protocol.ts`** — wire sentinels (`FINAL_MARKER`, `ERROR_MARKER`,
  `ERROR_SEP`) centralized as named consts, single source of truth.
- **`connection-types.ts:30-42`** — `TestState` / `OAuthState` are proper `kind`-tagged
  discriminated unions. Copy this shape for `source` and error codes.
- **`UpstreamErrorCode` / `PaymentErrorCode`** message maps (`upstream-error.ts:34`,
  `payment-error.ts:16`) — exhaustive `Record<Code,string>`, adding a code forces an entry.
- **Named + commented billing consts** — `RESERVE_PAD`, `EXTRACTION_FAILURE_BREAKER=3`,
  `MICRO_PER_USD`, the extraction chunk cluster. The values are fine; only their
  *copies* (Tier 3) are the problem.
- **Refusal detection is structural, not keyword-sniffing** (`classifyExtraction`,
  `entity-extraction.ts:294`) — deliberately keys off `finish_reason` + a `status`
  field, not prose matching, because NSFW RP legitimately contains "I'm sorry".
  Keep the strategy; only the raw `finish_reason` string compares are fragile (item 3).

---

# 🔴 Tier 1 — Systemic, high blast radius

## 1. The provider `source` string is a fake enum in 4+ unsynchronized lists

`source` / `ProviderDef.id` is a bare `string` compared with `===` across files that
must be edited in lockstep, with **nothing linking them at the type level**. Adding or
renaming a provider means editing 4+ sites and *nothing errors if you miss one*.

The lists that must agree:
- `src/lib/providers.ts:124-333` — `PROVIDERS[]`, 21 entries keyed by string `id`
- `src/lib/inference/provider.ts:33-42` — `OPENAI_COMPAT_BASE`, only **8** entries
- `src/lib/inference/provider.ts:66-93` — `buildModel` special-cases `"openrouter"`, `"claude"`, `"custom"`
- `src/lib/inference/provider.ts:492-500` — `modelsBaseUrl`, again special-cases `"openrouter"`, `"custom"`
- `src/lib/connection.ts:62-77` — `connectionFields` special-cases `"custom"`, `"azure_openai"`, `"workers_ai"`

**Latent bugs this has already produced:**
- `moonshot`, `fireworks`, `nanogpt`, `chutes`, `electronhub`, `aimlapi`, `ai21` are in
  `PROVIDERS` (`providers.ts:244-295`) but **absent from `OPENAI_COMPAT_BASE`** →
  `buildModel`/`modelsBaseUrl` get `baseURL = undefined` and silently hit `api.openai.com`.
- `azure_openai` / `workers_ai` have `connectionFields` but **no `buildModel` branch** →
  treated as generic OpenAI-compat, will not route correctly. No compile error.

Plus the managed-vs-BYOK discriminator `source === "char"` is repeated ~9× even though
`providers.ts` already has a `managed` flag for exactly this:
`prepare-chat-turn.ts:206,210`, `settings.ts:159,162,298`, `memory-extract-on-demand.ts:55`,
`chat/route.ts:393`, `chat-summarisation.ts:135`, `entity-extraction.ts:1233`.
UI copies: `model-picker-sections.ts:89,137,140,143,165`, `use-model-sources.ts:46`.

**Fix**
- [ ] Derive the union: `export type Source = typeof PROVIDERS[number]["id"]`; change every
      `source: string` to `source: Source`.
- [ ] Move routing onto `ProviderDef`: add `sdk: "anthropic" | "openrouter" | "openai-compat"`,
      `baseUrl: string`, and use the existing `managed` flag. `buildModel`/`modelsBaseUrl`
      switch on `provider.sdk` (with `assertNever`), not on literal ids.
- [ ] Replace all `source === "char"` with a helper `isManagedSource(source)` that reads
      `getProvider(source)?.managed`.
- [ ] Delete `OPENAI_COMPAT_BASE`; read `baseUrl` off the `ProviderDef` so there's one list.
- [ ] Verify `azure_openai`/`workers_ai`/`moonshot` now route correctly (probe each).

## 2. Zero exhaustiveness guards — `assertNever` appears 0 times in `src/`

Every union is walked with hand-written `if`/`switch` that fails **silently** (wrong branch
at runtime) instead of **loudly** (compile error) when a variant is added.

- `src/app/api/admin/char-models/edit/route.ts:47-63` — `switch (body.action)` with **no
  default**, feeding an uninitialized `let view`. Controls the billing catalog; a missed
  case returns `undefined` to the admin UI or throws "used before assigned".
- `src/lib/tokenizer.ts:82-115` — `switch(id)` over 5 tokenizers, no default; only protected
  by the return type, which a refactor removes invisibly.
- Representative of 100+ guardless switches repo-wide.

**Fix**
- [ ] Add `export function assertNever(x: never): never { throw new Error(\`unreachable: ${x}\`) }`
      to `src/lib/utils.ts`.
- [ ] Add `default: return assertNever(x)` to every switch over a finite union. Start with:
      `char-models/edit/route.ts:47`, `tokenizer.ts:82`, `settings.ts` (3 switches),
      `admin-analytics.ts` (6 switches), `lorebooks.ts` (2), `prompt-composer.ts` (2),
      `usage-log.ts`, `response-cleaner.ts`, `connection/active/route.ts` (5).
- [ ] `char-models/edit/route.ts:47` — give `view` no `let`; return directly from each case
      so a missing case is a compile error, not a runtime `undefined`.

## 3. `finishReason` string vocabulary gates safety + billing, normalized by hand across 4 files

`"content_filter"` / `"length"` are the *entire* NSFW-refusal / truncation detection and
drive wallet-refund decisions. A provider emitting `"max_tokens"` or `"content_filtered"`
falls through to the "parsed cleanly" path and a **held memory is silently dropped**.

- `src/lib/entity-extraction.ts:294-306` — branches on `finishReason === "content_filter"` / `=== "length"`
- `src/lib/entity-extraction.ts:273-275` — `readFinishReason` coalesces 3 provider spellings
  (`finish_reason` / `native_finish_reason` / `stop_reason`) — proof the vocabulary is unstable
- `src/lib/inference/provider.ts:347-352` — `normalizeFinishReason` passes unknown values through untyped
- Same literals re-appear in `model-capabilities.ts:124`, `analytics-events.ts:39,177`

**Fix**
- [ ] Define `type FinishReason = "stop" | "length" | "content_filter" | "tool_calls" | "other"`
      and a single `normalizeFinishReason(raw: string): FinishReason` that maps every known
      provider spelling (`max_tokens`→`length`, `content-filter`/`content_filtered`→`content_filter`, …)
      and returns `"other"` for the unknown — logged via `report-error.ts` so new spellings surface.
- [ ] Make `classifyExtraction` and `provider.ts` consume the typed `FinishReason`, never raw strings.

## 4. Message `role` has two vocabularies and ~67 bare `===` comparisons

Storage is `role: "user" | "character"` (`chats.ts:33`); the wire is `"user" | "assistant" | "system"`.
The bridge is ad-hoc ternaries where any typo/new-variant lands wrong silently.

- `src/lib/prompt-composer.ts:642-644` — `m.role === "character" ? "assistant" : "user"`;
  *any* non-`"character"` role silently becomes `"user"`. A future `"system"` message mislabels.
- `src/lib/prompt-composer.ts:145-149` — `roleFromNoteRole`: unknown role silently → `"system"`.
- ~67 bare `role === "…"` sites across UI+server (`chat-panel.tsx:486,532,535,552`,
  `chats.ts:283,888`, `admin-chat-viewer.tsx`, …).
- `role === "admin"` authz via untyped cast in ~8 pages (`(app)/layout.tsx:29`,
  `settings/page.tsx:17`, `chat/layout.tsx:26`, …).

**Fix**
- [ ] Name both vocabularies: `type StoredRole = "user" | "character"`, `type WireRole = "user" | "assistant" | "system"`.
- [ ] One `toWireRole(r: StoredRole): WireRole` function with an exhaustive switch; delete the ternaries.
- [ ] Route `role === "admin"` through the existing `isActiveAdmin(user)` helper (also enforces 2FA)
      instead of raw casts — see CLAUDE.md security rule 4.

---

# 🟠 Tier 2 — Hardcoded prompts & duplicated contracts

## 5. Large LLM system prompts frozen in TypeScript (tuning = code edit + redeploy)

No prompt lives in config/DB, so you can't A/B or per-tenant override, and quality tuning is a deploy.

- `src/lib/entity-extraction.ts:85-96` — 12-line memory-extractor `SYSTEM_PROMPT` (also embeds a prose JSON schema — see item 6)
- `src/lib/entity-extraction.ts:150-156` — `COMBINED_SYSTEM_PROMPT` built by string-concatenation onto `SYSTEM_PROMPT`
- `src/lib/summariser.ts:105-107` — the real summariser persona is hardcoded, while the
  "configurable" `summaryPrompt` setting only controls the *user* turn
- `src/lib/card-moderation.ts:44-58` — a **safety-critical block-policy list** (CSAM etc.) as a
  code array joined with `"; "`; a T&S owner can't edit it without touching TS
- `src/lib/prompt-composer.ts:221-230` — injection-defense precedence preamble (primary defense)
- `src/lib/prompt-composer.ts:406-410` — style guard (paragraph count / formatting rules)
- `src/lib/prompt-composer.ts:741-747` — `CONTINUITY_REMINDER`, a hand-tuned nudge tied to a specific bug
- `src/lib/settings-schema.ts:106,123` — default `systemPrompt` / `summaryPrompt` as Zod `.default("…")` literals

**Fix**
- [ ] Create `src/lib/prompts/` (or a DB table) with one exported const per prompt + a version tag.
- [ ] Move the moderation `POLICY` list to config/DB so T&S can edit categories without a deploy.
- [ ] Make `summariser` pass the persona through the same configurable seam as the user turn.
- [ ] (Optional, larger) support per-tenant / A/B prompt overrides once they're externalized.

## 6. The extractor output contract is encoded 3×+ and already drifting

The same schema exists as prose-in-prompt, lenient Zod, and strict Zod — nothing enforces they agree.

- `src/lib/entity-extraction.ts:88-90` — schema as **prose inside the prompt**
- `src/lib/entity-extraction.ts:99-114` — lenient `UpsertSchema` / `ExtractionSchema` (free-text parser)
- `src/lib/entity-extraction.ts:125-139` — strict `StructuredEntitySchema` (structured-output path)
- `:157-161` — a 4th copy for the combined pass
- `src/lib/card-moderation.ts:56` (prose) vs `:65-82` (`parseVerdict` by hand) — same smell

**Already-drifted duplication:**
- `summariser.ts:91` `"do not lose facts"` vs `entity-extraction.ts:704` `"don't lose facts"`
- transcript renderer `\`${speaker}: ${content}\`` reimplemented 3× (`summariser.ts:29`,
  `entity-extraction.ts:398`, `chat-memory.ts:66`)

**Fix**
- [ ] Make the Zod schema the single source of truth; **derive** the prose schema from it
      (e.g. `zodToJsonSchema` or a hand-written `describe()` generated once) so the prompt can't drift.
- [ ] Collapse lenient/strict into one schema with a `.strict()` variant, or document why two are needed.
- [ ] Extract shared prompt fragments (`### Previous summary…`, section headers) into named consts.
- [ ] One `renderTranscript(messages)` used by summariser, extractor, and chat-memory.

## 7. Provider-specific cleanup strings that only handle one provider

- `src/lib/response-cleaner.ts:147` — hardcodes `<|endoftext|>` but ignores `</s>`, `<|eot_id|>`,
  `<end_of_turn>` (Llama/Mistral/Gemma EOT tokens)
- `src/lib/response-cleaner.ts:95` — `.slice(0, 4)` stop-string cap; a bare literal for "OpenAI
  rejects >4," not true of every provider
- `src/lib/card-moderation.ts:107-110` (`<<<CARD_TEXT_BEGIN>>>`) vs `entity-extraction.ts:425`
  (`<known_entities …>`) — two different ad-hoc fencing conventions for the same untrusted-data concern

**Fix**
- [ ] Central `EOT_TOKENS: string[]` stripped in one pass; add the common families.
- [ ] Name `MAX_STOP_STRINGS` (and ideally make it a per-provider capability).
- [ ] One shared `fenceUntrusted(label, body)` helper for both moderation and extraction.

---

# 🟡 Tier 3 — Magic numbers

## 8. Duplicated constants that must stay in sync (the dangerous kind)

- [ ] **`SAFETY_MARGIN`** — `context-budget.ts:11-12` *exports* `SAFETY_MARGIN_EXACT=64` /
      `SAFETY_MARGIN_HEURISTIC=256` (its comment even claims the composer uses them), but
      `prompt-composer.ts:549` **re-hardcodes `64`/`256`**. Import them. *(One-line fix, real
      latent overflow bug — do this first in Tier 3.)*
- [ ] **`600`** means summary-token-cap (`summariser.ts:85-86`), summary-tier fallback
      (`entity-extraction.ts:1120`), AND canon *characters* (`chat-memory-entities.ts:407`).
      Introduce `SUMMARY_MAX_TOKENS` and a separate `CANON_MAX_CHARS`.
- [ ] **reasoning multiplier cap `10`** duplicated in `context-budget.ts:134` and
      `char-catalog.ts:187` → shared `MAX_REASONING_MULTIPLIER`.
- [ ] **`entity-extraction.ts:714`** defaults output to `?? 400`, contradicting
      `DEFAULT_EXTRACTION_OUTPUT_CAP = 800` (`:337`). Pick one.
- [ ] **`256`** is the de-facto "minimum useful token block" (context-budget clamps +
      `MIN_EXTRACTION_SLICE_TOKENS` + `MIN_ROSTER_TOKENS`) → shared `MIN_TOKEN_BLOCK`.
- [ ] **`salience` cluster** (`chat-memory-entities.ts`): seed `100` (×3: `:225,383,467`),
      cap `1000` (`:369`), increment `5`, and pinned-priority boost `1000` (`:550` — collides
      numerically with the cap). Name them all.

## 9. Cross-unit invariants enforced only by hand

- [ ] `wallet.ts:41` `RESERVE_TTL = "10 minutes"` (SQL string) must stay ordered below
      `graceMinutes ?? 15` and `abandonMinutes ?? 60` (`:485`). Derive them from shared minute
      constants so `10m < 15m < 60m` can't silently break; one is a string and two are ints today.
- [ ] `chat-rate-limit.ts:52-53` advertises `retryAfterSec: 60`/`3600` that must match SQL
      `interval '1 minute'`/`'1 day'` windows (`:42-46`). Derive the header from the window.

*(Note: `RESERVE_PAD=1.3`, `EXTRACTION_FAILURE_BREAKER=3`, `MICRO_PER_USD`, the extraction
chunk cluster are already well-named/commented — leave the values, they're fine.)*

## 10. Smaller magic-number cleanups

- [ ] `chat/route.ts:201` — bare `contextWindow * 0.9` near-limit warning threshold → named const.
- [ ] `chat-memory-entities.ts:547,552,554` — memory-book `probability:100`, `depth:4`,
      `scanDepth:6` ("a little deeper than the default" — from where?). Name them.
- [ ] Sampling temps scattered: `0.2` (extraction `entity-extraction.ts:967`), `0.3` (summary,
      `summariser.ts:134,145` — duplicated across two branches), `0` (moderation). Centralize per-task.
- [ ] `tokens.ts:15` `PER_MESSAGE_OVERHEAD=4` visually collides with `tokenizer.ts:34`
      `CHARS_PER_TOKEN=4` (unrelated). Fine values, but a comment cross-ref would prevent confusion.

---

# 🟡 Tier 4 — Config / capability coupling

## 11. Single-literal allowlists masquerading as extensible maps

- [ ] `model-capabilities.ts:222` `STRUCTURED_BYOK_SOURCES = new Set(["openai"])` — excludes
      `azure_openai` (also does native json_schema) by omission. Make it a `ProviderDef` capability flag.
- [ ] `model-capabilities.ts:52` `ENDPOINTS = { openrouter: … }` — one-key `Record`; every other
      source silently returns `{}`/`[]`. Either populate per-provider or rename to reflect it's OpenRouter-only.
- [ ] `usage-pricing.ts:22-64` substring `PRICES` table feeds **real wallet debits** for managed
      extraction when the provider omits cost (`entity-extraction.ts:1256`); unknown/renamed model →
      `UNKNOWN={0.5,1.5}` mis-debit. Consider sourcing prices from the catalog (yaml) rather than a
      second hardcoded table, and mark the substring match's mis-hit risk (a model containing `"o3"`).

## 12. Env-flag conventions are inconsistent — one is a boot-safety footgun

`env-flags.ts` provides `truthyEnv()` (so `=0`/`false`/`off` read as off), but several flags bypass it:

- [ ] `instrumentation.ts:53` `CHAR_ALLOW_UNRESERVED_REASONING === "1"` — the **boot-gate
      override**. Setting `=true` during an incident does nothing. Route through `truthyEnv()`.
- [ ] `instrumentation.ts:25` `CHAR_MIGRATE_NONFATAL === "1"`, `prepare-chat-turn.ts:157`
      `CHAR_PROMPT_INSPECTOR !== "1"`, `auth.ts:32` `REQUIRE_EMAIL_VERIFICATION === "1"`,
      `card-moderation.ts:96` `=== "off"` (yet another convention) → all through `truthyEnv()`.

## 13. Model-name regex/family matching that silently degrades

- [ ] `char-catalog.ts:265` `REASONING_MODEL_PATTERNS` — a false negative silently under-reserves
      the wallet every turn; the patterns are also the boot backstop, so a typo can refuse to start
      the server. The authoritative check is a *separate* `npm run check:catalog` (two sources of
      truth). Consider making `reasoning` an explicit catalog flag in yaml, with the regex only a
      lint/CI warning.
- [ ] `tokenizer.ts:60-77` (`tokenizerFor`) and `:204-228` (`getModelCapsSnapshot`) — family
      regex/ternary chains; an unrecognized model name silently drops to the crude `char/4` estimate,
      skewing every context-budget and reserve calc. Prefer a catalog `tokenizer` field over name-sniffing.

## 14. Duplicated config readers

- [ ] `PUBLIC_LIBRARY_USER_ID` read as a literal in **two** files (`public-library.ts:58`,
      `publish-map.ts:20` — the latter's comment says it duplicates to avoid a module cycle). Single reader.
- [ ] `CHAR_MODELS_CONFIG` (`char-catalog.ts:22`) — a **missing** file silently means "feature off"
      while a **malformed** file throws loud. A typo'd path silently disables all managed inference.
      Consider distinguishing "unset" from "set-but-missing" (loud on the latter).

---

# Recommended attack order (leverage ÷ effort)

1. **Item 2** — `assertNever` sweep. Cheap, mechanical, and it *surfaces* several other items as
   compile errors. Do this first.
2. **Item 8 (SAFETY_MARGIN)** — one-line import, fixes a real latent overflow bug.
3. **Item 1** — `source` union + `ProviderDef` routing. Fixes the already-broken
   `moonshot`/`azure_openai` routing and deletes ~20 string compares.
4. **Items 3 & 4** — typed `FinishReason` and `role` vocabularies. Safety/billing correctness.
5. **Items 5 & 6** — externalize + de-duplicate prompts. Bigger; start by sharing fragments.
6. **Tiers 3–4** — mop up as you touch each file.

## Definition of done per item (per CLAUDE.md)

- `npx tsc --noEmit` + `npm run lint` clean.
- Add/extend the matching `test:*` suite for the failure path, not just the happy path
  (e.g. item 3 → `npm run test:memory`; item 1 → probe each provider; item 2 → the switch's
  new `default`; billing items → `npm run test:billing`).
- `npm run test:route-guard` if any route changes.
- Update the relevant `docs/` if an invariant moves.

---
---

# PART 2 — concurrency, types, errors, isolation

> The DB/money core is genuinely strong (see "What's already good" additions at the
> end). The fragility here is concentrated in: one real IDOR (Tier 0), the app's
> single-process assumption (Tier 5), a few type escape hatches (Tier 6), and
> unhappy-path resource/error leaks (Tier 7).

# 🚨 Tier 0 — Live security bug (fix before anything else)

## 0. Cross-user destructive IDOR — `deleteLineage` skips `userId` on 2 of 3 deletes

`src/lib/character-store.ts:461-471`
```ts
export async function deleteLineage(userId: string, lineageId: string) {
  await db.delete(characterLineageHistory).where(eq(..lineageId, lineageId));   // ← NO userId
  await db.delete(characterCardLabel).where(eq(..lineageId, lineageId));        // ← NO userId
  await db.delete(characterLineage)
    .where(and(eq(..userId, userId), eq(..id, lineageId)));                     // scoped (ok)
}
```
Reachable with no ownership pre-check: `characters.ts:471-483` (`deleteCharacterCard`) → route
`src/app/api/characters/[id]/route.ts:115-125` (`DELETE = withUser(...)`).

**Exploit:** any signed-in user sends `DELETE /api/characters/<lineageId-they-don't-own>`.
The victim's `character_lineage_history` and `character_card_label` rows are deleted. The
lineage row itself survives (it's scoped), so the character still *lists*, but history/revert/
labels are gone AND `lineageOwnsCard()` (history-based, `character-store.ts:402`) now returns
false → `getCharacterSnapshot` entitlement fails → **chats pinned to that snapshot can no longer
resolve their character.** Published lineage ids are exposed (Discover grid, `/clone`, `/start`),
so a *published* character is a one-request global destroy.

**Fix** — ✅ FIXED 2026-07-05 (`character-store.ts:deleteLineage`, `api/characters/[id]/route.ts` DELETE)
- [x] Gate `deleteCharacterCard`/`deleteLineage` on an ownership check (in-transaction `SELECT` scoped by `userId` → throws typed `LineageNotFoundError`, mapped to **404** in the route), AND
- [x] scope the two child deletes through the owned lineage (`inArray(lineageId, <owned-lineage subquery>)`), inside a `db.transaction`.
- [x] Add an isolation test: user B cannot delete user A's lineage history. (`scripts/isolation-tests.mjs` does not exist; placed instead in the co-scoped suites — `npm run test:character-store` asserts history+labels survive B's attempt at the store layer, `npm run test:characters-native` asserts it at the route layer.)
- [x] Audit sibling delete paths — `deleteChatsForCharacter` (scoped `userId`+`lineageId`, children FK-cascade) and `deleteLorebook` (scoped `id`+`userId`, children FK-cascade) are **safe**; `deleteLineage` was the sole offender (its child tables have no `userId` and no FK cascade).

---

# 🔴 Tier 5 — The single-process assumption (silent data loss at 2+ replicas)

The app explicitly targets one Next.js instance; several *correctness* guarantees are held in
process memory and evaporate the moment a second replica exists. The money core is safe (DB
transactions + `FOR UPDATE` + unique-constraint idempotency), but chat writes and config are not.
**This is the #1 thing to fix before horizontal scaling.**

## 15. In-memory mutex is the ONLY serialization for the whole chat tree

`src/lib/chat-locks.ts:21` `const writeChains = new Map<...>()` — guards every chat
read-modify-write in `chats.ts` (`appendMessage`, `editMessage`, `addSwipe`, `setSummary`,
`commitExtraction`, pointer ops). Comment admits "Single-process only."

Cross-replica failure modes:
- **Silent lost message.** `chat/route.ts:337-345` appends the assistant turn fire-and-forget from
  the stream `finally`; a second user message mid-stream on another replica races the append. `seq`
  is computed from an unlocked in-memory read → both pick the same seq; `UNIQUE(chat_id, seq)` makes
  one insert 500 (loud) or clobber (silent) depending on path.
- **Blind metadata clobber.** `writeChatMeta` (`chats.ts:353`) is a whole-row `onConflictDoUpdate`
  with **no version/CAS column** (`chat.updatedAt` exists but is unused as a guard). Two replicas
  editing summary/authorsNote/extractedThrough clobber each other's columns.
- **Double-billed extraction.** `commitExtraction` CAS on `extractedThrough` (`chats.ts:769`) is
  atomic only in-process; two replicas both pass → both bill (distinct refIds, both land).

**Fix**
- [ ] Replace `withLock` with the `pg_advisory_xact_lock` pattern already used in `doc-store.mutateDoc`
      (`db/doc-store.ts:82-104`) — that's the correct cross-process version, already in the codebase.
- [ ] Add a `version` column + CAS to `writeChatMeta` so metadata updates can't blind-clobber.
- [ ] Compute `seq` server-side atomically (e.g. `SELECT max(seq)+1 … FOR UPDATE` or a DB sequence).

## 16. Local-disk blobs a second replica can't see

- `character-store.ts:49` `AVATAR_DIR = process.cwd()/data/char-store/avatars`; `putAvatar`/`getAvatar` use `fs`.
- `personas.ts:33` persona avatars under `process.cwd()/data/users`; `saveAvatar`/`readAvatar` use `fs`.
Upload lands on replica A's disk; a `GET` load-balanced to replica B `fs.readFile`s a missing path → 404 / broken image.

**Fix**
- [ ] Move blobs to Postgres (bytea) or object storage (S3/R2). Structured data already moved to PG; these blobs + the yaml are the last disk coupling.

## 17. `char-models.yaml` is disk + per-process cache — admin edits apply to one replica only

`char-catalog.ts:22` reads a local yaml; cache at `:236-238`; `reloadCharConfig` (`:322`) clears only
the calling process's cache. Admin catalog edits / "Reload" (`admin/char-models/edit` + `reload` routes,
`char-catalog.ts:508-533` writes the yaml with `fs`) touch whichever replica served the request. Other
replicas keep serving a stale catalog → **users on different replicas see different models / get billed
at different prices.**

**Fix**
- [ ] Move the catalog to Postgres (source of truth) with a short TTL cache, or a shared cache with pub/sub invalidation. The yaml becomes seed-only.

## 18. In-memory throttles/debounces (lower severity — cosmetic, not data loss)

- [ ] `topup/create/route.ts:22` `lastCreate` Map — cross-replica double-click opens 2 Checkout sessions (webhook credits idempotently, so no double-charge; just messy).
- [ ] `billing/notify.ts:16` `lastNotified` — N low-balance emails (one per replica) instead of 1/24h.
- [ ] `chat-stats.ts:48` `statsState` — redundant recomputes; self-healing via backfill.
- [ ] `db/doc-store.ts:54` `writeDoc` is a blind last-write-wins upsert (footgun) — no current unsafe caller, but document "compute-and-replace only; use `mutateDoc` for read-modify-write."

*(Note: `chat-rate-limit.ts`, `presence.ts:19`, `chat-stats.ts` throttles are backed by Postgres/are
idempotent, so they're replica-safe by design — don't "fix" them.)*

---

# 🟠 Tier 6 — Type-safety escape hatches

Baseline: `as any` count is **0** (good discipline), `tsconfig` is `strict: true` — but
**`noUncheckedIndexedAccess` is OFF**, so every `arr[i]`/`map[key]` is typed `T` (never `T | undefined`).

## 19. `role` (admin gate) lives entirely OUTSIDE the auth type system

`role` grants admin and is written to the DB (`auth.ts:218`) but is **not** in Better Auth
`additionalFields` (`auth.ts:171-174` declares only `birthdate`/`gender`). So `session.user` has no
typed `role`, and every admin check hand-casts it — 8+ independent, un-linked casts:
`current-user.ts:94,158`, `(app)/layout.tsx:29`, `settings/page.tsx:17`, `library/page.tsx:32`,
`import/page.tsx:13`, `(public)/page.tsx:499`, `chat/layout.tsx:24`. A typo or shape drift
type-checks clean and fails silently. The `{ role?: string }` casts are also *wider* than `AuthzUser`
— they drop `twoFactorEnabled`, so a page casting to `{ role?: string }` can't see the 2FA gate.

**Fix**
- [ ] Declare `role` (and `twoFactorEnabled` if not already) in Better Auth `additionalFields` so
      `session.user.role` is typed everywhere; delete all inline casts.
- [ ] Route every admin decision through `requireAdmin`/`withAdmin`/`isActiveAdmin` (per CLAUDE.md rule 4), never a raw cast+`=== "admin"`.

## 20. `Number(process.env.X)` with no NaN guard — can silently disable the rate limiter

The `??` default only fires on `undefined`, not on a non-numeric string, so `CHAT_RATE_PER_MIN=thirty`
makes the limit `NaN` and every `count > NaN` is `false` → **rate limiter silently off**.
- [ ] `chat-rate-limit.ts:17-18` (worst — safety brake), `char-catalog.ts:229` (TTL),
      `settings-schema.ts:28,29,169` (temperature/maxTokens). Fix pattern already used elsewhere:
      `Number(x) || fallback` or `Number.isFinite(x) ? x : fallback` (see `instrumentation-node.ts:21`,
      `model-capabilities.ts:70`).

## 21. External data cast to a typed shape with no validation

- [ ] `characters.ts:382` `record.card as unknown as StCharacterEntry` — DB JSONB double-cast; a
      stale/partial card renders broken silently. `safeParse` it at the boundary.
- [ ] `provider.ts:175` `part.providerMetadata as { openrouter?: {...} }` — OpenRouter cost/usage read
      by cast; if their shape changes, `cost` → `undefined` → billing silently falls back to the
      estimate table. (Numeric reads ARE `Number.isFinite`-guarded, so it degrades not crashes.)
- [ ] `pump.ts:84` `upstream.body!.getReader()` — a bodyless provider/proxy response → null crash. Guard it.
- [ ] Lower: `discord-funnel.ts:81` (localStorage `JSON.parse as Partial<…>`), `admin/analytics/page.tsx:429`
      `.find(...)!.days` on a user-controlled key.

*(Good pattern to emulate: `entity-extraction.ts`, `upstream-error.ts`, `card-sanitizer.ts`,
`connection.ts` all `JSON.parse` → zod `safeParse` at the boundary. The `z.unknown()` route fields
(`onboarding`, `analytics/event`, `topup/create`) are pragmatic-but-decorative — the real validation is
downstream imperative code; watch the `amountUsd` one since it's money.)*

---

# 🟠 Tier 7 — Unhappy-path resource & error leaks

The codebase is disciplined about *intentional* best-effort swallowing (most `.catch(()=>{})` are
commented and deliberate). These are the ones where a throw escapes the intended envelope.

## 22. Reserve leaks when `loadCharConfig()` throws (no try/finally around the reserve)

`chat/route.ts:245-308` reserves credit then `await resolveUpstream(...)` with **no try/finally**.
`resolveUpstream` is written to *return* errors, except `chat-inference.ts:96`
`await loadCharConfig()` sits **outside** its try — a malformed `char-models.yaml` / fs error there
rejects → the POST 500s → the reserve (`route.ts:266`) is **never released**. The only recovery,
`reconcileUnsettledReserves`, is **off by default** (`instrumentation-node.ts:21`). A config hiccup
during a spike holds every in-flight user's max reserve for `RESERVE_TTL` (10 min), blocking their
next turns at the gate.
- [ ] Wrap the reserve in try/finally that releases on any thrown path, OR move `loadCharConfig()`
      inside `resolveUpstream`'s try so it returns a terminal error like everything else.
- [ ] Enable `reconcileUnsettledReserves` by default (set a sane `CHAR_RECONCILE_INTERVAL_MS`) — it's
      the backstop for both this and the fire-and-forget settle (#23).

## 23. Fire-and-forget settle is a revenue hole unless the sweep is enabled

`chat-billing.ts:182-189` / `pump.ts:170` — `void settleTurn(...).catch(warn)`. The durable anchor
`recordSettleInputs` IS awaited first (good, recoverable), but the recovery sweep is opt-in. With the
default config, a post-stream DB hiccup on the debit = **free inference, silently** (a `console.warn`
is the only trace).
- [ ] Same fix as #22: turn the reconcile sweep on by default.

## 24. Upstream socket leaked on the two stream-error exits

`pump.ts:160-164` `finally` calls `reader.releaseLock()` but not `reader.cancel()`/body-drain. On a
mid-stream provider `error` event (`sse.ts:112`) or a transport error (`pump.ts:129`), the upstream
HTTP body is left unconsumed → the socket leaks until GC/timeout. (Happy path `[DONE]` is fine; the
deliberate drain-to-persist-after-disconnect design is separate and correct.)
- [ ] `await reader.cancel()` (or drain) on the error exits before `releaseLock`.

## 25. Auth email throws raw provider strings + undermines anti-enumeration

`email/send.ts:47-50` throws the raw Resend message; callers `await` it unguarded at `auth.ts:96`
(reset), `:136` (verification), `:255` (2FA OTP). Two problems: (a) the raw provider string can surface
to the client, bypassing `upstream-error.ts` classification; (b) it defeats the anti-enumeration intent
— a nonexistent address no-ops silently but a real address whose send fails *errors*, so response shape
leaks account existence.
- [ ] Wrap `sendEmail` in try/catch-and-log in the auth flows (as `notify.ts:36` and `stripe.ts:355`
      already correctly do), so a send failure doesn't change the response shape or leak.

## 26. SSR pages degrade DB outages to empty product state

`(app)/connection/page.tsx:26-27` `getBalance(userId).catch(() => null)` — a DB outage renders the
page as "$0 / no balance" rather than an error, i.e. an outage looks like an empty wallet.
- [ ] Distinguish "no balance" from "couldn't load" so an outage surfaces instead of masquerading as a product state.

## 27. (Verify) SSRF surface in URL import

`src/app/api/import/url/route.ts:36-40` fetches a user-supplied URL validated only by `new URL(url)`.
- [ ] Confirm `lib/import.ts` blocks private IP ranges / cloud-metadata hosts. (Per the security-model
      memo, the local-model threat model deliberately avoids SSRF IP blocks in the *inference* path — but
      arbitrary card-import URL fetch is a different surface; verify it's intentional.)

---

## What Part 2 confirmed is already GOOD (do not break)

- **Money core**: every wallet mutation is `db.transaction` + `SELECT balance_micro … FOR UPDATE`
  (`wallet.ts:95`); ledger idempotency is a DB partial-unique index on `(source, ref_id)`
  (`schema/billing.ts:54`), not a JS check; reserve gate computes `available` inside the lock (no
  double-spend window); Stripe webhook is idempotent on `event.id` and trusts amount from Stripe.
- **`doc-store.mutateDoc`** uses `pg_advisory_xact_lock` inside a transaction — the correct
  cross-process pattern; settings writes route through it.
- **Durable-anchor-before-fire-and-forget** (`chat-billing.ts:176` awaits `recordSettleInputs` then
  voids `settleTurn`) — the right way to do fire-and-forget money.
- **Persist-before-close** (`pump.ts:140`) — a disconnected client can't drop the saved turn.
- **Boundary validation discipline** — `JSON.parse` → zod `safeParse` at nearly every external boundary.
- **DB isolation discipline** — `chats.ts`, `chat-memory-entities.ts`, `personas.ts`, `lorebooks.ts`
  thread `userId` on every `.where(...)`; routes are `withUser`/`withAdmin` and read identity only from
  the session; public paths self-verify. The `deleteLineage` child deletes (Tier 0) are the ONE exception.

---

# Updated attack order (both parts)

1. **Tier 0 (IDOR)** — live security bug, fix today. Add the isolation test.
2. **Tier 5 #15 (chat-locks → advisory lock)** — the one place cross-replica operation silently
   corrupts user data; blocks horizontal scaling.
3. **Tier 7 #22–23 (reserve leak + enable reconcile sweep)** — money/availability correctness, small fix.
4. **Tier 1 #2 (assertNever sweep)** + **Tier 6 #19 (typed `role`)** — cheap, and they turn whole
   classes of silent bugs into compile errors.
5. **Tier 1 #1 (`source` union)**, **Tier 3 #8 (SAFETY_MARGIN import)**, **Tier 6 #20 (NaN env guards)**
   — high-confidence correctness fixes.
6. Everything else as you touch each file.
