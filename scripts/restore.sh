#!/usr/bin/env bash
# Restore a Char backup into a SCRATCH target — never the live db or data/.
# Persona avatars are inside db.dump (Postgres bytea). Character avatars are NOT:
# they are `<hash>.avatar` blobs — on dev inside the archive's data/blobs, in
# staging/prod in R2 only. See docs/operations/backups.md.
#
#   scripts/restore.sh <archive.tar.gz> <fresh-extract-dir> <scratch-db-name>
#   scripts/restore.sh backups/char-backup-20260603-103306.tar.gz \
#       /tmp/char-restore-check char_restore_check
set -euo pipefail

PG_CONTAINER="${PG_CONTAINER:-char-postgres}"
PG_USER="${PG_USER:-char}"
PG_DB="${PG_DB:-char}"       # the PRODUCTION db name — refused as a target
DATA_DIR="${DATA_DIR:-data}"

archive="${1:?usage: restore.sh <archive> <fresh-extract-dir> <scratch-db>}"
dest="${2:?missing fresh extract dir}"
scratch_db="${3:?missing scratch db name}"

[ -f "$archive" ] || { echo "archive not found: $archive" >&2; exit 1; }
if [ "$scratch_db" = "$PG_DB" ]; then
  echo "refusing to restore into the production db '$PG_DB' — pick a scratch name" >&2
  exit 1
fi
if [ -e "$dest" ]; then
  echo "extract dir already exists: $dest — pick a fresh path" >&2
  exit 1
fi
# Never extract onto the live data/ dir.
if [ -d "$DATA_DIR" ] && [ "$(cd "$DATA_DIR" && pwd)" = "$(cd "$(dirname "$dest")" 2>/dev/null && pwd || echo /nonexistent)/$(basename "$dest")" ]; then
  echo "refusing to extract onto the live data dir '$DATA_DIR'" >&2
  exit 1
fi

mkdir -p "$dest"
tar -C "$dest" -xzf "$archive"
[ -f "$dest/db.dump" ] || { echo "archive is missing db.dump" >&2; exit 1; }

# Create the scratch db (must not already exist) and restore into it.
if docker exec "$PG_CONTAINER" psql -U "$PG_USER" -tAc \
     "SELECT 1 FROM pg_database WHERE datname='$scratch_db'" | grep -q 1; then
  echo "scratch db already exists: $scratch_db — drop it or pick another name" >&2
  exit 1
fi
docker exec "$PG_CONTAINER" createdb -U "$PG_USER" "$scratch_db"
docker exec -i "$PG_CONTAINER" pg_restore -U "$PG_USER" -d "$scratch_db" --no-owner < "$dest/db.dump"

echo "restored (scratch — live db/data untouched):"
echo "  files → $dest/data"
echo "  db    → $scratch_db"
echo "inspect: docker exec -it $PG_CONTAINER psql -U $PG_USER -d $scratch_db"
echo "clean up: docker exec $PG_CONTAINER dropdb -U $PG_USER $scratch_db && rm -rf $dest"
