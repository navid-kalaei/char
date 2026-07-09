# Code fragility audit — Char / loob

> Generated 2026-07-05 from an eight-track investigation. **Part 1** (Tiers 1–4)
> covers hardcoded prompts/strings, magic numbers, model/config coupling, and
> fragile switch/enum. **Part 2** (Tiers 0, 5–8, below) covers concurrency/atomicity,
> type-safety escape hatches, error/async fragility, and isolation/multi-replica.
> Every item has a `file:line`, why it's fragile, and a concrete fix.
>
> This is a checklist — tick items as you land them. Keep the "why" when you write
> the commit message so the fix doesn't get "simplified" back into a smell later.

## Prevention & enforcement (added 2026-07-08)

Fixing each item once isn't enough — a new feature can reintroduce the same class.
Prose guidance has a ceiling (several items below — #0 IDOR, #19 role casts, #21
unchecked casts, #25 raw provider strings — landed in areas `CLAUDE.md` *already*
governed). So the recurring classes are now enforced **mechanically** so `npm run
lint` catches a reintroduction:

- **#2** silent non-exhaustive switch → `@typescript-eslint/switch-exhaustiveness-check`
  (typed lint on `src/**`, `considerDefaultExhaustiveForUnions`). Use
  `default: return assertNever(x)`.
- **#12** boolean env flag `=== "1"` → banned via `no-restricted-syntax`; route
  through `truthyEnv`/`disabledEnv`. (Enforcing this surfaced two surviving
  instances the original audit missed — `NEXT_PUBLIC_FORCE_CAPTCHA` and
  `NEXT_PUBLIC_DISCORD_AUTH_ENABLED`, now fixed.)
- **#20** `Number(process.env.X)` → banned via `no-restricted-syntax`; use
  `numEnv`. The two `Number(x) || fallback` sites where `0` isn't meaningful keep
  a scoped `eslint-disable` + rationale.
- **Tier 6 baseline** `tsconfig noUncheckedIndexedAccess` is now **ON** (2026-07-08).
  The one-time enablement fixed **182** unchecked index/`Map.get` sites across 37
  files with real guards/defaults (a few surfaced genuinely-safer failure modes,
  e.g. a fail-closed admin-count guard in `auth.ts`). Paired with
  `@typescript-eslint/no-non-null-assertion` so the flag can't be defeated by `!`
  (33 pre-existing assertions resolved — mostly guards, a handful of scoped
  `eslint-disable` + rationale for provably-safe cases).

The rest stay convention + review + test, captured in `CLAUDE.md` "Code hygiene"
and `docs/feature-playbook.md` §2 (single-source constants + prompts, zod at every
boundary, discriminated unions over string lists, data-layer isolation +
cross-user test, no error-into-empty-state).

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
  Keep the strategy; the raw `finish_reason` string compares that were fragile are now
  typed via the single `FinishReason` normalizer (item 3, ✅ shipped) — strategy unchanged.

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

**Fix** — ✅ SHIPPED 2026-07-06 (`providers.ts` + `inference/provider.ts`)
- [x] Derived the union `export type Source = (typeof PROVIDER_DEFS)[number]["id"]`
      via `as const satisfies readonly ProviderDef[]`. **Deliberately did NOT change
      `ConnectionSettings.source` to `Source`** — it's parsed from untrusted request
      bodies + the doc-store (`settings-schema.ts` `source: z.string()`), so typing it
      `Source` would be a false guarantee at the edge. The type-level link is instead
      **`getProvider(id: string): ProviderDef | undefined`** (string in, typed def out);
      routing switches on the resolved `provider.sdk`, so a new provider can't be added
      without giving it a handled sdk. This preserves the wider-than-union graceful path
      in `connection/active/route.ts` (raw string → `getProvider` → `400 "Unknown
      provider"`, left per item #2's HARD RULE). `PROVIDERS` stays the wide
      `readonly ProviderDef[]` for consumers (the const-narrowed element type breaks
      optional-field access — verified — so the union is derived off the private const).
- [x] Moved routing onto `ProviderDef`: added `sdk` + `baseUrl`, reused `managed`.
      **SDK taxonomy = `"anthropic" | "openrouter" | "openai-compat" | "azure"`.**
      `azure` is its own value because Azure's deployment-in-path + `?api-version=` +
      `api-key`-header shape can't be expressed via `createOpenAI({baseURL})`; `workers_ai`
      folds into `openai-compat` with a per-connection (account-id) base URL, same
      mechanism as `custom`. `buildModel`/`modelsBaseUrl` now switch on `provider.sdk`
      with `default: assertNever(provider.sdk)`; an unknown source throws LOUD.
      **Azure: FAIL LOUD (owner's call).** No `@ai-sdk/azure` dependency added — the
      `azure` branch throws `"Azure OpenAI native inference is not wired yet"` (a
      classified upstream error), strictly better than the old silent api.openai.com
      mis-route, and the type system now forces whoever wires it to handle the branch.
- [x] Replaced every `source === "char"` **comparison** with `isManagedSource(source)`
      (`prepare-chat-turn.ts`, `settings.ts`, `memory-extract-on-demand.ts`,
      `model-picker-sections.ts`). The remaining `? "char" :` sites are usage-log
      literal-*writes* (not comparisons) — routed through a `MANAGED_SOURCE` const.
      `isManagedSource` is now the SOLE managed-vs-BYOK billing decider; `test:inference`
      asserts it's true iff the provider is `managed` (only `char`), both directions.
- [x] Deleted `OPENAI_COMPAT_BASE`; `baseUrl` lives on `ProviderDef`, read via one pure
      exported resolver `resolveBaseUrl()` (proxy → custom → workers → static). One list.
- [x] Verified structurally, not by live probe (no keys for 21 providers): `test:inference`
      table-asserts every provider resolves to its correct base and **NO provider resolves
      to api.openai.com unless it IS openai** — the exact assertion that would have caught
      moonshot + azure. Providers that were silently hitting api.openai.com before and now
      route correctly: `moonshot, fireworks, nanogpt, chutes, electronhub, aimlapi, ai21,
      pollinations` (missing from the old map) and `workers_ai` (no branch → now a built
      base); `azure_openai` now fails loud instead of mis-routing.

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
- [x] Added `export function assertNever(x: never): never { throw new Error(\`unreachable: ${JSON.stringify(x)}\`) }`
      to `src/lib/utils.ts` (used `JSON.stringify` so the message renders object discriminants, not `[object Object]`).
- [x] Added `default: return assertNever(x)` to every switch that is genuinely
      exhaustive over a finite union: **`tokenizer.ts:83`** (`switch(id)` over the
      5-member `TokenizerId`) and **`char-models/edit/route.ts`** (`switch(body.action)`
      over the discriminated-union action). A whole-tree `grep 'switch ('` shows these
      are the only two literal switches over a closed union in `src/`.
      **The other sites the audit named no longer have finite-union switches** — the
      rebrand/refactor since this audit removed them, so there was nothing to guard:
      - `settings.ts` (claimed 3), `admin-analytics.ts` (6), `usage-log.ts`,
        `response-cleaner.ts` — **zero literal switches** now; the union handling that
        remained is plain code, not a branch that a new variant silently breaks.
      - `connection/active/route.ts` (claimed 5) — routes on a **raw `source` string**
        via `getProvider(source)` with a `400 "Unknown provider"` fallback (input is
        wider than any union — a graceful default, **left per the HARD RULE**).
      - `lorebooks.ts:691` (`switch(logic)`) — `selectiveLogic` is a raw `integer` DB
        column fed by `numberOr(...)` from ST imports, so its `default → AND_ANY` is a
        legitimate wider-than-union runtime path; **left, not converted to assertNever**.
      - `prompt-composer.ts` — `roleFromNoteRole(role: string)` takes a raw string with
        a `return "system"` catch-all (wider input, left); `roleFromPersonaRole` /
        `roleFromEntryPosition` are if-chains with a deliberate `"system"` default, not
        switches — left as graceful maps.
      - Also found (not in the audit) and **left deliberately**: `demographics.ts:42`
        `switch(gender)` (input is `string | null`, graceful `default → ""`) and
        `billing/stripe.ts:219` `switch(event.type)` (Stripe's open-ended event union;
        the `default` is the correct "ignore unhandled event" path).
- [x] `char-models/edit/route.ts` — removed the uninitialized `let view: AdminCatalogView`;
      each case now `return NextResponse.json({ view: await admin…(…) })` directly, with
      `default: return assertNever(body)`. A new/renamed action that isn't handled is now
      a **compile error** (body only narrows to `never` when every case is covered),
      never a runtime `undefined` returned to the admin billing UI or a "used before
      assigned". Verified: `tsc --noEmit` + `lint` clean, `test:route-guard` (73 pass),
      `test:billing:catalog` (40 pass, covers the delegated `admin*` edit fns).

## 3. `finishReason` string vocabulary gates safety + billing, normalized by hand across 4 files

`"content_filter"` / `"length"` are the *entire* NSFW-refusal / truncation detection and
drive wallet-refund decisions. A provider emitting `"max_tokens"` or `"content_filtered"`
falls through to the "parsed cleanly" path and a **held memory is silently dropped**.

- `src/lib/entity-extraction.ts:294-306` — branches on `finishReason === "content_filter"` / `=== "length"`
- `src/lib/entity-extraction.ts:273-275` — `readFinishReason` coalesces 3 provider spellings
  (`finish_reason` / `native_finish_reason` / `stop_reason`) — proof the vocabulary is unstable
- `src/lib/inference/provider.ts:347-352` — `normalizeFinishReason` passes unknown values through untyped
- Same literals re-appear in `model-capabilities.ts:124`, `analytics-events.ts:39,177`

**Fix** — ✅ SHIPPED 2026-07-06 (`inference/finish-reason.ts` new, `inference/provider.ts`, `entity-extraction.ts`)
- [x] Defined `type FinishReason = "stop" | "length" | "content_filter" | "tool_calls" | "other"` and
      ONE `normalizeFinishReason(raw: string | null | undefined): FinishReason` in a NEW low-level
      module **`src/lib/inference/finish-reason.ts`** (not `protocol.ts`, which must stay client-safe —
      the normalizer logs via server-only `report-error.ts`; not a `prompts/` file — it's an inference
      concern). One `FINISH_REASON_MAP` covers every spelling: OpenAI snake_case (`content_filter`,
      `tool_calls`), Vercel AI SDK dash-style (`content-filter`, `tool-calls`, `error`, `unknown`),
      Anthropic-native (`end_turn`, `max_tokens`, `stop_sequence`, `tool_use`, `refusal`), and the
      OpenAI-compat-proxy `content_filtered`/`content-filtered`. Input is lowercased + trimmed. It
      accepts BOTH the SDK's already-normalized dash values AND raw provider snake_case, per the
      constraint — so it doesn't fight the SDK.
- [x] **`"other"` is the SAFE default AND absorbs absent/unknown.** Absent/empty → `"other"`, NOT
      logged (many responses omit the field). A genuinely unrecognized NON-empty spelling → `"other"`
      AND logged via `report-error.ts` (best-effort, wrapped so a telemetry failure can never throw
      into the refund-deciding path). `classifyExtraction` treats `"other"` exactly like `"stop"`
      (fall through to the parse), so the default can never suppress a refund or drop a held memory —
      the previous silent-drop failure mode is now impossible: an unknown spelling is either mapped
      correctly or surfaced loudly, never mis-classified as "parsed cleanly".
- [x] Deleted the ad-hoc normalizer in `provider.ts` (was AI-SDK-union → untyped string) and the
      `max_tokens`→`length` coalescing inside `entity-extraction.ts`'s `readFinishReason` (which now
      only picks WHICH field carries the value, then defers ALL value-normalization to the one
      normalizer). `StructuredGenerateResult.finishReason`, `readFinishReason`, `classifyExtraction`,
      and `classifyStructured` are all typed `FinishReason` now — never a raw string compare.
- [x] Regression coverage: `test:inference` pins the full mapping table (incl. every alternate
      spelling + case/whitespace + unknown→other→logged, via a `__setFinishReasonUnknownLogger` test
      seam). `test:memory` scenario **T** drives the FAILURE path end-to-end through the fake seam:
      `max_tokens`→failed(truncation)+held, `content_filtered`→failed(refusal)+held+**not debited**
      (the exact silent-drop+missed-refund bug), and a truly-unknown spelling degrades safely (→other,
      valid extract still succeeds, pointer advances). `test:billing` green (refund-adjacent).
      **Model-capabilities.ts:124 / analytics-events.ts:39,177 needed no change** — those literals are
      in COMMENTS, not runtime string compares, so there was nothing to route through the type.
- [x] **Live-verified 2026-07-06** via a new gated probe `scripts/finish-reason-probe.ts`
      (`npm run probe:finish-reason`, keys from `.env.local`). Confirmed the ACTUAL finishReason real
      providers emit maps correctly, on OpenRouter (`openai/gpt-4o-mini`) AND Anthropic-native
      (`claude-haiku-4-5`): normal reply → stop, an 8-token cap → length, a forced tool call →
      tool_calls (6/6 pass). Key finding: **the Vercel AI SDK already normalizes Anthropic's raw
      `stop_reason` (`end_turn`/`max_tokens`/`tool_use`) into its own dash-style union BEFORE our code
      sees it** — so the live production (SDK) path emits only `stop`/`length`/`content-filter`/
      `tool-calls`; the raw snake_case entries in `FINISH_REASON_MAP` (`max_tokens`, `content_filtered`,
      …) are defensive for the non-SDK `readFinishReason` field-path + the fake test seam, not the live
      SDK path. **NOT live-verified: `content_filter`** — triggering a real safety refusal needs
      disallowed content, which the probe deliberately does not submit; that mapping stays
      structurally-verified (the `test:inference` mock drives a `content-filter` finishReason through the
      real `generateObject`→`NoObjectGeneratedError` unwrap and asserts `failed`).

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
- [x] Name both vocabularies: `type StoredRole = "user" | "character"`, `type WireRole = "user" | "assistant" | "system"`.
      Both now live in one low-level module `src/lib/message-roles.ts`. `StoredRole` replaced the
      three duplicate `"user" | "character"` field declarations (`chats.ts` `ChatMessage`,
      `chat-message.ts` `Message`, `chat-export.ts` `ExportedChatMessage`); `WireRole` replaced the
      two duplicate wire declarations (`connection.ts` `StMessage.role`, `prompt-composer.ts`
      `type Role`, now a local alias `type Role = WireRole`).
- [x] One `toWireRole(r: StoredRole): WireRole` function with an exhaustive switch; delete the ternaries.
      `toWireRole` ends in `default: return assertNever(r)`, so the latent trap — a future third stored
      role silently collapsing to `"user"` via `m.role === "character" ? "assistant" : "user"` — is now a
      **compile error**, not a silent mislabel. The `prompt-composer.ts:642-644` ternary is gone (history
      routes through `toWireRole(m.role)`; the `source` string mirrors the wire role). The `roleFrom*`
      helpers (`roleFromNoteRole`/`roleFromPersonaRole`/`roleFromEntryPosition`) were **left graceful on
      purpose** — they map raw/wider ST inputs with a deliberate `"system"` default (see #2), not a closed
      union, so they must NOT throw. Wire output is byte-identical for today's two roles (pinned by a golden
      test in `scripts/context-budget-tests.ts` + `toWireRole` unit checks + a source guard for the
      exhaustive `assertNever`; `npm run test:context-budget`).
- [x] Route `role === "admin"` through the existing `isActiveAdmin(user)` helper (also enforces 2FA)
      instead of raw casts — see CLAUDE.md security rule 4. **Already done by Tier-6 #19** (the auth/admin
      `role` is a completely separate vocabulary; `session.user.role` is typed and every admin decision
      routes through `isActiveAdmin()`/`requireAdmin`/`withAdmin`). #4 above is strictly the *message* role;
      the ~67 bare `msg.role === "…"` comparisons already type-check against the now-named `StoredRole`, so
      they were intentionally left as plain comparisons rather than wrapped in a helper.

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

