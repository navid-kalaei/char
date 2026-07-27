# Backups

Char's state now lives almost entirely in **Postgres**:

1. **Postgres** (`char-postgres` container, db `char`) — auth (Better Auth) AND
   all app data: chats, personas, lorebooks, settings, archive/trash registries,
   the managed catalog, and — since fragility audit #16 (2026-07-08) — **avatar
   image blobs** (`character_avatar` + `persona.avatar_blob`, Postgres `bytea`).
   So `pg_dump` alone captures nearly everything, avatars included.
2. **`data/`** — now just the operator config/seed file `char-models.yaml` (plus,
   during a rollout, pre-cutover avatar files kept only as a read-fallback until
   backfilled — those are redundant with the dump and are **excluded** from the
   archive).

3. **Cloudflare R2** — generated image blobs (community architecture §3.3), keyed
   by content hash. **Deliberately NOT in the backup archive**: there is no
   nightly blob dump. R2's own durability plus the `generated_image` table (which
   IS in `db.dump` — it holds every hash, prompt, subject and verdict) is the
   recovery story; a restore rebuilds the index and the objects are still in the
   bucket. Losing the bucket is the one case backups don't cover — the DB rows
   then tell you exactly which images are gone, which is why the index matters
   more than the bytes. Avatars are unaffected (they're in Postgres `bytea`).

`scripts/backup.sh` captures the first two into a single timestamped archive;
`scripts/restore.sh` restores an archive into a **scratch** target (it refuses
to touch the live database or `data/`).

Both scripts run `pg_dump`/`pg_restore` *inside* the Postgres container, so no
Postgres client tools are needed on the host and the client/server versions
always match.

## Taking a backup

```sh
scripts/backup.sh
# done: backups/char-backup-20260603-103306.tar.gz (32K)
```

Writes `backups/char-backup-<YYYYMMDD-HHMMSS>.tar.gz` containing:

| entry           | contents                                                          |
| --------------- | ----------------------------------------------------------------- |
| `db.dump`       | `pg_dump -Fc` of the `char` database (**avatars included**)        |
| `data/`         | config/seed only — avatar trees (`char-store/avatars`, `users`) excluded |
| `manifest.json` | timestamp, git rev, db name, data file count                      |

Requirements: the `char-postgres` container must be running
(`docker compose up -d`). The `backups/` directory is gitignored.

Defaults match `docker-compose.yml`; override with env if yours differ:
`PG_CONTAINER`, `PG_USER`, `PG_DB`, `DATA_DIR`, `BACKUP_DIR`.

> Backups live on the same disk as the data they protect. Periodically copy
> `backups/` somewhere off-host (external drive, cloud storage) — a backup
> that dies with the machine isn't a backup.

## Restoring (always to a scratch target)

```sh
scripts/restore.sh backups/char-backup-20260603-103306.tar.gz \
    /tmp/char-restore-check char_restore_check
```

- Extracts the archive (including `data/`) into `/tmp/char-restore-check`
  (must not already exist).
- Creates the scratch database `char_restore_check` and `pg_restore`s the dump
  into it (must not already exist; the production db name is rejected).

The script never writes to the live `char` database or the live `data/`
directory. Inspect the result:

```sh
ls /tmp/char-restore-check/data
docker exec -it char-postgres psql -U char -d char_restore_check
```

Clean up when done:

```sh
docker exec char-postgres dropdb -U char char_restore_check
rm -rf /tmp/char-restore-check
```

### Verifying a backup is good

```sh
# config files: should print nothing (identical). NOTE: the live data/ still has
# the pre-cutover avatar trees (a rollout read-fallback) which are intentionally
# NOT in the archive, so exclude them — they're in the dump, verified below.
diff -r --exclude=avatars --exclude=users data /tmp/char-restore-check/data

# db: compare row counts per table — avatars now live here (character_avatar +
# persona.avatar_blob), so this is what proves the images survived the backup.
for t in account session user character_avatar persona chat; do
  echo "$t: $(docker exec char-postgres psql -U char -d char -tAc "SELECT count(*) FROM \"$t\"") vs \
$(docker exec char-postgres psql -U char -d char_restore_check -tAc "SELECT count(*) FROM \"$t\"")"
done
# avatar blobs specifically:
docker exec char-postgres psql -U char -d char_restore_check -tAc \
  "SELECT count(*) FROM character_avatar; SELECT count(*) FROM persona WHERE avatar_blob IS NOT NULL;"
```

### Promoting a restore to production (deliberate, manual)

Only after verifying on a scratch target, and only with the app stopped:

1. Take a fresh backup of the current state first (so the promote itself is
   reversible).
2. Stop `next dev` / the app container.
3. Files: `mv data data.pre-restore && cp -R /tmp/char-restore-check/data data`
   (this restores only config/seed — **avatars come back with the database**, step 4,
   since they now live in Postgres).
4. Database: restore into a new db and swap names, or
   `pg_restore --clean --if-exists -d char` — understand that this drops and
   recreates objects in the live db before running it.
5. Restart the app and sanity-check login + a chat.

## Suggested schedule

A nightly backup at 03:30 via cron (`crontab -e`):

```cron
30 3 * * * cd /Users/navid/typescript/loob && ./scripts/backup.sh >> backups/backup.log 2>&1
```

On macOS, a `launchd` job survives the machine being asleep at the scheduled
time better than cron; for a single-host hobby deployment the cron line above
is fine. Prune old archives occasionally — e.g. keep the last 14:

```sh
ls -t backups/char-backup-*.tar.gz | tail -n +15 | xargs rm -f
```
