# Zod validation plan — typed, validated, consistent JSONB

> Goal: close the "blind cast" gap on the remaining JSONB columns. Today
> `readDoc` does `data as T` (a runtime-unchecked cast) and writes are
> unvalidated. We add a zod schema per JSONB column so that **parsing is
> explicit**, **writes are guaranteed well-formed** (consistency), and **types
> derive from the schema** (no type/runtime drift). This is the write-validation
> + typing half of hardening P3 (reads already fail-safe via normalizers).
>
> Not a normalization effort — the relational data is already in tables. This is
> how we get quality/consistency for the data that legitimately stays JSONB.

## Scope — the JSONB surface

| Column / store | Writer | Schema approach |
|---|---|---|
| `user_settings.data` | `settings.ts` (doc-store) | full `AppSettingsSchema` — bounds + defaults; interdependent clamps via `superRefine` |
| `app_settings.data` | `settings.ts` (doc-store) | `AdminSettingsSchema` (subset) |
| `char_health` | `billing/char-health.ts` (doc-store) | `HealthReportSchema` |
| `deleted_account_audit` | `auth/account-cleanup.ts` (doc-store) | `DeletedAccountSchema` |
| `character_card.card` | `character-store.ts putCard` | `CardSchema` — known V2/V3 fields, `.passthrough()` for extensions (lossless) |
| `character_pointer.tags_override` | `character-store.ts setTagsOverride` | `z.array(z.string()).nullable()` (keeps null-vs-[] meaning) |
| `analytics_event.props` | `analytics-events.ts` | discriminated union per event name, lenient write (telemetry) |
| `wallet_ledger.meta` | `billing/*` | `WalletMetaSchema` — typed-where-known, permissive otherwise |

## Principles

- **Schema is the single source of truth.** TS types come from `z.infer<typeof X>`,
  so the type and the runtime check can never drift.
- **Reads = `safeParse` → fail-safe.** Invalid/legacy row → log + fall back to the
  store's default shape (the policy locked in the hardening plan). Never crash a page.
- **Writes = `parse` → throw.** A malformed document can't be persisted — this is
  the consistency guarantee. (Exception: telemetry, below.)
- **Repository is the only validating seam.** Routes/services never touch raw SQL
  or unvalidated JSON.

---

## Phase Z1 — Infrastructure

- Add **`zod`** as a direct dependency (currently transitive via Better Auth).
- Extend the doc-store seam with an optional schema:
  ```ts
  readDoc<T>(table, key, schema?: ZodType<T>): Promise<T | null>   // safeParse; null+log on fail
  writeDoc<T>(table, key, data, schema?: ZodType<T>): Promise<void> // parse; throw on fail
  mutateDoc<T>(table, key, mutator, schema?: ZodType<T>): Promise<T> // validate result pre-upsert
  ```
  When no schema is passed, behavior is unchanged (back-compat).
- A tiny `validation.ts` with shared helpers: `parseOrThrow(schema, data, ctx)` and
  `parseOrDefault(schema, data, fallback, ctx)` (logs the zod issues with a stable tag).

**Effort:** ~half day.

## Phase Z2 — Settings (the big one, highest value)

`AppSettings` is ~30 heterogeneous fields + nested `connection` + `connectionProfiles[]`
/ `recentModels[]` / `favoriteModels[]`. Today `writeSettings` hand-rolls bounds +
interdependent clamps.

- Define `AppSettingsSchema` / `ConnectionSchema` / `ConnectionProfileSchema` with
  per-field `.min/.max/.default/.catch`. Encode the simple clamps declaratively.
- Keep the **interdependent** clamps (e.g. `summaryKeepRecent ≤ summaryThreshold − 2`)
  in a `.superRefine`/transform or a post-parse normalize step — zod can't express
  cross-field bounds cleanly inline.
- `readSettings` → `parseOrDefault` (fail-safe to `DEFAULT_SETTINGS`).
  `writeSettings`/`writeAdminSettings` → validate the merged result before the
  `mutateDoc` upsert. Preserve the write-only-secrets rule.
- Derive `AppSettings`/`AdminSettings` types from the schemas (replace the
  hand-written interfaces, or assert they match) to kill drift.

**Effort:** ~1 day. Risk: settings is the most complex store; the existing
clamp/secret logic must be preserved exactly.

## Phase Z3 — Small doc-store docs

`char_health` (a `HealthReport` snapshot) and `deleted_account_audit` (a small
tombstone). Define schemas, wire their read/write through the validated doc-store.
**Effort:** ~2 hours.

## Phase Z4 — Purpose-built columns

- **`character_card.card`** → `CardSchema`: known V2/V3 fields typed-where-present,
  `.passthrough()` so extensions/unknown fields round-trip losslessly. Validation
  catches gross corruption; the card is already metadata-allowlisted at import, so
  this is a structural backstop, not strict spec enforcement. Validate in `putCard`.
- **`character_pointer.tags_override`** → `z.array(z.string()).nullable()` in
  `setTagsOverride` + on read in `rowToOwned`.
- **`wallet_ledger.meta`** → `WalletMetaSchema` (typed known keys, permissive rest),
  validated where ledger entries are written.
- **`analytics_event.props`** → see decision below. Validated in `recordEvent`,
  **lenient** (log + store anyway) because telemetry must not throw inside a chat turn.

