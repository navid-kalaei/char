# Database: migrations, ORM, and operations

How the schema is owned, bootstrapped, migrated, rolled back, and verified — plus
a best-practices audit of the setup and the gaps that remain.

## Two schema owners (and the order that matters)

The database has **two** migration owners against one Postgres database:

1. **Better Auth** owns `user`, `session`, `account`, `verification`, `rateLimit`
   — created/altered by `@better-auth/cli migrate`. These are excluded from
   drizzle-kit's diff (the schema barrel omits `./auth`, plus `tablesFilter` in
   `drizzle.config.ts`), so Drizzle never tries to create or diff them.
2. **Drizzle** owns every app table — created by the SQL files in `migrations/`.

**Critical ordering:** Drizzle migration `0001` does `ALTER TABLE "user" ADD COLUMN …`,
so the Better Auth tables MUST exist first. Running drizzle on a fresh DB without
Better Auth hard-fails. Use the one ordered command:

```bash
npm run db:setup     # Better Auth migrate, THEN drizzle migrate — correct order
```

This is idempotent; run it on a fresh DB or to bring an existing one current.

## Commands

| Command | What it does |
|---|---|
| `npm run db:setup` | Full ordered bootstrap (Better Auth → drizzle). |
| `npm run db:generate` | Generate a new drizzle migration from schema changes. |
| `npm run db:migrate` | Apply pending drizzle migrations (app tables only). |
| `npm run db:migrate:status` | Show applied vs pending; **exits non-zero if any pending** (use as a deploy/CI gate). Flags applied rows with no journal entry (drift). |
| `npm run db:rollback -- --yes` | Roll back the latest migration atomically (`--steps=N` for more). Refuses without `--yes`; refuses in prod without `--force-prod`. |
| `npm run test:schema-drift` | Assert the `user`/`session` Drizzle mirror matches the live Better-Auth tables. |
| `npm run test:migration-checksums` | Assert no already-recorded migration file was edited. `-- --update` records new ones (do that when you add a migration). Runs in CI. |
| `npm run db:explain -- --table <t> --rows 200000 --sql '…{{t}}…'` | EXPLAIN a query against a temp clone of a real table's schema + indexes, filled with N synthetic rows. Use before shipping any new query — the dev DB seq-scans everything, so its plans prove nothing. |
| `ALLOW_ROLLBACK_TEST=1 npm run test:rollback` | Rollback round-trip check (rollback→status→re-apply keeps tracking consistent). Destructive; throwaway/CI DB only. |
| `npx drizzle-kit check` | Validate migration files for conflicts/collisions (run in CI before merge). |

## Tracking, rollback, and fail-fast

- **Tracking.** Drizzle records applied migrations in `drizzle.__drizzle_migrations`
  (keyed by the journal `when` timestamp; resume is a high-water-mark by that
  timestamp, not a per-migration ledger). `db:migrate:status` reconciles that
  against `migrations/meta/_journal.json`. The migrator also **logs the pending
  set before applying** and the applied set after, so a failure (which carries the
  offending SQL) is pinned to a known migration list.
- **Atomic apply.** The migrator (`src/db/migrate.ts`) uses drizzle's official
  `migrate()` and serializes across processes/instances with a Postgres
  **advisory lock**, so concurrent boots apply each migration exactly once, in
  order. A migration that fails mid-way rolls back (DDL is transactional) — no
  half-applied state.
- **Rollback.** Drizzle is forward-only (no generated down-migrations), so each
  up migration has a hand-written inverse in `migrations/down/<tag>.sql`.
  `db:rollback` runs that down SQL **and** removes the tracking row in one
  transaction, so the schema and the tracking can't diverge; a later `db:migrate`
  re-applies it. For real data recovery prefer a backup restore over rolling the
  baseline back. **When you add a migration, add its `migrations/down/` inverse.**
  That is now ENFORCED by `npm run test:migration-checksums` (part of
  `test:guards`), which fails on any migration lacking a down file. It exists
  because `test:rollback` only exercises the *latest* migration, so a missing
  inverse stayed invisible until that migration happened to be newest — 0028
  shipped without one and turned main's CI red at the next merge, with nothing
  in the failure naming the cause. Seven pre-2026-07 migrations are explicitly
  exempted in the guard as known debt (`db:rollback` cannot step past them);
  don't add to that list.
- **Fail-fast at boot.** `src/instrumentation.ts` now **aborts startup** if
  migrations fail, rather than serving a broken/partial schema. The orchestrator
  restart recovers a transient DB hiccup; a genuinely-broken migration stays
  visibly down. Escape hatch: `CHAR_MIGRATE_NONFATAL=1` (unsafe). The clean prod
  path is to run `db:setup`/`db:migrate` as a one-off step *before* booting.

## CI (`.github/workflows/ci.yml`)

Two jobs run on every push/PR:

- **static** (no DB): `drizzle-kit check` (migration conflict/collision guard),
  `tsc --noEmit`, `eslint`.
- **database** (Postgres `pgvector` service, matching prod): `db:setup` →
  `db:migrate:status` (no-pending gate) → `test:schema-drift` → `test:rollback`
  (round-trip) → the storage/ORM/billing suites → `test:vectors`. This proves the
  whole migration + ORM stack from an **empty** database on every change.

## Verification done

Bootstrapped a clean database from empty and proved the whole pipeline:
`db:setup` (Better Auth → drizzle) → 38 tables, all migrations tracked → the full
rollback↔re-migrate cycle (single + multi-step) keeps schema and tracking
consistent → `test:schema-drift` passes → the enum `CHECK` constraints **reject a
bad value at the DB** → and the real suites (secrets, concurrency, chat-store,
billing wallet, analytics) all pass against the freshly-bootstrapped schema. The
full CI sequence (both jobs) was simulated locally end-to-end.

## Residual best-practice notes

- **Auth mirror can still drift** — `user`/`session` Drizzle definitions are
  hand-maintained mirrors of Better-Auth-owned tables. `test:schema-drift` guards
  it and now runs in CI; the mirror itself is still hand-maintained (could be
  regenerated from `drizzle-kit introspect`).
- ~~**No checksum validation of applied migrations.**~~ **Closed** (2026-07-26).
  `drizzle-kit check` validates migration files against each other, not against
  what's recorded as applied, so editing an already-applied migration used to be
  invisible — and "enforced by discipline" duly failed the first time it was
  tested. `npm run test:migration-checksums` now records a sha256 per migration in
  `migrations/checksums.json` and fails in CI when a recorded file changes. (It lives
  beside the `.sql` files, NOT in `migrations/meta/` — that directory is drizzle-kit's
  own namespace and it parses every JSON in there as a snapshot, so a stray file makes
  `drizzle-kit check` fail with "data is malformed".)
  **When you add a migration, run it with `-- --update`** (last done for
  `0104_user_moment`, the server-owned moments table). A repo-side checksum
  still can't know which databases applied what; it detects the divergence between
  the file and every database that already ran it, which is the actionable half.
- **Money as `bigint` mode `number`.** Exact only to 2^53 (~$9B in µUSD) — fine at
  current scale; revisit (bigint-as-string / numeric) if cross-wallet sums could
  approach that.
- **Connection pool.** Now has connect/idle timeouts; no `statement_timeout`
  (intentionally, so it can't kill a long migration). Set SSL via the connection
  string for managed Postgres.
- **Forward-only migrations.** No automated down beyond the paired `down/` files;
  there is no point-in-time rollback — rely on backups for data recovery.
