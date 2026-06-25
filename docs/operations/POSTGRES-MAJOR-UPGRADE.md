# Postgres major-version upgrade (data-loss-accepted)

> **Current: Postgres 18** (`pgvector/pgvector:pg18`). This runbook was used for
> the 16 → 17 → 18 upgrades. **Mode: data-loss-accepted** — it recreates the DB on
> a fresh volume and rebuilds the schema empty. To KEEP data, use a `pg_dump` →
> restore instead (see `docs/operations/BACKUPS.md`).

## Why a major upgrade isn't just a tag swap

Postgres changes its on-disk data format between **major** versions, so a new
major refuses to start on an old data directory. With data loss accepted we just
start on a fresh volume; the schema self-rebuilds (below).

## ⚠️ PG18+ changed the Docker data-dir convention

The `postgres:18+` / `pgvector/pgvector:pg18` images store data in a
**version-specific subdirectory** and expect the volume mounted at the **parent**
`/var/lib/postgresql` — NOT the old `/var/lib/postgresql/data`. Mounting at the
old path makes PG18 crash-loop with:

> *"in 18+, these Docker images are configured to store database data in a format
> compatible with pg_ctlcluster … place a single mount at /var/lib/postgresql"*

So compose now uses `char-pgdata:/var/lib/postgresql` (not `…/data`). On ≤17 it
was `…/data`. Get this right or the container won't boot.

## How the schema rebuilds on the empty DB

Run **`npm run db:setup`** — it bootstraps the empty DB in the required order
(Better Auth tables, then Drizzle migrations). Concretely:

1. **Better Auth tables** (`user`/`session`/`account`/…) — created by the
   `@better-auth/cli migrate` step that `db:setup` runs first.
2. **pgvector extension + all app tables** — created by the **Drizzle migrations**
   (`migrations/`), which `db:setup` runs second. Migration `0000` does
   `CREATE EXTENSION IF NOT EXISTS vector` and creates every app table; later
   migrations `ALTER` the `user` table (hence the order — auth first).
3. **First sign-up becomes admin** again (fresh `user` table).

> Nothing is created lazily anymore — if you skip `db:setup`, the app **fails
> fast at boot** instead of self-creating tables. Verify with
> `npm run db:migrate:status` (no pending) before serving traffic.

## Steps (dev) — set `<PG>` to the target tag (e.g. `pg18`)

```bash
# 0. Pull the target image.
docker pull pgvector/pgvector:<PG>

# 1. Bump the image tag in BOTH compose files. For 18+, ensure the volume mount
#    is /var/lib/postgresql (NOT /var/lib/postgresql/data).

# 2. Remove the old container + volume (data discarded).
docker rm -f loob-postgres
docker volume rm loob_loob-pgdata

# 3. Start the new major on a fresh volume — PG18+ mounts at the PARENT path.
docker run -d --name loob-postgres --restart unless-stopped \
  -p 127.0.0.1:55432:5432 \
  -e POSTGRES_USER=loob -e POSTGRES_PASSWORD=loob_dev_password -e POSTGRES_DB=loob \
  -v loob_loob-pgdata:/var/lib/postgresql \
  pgvector/pgvector:<PG>

# 4. Wait for readiness.
until docker exec loob-postgres pg_isready -U loob -d loob; do sleep 1; done

# 5. Bootstrap the empty DB (Better Auth tables + Drizzle migrations, in order).
DATABASE_URL=postgresql://loob:loob_dev_password@127.0.0.1:55432/loob \
  npm run db:setup

# 6. Restart the dev app (:3001). First sign-up = admin. (Schema is already
#    fully built by step 5; boot fails fast if anything is unmigrated.)
```

### Verify

```bash
docker exec loob-postgres psql -U loob -d loob -c "show server_version;"          # 18.x
docker exec loob-postgres psql -U loob -d loob -c "select extversion from pg_extension where extname='vector';"
docker exec loob-postgres psql -U loob -d loob -c "\dt"                            # user/session/account/verification/rateLimit
npm run test:vectors                                                              # 8/8
```

## Prod

Bump the image (and the `/var/lib/postgresql` mount) in `docker-compose.prod.yml`,
recreate the `postgres` service on a fresh volume
(`docker compose -f docker-compose.prod.yml up -d --force-recreate postgres`
after `docker volume rm`), then run **`npm run db:setup`** as a one-off
(`docs/operations/DEPLOYMENT.md §4`) to rebuild the full schema (Better Auth +
all Drizzle migrations + the pgvector extension) before the app serves traffic.

## Rollback

Data-loss mode has nothing to restore. To drop back a major: stop/remove the
container + volume, revert the compose image tag (and the mount path back to
`…/data` for ≤17), recreate, and re-run `npm run db:setup`.
