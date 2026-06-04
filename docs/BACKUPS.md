# Backups

Loob's state lives in two places, and a backup must cover both:

1. **Postgres** (`loob-postgres` container, db `loob`) — auth users, accounts,
   sessions (Better Auth).
2. **`data/`** — everything else: chats, personas, lorebooks, settings,
   archive/trash registries, and the per-user trees under `data/users/<id>`.

`scripts/backup.sh` captures both into a single timestamped archive;
`scripts/restore.sh` restores an archive into a **scratch** target (it refuses
to touch the live database or `data/`).

Both scripts run `pg_dump`/`pg_restore` *inside* the Postgres container, so no
Postgres client tools are needed on the host and the client/server versions
always match.

## Taking a backup

```sh
scripts/backup.sh
# done: backups/loob-backup-20260603-103306.tar.gz (32K)
```

Writes `backups/loob-backup-<YYYYMMDD-HHMMSS>.tar.gz` containing:

| entry           | contents                                          |
| --------------- | ------------------------------------------------- |
| `db.dump`       | `pg_dump -Fc` of the `loob` database              |
| `data/`         | full copy of the `data/` directory                |
| `manifest.json` | timestamp, git rev, db name, data file count      |

Requirements: the `loob-postgres` container must be running
(`docker compose up -d`). The `backups/` directory is gitignored.

Defaults match `docker-compose.yml`; override with env if yours differ:
`PG_CONTAINER`, `PG_USER`, `PG_DB`, `DATA_DIR`, `BACKUP_DIR`.

> Backups live on the same disk as the data they protect. Periodically copy
> `backups/` somewhere off-host (external drive, cloud storage) — a backup
> that dies with the machine isn't a backup.

## Restoring (always to a scratch target)

```sh
scripts/restore.sh backups/loob-backup-20260603-103306.tar.gz \
    /tmp/loob-restore-check loob_restore_check
```

- Extracts the archive (including `data/`) into `/tmp/loob-restore-check`
  (must not already exist).
- Creates the scratch database `loob_restore_check` and `pg_restore`s the dump
  into it (must not already exist; the production db name is rejected).

The script never writes to the live `loob` database or the live `data/`
directory. Inspect the result:

```sh
ls /tmp/loob-restore-check/data
docker exec -it loob-postgres psql -U loob -d loob_restore_check
```

Clean up when done:

```sh
docker exec loob-postgres dropdb -U loob loob_restore_check
rm -rf /tmp/loob-restore-check
```

### Verifying a backup is good

```sh
# files: should print nothing (identical trees)
diff -r data /tmp/loob-restore-check/data

# db: compare row counts per table
for t in account rateLimit session user verification; do
  echo "$t: $(docker exec loob-postgres psql -U loob -d loob -tAc "SELECT count(*) FROM \"$t\"") vs \
$(docker exec loob-postgres psql -U loob -d loob_restore_check -tAc "SELECT count(*) FROM \"$t\"")"
done
```

### Promoting a restore to production (deliberate, manual)

Only after verifying on a scratch target, and only with the app stopped:

1. Take a fresh backup of the current state first (so the promote itself is
   reversible).
2. Stop `next dev` / the app container.
3. Files: `mv data data.pre-restore && cp -R /tmp/loob-restore-check/data data`
4. Database: restore into a new db and swap names, or
   `pg_restore --clean --if-exists -d loob` — understand that this drops and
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
ls -t backups/loob-backup-*.tar.gz | tail -n +15 | xargs rm -f
```
