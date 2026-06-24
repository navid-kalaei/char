# Drizzle ORM + drizzle-kit Migration Plan

**Status:** ✅ EXECUTED (2026-06-23). All 5 phases landed; gates green (tsc, lint,
isolated `next build`, store/integration suites, fresh-DB-in-one-command + empty diff).
**Date:** 2026-06-23
**Author:** planning pass (verified against live code + live DB, not the brief)

> **Execution notes / deltas from the plan:**
> - **No custom `vector()`/`types.ts`:** drizzle-orm 0.45 ships native `vector` + `bigint({mode:"number"})`, so they're used directly.
> - **`tablesFilter` doesn't gate `generate`:** it only scopes DB ops (introspect/push). To keep Better-Auth's `user` out of the managed diff, `drizzle.config.ts` points `schema` at the **barrel** `src/db/schema/index.ts`, which omits `./auth` (the `user` type-mirror lives in `auth.ts`, importable directly).
> - **No separate `0002_pgvector`:** `CREATE EXTENSION IF NOT EXISTS vector;` is the first statement of `0000_baseline.sql` (must precede `vector_memory`). Migrations: `0000_baseline.sql` (all 32 app tables + ext) and `0001_user_stat_columns.sql` (custom `user` ALTERs).
> - **op-classes stripped:** introspect mis-labelled op-classes on mixed text+timestamptz indexes (`ResolveOpClass` failure); removed so Postgres applies the correct per-type defaults (matches reality).
> - **`keys`/`secondary_keys` default is `'{""}'`** in the live DB (not `'{}'` as the brief said) — baseline preserves reality.
> - **Lazy DDL retired as no-ops** (not call-site removal): the `ensure*` wrappers became `return Promise.resolve()` (plan-endorsed) so the ~60 call sites + 14 cross-file `ensureBillingTables` callers needed no churn.
> - **Test fix:** `scripts/validation-tests.ts` created its throwaway `validation_test_doc` via lazy `ensureDocTable`; it now creates that scratch table itself.
> - `scripts/billing-tests.mjs` (HTTP e2e against `:3100`) is unaffected and still needs a live server — pre-existing, not part of this work.

---

## 0. TL;DR — what we're doing and the decisions you need to confirm

We adopt **Drizzle ORM** as the single TypeScript source of truth for the schema and
**drizzle-kit** as the only migration mechanism. We wrap the **existing** `pgPool` (no new
connection, no query-path rewrite). All four current schema styles collapse into one
versioned, ledger-tracked (`__drizzle_migrations`) convention, so a fresh DB is one
`npm run db:migrate` away from correct.

**Three decisions — RESOLVED 2026-06-23 (all confirmed as recommended):**

1. ✅ **Auth-table ownership → Option B.** Better Auth keeps owning `user`/`session`/`account`/`verification`/`rateLimit` via its own CLI; Drizzle owns everything else + the 5 extra `user` stat-columns as a hand-written migration (`tablesFilter` excludes the auth tables). See §6.3.
2. ✅ **Baseline → introspect + refine + one baseline; drop & recreate the dev DB.** Data loss accepted. See §6.2.
3. ✅ **DML backfills → retire and delete.** Pre-launch, data loss accepted; the chat-stats / token-total / demographics *data* steps are deleted (their DDL moves into migration `0001`). See §4, §6.2.

---

## 1. Verified current state (the reality the plan must cover)

### 1.1 Connection & ORM status
- **One bare `pg.Pool`** — `src/lib/auth/db.ts`: `new Pool({ connectionString: process.env.DATABASE_URL, max: 10 })`, stashed on `globalThis.__charPgPool` in non-prod. Exported as `pgPool`. Shared by Better Auth **and** every app store.
- **Drizzle is NOT installed.** `drizzle-orm`/`drizzle-kit`/`drizzle-zod`/`kysely` appear in `package-lock.json` *only* as transitive Better Auth peers. No `drizzle.config.*`, no `migrations/`, no ORM today.
- **Better Auth** (`^1.6.13`) is given the **raw pool** (`database: pgPool` in `src/lib/auth/auth.ts`), i.e. its built-in pg/Kysely adapter — **not** the Drizzle adapter. `additionalFields` adds `birthdate` + `gender` to `user`.
- `zod@3.25.76` is a direct dep (fully compatible with current `drizzle-zod`).
- Runtime: `node:20-alpine` (Dockerfile). **No `engines` field, no `.nvmrc`.** Node 20 satisfies drizzle-kit ≥0.31.
- `scripts/ts-register.mjs` confirmed **strip-only** (resolution shim + Node native type-stripping; no decorators, no transpiler). Drizzle uses no decorators → compatible. drizzle-kit bundles its own esbuild for `drizzle.config.ts` → also fine.
- **pgvector 0.8.3 is live** in the `pgvector/pgvector:pg18` image (dev DB `postgresql://loob:...@127.0.0.1:55432/loob`; PG 18.4). `vector` + `plpgsql` are the only extensions.
- **No migration ledger exists anywhere** — not `__drizzle_migrations`, not a Better Auth log table. Drizzle introduces the first one.

