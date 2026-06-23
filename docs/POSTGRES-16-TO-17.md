# Postgres 16 → 17 migration plan

> **Mode: data-loss-accepted.** This recreates the database on a fresh PG17
> volume — existing rows (users, chats-in-DB, analytics, vectors) are discarded
> and the schema is rebuilt empty. Do NOT use this if you need to keep data; that
> path is a `pg_dump` → restore (see `docs/BACKUPS.md`).

## Why it's not just an image-tag swap

Postgres changes its on-disk data format between **major** versions. PG17 will
refuse to start on a PG16 data directory (`database files are incompatible with
server`). So the 16→17 move needs a **new volume** — unlike the earlier
`postgres:16-alpine → pgvector/pgvector:pg16` swap, which was same-major and kept
the volume. Since data loss is accepted, we just start fresh.

## Current state (dev)

- Container `loob-postgres`, image `pgvector/pgvector:pg16`, bound `127.0.0.1:55432`.
- Env: `POSTGRES_USER=loob`, `POSTGRES_PASSWORD=loob_dev_password`, `POSTGRES_DB=loob`.
- Volume `loob_loob-pgdata`. App `DATABASE_URL=postgresql://loob:***@127.0.0.1:55432/loob`.
- Not managed by the current `docker-compose.yml` (that defines `char-postgres`);
  it was created by an older compose, so we recreate it manually below.

## How the schema rebuilds on the empty DB

1. **pgvector extension** — `vector-store.ts` runs `CREATE EXTENSION IF NOT EXISTS
   vector` on first vector use (the `pgvector/pgvector:pg17` image ships it).
2. **Better Auth tables** — one idempotent command (step 5).
3. **App tables** — `CREATE TABLE IF NOT EXISTS` lazily on first use (analytics,
   usage log, vector_memory, billing, rate-limit, catalog).
4. **First sign-up becomes admin** again (fresh `user` table → first row is admin).

## Steps (dev)

```bash
# 0. Pull the PG17 + pgvector image (no downtime yet).
docker pull pgvector/pgvector:pg17

# 1. Bump the image tag in both compose files (code change).
#    docker-compose.yml + docker-compose.prod.yml:  pg16  ->  pg17

# 2. Stop + remove the old container AND its volume (data loss accepted).
docker stop loob-postgres && docker rm loob-postgres
docker volume rm loob_loob-pgdata        # discards all PG16 data

# 3. Start PG17 on a FRESH volume, same name/port/env so DATABASE_URL is unchanged.
docker run -d \
  --name loob-postgres \
  --restart unless-stopped \
  -p 127.0.0.1:55432:5432 \
  -v loob_loob-pgdata:/var/lib/postgresql/data \
  -e POSTGRES_USER=loob \
  -e POSTGRES_PASSWORD=loob_dev_password \
  -e POSTGRES_DB=loob \
  pgvector/pgvector:pg17

# 4. Wait for readiness.
until docker exec loob-postgres pg_isready -U loob -d loob; do sleep 1; done

# 5. Create the Better Auth tables (idempotent).
DATABASE_URL=postgresql://loob:loob_dev_password@127.0.0.1:55432/loob \
  npx @better-auth/cli migrate --config src/lib/auth/auth.ts --yes

# 6. Restart the dev app (:3001) so it connects to the fresh DB.
#    First sign-up = admin. App tables + the vector extension create on first use.
```

### Verify

```bash
# version is 17.x, pgvector present, auth tables exist
docker exec loob-postgres psql -U loob -d loob -c "show server_version;"
docker exec loob-postgres psql -U loob -d loob -c "select extname, extversion from pg_extension where extname='vector';"
docker exec loob-postgres psql -U loob -d loob -c "\dt"   # user/session/account/verification after step 5
npm run test:vectors                                       # 8/8 against the new instance
```

## Prod

Same idea, no dump (data-loss-accepted): bump the image to `pgvector/pgvector:pg17`
in `docker-compose.prod.yml`, recreate the `postgres` service on a fresh volume
(`docker compose -f docker-compose.prod.yml up -d --force-recreate postgres` after
removing the old volume), then run the one-time Better Auth migrate
(`docs/DEPLOYMENT.md §4`). App + pgvector schema self-create on first use.

## Optional cleanup (not required)

The running dev DB is named `loob-*` (db/user `loob`) while `docker-compose.yml`
defines `char-postgres` (db/user `char`) — a leftover from the loob→char rebrand.
Since we're recreating from scratch anyway, you *could* switch to the
compose-managed `char` DB (update `DATABASE_URL` to `…@127.0.0.1:55432/char` and
use `docker compose up -d postgres` instead of the manual `docker run`). Skip it
if you'd rather not touch `DATABASE_URL`.

## Rollback

Data-loss mode has nothing to restore. To go back to PG16: stop/remove the PG17
container + volume, revert the compose image tag, recreate on `pgvector/pgvector:pg16`,
re-run the Better Auth migrate.
