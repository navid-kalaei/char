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

1. **pgvector extension** — `vector-store.ts` runs `CREATE EXTENSION IF NOT EXISTS
   vector` on first vector use (the image ships it).
2. **Better Auth tables** — one idempotent CLI command (step 5).
3. **App tables** — `CREATE TABLE IF NOT EXISTS` lazily on first use (analytics,
   usage log, vector_memory, billing, rate-limit, catalog).
4. **First sign-up becomes admin** again (fresh `user` table).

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

# 5. Create the Better Auth tables (idempotent).
DATABASE_URL=postgresql://loob:loob_dev_password@127.0.0.1:55432/loob \
  npx --yes @better-auth/cli@latest migrate --config src/lib/auth/auth.ts --yes

# 6. Restart the dev app (:3001). First sign-up = admin; app tables + the vector
#    extension create on first use.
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
after `docker volume rm`), then run the one-time Better Auth migrate
(`docs/operations/DEPLOYMENT.md §4`). App + pgvector schema self-create on first use.

## Rollback

Data-loss mode has nothing to restore. To drop back a major: stop/remove the
container + volume, revert the compose image tag (and the mount path back to
`…/data` for ≤17), recreate, re-run the Better Auth migrate.
