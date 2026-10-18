#!/usr/bin/env bash
# Back up Char into a single timestamped archive: a pg_dump of Postgres (all app
# state, persona avatars included) plus a tar of `data/`. Character avatars are
# NOT in the dump: they live in the blob store beside generated images
# (avatars-to-r2, 2026-10). On a dev checkout that store is `data/blobs`, which
# this archive DOES carry (it is not excluded — tens of GB on a machine with a
# real image history; pass DATA_DIR=<empty dir> for a dump-only archive). In
# prod the blob store is R2, which no backup covers. See docs/operations/backups.md.
#
#   scripts/backup.sh
#   scripts/backup.sh --tag pre-deploy-production-abc123   # stamped archive name
#
# pg_dump runs INSIDE the char-postgres container, so the host needs no Postgres
# client tools and the client/server versions always match.
set -euo pipefail

PG_CONTAINER="${PG_CONTAINER:-char-postgres}"
PG_USER="${PG_USER:-char}"
PG_DB="${PG_DB:-char}"
DATA_DIR="${DATA_DIR:-data}"
BACKUP_DIR="${BACKUP_DIR:-backups}"

# Optional --tag <t>: appended to the archive name so a backup is attributable
# (deploy.sh tags pre-migration backups with the env + SHA being deployed).
TAG=""
if [ "${1:-}" = "--tag" ]; then
  TAG="${2:?--tag needs a value}"
  case "$TAG" in (*[!A-Za-z0-9._-]*) echo "✗ --tag may only contain [A-Za-z0-9._-]" >&2; exit 1;; esac
fi

ts="$(date +%Y%m%d-%H%M%S)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# 1. Postgres — custom-format dump (binary-safe over docker exec stdout).
docker exec "$PG_CONTAINER" pg_dump -Fc -U "$PG_USER" "$PG_DB" > "$work/db.dump"

# 2. data/ — config/seed files and, on dev, data/blobs (generated images +
#    character avatars). The pre-cutover avatar trees (char-store/avatars,
#    users/*/persona-avatars) are EXCLUDED: nothing reads the character tree
#    any more and persona avatars are in db.dump.
mkdir -p "$work/data"
if [ -d "$DATA_DIR" ]; then
  tar -C "$DATA_DIR" \
      --exclude='./char-store/avatars' \
      --exclude='./users' \
      -cf - . | tar -C "$work/data" -xf -
fi

# 3. Manifest.
git_rev="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
data_files="$(find "$work/data" -type f | wc -l | tr -d ' ')"
cat > "$work/manifest.json" <<EOF
{
  "timestamp": "$ts",
  "git_rev": "$git_rev",
  "db_name": "$PG_DB",
  "data_files": $data_files,
  "note": "persona avatars are in db.dump; character avatars + generated images are blobs (data/blobs on dev, R2 in prod)"
}
EOF

mkdir -p "$BACKUP_DIR"
out="$BACKUP_DIR/char-backup-$ts${TAG:+-$TAG}.tar.gz"
tar -C "$work" -czf "$out" db.dump data manifest.json
echo "done: $out ($(du -h "$out" | cut -f1))"
