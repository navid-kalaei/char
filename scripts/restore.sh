#!/usr/bin/env bash
# Restore a loob backup archive (made by scripts/backup.sh) to a SCRATCH target:
#   - the data/ tree is extracted into a target directory you name
#   - the database dump is restored into a freshly created scratch database
#
# This script NEVER touches the production database or the live data/ directory:
#   - it refuses a scratch DB named like the production DB ("loob")
#   - it refuses a target directory that already exists
#
# To actually promote a restore to production, do it manually and deliberately
# (see docs/BACKUPS.md).
#
# Usage:
#   scripts/restore.sh <archive.tar.gz> <target-dir> <scratch-db-name>
# Example:
#   scripts/restore.sh backups/loob-backup-20260603-120000.tar.gz \
#       /tmp/loob-restore loob_restore_check
#
# Overridable env (defaults match docker-compose.yml):
#   PG_CONTAINER=loob-postgres  PG_USER=loob  PG_PROD_DB=loob
set -euo pipefail

PG_CONTAINER="${PG_CONTAINER:-loob-postgres}"
PG_USER="${PG_USER:-loob}"
PG_PROD_DB="${PG_PROD_DB:-loob}"

[ $# -eq 3 ] || { echo "usage: $0 <archive.tar.gz> <target-dir> <scratch-db-name>" >&2; exit 1; }
ARCHIVE="$1"; TARGET_DIR="$2"; SCRATCH_DB="$3"

[ -f "$ARCHIVE" ] || { echo "error: archive not found: $ARCHIVE" >&2; exit 1; }
if [ "$SCRATCH_DB" = "$PG_PROD_DB" ]; then
  echo "error: refusing to restore into the production database '$PG_PROD_DB' — pick a scratch name" >&2
  exit 1
fi
if [ -e "$TARGET_DIR" ]; then
  echo "error: target dir already exists: $TARGET_DIR — pick a fresh path" >&2
  exit 1
fi
[[ "$SCRATCH_DB" =~ ^[a-z_][a-z0-9_]*$ ]] \
  || { echo "error: scratch db name must match ^[a-z_][a-z0-9_]*$" >&2; exit 1; }
docker exec "$PG_CONTAINER" pg_isready -q -U "$PG_USER" \
  || { echo "error: Postgres container '$PG_CONTAINER' not ready" >&2; exit 1; }

echo "==> extracting $ARCHIVE -> $TARGET_DIR"
mkdir -p "$TARGET_DIR"
tar -xzf "$ARCHIVE" -C "$TARGET_DIR"
[ -f "$TARGET_DIR/db.dump" ] || { echo "error: archive has no db.dump — not a loob backup?" >&2; exit 1; }

echo "==> creating scratch database $SCRATCH_DB"
if docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d postgres -tAc \
     "SELECT 1 FROM pg_database WHERE datname='$SCRATCH_DB'" | grep -q 1; then
  echo "error: database '$SCRATCH_DB' already exists — drop it first or pick another name:" >&2
  echo "  docker exec $PG_CONTAINER dropdb -U $PG_USER $SCRATCH_DB" >&2
  exit 1
fi
docker exec "$PG_CONTAINER" createdb -U "$PG_USER" "$SCRATCH_DB"

echo "==> pg_restore into $SCRATCH_DB"
docker exec -i "$PG_CONTAINER" pg_restore -U "$PG_USER" -d "$SCRATCH_DB" \
  --no-owner --no-privileges < "$TARGET_DIR/db.dump"

echo "done."
echo "  files:    $TARGET_DIR/data"
echo "  database: $SCRATCH_DB (inspect: docker exec -it $PG_CONTAINER psql -U $PG_USER -d $SCRATCH_DB)"
echo "  manifest: $(cat "$TARGET_DIR/manifest.json" 2>/dev/null || echo 'missing')"
echo "  cleanup:  docker exec $PG_CONTAINER dropdb -U $PG_USER $SCRATCH_DB && rm -rf $TARGET_DIR"