**Effort:** ~half–1 day.

## Phase Z5 — DB-level enforcement (IN SCOPE — locked)

A second validating layer in Postgres so even manual SQL or a future service
can't insert malformed JSONB.

- **Default: `CHECK` constraints** (`jsonb_typeof(data) = 'object'`, required-key
  presence, `jsonb_typeof(data->'recentModels') = 'array'`, etc.). Always
  available, no extension. This is the portable choice.
- **`pg_jsonschema`** (full JSON Schema in a CHECK) is nicer but is an **extension
  that is NOT bundled in the `pgvector/pgvector:pg18` image** — would need a custom
  image or `CREATE EXTENSION` against an install that has it. **Verify availability
  first; if absent, use CHECK constraints** (optionally a `plpgsql` validation
  function for the few structural rules per column).
- Keep the constraints **coarse** (structural: types + required keys), not a full
  mirror of the zod schema — the zod layer owns fine-grained validation; the DB
  layer is a backstop against gross corruption. Avoids double-maintenance.
- Constraints are added as `ALTER TABLE … ADD CONSTRAINT` (idempotent guards).

**Effort:** ~half day (CHECK path).

## Cross-cutting

- **`test:validation`** suite: for each schema, assert (a) a valid doc round-trips,
  (b) a malformed write **throws**, (c) a malformed stored row **reads as the
  default** (fail-safe), (d) card extensions survive (passthrough).
- Per phase: tsc + lint + full unit suite + e2e green; each its own commit.
- **Order:** Z1 → Z2 → Z3 → Z4 → Z5. ~2.5–3.5 days total.

## Outcome (2026-06-23) — COMPLETE

All phases shipped. Every JSONB column now has a zod schema; the doc-store seam
validates (throw on write / fail-safe on read), and a DB CHECK backstops it.

- **Z1** ✅ `validation.ts` (parseOrThrow / parseOrDefault / parseLenient + the
  `Schema<T>` output-typed alias); doc-store `readDoc`/`writeDoc`/`mutateDoc` take
  an optional schema.
- **Z2** ✅ `settings-schema.ts` — `AppSettingsSchema` etc.; types are `z.infer`,
  `DEFAULT_*` are `Schema.parse({})`; recents/favorites cleaned via `z.preprocess`.
- **Z3** ✅ `char_health` + `deleted_account_audit` schemas.
- **Z4** ✅ `character_card.card` (passthrough), `tags_override`, `wallet_ledger.meta`,
  and `analytics_event.props` (per-event schemas, lenient).
- **Z5** ✅ coarse JSONB CHECK constraints (`jsonb_typeof(...) = 'object'/'array'`)
  on `character_card.card`, `character_pointer.tags_override`, `app_settings.data`,
  `user_settings.data`, `char_health.data` and friends. They now ship as ordinary
  DDL in `migrations/0000_baseline.sql` (+ `0003_enum_check_constraints.sql`) —
  the old `db/jsonb-checks.ts` helper and its `npm run db:jsonb-checks` retrofit
  were retired when migrations took ownership of the schema (`562ab6022`).

Guarantees proven by `npm run test:validation` (8 checks). Types derive from
schemas everywhere (locked decision) with zero codebase fallout.

## Decisions (locked 2026-06-23)
- **Type source:** **derive from zod** (`type X = z.infer<typeof XSchema>`) — the
  schema is the single source; hand-written interfaces get replaced.
- **Analytics `props`:** **discriminated union per event name** — typed props per
  event. Requires enumerating the event catalog (from `recordEvent` call sites)
  and maintaining it as events evolve. A `default`/catch-all arm keeps unknown
  event names from hard-failing.
- **Write-failure policy:** **throw for user data** (settings, card, tags, wallet)
  — guarantees stored consistency; **lenient (log + store) for telemetry** (props)
  so a bad event can't break a chat turn.
- **DB-level enforcement (Z5):** **add now** — coarse `CHECK` constraints by
  default (portable); use `pg_jsonschema` only if the extension is available in the
  DB image.

## Provider completion boundary (2026-07-19, fragility sweep #7)

The non-streaming, OpenAI-compatible completion body has ONE shared schema:
**`src/lib/inference/completion-response.ts`** (`completionResponseSchema` +
`readCompletionBody(res, scope)` + `completionText(json)`). Every non-streaming
provider read — the task executor, the summariser, free-text entity extraction,
and (until the F1 reroute made it a structured-output call) the card-moderation
classifier envelope — goes through `readCompletionBody`;
**never `(await res.json()) as GenerateResponse`** (that cast let a non-object
200 body throw a raw TypeError). Rules:

- The schema is **tolerant by design**: unknown keys pass through, and a
  malformed LEAF degrades to absent (`.catch`) so a working provider keeps
  working — only a body that isn't a JSON object at all is rejected.
- On rejection the raw body is logged/reported server-side only
  (`logUpstreamError`) and the throw carries the **classified** friendly
  message (`classifyUpstreamError`) — no raw provider body reaches a client.
- `entity-extraction/classification.ts` re-exports the schema's inferred type
  as `GenerateResponse`; do not re-declare a parallel interface.
- Hostile-body contract is pinned by `completion-response.test.ts` (vitest).
