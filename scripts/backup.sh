#!/usr/bin/env bash
# Create a single timestamped archive containing:
#   - db.dump   : pg_dump of the loob Postgres database (custom format)
#   - data/     : the per-user file data directory
#   - manifest  : what was backed up, when, and from which git revision
#
# pg_dump runs INSIDE the loob-postgres container so the client version always
# matches the server (the host has no Postgres tools installed).
#
# Usage:
#   scripts/backup.sh                 # archive into ./backups/
#   BACKUP_DIR=/somewhere scripts/backup.sh
#
# Overridable env (defaults match docker-compose.yml):
#   PG_CONTAINER=loob-postgres  PG_USER=loob  PG_DB=loob
#   DATA_DIR=<repo>/data        BACKUP_DIR=<repo>/backups
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PG_CONTAINER="${PG_CONTAINER:-loob-postgres}"
PG_USER="${PG_USER:-loob}"
PG_DB="${PG_DB:-loob}"
DATA_DIR="${DATA_DIR:-$REPO_ROOT/data}"
BACKUP_DIR="${BACKUP_DIR:-$REPO_ROOT/backups}"

STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="$BACKUP_DIR/loob-backup-$STAMP.tar.gz"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/loob-backup.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

[ -d "$DATA_DIR" ] || { echo "error: data dir not found: $DATA_DIR" >&2; exit 1; }
docker exec "$PG_CONTAINER" pg_isready -q -U "$PG_USER" -d "$PG_DB" \
  || { echo "error: Postgres container '$PG_CONTAINER' not ready (docker compose up -d?)" >&2; exit 1; }

mkdir -p "$BACKUP_DIR"

echo "==> pg_dump $PG_DB (container $PG_CONTAINER)"
# Custom format (-Fc): compressed, restorable table-by-table with pg_restore.
docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" -Fc > "$STAGE/db.dump"

echo "==> copying data dir ($DATA_DIR)"
cp -R "$DATA_DIR" "$STAGE/data"

GIT_REV="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
FILE_COUNT="$(find "$STAGE/data" -type f | wc -l | tr -d ' ')"
cat > "$STAGE/manifest.json" <<EOF
{
  "created_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "git_rev": "$GIT_REV",
  "pg_db": "$PG_DB",
  "pg_dump_format": "custom",
  "data_file_count": $FILE_COUNT
}
EOF

echo "==> writing $ARCHIVE"
tar -czf "$ARCHIVE" -C "$STAGE" manifest.json db.dump data

echo "done: $ARCHIVE ($(du -h "$ARCHIVE" | cut -f1 | tr -d ' '))"
