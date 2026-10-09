#!/usr/bin/env bash
# Off-host backup (proposal §13.3 — closes "backup dies with the host disk"):
# push the local backup archives to an ENCRYPTED restic repository in object
# storage (Backblaze B2), with a bounded retention policy. Run from cron on the
# deploy host; the env comes from the SOPS-encrypted env file so no plaintext
# credentials live on disk. `sops exec-env` can't parse a *.enc name, so cron
# points it at a .env-suffixed symlink — the working lines are in
# deployment.md ("Off-host backups"), e.g.
#
#   37 4 * * *  cd /opt/char && sops exec-env /root/char-ops/production.env 'env BACKUP_DIR=/root/char-ops/production/backups ./scripts/offsite-backup.sh'
#
# Env (documented in .env.production.example, validated by check:env):
#   RESTIC_REPOSITORY   e.g. b2:char-backups:prod
#   RESTIC_PASSWORD     restic encryption passphrase — ALSO goes in the password
#                       manager; losing it makes every offsite snapshot unreadable
#   B2_ACCOUNT_ID / B2_ACCOUNT_KEY   (a B2 application key scoped to the bucket)
#   BACKUP_DIR          local archive dir to push (default: backups)
set -euo pipefail

command -v restic >/dev/null 2>&1 || { echo "✗ restic is not installed (apt/brew install restic)" >&2; exit 1; }
: "${RESTIC_REPOSITORY:?set RESTIC_REPOSITORY (e.g. b2:bucket:path)}"
: "${RESTIC_PASSWORD:?set RESTIC_PASSWORD (restic repo passphrase)}"
BACKUP_DIR="${BACKUP_DIR:-backups}"
[ -d "$BACKUP_DIR" ] || { echo "✗ backup dir not found: $BACKUP_DIR" >&2; exit 1; }

# Silence is not success: any failure below pings the ops webhook (no-op if unset).
trap '"$(dirname "$0")/notify-discord.sh" "❌ offsite backup FAILED on $(hostname) — check cron logs" || true' ERR

# First run bootstraps the repo; afterwards `snapshots` succeeds and init is skipped.
restic snapshots >/dev/null 2>&1 || restic init

restic backup "$BACKUP_DIR" --tag char
restic forget --tag char --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
# Cheap integrity spot-check — reads 1% of pack data, catches silent bit-rot.
restic check --read-data-subset=1%

echo "done: offsite snapshot of $BACKUP_DIR pushed to $RESTIC_REPOSITORY"
