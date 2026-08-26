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

**On the server this is DONE — installed 2026-08-08** in root's crontab:
nightly `backup.sh` per env (03:30 staging / 03:40 prod), the 04:17 restic
offsite push, and the 30-min disk alarm. The exact working lines — including
the two traps that break the naive ones (`sops exec-env` can't read `*.enc`;
`BACKUP_DIR` must point at the RUNNER's dir) — live in
[`staging-and-cicd-bringup.md` §10.2–10.3](../archive/cicd/staging-and-cicd-bringup.md). `crontab -l` on the host is the truth.

For a laptop/dev checkout, a nightly line is:

```cron
30 3 * * * cd /Users/navid/typescript/loob && ./scripts/backup.sh >> backups/backup.log 2>&1
```

Prune old archives occasionally — e.g. keep the last 14:

```sh
ls -t backups/char-backup-*.tar.gz | tail -n +15 | xargs rm -f
```

## Why `backup.sh` and not a service/platform — the decision of record

*(2026-08-08, so this doesn't get re-litigated. Short version: the "platform"
half already exists — restic + B2 IS the standard backup platform; `backup.sh`
is 65 lines of glue that make the dump application-consistent.)*

| Alternative | Verdict | Why |
|---|---|---|
| **Managed Postgres** (RDS, Neon, Supabase…) | no, for now | app+DB share one box by design (latency, cost) — and it adds a vendor with ToS-termination power over an 18+ platform; deplatforming is risk #1 in [`legal-risk-and-content-compliance.md`](legal-risk-and-content-compliance.md). Revisit the day the DB outgrows the box or needs HA. |
| **Backup SaaS** (SimpleBackups, SnapShooter…) | no | they run pg_dump on a schedule and push to object storage — exactly what the scripts already do, execution-verified, for a monthly fee plus handing a third party DB credentials. |
| **Hetzner automated server backups** | **worth adding** (owner click) | ~20% of server price, 7 daily whole-disk images. Covers what `backup.sh` doesn't: nginx, GlitchTip, the runner, the whole box. Limits: all-or-nothing restore, crash-consistent (not app-consistent). A *layer under* the file-level backups, not a replacement. |
| **Borg/borgmatic** | no | restic-equivalent; switching resets a verified chain to hypothesis for zero gain. |

What keeps `backup.sh` the right answer today: the dump runs **inside** the
container (client/server versions always match), one artifact holds everything
including avatar bytea, and the whole chain is **execution-verified** (2026-08-08:
dump → scratch-restore 66/66 tables; dump → B2 → restore byte-identical). Any
tool swap starts that proof over.

**The named ceiling: RPO.** Nightly dumps = up to 24 h of data loss, worst
case. Fine with today's user base; not fine with real users and wallet money.
The upgrade path, in order:

1. **Cheap interim:** dumps are <1 MB — raise `backup.sh` cron to hourly
   (worst case drops to 1 h, cost ≈ nothing).
2. **Before public launch:** WAL archiving / PITR via pgBackRest or wal-g into
   the same B2 bucket — continuous recovery, still no new vendor. This is the
   operator-backlog item.
