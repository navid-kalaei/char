#!/usr/bin/env bash
# Back up Char into a single timestamped archive. Postgres now holds ALL app
# state INCLUDING avatar blobs (fragility audit #16 — bytea), so pg_dump is the
# backup; the on-disk `data/` archive is reduced to the small config/seed files
# (e.g. data/char-models.yaml) — the large avatar trees are excluded because
# they're already inside the dump. See docs/operations/backups.md.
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

# 2. Config/seed files still on disk. The avatar blob trees now live in Postgres
#    (in db.dump), so char-store/avatars and users/*/persona-avatars are EXCLUDED
#    — copying them here would just bloat the archive with what the dump already
#    holds. During a rollout those dirs may still exist on disk; they're harmless
#    to drop from the archive because the dump is authoritative.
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
  "note": "avatars are in db.dump (Postgres bytea); data/ holds config/seed only"
}
EOF

mkdir -p "$BACKUP_DIR"
out="$BACKUP_DIR/char-backup-$ts${TAG:+-$TAG}.tar.gz"
tar -C "$work" -czf "$out" db.dump data manifest.json
echo "done: $out ($(du -h "$out" | cut -f1))"