### 1.2 The four schema-management styles (the problem)
| # | Style | Created what | Where |
|---|---|---|---|
| 1 | **Better Auth CLI** (`npx @better-auth/cli migrate`) | `user`, `session`, `account`, `verification`, `rateLimit` | manual one-off; DEPLOYMENT.md §4 |
| 2 | **Lazy `CREATE TABLE IF NOT EXISTS`** (memoized `ensure*` promise) | ~31 app tables | ~12 lib modules (see §1.4) |
| 3 | **Ad-hoc ops scripts** run by hand | extra `user` cols + DML backfills + jsonb-check retrofit + demographics | `scripts/*` (see §1.5) |
| 4 | **Boot-time `ensureUserColumns()`** | 5 `user` stat cols + 4 indexes | `src/instrumentation.ts` → `src/lib/auth/ensure-user-columns.ts` (the band-aid; currently `M`/`??` in git) |

### 1.3 Full table inventory (35 live tables) + who created each
**Better-Auth-owned (camelCase columns, style #1):**
`user` *(base + `birthdate`/`gender` via additionalFields + 5 app-added stat cols)*, `session`, `account`, `verification`, `rateLimit`.

**App-owned (snake_case, style #2 lazy DDL):**

| Table | Module | Notable raw-SQL features to preserve |
|---|---|---|
| `chat` | `chats.ts` | indexes `chat_user_idx`, `chat_user_char_idx` |
| `chat_message` | `chats.ts` | FK `chat_id → chat ON DELETE CASCADE`; `UNIQUE(chat_id, seq)` |
| `message_swipe` | `chats.ts` | FK `message_id → chat_message ON DELETE CASCADE`; PK `(message_id, idx)` |
| `chat_active` | `chats.ts` | PK `(user_id, character_id)`; ON CONFLICT upsert |
| `character_card` | `character-store.ts` | `card JSONB` + CHECK `character_card_card_obj`; ON CONFLICT DO NOTHING |
| `character_pointer` | `character-store.ts` | `tags_override JSONB` + CHECK `character_pointer_tags_arr`; **index DESC** `(user_id, added_at DESC)` |
| `character_archive` | `character-archive.ts` → `idSetStore` | id-set factory table |
| `character_imported` | `character-trust.ts` → `idSetStore` | id-set factory table |
| `published_character` | `publish-map.ts` | PK `(source_user_id, source_character_id)` |
| `lorebook` | `lorebooks.ts` | index `lorebook_user_idx` |
| `lorebook_entry` | `lorebooks.ts` | FK CASCADE; **`keys`/`secondary_keys` `TEXT[] DEFAULT '{}'`** |
| `lorebook_character` | `lorebooks.ts` | FK CASCADE; PK `(lorebook_id, character_id)` |
| `persona` | `personas.ts` | index `persona_user_idx` |
| `persona_pref` | `personas.ts` | FKs `active_id`/`default_id → persona ON DELETE SET NULL` |
| `user_secret` | `secrets.ts` | PK `(user_id, secret_key)` |
| `usage_event` | `usage-log.ts` | UUID PK; **inline CREATE + post-hoc `ADD COLUMN` retrofits** for 5 cols |
| `analytics_event` | `analytics-events.ts` | `props JSONB` + CHECK `analytics_event_props_obj` |
| `wallet` | `billing/db.ts` | **partial index** `wallet_negative_idx … WHERE balance_micro < 0`; row-lock `FOR UPDATE` |
| `wallet_ledger` | `billing/db.ts` | `meta JSONB` + CHECK; **partial UNIQUE** `wallet_ledger_source_ref_idx (source, ref_id) WHERE ref_id IS NOT NULL`; index DESC; **partial-arbiter ON CONFLICT** |
| `wallet_reserve` | `billing/db.ts` | index `(user_id, status)`; TTL sweep via `interval` |
| `payment_topup` | `billing/db.ts` | `UNIQUE(provider, provider_ref)` |
| `payment_customer` | `billing/db.ts` | PK `(user_id, provider)` |
| `webhook_event` | `billing/db.ts` | PK `(provider, event_id)` (idempotency) |
| `clawback_review` | `billing/db.ts` | PK `(source, ref_id)`; ON CONFLICT DO UPDATE |
| `chat_rate_hit` | `billing/chat-rate-limit.ts` | index `(user_id, created_at DESC)` |
| `vector_memory` | **`vector-store.ts`** | **`embedding vector(384)`**; `CREATE EXTENSION vector`; cosine `<=>`; `$n::vector` casts; b-tree `vector_memory_scope_idx` (no ANN index) |
| `user_settings` | `settings.ts` → `docStore` | `data JSONB` + CHECK; advisory-lock `mutateDoc` |
| `app_settings` | `settings.ts` → `docStore` | `data JSONB` + CHECK |
| `char_health` | `billing/char-health.ts` → `docStore` | `data JSONB` + CHECK |
| `deleted_account_audit` | `auth/account-cleanup.ts` → `docStore` | `data JSONB` + CHECK |
| `chat_archive` | `chat-archive.ts` → `idSetStore` | id-set factory table |
| `chat_deleted` | `chat-trash.ts` → `idSetStore` | id-set factory table |

> **Factory tables are real, distinct tables.** The dynamic `${t}` names in `doc-store.ts`
> (4: `user_settings`, `app_settings`, `char_health`, `deleted_account_audit`) and
> `id-set-store.ts` (4: `character_archive`, `character_imported`, `chat_archive`,
> `chat_deleted`) **cannot** be expressed as a dynamic Drizzle table — each must be declared
> explicitly in the schema.

### 1.4 Raw-SQL features that MUST survive as `sql\`\`` escape hatches
1. `pg_advisory_xact_lock(hashtextextended(...))` — `doc-store.ts` `mutateDoc`.
2. `SELECT … FOR UPDATE` — `billing/wallet.ts` `withWalletLock`.
3. Partial-arbiter upsert `ON CONFLICT (source, ref_id) WHERE ref_id IS NOT NULL DO NOTHING` — wallet ledger.
4. **Partial indexes** — `wallet_ledger_source_ref_idx`, `wallet_negative_idx`.
5. **Expression index** — `user_tokensTotal_idx ON "user" (("tokensSent" + "tokensReceived"))`.
6. **pgvector** — `CREATE EXTENSION vector`, `vector(384)` column, `<=>` operator, `$n::vector`.
7. **Named JSONB CHECKs** (`jsonb_typeof(...)`) — all 8 listed below.
8. **`TEXT[]` arrays** — `lorebook_entry.keys`, `.secondary_keys`.
9. **DESC / composite indexes** — `character_pointer_user_idx`, `wallet_ledger_user_idx`, `chat_user_char_idx`, `chat_rate_hit_user_created_idx`.
10. **JSONB operators in analytics SQL** — `?`, `->>`, `::bigint`, `FILTER`, `LATERAL`, `make_interval`, `date_trunc` (`wallet.ts` reporting).
11. **FK CASCADE / SET NULL** — chat tree, lorebook tree, `persona_pref`.

> Drizzle handles 5/6/7/8/9/11 natively in `pgTable` (incl. `check()`, `.array()`,
> `index().on(col.desc())`, `references(..., { onDelete })`, and a custom `vector()` type).
> Items 1/2/3/10 stay as `sql\`\`` in the **query layer** (unchanged). Item 4 (partial
> indexes) and item 6 (`CREATE EXTENSION`) are emitted via **custom SQL migrations** (drizzle-kit
> won't generate `CREATE EXTENSION`, and partial-index `.where()` support is version-sensitive).

### 1.5 JSONB columns → zod schema → CHECK constraint (preserve all 8)
| Table.column | zod schema (source of truth) | CHECK name | Validated on |
|---|---|---|---|
| `app_settings.data` | `AdminSettingsSchema` (`AppSettingsSchema.pick`) | `app_settings_data_obj` | read+write (doc-store) |
| `user_settings.data` | `AppSettingsSchema` | `user_settings_data_obj` | read+write |
| `char_health.data` | `HealthReportSchema` | `char_health_data_obj` | read+write |
| `deleted_account_audit.data` | `DeletedAccountSchema` | `deleted_account_audit_data_obj` | write |
| `character_card.card` | `CardSchema` | `character_card_card_obj` | write only (read is raw) |
| `character_pointer.tags_override` | `TagsOverrideSchema` *(declared, **unused** — flag)* | `character_pointer_tags_arr` | — |
| `analytics_event.props` | `EVENT_PROPS[name]` | `analytics_event_props_obj` | write (lenient) |
| `wallet_ledger.meta` | `LedgerMetaSchema` | `wallet_ledger_meta_obj` | write only |

> The brief listed 6 JSONB columns; there are **8** once the doc-store `char_health.data`
> and `deleted_account_audit.data` are included. Constraint names are also retrofitted by
> `src/lib/db/jsonb-checks.ts` — **keep the names byte-identical** so the baseline doesn't
> double-add.

### 1.6 Deploy reality
- Plain **Docker Compose on a VPS** behind the operator's nginx (not Fly/Render/Vercel). App bound `127.0.0.1:3000`; single-instance (`max:10`, "not a fleet").
- `depends_on: postgres { condition: service_healthy }` + `pg_isready` healthcheck → **the DB is guaranteed up before the app boots** (migrate-at-boot is safe).
- Dockerfile is 3-stage; runner is `.next/standalone` only — **no source, no drizzle-kit** in the runner. `CMD ["node", "server.js"]`, no entrypoint script. **`migrate` must NOT run at `npm run build`** (no DB at build).
- `npm run check:env` (`scripts/check-env.mjs`) is the hard pre-deploy gate; validates `POSTGRES_PASSWORD` (from which compose assembles `DATABASE_URL`). **No new env var needed for Drizzle.**
- Existing docs (`DATA-STORAGE-BEST-PRACTICE.md §6`) already **endorse** "adopt a versioned migration tool … single schema + numbered migrations." This plan fulfills that (it names node-pg-migrate/kysely; Drizzle satisfies the same intent). `STORAGE-NORMALIZATION-PLAN.md` is the authoritative table inventory. `ZOD-VALIDATION-PLAN.md` locked "types derive from zod" — we keep that lineage (§7).

---

## 2. Target file / directory layout

```
drizzle.config.ts                 # drizzle-kit config (dialect: postgresql, schema, out, tablesFilter)
migrations/                       # drizzle-kit output — the ONLY DDL source going forward
  0000_baseline.sql               # full current schema (generated from introspect)
  0001_user_stat_columns.sql      # custom: 5 user stat cols + 4 indexes (folds ensure-user-columns)
  0002_pgvector_extension.sql     # custom: CREATE EXTENSION vector  (+ optional HNSW, deferred)
  meta/_journal.json              # drizzle-kit ledger metadata
src/db/
  index.ts                        # export const db = drizzle(pgPool, { schema }); re-export schema
  migrate.ts                      # programmatic migrator: advisory-lock + memoize-once wrapper
  types.ts                        # custom vector() type; epochMillis bigint helper
  schema/
    index.ts                      # barrel
    auth.ts                       # TYPE mirror of BA tables (excluded from migration diff) + user stat cols
    chat.ts                       # chat, chat_message, message_swipe, chat_active
    character.ts                  # character_card, character_pointer, character_archive, character_imported, published_character
    lorebook.ts                   # lorebook, lorebook_entry, lorebook_character
    persona.ts                    # persona, persona_pref
    settings.ts                   # user_settings, app_settings  (doc-store tables, explicit)
    health.ts                     # char_health
    account.ts                    # deleted_account_audit
    secrets.ts                    # user_secret
    usage.ts                      # usage_event
    analytics.ts                  # analytics_event
    billing.ts                    # wallet, wallet_ledger, wallet_reserve, payment_topup, payment_customer, webhook_event, clawback_review, chat_rate_hit
    vector.ts                     # vector_memory (+ vector() custom type)
    chat-registries.ts            # chat_archive, chat_deleted  (id-set tables, explicit)
```

`drizzle.config.ts` sketch:
```ts
import { defineConfig } from "drizzle-kit";
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema",
  out: "./migrations",
  dbCredentials: { url: process.env.DATABASE_URL! },
  // Auth tables stay Better-Auth-owned (Decision 1, Option B):
  tablesFilter: ["!user", "!session", "!account", "!verification", "!rateLimit"],
  verbose: true,
  strict: true,
});
```

`src/db/index.ts`:
```ts
import { drizzle } from "drizzle-orm/node-postgres";
import { pgPool } from "@/lib/auth/db";   // SAME pool — no new connection
import * as schema from "./schema";
export const db = drizzle(pgPool, { schema });
export * from "./schema";
```

---

## 3. Phased plan (each phase independently verifiable)

> **Verify gate for every phase:** `npx tsc --noEmit` + `npm run lint`, plus the named
> `npm run test:*` suites. **Never** `next build` against the running dev server (shared
> `.next`); use `NEXT_DIST_DIR` if a build check is ever needed. Do not touch :3000.

### Phase 0 — Install + config (no schema yet)
**Do:**
- `npm i -D drizzle-kit && npm i drizzle-orm` (keep `pg`). Do **not** add `drizzle-zod` (see §7).
- Add `"engines": { "node": ">=20" }` + `.nvmrc` (`20`) — pins what only the Docker image pinned.
- Add `drizzle.config.ts` (§2) and `src/db/index.ts` (re-exports nothing yet).
- Add npm scripts: `db:introspect`, `db:generate`, `db:migrate`, `db:studio` (see §5).

**Verify:** `npx drizzle-kit --version` runs; `tsc`/`lint` green; dev server unaffected.
**Rollback:** `git revert`; uninstall deps. Zero runtime change (no schema authored, migrate not wired).

### Phase 1 — Author the schema from reality (introspect → refine)
**Do:**
- `npm run db:introspect` against the **live dev DB** → raw `schema.ts`. Split into `src/db/schema/*.ts` per §2.
- Refine each table to match §1.3/§1.4 exactly:
  - JSONB columns: `jsonb("data").$type<AppSettings>()` etc., importing the **zod-inferred** type (§7) — one type lineage.
  - `check("app_settings_data_obj", sql\`jsonb_typeof(data) = 'object'\`)` with **stable names** (§1.5).
  - `lorebook_entry.keys`: `text("keys").array().notNull().default(sql\`'{}'\`)`.
  - DESC indexes: `index("character_pointer_user_idx").on(t.userId, t.addedAt.desc())`.
  - FK actions: `references(() => chat.id, { onDelete: "cascade" })`, `persona_pref` → `{ onDelete: "set null" }`.
  - `vector_memory.embedding`: custom `vector(384)` type in `src/db/types.ts` (see §4).
  - `bigint` epoch-millis columns: `bigint("created_at", { mode: "number" })`.
- Wire `export const db = drizzle(pgPool, { schema })`.

**Verify (key correctness gate):** `npm run db:generate` against the live DB produces an
**EMPTY diff** — proving the hand-authored schema is byte-identical to reality. `tsc`/`lint`
green. No store code changed yet → all `test:*` still pass.
**Rollback:** delete `src/db/schema/*` + `db/index.ts`; nothing else references them yet.

### Phase 2 — Baseline migration + ledger
**Do:**
- Generate `migrations/0000_baseline.sql` representing current state.
- Author **custom** migrations for what drizzle-kit can't diff cleanly:
  - `0001_user_stat_columns.sql` — the exact DDL from `ensure-user-columns.ts` (5 `ADD COLUMN IF NOT EXISTS` + 4 `CREATE INDEX IF NOT EXISTS`, incl. the expression index). *(Lives here because `user` is excluded from the diff — Decision 1.)*
  - `0002_pgvector_extension.sql` — `CREATE EXTENSION IF NOT EXISTS vector;` (must precede `vector_memory` if recreating from scratch — order baseline accordingly, or split `vector_memory` into 0002).
- **Apply to a clean DB (Decision 2/3, data loss OK):** drop & recreate the dev DB, run Better Auth migrate (auth tables), then `npm run db:migrate`. Confirm: all 35 tables present, all 8 CHECKs present, `vector` extension present, `__drizzle_migrations` populated, **`db:generate` empty diff**.

**Verify:** fresh-DB boot brings up the app; `npm run test:*` suites pass against the migrated DB; empty diff. 
**Rollback:** the dev DB is disposable; `drizzle-kit drop` removes the last migration; re-run.

### Phase 3 — Retire the band-aids (the payoff)
**Do — delete lazy/ad-hoc DDL, now that migrations own it:**
- Remove every `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` / `ADD COLUMN` /
  `CREATE EXTENSION` from: `chats.ts`, `character-store.ts`, `lorebooks.ts`, `personas.ts`,
  `secrets.ts`, `usage-log.ts` (incl. its post-hoc `ADD COLUMN` retrofits), `analytics-events.ts`,
  `billing/db.ts`, `billing/chat-rate-limit.ts`, `publish-map.ts`, `vector-store.ts`,
  `db/doc-store.ts` (`ensureDocTable`), `db/id-set-store.ts` (`ensureTable`).
  Keep all the **query** SQL — the stores keep reading/writing tables that now exist by migration.
- Delete the band-aid files/calls (see §4 mapping): `ensure-user-columns.ts`,
  `db/jsonb-checks.ts` + `scripts/ensure-jsonb-checks.ts`, and the DDL bodies of
  `add-last-active-column.mjs`, `backfill-user-chat-stats.ts`, `backfill-user-token-totals.mjs`,
  `migrate-user-demographics.mjs`.
- The factory `ensure*` memoization wrappers either drop entirely or become no-ops that just
  return the store API.

**Risk handled here — tests assumed lazy creation.** Many `test:*` suites likely relied on
`CREATE TABLE IF NOT EXISTS` firing on first use. After removal they'll throw "relation does
not exist." → Add a **test bootstrap** that runs `db:migrate` against the scratch/test DB
before suites (see §8). This is the highest-likelihood breakage; budget time for it.

**Verify:** `grep -rn "CREATE TABLE IF NOT EXISTS\|CREATE EXTENSION\|ADD COLUMN" src/` returns
**zero**; fresh DB via one `npm run db:migrate` yields an empty diff; **all `test:*` + e2e pass**
(after the bootstrap is wired).
**Rollback:** per-file `git revert`; the lazy-DDL removal is the riskiest change — land it as
its own commit so it reverts independently of the schema authoring.

### Phase 4 — Wire `migrate` into startup + deploy
**Do:**
- `src/db/migrate.ts`: programmatic migrator (`migrate(db, { migrationsFolder: "migrations" })`)
  wrapped in `pg_advisory_lock` (consistent with the doc-store pattern) + module-level
  memoize-once (mirroring the old `ensureUserColumns` `ran` promise). Guard to **nodejs runtime only**.
- `src/instrumentation.ts`: replace the `ensureUserColumns()` call with `await runMigrations()`.
  (This makes startup the in-process mechanism for dev + a safety net in prod.)
- **Dockerfile runner stage:** `COPY --from=builder /app/migrations ./migrations` — the
  standalone runner currently has no migrations folder; the programmatic migrator (drizzle-orm,
  already bundled) needs the SQL files at runtime. **drizzle-kit itself is NOT needed in the
  runner** (programmatic migrate uses drizzle-orm). This avoids bloating the image.
- **DEPLOYMENT.md:** replace the manual §4/§10 dance. New flow: (a) Better Auth migrate one-off
  (unchanged, Decision 1), then (b) app boot auto-applies Drizzle migrations. Document
  `npm run db:migrate` as the explicit one-off-container fallback (reuses the proven §4 container
  pattern) for operators who prefer migrate-before-boot.
- **check-env.mjs:** optional belt-and-suspenders `DATABASE_URL`-shape note; **no new required
  env** (redundant with the existing `POSTGRES_PASSWORD` URL-safety check).

**Verify:** `docker compose -f docker-compose.prod.yml up` on a **fresh volume** → app boots →
all tables exist → e2e harness passes. Concurrent double-boot doesn't double-apply (advisory lock).
**Rollback:** revert `instrumentation.ts` to call `ensureUserColumns()` (keep that file one extra
release as a safety hatch before deleting in a follow-up), revert Dockerfile `COPY`.

### Phase 5 — (OUT OF SCOPE / opportunistic) query-layer adoption
Rewriting store internals from raw `pg` to Drizzle's query builder is **not required** to solve
the schema-management problem and is **explicitly out of scope** for this migration. The stores
keep their raw SQL (advisory locks, `FOR UPDATE`, partial-arbiter upserts, `<=>` vector search,
analytics JSONB ops all stay). New code *may* use `db.select()`/`db.insert()` opportunistically.

---

## 4. Exact retirement mapping (what dies → what replaces it)

| Retired | Replacement |
|---|---|
| `src/lib/auth/ensure-user-columns.ts` | `migrations/0001_user_stat_columns.sql` (tracked) |
| `instrumentation.ts` → `ensureUserColumns()` | `instrumentation.ts` → `runMigrations()` (`src/db/migrate.ts`) |
| `scripts/add-last-active-column.mjs` | DDL → `0001`; (DML: none) |
| `scripts/backfill-user-chat-stats.ts` | DDL → `0001`; **DML retired** (reads legacy `data/users/`, pre-launch — Decision 3) |
| `scripts/backfill-user-token-totals.mjs` | DDL → `0001`; **DML retired** (or kept as a one-off if you ever need a recompute) |
| `scripts/migrate-user-demographics.mjs` | Better Auth `additionalFields` owns `birthdate`/`gender` (Decision 1); script deleted |
| `scripts/ensure-jsonb-checks.ts` + `src/lib/db/jsonb-checks.ts` | `check()` in schema → emitted in `0000_baseline` |
| `npm run db:jsonb-checks` | removed |
| `CREATE EXTENSION vector` in `vector-store.ts` | `migrations/0002_pgvector_extension.sql` |
| All `CREATE TABLE IF NOT EXISTS` in ~12 lib modules + 2 factories | `migrations/0000_baseline.sql` |
| `usage-log.ts` post-hoc `ADD COLUMN` retrofits | folded into the `usage_event` def in `0000` |
| `@better-auth/cli migrate` | **KEPT** (Decision 1, Option B). Retired only under Option A. |

---

## 5. package.json scripts (added / changed)
```jsonc
"db:introspect": "drizzle-kit introspect",          // pull live DB → schema (Phase 1 only)
"db:generate":  "drizzle-kit generate",             // diff schema → new migration SQL
"db:migrate":   "node --import ./scripts/ts-register.mjs src/db/migrate.ts",  // apply (prog. migrator)
"db:studio":    "drizzle-kit studio",               // optional inspector
// removed: "db:jsonb-checks"
// "db:backfill-stats" — keep only if Decision 3 says preserve a recompute path; else remove
```
`db:migrate` runs via the existing strip-only loader (no decorators in Drizzle → compatible),
so the same command works in CI, the one-off deploy container, and locally.

---

## 6. Decision rationale

### 6.1 Big-bang vs incremental coexistence → **Incremental coexistence**
Drizzle wraps the **same `pgPool`**; raw `pg` and `db` coexist indefinitely. We change **schema
ownership** (DDL), not the query layer. This is the lowest-risk path: zero query rewrites, every
store keeps its battle-tested SQL, and the e2e/`test:*` behavior is unchanged except for *where
tables come from*. Big-bang (rewrite queries too) multiplies risk for no benefit to the stated goal.

### 6.2 Baseline → **introspect + refine + one baseline; drop & recreate dev DB**
Introspecting the live DB guarantees the schema captures *reality* (including quirks the brief
didn't mention). The **empty-diff gate** (Phase 1) is the proof. Because the DB is near-empty and
pre-launch (**data loss acceptable — please confirm, §0 Decision 3**), we drop & recreate rather
than fabricate a "fake baseline" `__drizzle_migrations` row — cleaner and removes any chance of a
drifted baseline. *If you later decide rows must be preserved, the alternative is to hand-insert
the baseline ledger row so `migrate` treats 0000 as already-applied.*

### 6.3 Auth-table ownership → **Option B (Better Auth keeps auth tables; Drizzle owns the rest + extra user cols)** *(recommended, lower risk)*
- **Option B (recommended):** `tablesFilter` excludes `user/session/account/verification/rateLimit`
  from drizzle-kit's diff, so Drizzle never tries to drop Better Auth's columns. Better Auth's CLI
  stays authoritative for auth schema across BA upgrades (mechanical, vendor-owned). The 5 extra
  `user` stat columns are owned by Drizzle via the hand-written `0001` migration (tracked in
  `__drizzle_migrations`) — they're additive `ADD COLUMN IF NOT EXISTS`, so they don't fight BA.
  **Risk:** there remain *two* mechanisms (BA CLI + Drizzle), but the app's own schema has exactly
  one, and the auth island is small, stable, and vendor-managed.
- **Option A (purist single-source):** Drizzle models + owns the auth tables too; retire the BA
  CLI. Better Auth keeps using the raw pool (no adapter change) — it only needs the tables to
  exist with the exact columns. To stay in sync, run `npx @better-auth/cli generate` on every
  better-auth upgrade and port the diff into the Drizzle schema. **Risk:** schema drift vs what a
  future better-auth version expects becomes *your* maintenance burden. Truly "one mechanism," but
  higher ongoing risk.

> **DECIDED: Option B** (confirmed 2026-06-23). Lower risk, and still reduces the app from 4
> mechanisms to 1 (+ a small vendor-managed auth island). Option A retained above for the record.

### 6.4 Where `migrate` runs → **startup (programmatic, advisory-locked) as primary; one-off container as documented fallback**
- **Startup** (`instrumentation.ts`): runs once per boot on the nodejs runtime, after
  `depends_on: service_healthy` guarantees the DB is up. This is where `ensureUserColumns` already
  proved the pattern works. Wrap in `pg_advisory_lock` + memoize so concurrent boots / future
  multi-instance are safe (the app is single-instance today, but the lock is cheap insurance).
- **Deploy fallback**: `npm run db:migrate` as a one-off container (the exact pattern DEPLOYMENT.md
  §4 already uses for Better Auth) for operators who want migrate-strictly-before-boot.
- **Never at build** — confirmed no DB reachable in the builder stage.
- The standalone runner needs **`migrations/` copied in** (programmatic migrator reads the SQL); it
  does **not** need drizzle-kit.

### 6.5 drizzle-zod → **do not adopt now (YAGNI); keep zod as the source of truth, feed Drizzle `$type<>` from it**
- The 8 JSONB columns are **opaque `jsonb`** to Drizzle — the rich shapes (`AppSettingsSchema`,
  `CardSchema`, `HealthReportSchema`, `LedgerMetaSchema`, `EVENT_PROPS`, `DeletedAccountSchema`)
  live only in zod. drizzle-zod **cannot** generate these. Correct direction: zod schema →
  `z.infer` type → `jsonb(...).$type<ThatType>()`. One lineage, zero duplication.
- The relational-table **edge** schemas (`PersonaInputSchema`, `LorebookInputSchema`,
  `LorebookEntryInputSchema`, the chat/connection/tokens route schemas) are deliberately
  all-`.optional()` partial-input validators with **imperative defaults in the lib**. drizzle-zod's
  `createInsertSchema` would invert that contract. Keep them hand-written.
- `validation.ts` (`Schema<T> = z.ZodType<T, …, unknown>`, `parseOrThrow/parseOrDefault/readJsonBody`)
  and `doc-store.ts` are **schema-source-agnostic** → no change required.
- **Optional future:** introduce drizzle-zod only for *new* tables where row shape == edge shape.
  Not part of this migration.

### 6.6 doc-store / id-set-store → **keep the abstractions; declare their tables explicitly; remove only the lazy DDL**
The generic stores' value is the **concurrency-correct query code** (advisory-lock `mutateDoc`,
`ON CONFLICT` upserts, fail-safe reads). Keep all of it. The only change: the 8 factory tables are
declared explicitly in the Drizzle schema (`settings.ts`, `health.ts`, `account.ts`,
`chat-registries.ts`, `character.ts`), and `ensureDocTable`/`ensureTable` stop self-creating. The
dynamic `${t}` name can't be a Drizzle table — explicit declarations are mandatory anyway.

---

## 7. zod ↔ Drizzle type lineage (concrete)
```ts
// settings-schema.ts stays the source of truth:
export type AppSettings = z.infer<typeof AppSettingsSchema>;

// src/db/schema/settings.ts:
export const userSettings = pgTable("user_settings", {
  id:        text("id").primaryKey(),
  data:      jsonb("data").$type<AppSettings>().notNull(),   // type from zod
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  check("user_settings_data_obj", sql`jsonb_typeof(${t.data}) = 'object'`),  // runtime guard preserved
]);
```
Runtime validation continues to happen in `doc-store.ts` via the zod schema (`parseOrThrow` on
write, `parseOrDefault` on read). Drizzle's `$type<>` is compile-time only — the two layers are
complementary, exactly as today.

---

## 8. Verification strategy — "fresh DB correct in ONE command"
1. **Single-command proof:** on a scratch DB → `npm run db:migrate` (after BA migrate for auth,
   Option B) → assert: (a) `__drizzle_migrations` has the expected rows; (b) the live table set
   equals the §1.3 inventory; (c) all 8 CHECK constraints present; (d) `vector` extension present;
   (e) **`npm run db:generate` reports an empty diff** (schema == DB). Script this as
   `scripts/verify-fresh-db.mjs` for CI.
2. **Empty-diff parity gate** (Phase 1 + after every later migration) — the core anti-drift proof.
3. **Test bootstrap:** add a one-time `db:migrate` against the scratch/test DB before `test:*`
   suites run (replaces the implicit lazy-create the suites relied on). Verify every existing
   suite + the e2e harness (`test(e2e)` real multi-turn + full product-flow) passes unchanged.
4. **Container smoke:** `docker compose up` on a fresh volume → app healthy → e2e green.

---

## 9. Risks & mitigations
| # | Risk | Likelihood | Mitigation |
|---|---|---|---|
| 1 | **Tests relied on lazy `CREATE TABLE`** → "relation does not exist" after Phase 3 | **High** | Test bootstrap runs `db:migrate` first (§8.3); land Phase 3's DDL-removal as an isolated, independently-revertible commit |
| 2 | drizzle-kit **introspect mis-types** vector / bigint-epoch / `TEXT[]` / partial & expression indexes | High | Manual refine + **empty-diff gate**; express un-diffables (partial indexes, `CREATE EXTENSION`, expr index) as **custom SQL migrations** |
| 3 | Better Auth **schema drift** on BA upgrade (Option A only) | Med (A) / Low (B) | Option B avoids it (BA owns auth); under A, `better-auth generate` + diff each upgrade |
| 4 | Migrator **concurrency** under double-boot / future fleet | Low | `pg_advisory_lock` wrapper + memoize-once in `migrate.ts` |
| 5 | Standalone **runner lacks `migrations/`** | Med | `COPY` migrations into runner stage; programmatic migrator (drizzle-orm, already bundled) — no drizzle-kit in image |
| 6 | `migrate` accidentally runs at **build** (no DB) | Low | Only wired to runtime boot + deploy step; never to `npm run build` (confirmed) |
| 7 | Baseline applied to a DB with **drift** vs schema | Low | Empty-diff gate before declaring Phase 2 done; dev DB is disposable |
| 8 | `instrumentation` runs migrate on **edge runtime / every boot** | Low | Guard to `NEXT_RUNTIME === "nodejs"` + memoize (mirror existing pattern) |
| 9 | Duplicate CHECK constraints (schema + leftover `jsonb-checks.ts`) | Low | Delete `jsonb-checks.ts` in Phase 3; keep constraint **names** identical |
| 10 | `TagsOverrideSchema` is **declared but unused**; `getCard` reads `card` **unvalidated** | Info | Out of scope to fix here; noted so the migration doesn't assume validation that isn't wired |
| 11 | Dev DB credentials are still **`loob`** not `char` (post-rebrand) | Info | Not a migration blocker; flag for a separate cleanup |

---

## 10. Out of scope (explicit)
- Rewriting store query internals to Drizzle's query builder (raw SQL stays — Phase 5 is opportunistic only).
- Moving avatar blobs or `char-models.yaml` into the DB (they stay on disk by design).
- Adding an **HNSW/ivfflat** ANN index on `vector_memory` (today's exact per-chat KNN is correct; note as future when cross-collection scale matters).
- Changing Better Auth's **query adapter** (stays on the raw `pgPool`).
- **Data backfills** — pre-launch, data loss acceptable; DML backfill scripts retired, not ported (pending Decision 3).
- Renaming the dev DB's `loob` credentials to `char`.
- DB-level JSON-schema validation via `pg_jsonschema` (not bundled in the image).
- Fixing the unused `TagsOverrideSchema` / unvalidated `getCard` read.

---

## 11. Decisions — RESOLVED (2026-06-23)
1. ✅ **Auth ownership** — Option B: Better Auth keeps the auth tables; Drizzle owns the rest + the 5 extra `user` cols. (§6.3)
2. ✅ **Clean baseline / data loss** — drop & recreate the dev DB to apply the baseline; data loss accepted. (§6.2)
3. ✅ **DML backfills** — retire and delete the chat-stats / token-total / demographics data steps (DDL moves into `0001`); obsolete data discarded. (§4, §6.2)

All blocking decisions are resolved; the plan is ready to execute from Phase 0 on your go.