**Fix** — ✅ SHIPPED 2026-07-07 (`src/lib/prompts/` new, `entity-extraction.ts`, `summariser.ts`,
`chat-summarisation.ts`, `prompt-composer.ts`, `settings-schema.ts`, `card-moderation.ts`,
`config/moderation-policy.yaml` new, `Dockerfile`, `.env.production.example`, `check-env.mjs`,
`docs/architecture/prompts.md` new)
- [x] Created **`src/lib/prompts/`** — one const (or a builder, where the prompt interpolates
      runtime values) per prompt + a `PROMPTS_VERSION` tag, imitating `char-catalog.ts`. Migrated
      the extractor `SYSTEM_PROMPT`/`COMBINED_SYSTEM_PROMPT` frame (`prompts/memory.ts`
      `buildExtractorSystemPrompt`/`COMBINED_SYSTEM_PROMPT_SUFFIX`), the summariser persona
      (`SUMMARISER_PERSONA`), the composer precedence preamble + style guard + `CONTINUITY_REMINDER`
      (`prompts/composer.ts`), and the `systemPrompt`/`summaryPrompt` Zod defaults (`prompts/defaults.ts`).
      **Pure client-safe leaf** (imports nothing server-only) so `settings-schema.ts` can reference
      the defaults without a cycle. **COEXISTS with Item #6's `memory-prompts.ts`** (shared render
      fragments) — the extractor JSON shape stays DERIVED from the parser (`EXTRACTION_SHAPE_HINT`),
      passed into the builder, so #6's derive-from-parser guarantee is untouched. Every migrated
      prompt is **byte-identical** on the wire, pinned by goldens (`memory-tests` item#5,
      `context-budget-tests` item#5, `card-moderation.test.ts`).
- [x] Moved the moderation `POLICY` list to **file-backed config** (`config/moderation-policy.yaml`
      via `prompts/moderation-policy.ts`) — a T&S owner edits YAML, not TypeScript. **FAILS
      CLOSED / LOUD**: a missing/malformed/EMPTY policy THROWS (never silently empty), and
      `card-moderation.ts` builds the classifier prompt OUTSIDE its fail-open try/catch, so a broken
      safety policy **blocks imports** loudly instead of ALLOWing them. Default is **image-bundled**
      (`config/`, COPY'd in the Dockerfile — NOT the mounted `data/` volume that would be empty on a
      fresh deploy); `CHAR_MODERATION_POLICY` overrides for no-redeploy edits on the volume.
      `check:env` fail-fasts if the resolved policy is missing/broken. Instance-global (respects
      per-user isolation). One documented **behavior change**: a broken policy now blocks imports.
- [x] Made the summariser pass its persona through the **same seam as the user turn**:
      `settings.summaryPersona` (defaulting to `SUMMARISER_PERSONA`) → `SummariseArgs.persona` →
      `resolveSummaryPersona()`. Byte-identical default ⇒ **metering unchanged** (token counts over
      the same `promptMessages`). Rides the existing `withUser`-guarded, zod-validated
      `PUT /api/settings` — **no new endpoint**, no migration. `test:billing` +
      `scripts/summariser-persona-tests.ts` cover default/override/wiring.
- [ ] **DEFERRED (audit "Optional, larger"):** per-tenant / A-B prompt overrides + any DB table for
      prompts. The const module + file-backed `POLICY` is the shipped target. `card-moderation`'s
      `parseVerdict` stays hand-rolled (already deferred under Item #6). See `docs/architecture/prompts.md`.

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

**Fix** — ✅ SHIPPED 2026-07-06 (`entity-extraction.ts`, `summariser.ts`, new `memory-prompts.ts`)
- [x] **Prose shape now DERIVED from the parser schema.** A tiny local schema-walker
      (`describeJsonShape`, public zod-v4 introspection only — `.shape`/`.unwrap()`/
      `.options`/`.element`, no `._def`) renders `ExtractionSchema` into the compact
      `{"status":"ok|nothing_new",…}` hint (`EXTRACTION_SHAPE_HINT`); `SYSTEM_PROMPT`
      interpolates it instead of a hand-typed copy. The entity-`type` enum (which the
      lenient schema keeps as a bare `z.string()` on purpose) is sourced from the ONE
      place it's defined — `ENTITY_TYPES` (now exported from `chat-memory-entities.ts`).
      Proven **byte-identical** to the old prose and pinned by a golden in
      `test:memory`; editing the schema/vocab changes the derived string and trips it.
      No `zodToJsonSchema` dep added.
- [x] **Documented why two schemas are needed — deliberately NOT collapsed.** The
      lenient (`UpsertSchema`/`ExtractionSchema`, `.optional()` + `type: z.string()`)
      and strict (`StructuredEntitySchema`, all keys present + `.nullable()`) schemas
      encode the same contract for two wire disciplines: the lenient one tolerates
      free-text model slop (off-vocab type parses then drops via `isEntityType`); the
      strict one must keep every key `.nullable()` (not optional/nullish) or OpenAI
      strict `json_schema`/tool-mode returns a spurious `content_filter`. Merging would
      break one path. The `:117-125` comment was expanded to say this. The combined-pass
      `StructuredCombinedSchema`/`COMBINED_SYSTEM_PROMPT` (behind `memoryCombinedPass`,
      OFF) is a real 4th variant — left in place; it still reuses `SYSTEM_PROMPT`.
      **Did NOT add `.strict()`**: on the lenient schema it would reject tolerable
      output; on the structured schema it risks changing the generated json_schema wire.
- [x] **Shared prompt fragments extracted** into `memory-prompts.ts`:
      `PREVIOUS_SUMMARY_HEADER`/`previousSummaryBlock()` and `TASK_HEADER`, used by both
      `summariser.ts` and `entity-extraction.ts`. The `"do not"`/`"don't"` drift is
      resolved to **one spelling** (`"don't"`) — chosen so the extractor's
      safety/billing wire stays byte-identical and only the summariser converges.
- [x] **One `renderTranscript`** (in `memory-prompts.ts`, a leaf that imports only
      `applyTemplating`) now serves the summariser + extractor; output pinned by test.
      `chat-memory.ts:66` was left **deliberately un-unified** — it embeds RAW
      `m.content` (no templating) for the vector store so recall reflects literal text;
      an inline comment now says so, to stop a future "de-dup" from breaking it.
- [ ] `card-moderation.ts` (`:44-48` prose POLICY + `:65-82` `parseVerdict`) —
      **deliberately deferred.** It's a separate safety path where prose and parser are
      co-located in ONE file (not the 3×-scattered problem this item targets); routing
      it through Zod risks a safety-critical parser for low value. Left as-is with this note.

## 7. Provider-specific cleanup strings that only handle one provider

- `src/lib/response-cleaner.ts:147` — hardcodes `<|endoftext|>` but ignores `</s>`, `<|eot_id|>`,
  `<end_of_turn>` (Llama/Mistral/Gemma EOT tokens)
- `src/lib/response-cleaner.ts:95` — `.slice(0, 4)` stop-string cap; a bare literal for "OpenAI
  rejects >4," not true of every provider
- `src/lib/card-moderation.ts:107-110` (`<<<CARD_TEXT_BEGIN>>>`) vs `entity-extraction.ts:425`
  (`<known_entities …>`) — two different ad-hoc fencing conventions for the same untrusted-data concern

**Fix** — ✅ SHIPPED 2026-07-07 (`response-cleaner.ts`, new `fence-untrusted.ts`, `entity-extraction.ts`, `card-moderation.ts` + `*.test.ts`)
- [x] **Central `EOT_TOKENS`** — `response-cleaner.ts` now truncates at the
      EARLIEST occurrence of any of `<|endoftext|>` (GPT-2), `</s>` (Llama-2/Mistral),
      `<|eot_id|>` (Llama-3), `<end_of_turn>` (Gemma), `<|im_end|>` (ChatML/Qwen).
      **Kept truncate-at-first** (min-index across tokens → one `substring`), NOT a
      global `.replaceAll` — these are control tokens, so a global replace would
      delete legitimate mid-content and change more than intended (the comment says
      so, so it doesn't get "simplified" to a replaceAll). `</s>` collides with an
      HTML `<s>…</s>` strikethrough close — an accepted false-positive, noted inline;
      truncate-at-first keeps the blast radius to trailing EOS bleed. Pinned by
      `response-cleaner.test.ts` (each family, earliest-of-several, no-token no-op).
- [x] **Named `MAX_STOP_STRINGS = 4`** in `response-cleaner.ts` (was a bare
      `.slice(0, 4)`), with the "OpenAI rejects more" rationale on the const so it
      can't be re-inlined as an unexplained literal. Capped by
      `response-cleaner.test.ts`. **Per-provider capability deliberately DEFERRED:**
      threading a `ProviderDef.maxStopStrings` through `chat/route.ts:275` touches
      the provider-routing wire (needs `test:inference`) for near-zero value today —
      no provider would set anything but 4 — so the const stays a single default and
      the wire is byte-identical. Revisit if a provider needs a different cap.
- [x] **One `fenceUntrusted(label, body, note?)`** — new leaf `src/lib/fence-untrusted.ts`
      (imports nothing → no cycle) converges both fences on the labeled-XML style
      `<label note="…">\n{defanged body}\n</label>` and OWNS delimiter defang
      (neutralizes a forged `<label`/`</label` head, case-insensitively). `renderRoster`
      routes through it — proven **byte-identical** for normal input (memory-tests
      S.5 + extraction goldens stay green) while GAINING closing-tag defang the
      roster lacked (a §10.4 self-injection hole). `card-moderation` migrated off its
      bespoke `<<<CARD_TEXT_BEGIN>>>` sentinel + hand-rolled regex onto the helper via
      a testable `buildModerationPrompt` seam — **the moderation classifier wire
      changed** (`<<<CARD_TEXT_*>>>` → `<card_text …>`), and since moderation fails
      open and had no test, a `card-moderation.test.ts` wire test was added. Helper +
      both call-site shapes covered by `fence-untrusted.test.ts` / `card-moderation.test.ts`.

---

# 🟡 Tier 3 — Magic numbers

## 8. Duplicated constants that must stay in sync (the dangerous kind)

- [x] **`SAFETY_MARGIN`** — `context-budget.ts:11-12` *exports* `SAFETY_MARGIN_EXACT=64` /
      `SAFETY_MARGIN_HEURISTIC=256` (its comment even claims the composer uses them), but
      `prompt-composer.ts:549` **re-hardcoded `64`/`256`**. **Fixed:** the composer now imports
      both consts (`? SAFETY_MARGIN_EXACT : SAFETY_MARGIN_HEURISTIC`) — single source of truth,
      so tuning the export can no longer leave the composer overflowing on heuristic-tokenizer
      turns. **No relocation needed**: `context-budget.ts` imports nothing (a leaf module) and
      the composer already imports from it, so no cycle. Grep found the sole copy was this one
      (no other `? 64 : 256` in `src/`). `test:context-budget` now measures the composer's
      effective margin on the legacy path and pins it to the export, plus a source guard that
      fails if the `? 64 : 256` literal returns (drift regression verified to fail the suite).
**The five remaining sub-bullets** — ✅ SHIPPED 2026-07-08 (`context-budget.ts` new shared consts,
`entity-extraction.ts`, `summariser.ts`, `billing/char-catalog.ts`, `chat-memory-entities.ts` +
`scripts/context-budget-tests.ts` #8 block). **No production value changed** (600/10/400/800/256/
100/1000/5 all intact) — pure structure, same derive-don't-duplicate pattern as SAFETY_MARGIN / #9 /
#11. New shared consts live in the pure leaf `context-budget.ts` (imports nothing → cycle-safe for
char-catalog/summariser/entity-extraction). Guards proven to trip (flip a const → the suite fails).

- [x] **`600`** → **`SUMMARY_MAX_TOKENS`** (summariser cap + combined-extractor fallback both import
      it) and a SEPARATE **`CANON_MAX_CHARS`** (`chat-memory-entities.ts`). Kept distinct on purpose:
      one is TOKENS, one is CHARS — the shared `600` was the trap; a comment on each says "do not unify."
- [x] **reasoning multiplier cap `10`** → **`MAX_REASONING_MULTIPLIER`** in `context-budget.ts`,
      imported by both `char-catalog.ts` (on-load config clamp) and `clampMult` (budget-side clamp).
      Money-adjacent (sizes the reserve HOLD); the two clamps now provably agree.
- [x] **`entity-extraction.ts` `?? 400` vs `DEFAULT_EXTRACTION_OUTPUT_CAP = 800`** — **NOT a
      contradiction, resolved as two named layers (no behavior change).** Investigation showed the
      production caller always passes a slice-sized, budget-bounded `maxOutputTokens`; `800` is the
      no-budget *ceiling* fed into `extractionOutputCap()`, while the `400` is only reached when a
      direct/test caller omits the arg entirely. Named the `400` **`FALLBACK_EXTRACTION_OUTPUT_TOKENS`**
      with a comment stating the distinction from the `800` ceiling. (Unifying to one value would have
      silently doubled the test/direct-caller output cap — deliberately avoided.)
- [x] **`256`** → **`MIN_TOKEN_BLOCK`** (`context-budget.ts`): the three tier floors + extraction
      `MIN_EXTRACTION_SLICE_TOKENS` / `MIN_ROSTER_TOKENS` all derive from it. `SAFETY_MARGIN_HEURISTIC=256`
      is a DIFFERENT concept (tokenizer margin) that only coincidentally equals 256 — left separate with
      a comment so it's never "deduped." (`MIN_EXTRACTION_OUTPUT_TOKENS=128` is an output floor — untouched.)
- [x] **`salience` cluster** → named `SALIENCE_SEED=100`, `SALIENCE_CAP=1000`, `SALIENCE_INCREMENT=5`,
      `PINNED_PRIORITY_BOOST` (local to `chat-memory-entities.ts`). The pinned-boost/cap collision is now
      **structural**: `PINNED_PRIORITY_BOOST = SALIENCE_CAP`, so "any pinned outranks any unpinned" is
      guaranteed by construction, not by two literals that happen to both be 1000.

## 9. Cross-unit invariants enforced only by hand

**Fix** — ✅ SHIPPED 2026-07-08 (new pure module `src/lib/billing/timing.ts` +
`timing.test.ts`; `wallet.ts`, `chat-rate-limit.ts`, `instrumentation-node.ts`,
`scripts/billing-reconcile.ts`). Both invariants are now STRUCTURAL — derived from one
shared source, matching the derive-don't-duplicate pattern from #8/#11. **No production
values changed** (10m/15m/60m TTLs, per-min/day limits, window durations all intact).

- [x] `wallet.ts` `RESERVE_TTL` ↔ reconcile grace/abandon ordering. The `15`/`60` defaults
      were duplicated in **three** places (`wallet.ts`, `instrumentation-node.ts`,
      `scripts/billing-reconcile.ts`); now single-sourced as `RESERVE_TTL_MIN=10`,
      `DEFAULT_GRACE_MIN=15`, `DEFAULT_ABANDON_MIN=60` in `timing.ts`. `RESERVE_TTL_INTERVAL`
      derives the `::interval` string from the minutes (call shape at wallet.ts unchanged).
      The ordering `RESERVE_TTL < grace < abandon` is now a **compile-time guard** (tuple-based
      `LessThan<…>` types fail `tsc` if a constant is reordered — proven to trip) AND enforced
      at runtime by `resolveReconcileWindow()`, which clamps `grace` to strictly exceed the TTL
      and `abandon ≥ grace` **even under an opts/env override** (`CHAR_RECONCILE_GRACE_MIN=5`
      can no longer make the sweep reclaim in-flight turns) and NaN-guards typo'd env values.
- [x] `chat-rate-limit.ts` `retryAfterSec` ↔ SQL window. Windows now sourced from
      `MINUTE_WINDOW_MINUTES`/`DAY_WINDOW_DAYS` (SQL via `make_interval(mins/days => …)` —
      exactly `interval '1 minute'`/`'1 day'`, calendar/DST day preserved) and the header
      derives from the SAME constants via `retryAfterSecFor()`. **3600-vs-1-day decision:**
      kept the historical 1h hint (no behavior change) but as an explicit named
      `RETRY_AFTER_CAP_SEC = 3600` with a documented rationale (the day window is sliding, so a
      shorter honest re-check beats "come back in 24h") — `header = min(windowSec, cap)`:
      minute→60, day→3600. The 3600 is now a deliberate, commented cap, not a stray literal.

*(Note: `RESERVE_PAD=1.3`, `EXTRACTION_FAILURE_BREAKER=3`, `MICRO_PER_USD`, the extraction
chunk cluster are already well-named/commented — leave the values, they're fine.)*

## 10. Smaller magic-number cleanups

**Fix** — ✅ SHIPPED 2026-07-08 (`chat/route.ts`, `chat-memory-entities.ts`, `entity-extraction.ts`,
`summariser.ts`, `card-moderation.ts`, `tokens.ts`, `tokenizer.ts`). Pure naming — **no value changed**.

- [x] `chat/route.ts` — `contextWindow * 0.9` → **`NEAR_LIMIT_WARN_RATIO`** (module const, commented as
      a trace heads-up threshold only; the allocator never overflows).
- [x] `chat-memory-entities.ts` — memory-book `probability:100`/`depth:4`/`scanDepth:6` →
      **`MEMORY_BOOK_PROBABILITY`/`MEMORY_BOOK_DEPTH`/`MEMORY_BOOK_SCAN_DEPTH`**, each commented
      (scanDepth's "a little deeper than the default" now says the default IS the depth).
- [x] Sampling temps named **per task** (the audit's "centralize per-task"): **`EXTRACTION_TEMPERATURE=0.2`**
      (`entity-extraction.ts`), **`SUMMARY_TEMPERATURE=0.3`** (`summariser.ts` — ONE const now shared by the
      managed + BYOK branches, was duplicated), **`MODERATION_TEMPERATURE=0`** (`card-moderation.ts`). Kept
      as per-file consts, NOT a shared module — they span unrelated domains (memory vs safety) and coupling
      them would be a new fragility.
- [x] `tokens.ts` `PER_MESSAGE_OVERHEAD=4` / `tokenizer.ts` `CHARS_PER_TOKEN=4` — added **cross-ref
      comments** on both (a per-message overhead vs a chars-per-token ratio; unrelated, coincidentally 4).

---

# 🟡 Tier 4 — Config / capability coupling

## 11. Single-literal allowlists masquerading as extensible maps

**Fix** — ✅ SHIPPED 2026-07-07 (`usage-pricing.ts`, `billing/char-catalog.ts`, `providers.ts`,
`model-capabilities.ts`, three managed meter sites, `char-models.example.yaml` + `billing-pricing-tests.ts`
/ `billing-catalog-tests.ts` / `inference-tests.ts` / `billing-wallet-tests.ts` / `billing-e2e-audit.mjs`)

Verified end-to-end at every layer: pure seams (`quoteBaseCostMicro`, segment matcher, capability flag),
real-module integration (catalog loader → pricing), **persisted-row** (real `debit()` → Postgres
`wallet_ledger.meta` JSONB round-trip of `baseCostEstimated` across all three resolution branches, incl.
a raw `meta->>'baseCostEstimated'` boolean-type check — `billing-wallet-tests.ts`), and the HTTP money-path
audit (`billing-e2e-audit.mjs` asserts `baseCostEstimated` on both the provider-cost and estimate turns).

- [x] `model-capabilities.ts` `STRUCTURED_BYOK_SOURCES = new Set(["openai"])` → deleted. Structured-
      output trust is now a `ProviderDef` capability flag **`byokStructuredOutput`** (the single provider
      list IS the allowlist). Set on `openai` AND `azure_openai` (native strict json_schema — was excluded
      only by omission; the flag is capability-accurate and auto-activates once azure inference is wired —
      moot today since `sdk:"azure"` `buildModel` fails loud, so extraction fails-then-falls-back
      regardless). `structuredExtractionCapability()` reads `getProvider(source)?.byokStructuredOutput`; an
      unknown source id returns `undefined` (no throw) → free-text. A new capable provider flips one flag
      instead of being silently excluded.
- [x] `model-capabilities.ts` `ENDPOINTS = { openrouter: … }` → renamed to the explicit predicate
      `PUBLIC_MODEL_CATALOG_SOURCES` (a `Set`) + `hasPublicModelCatalog()` / `publicCatalogUrl()`, with a
      comment that this is **OpenRouter-only BY DESIGN, not a stub**: `parseOpenRouterModels` is specific to
      OpenRouter's payload, so adding a source also needs its own parser. The URL is now **derived from the
      single provider list** (`getProvider("openrouter").baseUrl + "/models"`) — no duplicated host. A
      source not in the set returns `[]`/`{}` because it has no public keyless catalog, which a caller can
      no longer misread as "this provider has no models."
- [x] `usage-pricing.ts` substring `PRICES` table — two independent fixes:
  - **Segment-safe match** replaces `m.includes(k)`: both the model id and each key are split on
    `/ - . : _` + whitespace and matched as a **contiguous run of whole segments**, most-specific first.
    This preserves provider-prefix absorption (`anthropic/claude-3-5-sonnet`, `openai/gpt-4o-mini`,
    `openai/o3-mini` → `o3-mini` not `o3`) and longest-key precedence, while a short key like `"o3"` can
    no longer hit inside an unrelated id (`turbo3x`). Pinned in `billing-pricing-tests.ts` TEST 7–8.
  - **Catalog-sourced COGS before the table**: added an OPTIONAL per-backend `cost: CatalogPrice` to
    `CharBackend` (the operator's real upstream $/1M, distinct from the all-in user `price`). A new single
    seam `quoteBaseCostMicro()` resolves the managed COGS **base** as provider-reported → catalog backend
    cost → segment-safe table, and all three managed meter sites (`chat-billing.ts`,
    `chat-summarisation.ts`, `entity-extraction.ts` `meterCall`) call it — so managed margin no longer
    depends on name-sniffing when a backend declares its cost. `priceKnown:false` for a genuine unknown is
    preserved and now recorded as `baseCostEstimated` in each debit's `meta`, so analytics can tell an
    estimate from a quote.
  - **CORRECTION to this item's original wording:** the substring table does **NOT** feed *real wallet
    debits*. The managed **user charge** is the branded catalog price
    (`quoteFromTokensPriceMicro(charModel.price, …)`) and never touches this table — verified byte-identical
    in `billing-pricing-tests.ts` TEST 10. The table only feeds the **COGS/margin basis** (`baseCostMicro`
    in the settle/summary/extraction meta) and BYOK **display estimates**. So a mis-hit skewed
    margin/analytics, not a user debit — the fix is scoped to that reality (no user-billing behavior change).

## 12. Env-flag conventions are inconsistent — one is a boot-safety footgun

`env-flags.ts` provides `truthyEnv()` (so `=0`/`false`/`off` read as off), but several flags bypass it:

**Fix** — ✅ SHIPPED 2026-07-07 (`env-flags.ts`, `instrumentation.ts`, `prepare-chat-turn.ts`, `auth.ts`, `auth-form.tsx`, `card-moderation.ts`, `check-env.mjs` + `env-flags.test.ts`)
- [x] `instrumentation.ts:53` `CHAR_ALLOW_UNRESERVED_REASONING` — the **boot-gate override**
      footgun — now `truthyEnv(...)`, so `=true`/`=on` set mid-incident actually boots (was a
      no-op: only literal `"1"` worked). Same for `instrumentation.ts:25` `CHAR_MIGRATE_NONFATAL`;
      both `console.error` strings de-hardcoded off `=1` so they don't mislead a `=true` operator.
      Static-imported `truthyEnv` (a pure, dependency-free leaf — can't pull node-only code into
      the edge bundle).
- [x] `prepare-chat-turn.ts:158` `CHAR_PROMPT_INSPECTOR` → `!truthyEnv(...)` (inverted gate);
      `auth.ts:35` `REQUIRE_EMAIL_VERIFICATION` → `truthyEnv(...)`. **Also routed the client mirror**
      `auth-form.tsx:30` `NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION` through `truthyEnv` — routing only
      the server side would let `=true` enable server-side gating while the browser stayed on `=== "1"`,
      a NEW inconsistency (`env-flags.ts` is client-safe). `check:env`'s raw-string-equality assertion
      between the two is left as-is — it correctly forces operators to set identical values.
- [x] `card-moderation.ts:110` `CHAR_IMPORT_MODERATION === "off"` → **new `disabledEnv()` helper**
      (sibling to `truthyEnv`/`numEnv`; `truthyEnv` can't express a DEFAULT-ON flag — absent must read
      as ON). The whole off-set (`off`/`0`/`false`/`no`) now disables it; `check:env` broadened to flag
      ALL of them in prod (was `=== "off"` only). **One deliberate behavior change** (recorded): an
      operator who set `=0` today (moderation stayed ON — inert) now DISABLES it — the item's intent,
      and prod is guarded. These are the only comparisons; `check:env`'s `CHAR_PROMPT_INSPECTOR` is a
      stricter "must not be present at all in prod" hygiene check, deliberately left as presence-not-truthy.
- [x] **Tested:** `env-flags.test.ts` unit-covers `truthyEnv` (uppercase/whitespace affirmatives incl.
      `=true`) + `disabledEnv` (off-tokens disable; absent/empty/affirmative do NOT), PLUS a **source-drift
      guard** (item #8 style) that reads all six sites and fails if any reverts to a `=== "1"`/`!== "1"`/
      `=== "off"` literal or stops routing through the helper. **Live-verified** end-to-end via
      `scripts/env-flags-live.mjs` (two isolated boots): `CHAR_PROMPT_INSPECTOR=true` ENABLES the dry-run
      inspector (200 + composed prompt, not the old-behavior 403), absent reads as OFF (403), and
      `CHAR_IMPORT_MODERATION=0` ALLOWS the harmful card that moderation-ON blocks 422 in
      `fence-cleanup-live.mjs` — a true A/B on the flag. The two boot-gate flags (unreserved-reasoning /
      migrate-nonfatal) are covered by the unit parse + source guard, not a bespoke boot harness (honest gap).

## 13. Model-name regex/family matching that silently degrades

**Fix** — ✅ FIXED 2026-07-07 (`char-catalog.ts`, `tokenizer.ts`, `tokens.ts`, `prompt-composer.ts`,
`lorebooks.ts`, `chat/route.ts`, `chat-billing.ts`, `memory-extract-on-demand.ts`,
`instrumentation.ts`, `scripts/check-catalog.mjs`)

- [x] **SITE A (reasoning).** `REASONING_MODEL_PATTERNS` + `isLikelyReasoningModel` **deleted** from
      `char-catalog.ts`. Added an explicit per-model **`reasoning?: boolean`** flag (validated on load
      like `structuredOutput`; absent = false → no existing catalog breaks). The **boot gate**
      (`findUnreservedReasoningModels` → `instrumentation.ts`) now keys off the FLAG (`reasoning: true`
      without `reasoningReserveMultiplier > 1` = fatal), so a regex typo can no longer refuse startup
      and a renamed model is covered iff flagged. **Correction to the line above:** a regex false
      negative did **not** "under-reserve the wallet every turn" — the per-turn reserve reads
      `charModel.reasoningReserveMultiplier` directly (`chat-billing.ts`), never the regex. The regex
      only fed the boot gate + `check:catalog`; a miss failed to *warn the admin*, who could then ship
      a reasoning model with no multiplier → the pre-flight **HOLD** under-covers (a low-balance wallet
      dips negative for one turn, then the gate locks). The **settle is always exact.** The real
      footgun was the boot backstop: a regex typo refusing startup — now removed.
- [x] **Three sources of truth → one.** The regex survives ONLY in `scripts/check-catalog.mjs` (which
      already had its own copy + the authoritative OpenRouter `supported_parameters` check). It keeps
      the ERROR (detected-or-flagged reasoning without a multiplier → fails the deploy) and gains an
      **advisory WARN** (backend looks like reasoning but `reasoning: true` unset → set the flag so the
      boot backstop covers it). The `.mjs` can't import TS, so the copies don't *share*; the TS copy is
      simply gone.
- [x] **SITE B (tokenizer).** Added an explicit per-model **`tokenizer?: TokenizerId`** (validated
      STRICTLY — an unknown value fails LOUD on load). Managed turns resolve the tokenizer via
      `catalogTokenizerId()` = explicit field → sniff the PRIMARY backend's real id → char/4, threaded
      as an optional `explicit` arg through `resolveTokenizerId`/`preloadTokenizer`/`isExactTokenizer`/
      `activeTokenizer`/`countTokens` (+ `estimateTokens`, composer, `selectEntries`). This kills the
      silent branded-id → char/4 degrade (the branded id no sniffer recognises) and flips
      `isExactTokenizer` **true** for managed turns (correct 64 vs 256 overflow margin). **BYOK is
      unchanged** — it passes no `explicit`, so an unknown model keeps the documented char/4 fallback +
      wide margin (no longer *silent by omission*, it's the intended degrade).
- [~] **DEFERRED — `getModelCapsSnapshot` / `familyMinCaps` (`tokenizer.ts`).** The context/output-cap
      family-regex chain is **out of scope** for #13: managed turns already prefer `charModel.contextWindow`
      (`chat/route.ts`), so caps name-sniffing only affects BYOK, which has no catalog entry to consult.
      Its degrade is also *conservative by construction* (MIN C among a tier — never overstates the window,
      so no overflow). Revisit only if a per-model catalog `maxOutput` is added. Similarly the
      summariser/extractor token estimates (`summariser.ts`, `entity-extraction.ts`) already tokenize off
      the **real backend id** (never the branded id), so they were never part of this degrade; threading
      the explicit override there is a marginal nicety, not shipped.

## 14. Duplicated config readers

- [x] **`PUBLIC_LIBRARY_USER_ID` single reader** — ✅ SHIPPED 2026-07-08. Both env reads
      (`public-library.ts`, `publish-map.ts`) now import **`publicLibraryUserId()`** from a new leaf
      `src/lib/public-library-user.ts` (reads only `process.env` → no module cycle, which is what forced
      the duplicate). The two copies can no longer silently disagree. `test:public-library-native` green.
- [~] **`CHAR_MODELS_CONFIG` missing-vs-malformed — CLOSED as superseded by #17.** The premise
      ("a typo'd path silently disables all managed inference") no longer holds: since the
      catalog→Postgres migration (#17) `loadCharConfig()` reads the DB `char_catalog` doc first and
      YAML is seed-only, so a bad `CHAR_MODELS_CONFIG` path affects only SEEDING, not live inference.
      Not worth adding an unset-vs-missing distinction to a seed path. No action.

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

**Fix** — ✅ FIXED 2026-07-05 (`chat-locks.ts`, `chats.ts`, `characters.ts`, migration 0012)
- [x] Replaced `withLock`/`writeChains` with **`withChatTx(key, fn)`** — one `db.transaction`
      that takes `pg_advisory_xact_lock(hashtextextended(key,0))` at the top, then reads+writes
      inside it (the `doc-store.mutateDoc` pattern). Every `chats.ts` mutator now does lock + read
      + write as one cross-process unit (`persistChatTx`/`commitMessageChange` take the ambient
      `tx`; the read moved inside via `readChatByIdWith(tx, …)`). Pointer sentinel key changed `\0`
      → `\x01` (a text advisory-lock param can't hold a NUL byte).
- [x] Added a **`version` column (migration 0012) + CAS in `writeChatMeta`** — a metadata write
      refuses to blind-clobber a concurrent one (durable backstop; never fires under the lock).
- [x] `appendMessage` computes **`seq = MAX(seq)+1` inside the locked tx**, so the fire-and-forget
      assistant append can't collide on `UNIQUE(chat_id, seq)`.
- [x] `commitExtraction`'s CAS is now **cross-process** (advisory-locked tx) → no two-replica
      double-bill. `characters.ts` edit/revert **dropped its in-process lock** — the history-log
      `UNIQUE(lineageId, seq)` → `CharacterEditConflict` was already the durable cross-process guard.
- [x] **Real 2-replica test:** `test:concurrency` Tests 4–6 fork a second OS process on the shared
      Postgres (seq-collision / double-bill / metadata blind-clobber) — they FAIL on `main` and PASS
      after. Honest limitation: a true two-replica race is *simulated* with two processes (a single
      process can't expose it — main's in-memory Map serializes same-process calls). Residual (deferred):
      `commitExtraction`'s `commit()` still writes entity rows on a second pooled connection — see the
      addendum in `docs/architecture/storage-guarantees.md`.

## 16. Local-disk blobs a second replica can't see

- `character-store.ts:49` `AVATAR_DIR = process.cwd()/data/char-store/avatars`; `putAvatar`/`getAvatar` use `fs`.
- `personas.ts:33` persona avatars under `process.cwd()/data/users`; `saveAvatar`/`readAvatar` use `fs`.
Upload lands on replica A's disk; a `GET` load-balanced to replica B `fs.readFile`s a missing path → 404 / broken image.

**Fix** — ✅ SHIPPED 2026-07-08 (`db/schema/avatar.ts` + `persona.ts` + migration `0014`,
`character-store.ts`, `personas.ts`, new `image-validation.ts` + `avatar-backfill.ts`,
`instrumentation.ts`, the two character upload routes + persona upload route, new
`scripts/backup.sh`/`restore.sh`, `test:avatar:replica` + `e2e-smoke` avatar block,
`docs/architecture/data-storage.md` §3, `docs/operations/backups.md`)
- [x] **Moved blobs to Postgres `bytea`** (not S3/R2 — no object store, avatars are small,
      keeps deploy + backups simple; deliberately reverses `data-storage.md` §3, updated).
      **Character avatars** → hash-keyed **`character_avatar(hash PK, bytes bytea, created_at)`**,
      preserving the content-addressed **dedup** (distinct cards share one blob;
      `putAvatar` = `INSERT … ON CONFLICT (hash) DO NOTHING`). **Persona avatars** →
      **`persona.avatar_blob`** column (per-user by construction — `WHERE id=? AND user_id=?`
      is the isolation boundary; both path-traversal guards preserved). Character avatars are
      shared content served by the **public** `/api/public-avatar` route, so they are NOT
      per-user-scoped — content-addressing prevents cross-user corruption (same bytes → same
      hash → idempotent no-op).
- [x] **Zero-downtime rollout:** reads **fall back to disk** until the row exists
      (`getAvatar`/`readAvatar`), backed by an **idempotent** disk→PG backfill
      (`npm run avatars:backfill`, also best-effort at boot). Serving routes/URLs +
      `image/png` content-type unchanged.
- [x] **Upload hardening:** shared magic-byte + size validator (`readValidatedImage`,
      PNG/JPEG/WebP) applied to ALL upload routes — the character create/edit routes had
      **no content-type check** before (arbitrary bytes stored + served from our origin);
      now 415 (bad type) / 413 (oversize).
- [x] **Backups simplified:** avatars fold into `pg_dump`; the `data/` archive drops the
      avatar trees. Authored the missing `scripts/backup.sh`/`restore.sh` (the doc referenced
      scripts that didn't exist) + updated `docs/operations/backups.md`. Verified a real
      backup→restore round-trip: the scratch DB restores `character_avatar` + persona blobs.
- [x] **Tests:** `test:avatar:replica` (2-process fork — the exact cross-replica read, plus
      round-trip, per-user isolation, oversize/bad-type rejection, and disk→PG fallback) +
      an avatar upload/serve/reject block in `e2e-smoke` over the real HTTP stack.
      **Honest limitation:** 2 processes SIMULATE 2 replicas (same caveat as
      `test:catalog:replica` / `test:concurrency`), not a real load-balanced deploy. The
      disk read-fallback + on-disk trees are removable in a follow-up once backfill is
      confirmed on every env.

## 17. `char-models.yaml` is disk + per-process cache — admin edits apply to one replica only

`char-catalog.ts:22` reads a local yaml; cache at `:236-238`; `reloadCharConfig` (`:322`) clears only
the calling process's cache. Admin catalog edits / "Reload" (`admin/char-models/edit` + `reload` routes,
`char-catalog.ts:508-533` writes the yaml with `fs`) touch whichever replica served the request. Other
replicas keep serving a stale catalog → **users on different replicas see different models / get billed
at different prices.**

**Fix** — ✅ SHIPPED 2026-07-08 (`billing/char-catalog.ts`, new `crypto/secret-box.ts`,
`db/doc-store.ts`, `db/schema/catalog.ts` + migration 0013, `instrumentation.ts`, new
`scripts/catalog-seed.ts` + `catalog-replica-tests.ts`, `secrets.ts`, docs/env)
- [x] **Postgres is the source of truth** — a singleton `char_catalog` JSONB doc-store row
      (reusing the `char_health`/`mutateDoc` pattern; the whole config validated atomically by
      the unchanged `validateConfig`, so a malformed doc still throws **LOUD**). Admin
      mutations moved from `fs.rename` to `mutateDoc` — a **cross-process** advisory-locked
      read-modify-write, so two replicas editing can't clobber each other and every replica
      **bills at the same price**. The YAML is now **seed-only**.
- [x] **Short-TTL invalidation, not pub/sub** — kept the exact loader shape, swapping the
      freshness token from `fs.stat` mtime to the doc's `updated_at` (new `readDocVersion`): a
      tiny `SELECT updated_at` at most once per `RELOAD_TTL_MS`, full re-read + re-validate only
      on change. An admin edit converges on every replica within the TTL. Pub/sub would add
      infra (LISTEN/NOTIFY / Redis) the app doesn't have for zero gain on an instance-global
      config. **Correction to the item text:** since this was written a mtime-aware TTL
      auto-reload had already made a *shared* volume converge; the real remaining gap was (a)
      the write landing on one replica and (b) *separate/ephemeral* disks — both now closed.
- [x] **Credentials encrypted at rest** (security posture bump, owner's call) — the doc keeps
      the catalog/prices plaintext but stores the credentials block as ONE AES-256-GCM
      ciphertext (`credentials_enc`), reusing the BYOK crypto (extracted to
      `crypto/secret-box.ts`, same `CHAR_SECRETS_KEY`/`BETTER_AUTH_SECRET` key → **no new env
      var**). Decrypted server-side only; `getPublicCatalog`/`getAdminCatalogView` stay
      key-stripped. Verified in the DB: `credentials_enc` is `enc:v1:…` and no raw key appears.
- [x] **Zero-window seeding** — `seedCatalogIfAbsent()` runs at boot (after migrations,
      absent-only + advisory-locked so one replica seeds and admin edits are never clobbered).
      **The YAML stays a runtime fallback whenever the DB doc is absent** (pre-seed / unmigrated
      / DB-unreachable), so managed inference **never turns off** during the upgrade. Migration
      0013 is purely additive; rollback (`down/0013`) drops the table → falls back to YAML.
      `CHAR_MODELS_CONFIG` is now the seed path; `npm run catalog:seed [-- --force]` re-imports.
- [x] **Behavior change (documented):** after the first seed, hand-edits to the YAML are
      ignored (the DB is authoritative) unless re-imported with `--force`; live edits go through
      `/admin` → "Char models". `CHAR_CATALOG_SOURCE=file` forces YAML-only (the pure no-DB
      catalog tests + an ops escape hatch).
- [x] **Byte-identical billing verified:** `test:billing` green (branded prices unchanged);
      the admin write-path round-trip/rollback/no-catalog cases moved to the DB-backed
      `test:catalog:replica`, which also proves the **cross-replica property** — a forked 2nd
      OS process sees a parent's edit through Postgres with **no same-process reload** (honest
      limitation, like `test:concurrency`: two processes *simulate* two replicas). Instance-
      global — does not touch per-user isolation.
- [x] **Phase 2 (admin UI editing, owner-requested):** the `/admin` "Char models" page now
      edits **every model field** (price/name/description/context/reasoning+multiplier/
      tokenizer/structured/visibility/sampling), **adds+removes models**, and **adds/replaces/
      removes backends** — new `adminSetModelFields`/`adminAddModel`/`adminDeleteModel`/
      `adminUpsertBackend`/`adminDeleteBackend`, a widened `withAdmin` zod-union edit route
      (still `assertNever`-exhaustive), and controlled-input forms. Every save re-runs
      `validateConfig` server-side and rejects **inline** (the "live check"); all cases covered
      in `test:catalog:replica`.
- [x] **Phase 3 (credential editing UI, owner-requested):** the Credentials section is now
      editable — **add / edit / rotate / remove** named provider credentials via new
      `adminUpsertCredential`/`adminDeleteCredential` and two more `assertNever`-exhaustive edit-route
      variants. API keys + proxy passwords are **write-only** (never returned; a blank key on edit
      RETAINS the current one) and stay **encrypted at rest** (`credentials_enc`, `enc:v1:…`) — the
      admin/public views remain key-stripped. A credential referenced by a backend can't be removed
      (friendly error; `validateConfig` is the backstop); unknown/keyless providers are rejected.
      DB-backed coverage in `test:catalog:replica` asserts encryption-at-rest, retain-on-rotate, and
      no-key-in-any-response.
- [x] **Phase 4 (memory-extraction config UI, owner-requested):** the memory-extraction knobs are
      now admin-settable at runtime (no YAML re-seed / redeploy). (1) A catalog-root **"Memory
      extraction" dropdown** on `/admin` → "Char models" sets/clears `extractionModelId` via a new
      `adminSetExtractionModel(id | null)` + one more `assertNever`-exhaustive edit-route variant;
      `validateConfig` stays the loud gate (must reference an **enabled** model) and disabling the
      **active extractor** is now **blocked** (rolled back with a clear error) rather than silently
      falling back to the pricier turn model. (2) Two instance-global operator knobs moved into the
      `app_settings` admin doc (`ADMIN_SETTING_KEYS`, gated by `isActiveAdmin` — admin+2FA — on
      `PUT /api/settings`): `memoryCombinedPass` (was per-user schema, no UI) and a new
      `extractionFailureBreaker` (was the hardcoded `EXTRACTION_FAILURE_BREAKER=3`), both surfaced as
      admin-only fields in **Settings → Character memory** and overriding every user at read time
      (`readEffectiveSettings`). Metering is **byte-identical** for an unchanged config (defaults
      match the old constants). Coverage: `test:catalog:replica` (set/clear/invalid/disabled/
      disable-block/delete-clears) + new `test:settings-admin` (admin-override, clamp, reset-to-
      default); `test:memory`/`test:billing` unchanged-green.

## 18. In-memory throttles/debounces (lower severity — cosmetic, not data loss)

- [x] `db/doc-store.ts` `writeDoc` — ✅ SHIPPED 2026-07-08. Documented the footgun on the function:
      "COMPUTE-AND-REPLACE ONLY — blind last-write-wins, no CAS; use `mutateDoc` for any
      read-modify-write." (No unsafe caller today; this stops one being added.)
- [~] `topup/create/route.ts` `lastCreate`, `billing/notify.ts` `lastNotified`,
      `chat-stats.ts` `statsState` — **WON'T FIX (accepted).** All three are the audit's own
      "cosmetic, not data loss" category: the topup double-click is caught idempotently by the
      Stripe webhook (no double-charge), the notify duplication is at most N low-balance emails, and
      chat-stats self-heals via backfill. Moving them to Postgres/Redis is infra cost for no
      correctness gain on a single-instance deploy. Revisit only if/when horizontally scaled AND
      the cosmetic effect is observed to matter.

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

**Fix** — ✅ FIXED 2026-07-06 (`current-user.ts`, the 7 page/layout sites, `nsfw-gate.ts`; `two-factor-tests.mjs` §7)
- [x] `session.user.role` is typed everywhere; all inline casts deleted. **NOT via `additionalFields`** —
      empirically (throwaway `tsc` probe) the loaded **`admin` plugin already types `role` as
      `string | null | undefined`** and the **`twoFactor` plugin types `twoFactorEnabled` as
      `boolean | null | undefined`** directly on `session.user`, with no cast. Re-declaring `role` in
      `additionalFields` would be a **double-declaration/column clash** with the admin plugin, so the fix
      was to trust the plugin types and drop the ~8 redundant `session.user as {…}` casts (they were the
      *cause* of the drift, and each widened to `{ role?: string }`, dropping `twoFactorEnabled`). No
      migration — the `role` column already exists (admin-plugin managed, written at `auth.ts:226`).
- [x] Every admin decision already routes through `requireAdmin`/`withAdmin`/`isActiveAdmin`; the deleted
      casts only *read* `role` for UI affordances (`isAdmin` → show/hide a button) — the enforcing gates
      were never the casts. `role` is **`input:false` by construction**: it's plugin-managed, not a
      user-writable `additionalField`, so a normal user cannot self-elevate via the signup body
      (Better Auth rejects it) or `updateUser` (stripped). Proven in `two-factor-tests.mjs` §7.

## 20. `Number(process.env.X)` with no NaN guard — can silently disable the rate limiter

The `??` default only fires on `undefined`, not on a non-numeric string, so `CHAT_RATE_PER_MIN=thirty`
makes the limit `NaN` and every `count > NaN` is `false` → **rate limiter silently off**.

**Fix** — ✅ FIXED 2026-07-06 (`env-flags.ts`, `billing/chat-rate-limit.ts`, `billing/char-catalog.ts`, `settings-schema.ts`)
- [x] Added a **`numEnv(value, fallback)` helper** as the single pattern (sibling to `truthyEnv` in
      `src/lib/env-flags.ts`, with a doc-comment explaining the footgun). It uses
      **`Number.isFinite(n) ? n : fallback`, NOT `Number(x) || fallback`** — because `|| fallback` is
      wrong wherever `0` is meaningful: temperature `0` (deterministic sampling) and the rate limiter's
      explicit `<= 0` "disabled" signal would both be silently rewritten to the default. Only
      `Number.isFinite` sends garbage/NaN to the default *and* lets a deliberate `0`/negative survive.
      (`Number("")` is a finite `0`, so an explicitly-empty var still reads as `0` exactly as the prior
      `Number(env ?? d)` did — behavior preserved, tested.)
- [x] Routed every unguarded numeric env read through it: `chat-rate-limit.ts:17-18` (PER_MIN/PER_DAY —
      the safety brake), `char-catalog.ts:229` (RELOAD_TTL_MS), and the three zod `.default(() => …)`
      shapes in `settings-schema.ts:28,29,169` (temperature/maxTokens/maxContextTokens — kept as
      defaults, just swapped the parse). Grep (`Number(process.env|parseInt(process.env|parseFloat(process.env`)
      surfaced no sites beyond the audit's list.
- [x] **Left deliberately** (already correctly guarded; would NOT be behavior-preserving to convert):
      `instrumentation-node.ts:35-37` (`Number(…) || 15/60/500` — `0` isn't meaningful for
      grace/abandon/limit minutes; the audit's own reference "good" pattern) and
      `model-capabilities.ts:70` (`Math.max(60, Number(…) || 900)` — NaN→900, floored). Converting them
      to `numEnv` would newly let a literal `"0"` survive as `0`, a behavior change, so they stayed.
- [x] Tests (`src/lib/env-flags.test.ts`): `numEnv` covers garbage/`"thirty"`/`""`/undefined/±Infinity
      → fallback (except `""`→0), valid `"0"`→0 (NOT fallback), `"30"`→30, negatives/decimals preserved;
      plus a failure-path assertion that a garbage `CHAT_RATE_PER_MIN` keeps `PER_MIN > 0` true (brake
      stays ON) while `"0"` keeps it false (operator-disabled survives). `npm run test:billing` green
      (TEST 8 still trips the limiter at 30/min).

## 21. External data cast to a typed shape with no validation

**Fix** — ✅ SHIPPED 2026-07-07 (`inference/provider.ts`, `characters.ts`, `inference/pump.ts`,
`discord-funnel.ts`, `admin/analytics/page.tsx` + `inference-tests.ts`, `characters-native-tests.ts`,
`stream-pump-tests.ts`). Each site's DEGRADE behaviour was chosen deliberately; the "why" is on the
const/comment so a future "simplification" can't re-inline the cast.

- [x] **`provider.ts` — OpenRouter cost/usage (BILLING), degrade cost→null.** There were TWO identical
      casts, not one: the streaming path (`fullStreamToParts`) and the structured path
      (`readOpenRouterCost`). Both now route through ONE `parseOpenRouterUsage(meta)` backed by
      `OpenRouterUsageSchema.safeParse` (nested `openrouter.usage.{cost,completion_tokens_details.
      reasoning_tokens}`, `.loose()` so every OTHER provider's metadata riding in the same object is
      tolerated). On a shape drift or missing metadata it **fails closed to `costUsd: null` → the token-
      estimate table** — the intended, correct degrade — NEVER a throw and never a wrong value read off a
      bad cast. The leaf `Number.isFinite`/`>= 0` guards stay at the call sites (the risk closed is the
      shape/nesting); `reasoningTokens` is returned raw-but-type-checked so the streaming caller's
      `?? sdkUsage ?? 0` precedence stays byte-identical. **No happy-path billing change** — `test:billing`
      green; `test:inference` adds drifted-shape cases (openrouter-not-an-object, cost-wrong-type on both
      the streaming and structured paths → costUsd null, tokens still reported) + a fully-nested happy case.
- [x] **`characters.ts:382` — stored-card JSONB, degrade to `null` (NOT throw).** New
      `StCharacterEntrySchema` + exported `parseStoredCard(card): StCharacterEntry | null`; `recordToCharacter`
      `safeParse`s `record.card` and returns `null` on failure (its type is now `Character | null`).
      **Chose degrade over a typed throw** because `recordToCharacter` runs inside `listCharacters`' map —
      a throw would nuke the WHOLE library for one bad row. `null` is already the "can't resolve" signal
      every caller handles (filtered from lists; `getCharacter`/`getCharacterSnapshot` return `null` → the
      route 404s), so a chat pinned to a malformed snapshot **fails cleanly, never renders a nameless
      character.** Only `name` is required (the one field `toCharacter` reads unguarded); everything else is
      optional + `.loose()` so a valid card round-trips byte-identically. Note this closes a REAL
      write/read gap: the write-side `CardSchema` has `name` **optional**, so a nameless card is
      persistable but has no identity. The failure `reportError` is wrapped in try/catch so telemetry can
      never turn the degrade back into a throw. Covered in `test:characters-native` (parseStoredCard unit:
      valid / no-name / empty-name / wrong-typed / non-object; integration: a nameless stored card is
      omitted from the list + null from get while a valid sibling still resolves).
- [x] **`pump.ts:84` — bodyless upstream, emit classified error + release the hold.** Replaced the
      `upstream.body!.getReader()` non-null assertion with a null-body guard: emit `encodeError(...)` via
      `hooks.classifyTransportError`, release the wallet hold through `meterTurn` (the empty/no-output
      path), close, return — no null-deref crash. **Happy path (body present) untouched.** Defensive today
      (`upstream` is the in-memory `partsToSseResponse` stream, always bodied — see §24) but load-bearing
      the moment `upstream` is ever a raw provider Response again. `stream-pump-tests.ts` #21 asserts the
      error rides `ERROR_MARKER`, the hold is released, and nothing persists.
- [x] **`discord-funnel.ts:81` — localStorage `JSON.parse as Partial<FunnelState>`.** Now `safeParse`d
      against a tolerant `FunnelStateSchema` (all fields optional + type-checked, `.loose()`); a malformed
      blob falls through to the existing legacy-migration / defaults path instead of trusting garbage.
      Client module → silent degrade to defaults (no server logger), which is the existing intent.
- [x] **`admin/analytics/page.tsx:429` — `.find(...)!.days`.** Verified still present and **provably safe
      today** (the preceding `RANGES.some(...)` guard forces `rangeKey` into `RANGES`) — not a live bug.
      Dropped the `!` anyway (`?? RANGES[1]`, mirroring `ui.tsx`) so a future edit to that guard degrades
      to the 30d default rather than a null-deref. No test (trivial, admin-gated).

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
- [x] FIXED — moved `loadCharConfig()` inside a try in `resolveUpstream`'s charModel branch
      (`chat-inference.ts`), so a malformed/unreadable `char-models.yaml` returns a
      `backend_unreachable` terminalError instead of rejecting. Chosen over a `route.ts`
      try/finally: the happy path does NOT release in the route (it hands the reserve to the
      fire-and-forget `settleTurn`, which debits only a `held`/`expired` reserve), so a blanket
      `finally { releaseReserve }` would fire before settle and no-op the debit → free inference.
      Restoring the "never throws" contract instead routes the throw into the EXISTING release
      path (`route.ts:300`, `if (!upstreamResp) releaseReserve`), which is mutually exclusive with
      settle by construction (`upstreamResp` null XOR non-null) — releases on the throw path,
      cannot double-release on the settle path. Regression: `scripts/billing-reserve-leak-tests.ts`.
- [x] FIXED — `reconcileUnsettledReserves` sweep is now ON by default
      (`instrumentation-node.ts`: blank/unset `CHAR_RECONCILE_INTERVAL_MS` = 5-min default; `=0`
      opts out). It's the backstop for both this residual and the fire-and-forget settle (#23).

## 23. Fire-and-forget settle is a revenue hole unless the sweep is enabled

`chat-billing.ts:182-189` / `pump.ts:170` — `void settleTurn(...).catch(warn)`. The durable anchor
`recordSettleInputs` IS awaited first (good, recoverable), but the recovery sweep is opt-in. With the
default config, a post-stream DB hiccup on the debit = **free inference, silently** (a `console.warn`
is the only trace).
- [x] FIXED with #22: the reconcile sweep is now ON by default (`instrumentation-node.ts`,
      5-min cadence, `CHAR_RECONCILE_INTERVAL_MS=0` opts out). Safe alongside the normal settle —
      `settleTurn` is idempotent (ledger unique `(source, ref_id)` + `held`/`expired` status guard),
      the sweep only touches reserves past the grace window (15min > the 10-min `RESERVE_TTL`), and
      a Postgres advisory lock runs one instance per tick.

## 24. Upstream socket leaked on the two stream-error exits

`pump.ts:160-164` `finally` calls `reader.releaseLock()` but not `reader.cancel()`/body-drain. On a
mid-stream provider `error` event (`sse.ts:112`) or a transport error (`pump.ts:129`), the upstream
HTTP body is left unconsumed → the socket leaks until GC/timeout. (Happy path `[DONE]` is fine; the
deliberate drain-to-persist-after-disconnect design is separate and correct.)
- [x] **Addressed (defensive) — but the premise no longer holds in the current architecture.**
      Investigation while fixing this found that `pumpTurn`'s `upstream` is NOT a raw provider
      `fetch` Response — it is the **in-memory** stream synthesized by `partsToSseResponse`
      (`provider.ts`). The real server→provider socket is owned by the AI SDK inside
      `generateParts` (ST-decoupled, direct `streamText`), and `partsToSseResponse`'s `start`
      loop drains that socket to completion **independent of the pump's reader** (no `cancel`
      handler, no backpressure check, and the route threads **no abort signal** —
      `chat-inference.ts:151,204`). So on a mid-stream `error` event or a transport error the
      pump's early exit leaks **no keep-alive socket** — there isn't one at this layer; the AI
      SDK reclaims it. The literal §24 leak was real in the OLD raw-provider-fetch pump; it is
      not reachable through today's chat route.
      - Change kept anyway as correct Web-Streams hygiene + future-proofing: added an
        unconditional `await reader.cancel()` in `finally` (`pump.ts`), wrapped in `try/catch`
        (cancel rejects on an already-errored stream), before the existing `releaseLock()`. It
        runs AFTER the read loop, so it can never truncate the drain-to-persist. It becomes
        **load-bearing again the moment `upstream` is ever a raw provider Response.** Gating it
        to the error paths (option b) was rejected — no behavioural gain.
      - Tests: `scripts/stream-pump-tests.ts` #24 A–D assert `cancel()` fires on an early exit
        with a still-open (in-memory) body, that unconditional cancel doesn't truncate the
        happy/disconnect replies, and that a rejecting cancel on a transport error is swallowed.
        They assert `cancel()` was invoked and replies persist whole — the observable proxies —
        not physical socket reclamation (not unit-observable, and moot at this layer today).
      - Verified live (real OpenRouter, isolated dev server): happy path + client-disconnect
        drain-to-persist both persist the full reply and OpenRouter sockets do not accumulate
        across repeated early-disconnect turns — corroborating that the AI SDK layer, not the
        pump, owns socket reclamation. (See the live-verify run in the change report.)

## 25. Auth email throws raw provider strings + undermines anti-enumeration

`email/send.ts:47-50` throws the raw Resend message; callers `await` it unguarded at `auth.ts:96`
(reset), `:136` (verification), `:255` (2FA OTP). Two problems: (a) the raw provider string can surface
to the client, bypassing `upstream-error.ts` classification; (b) it defeats the anti-enumeration intent
— a nonexistent address no-ops silently but a real address whose send fails *errors*, so response shape
leaks account existence.
- [x] **Fixed.** The three callbacks are factored into `src/lib/auth/auth-emails.ts` (Option A —
      `sendEmail` keeps its throwing contract; per-site handling is required because the flows are
      NOT symmetric):
      - `deliverPasswordReset` / `deliverEmailVerification` (pre-auth, enumeration-sensitive) route
        through a new `sendEmailBestEffort` in `email/send.ts` that **catches + logs and swallows**,
        mirroring the `notify.ts:37` / `stripe.ts:366` try/catch-log pattern. Rationale: the response
        shape stays **identical whether or not the address exists** (a failed send no longer errors
        while a nonexistent one no-ops), closing the account-enumeration side-channel.
      - `deliverTwoFactorOtp` (mid-challenge 2FA — user already identified, so enumeration is moot;
        deliverability is the concern) **logs the raw provider detail via `upstream-error.ts`'s
        `logUpstreamError` and re-throws a GENERIC `APIError`**, never the raw Resend string.
      - Note (defense-in-depth): current Better Auth already catches these callbacks internally
        (`runInBackgroundOrAwait` try/catches reset+verification; `send-otp` `.catch`es the OTP and
        returns `{status:true}` regardless), so the raw string wasn't actively reaching the client on
        this version — but the fix moves the guarantee into our layer so it no longer depends on the
        framework, and gives operators a clearly-scoped server log. The Better-Auth `send-otp`
        contract means the OTP failure can't currently surface to the client at all (it always
        returns success); flagged in the change report.
      - Coverage: `src/lib/auth/auth-emails.test.ts` (vitest) injects a failure at the `resend`
        boundary and asserts (1) the pre-auth flows resolve identically on failure vs no-op, (2) no
        raw provider string escapes on any of the three flows.

## 26. SSR pages degrade DB outages to empty product state

`(app)/connection/page.tsx:26-27` `getBalance(userId).catch(() => null)` — a DB outage renders the
page as "$0 / no balance" rather than an error, i.e. an outage looks like an empty wallet.
- [x] **FIXED 2026-07-08** — Distinguish "no balance" from "couldn't load" so an outage surfaces instead
      of masquerading as a product state.
  - The two `.catch(() => [])/(=> null)` are gone. Load moved to `src/lib/connection/char-panel.ts`
    `loadInitialChar`, which uses `Promise.allSettled` and returns a per-source `Loaded<T> =
    { ok:true; value } | { ok:false }` discriminant (`connection-types.ts`). A failed load is **never**
    seeded as empty; a genuinely-empty catalog / `$0` balance stays `ok`.
  - Client: `resolveCharPanel` (pure) folds the seed with the live SWR result — reports an error **only**
    when there is nothing to show (no seed data + no fetched data), keeps stale seed data through a later
    background blip, and lets a recovered fetch clear the error with no user action. `CharModelPicker`
    renders an inline `role="alert"` "Couldn’t load … / **Retry**" affordance (SWR `mutate`) per section,
    `text-destructive` (distinct from the amber "empty catalog" note). One section failing never blanks
    the other or the page; `requireUserId()` gate unchanged.
  - **Second layer, found by live-testing the real stack:** `/api/char-models` was itself swallowing a
    catalog LOAD failure into `200 { models: [], error: "catalog_unavailable" }` (so it can't leak a parse
    error), so the client SWR fetch never errored and the outage rendered as the *empty* state — the same
    #26 bug one layer down, which defeated the catalog half of the page fix. Fix: surface the route's
    `error` field (added to `CharModelsResponseSchema`) and treat `error === "catalog_unavailable"` as "not
    loaded" in `useConnectionSettings` (status code + other consumers unchanged). The balance route has no
    such swallow (it throws → 500 → SWR error), so no route change there.
  - Tests (DB-free, in `npm test`): `src/lib/connection/char-panel.test.ts` (server discriminant — throw →
    `{ok:false}`, empty/zero → `ok`; render decision — error vs empty vs success, cross-section
    independence, recovery, stale-but-honest) + `char-model-picker.test.tsx` (RTL: failure renders Retry
    NOT "$0 / no models"; empty still shows the admin note; happy path renders balance + cards).
  - **Sibling scan** (`page.tsx`/`layout.tsx` catch-to-empty): only `connection/page.tsx` had the real
    anti-pattern. Explicitly scoped out: `readKeyState` (same file) → `{}` degrades to "add a key," not a
    money-gone state; `settings/account/page.tsx` `hasPassword=true` fails **safe** by design (asks for a
    password); `admin/users/[userId]` `fmtDate` and the forgot/reset-password catches aren't SSR data loads.

## 27. (Verify) SSRF surface in URL import

`src/app/api/import/url/route.ts:36-40` fetches a user-supplied URL validated only by `new URL(url)`.

**Fix** — ✅ FIXED 2026-07-07 (`ssrf.ts`, `import.ts`, `ssrf.test.ts`, `import-native-tests.ts`)
- [x] Confirmed: `importCardFromUrl` already routed through `checkPublicUrl` (scheme + private-literal
      guard). Deliberate and intended — the import-URL fetch is a *different surface* from the inference
      reverse-proxy, which must stay un-blocked (security-model memo).
- [x] Closed three real gaps beyond the literal check:
  - **Redirect bypass** — `fetch(redirect:"follow")` only checked the initial URL; a public host could 302
    into `169.254.169.254`. Now `safeFetch` follows redirects manually, re-validating every hop (hop cap 5).
  - **IPv4-mapped IPv6** (`[::ffff:127.0.0.1]` → `::ffff:7f00:1`) slipped past the v4 regex and the v6
    checks; `isPrivateAddr` now unwraps it. (Decimal/hex/octal IPv4 were already folded to dotted-quad by
    WHATWG `URL`, so already caught.)
  - **DNS rebinding** — `assertPublicUrl` now resolves the host (`node:dns`) and rejects if ANY resolved
    address is private, before the fetch and on each redirect hop.
- [ ] Residual (documented in `ssrf.ts`): narrow TOCTOU window — assert resolves, `fetch` re-resolves.
      Full closure needs resolve-then-pin; deferred as heavier.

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
