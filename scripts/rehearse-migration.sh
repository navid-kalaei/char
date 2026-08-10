#!/usr/bin/env bash
# Migration rehearsal: prove the pending migrations apply cleanly to REAL data
# BEFORE the live database is touched (deployment.md §0 — "the live server must
# not break on a failed migration").
#
# Called by deploy.sh between the pre-deploy backup and `up`. Restores the
# backup just taken into a scratch database inside the live postgres container,
# then runs the SAME migrator image the deploy is about to run — same SQL, same
# runner, same data. A migration that would fail against production fails HERE,
# with the live DB unmodified and the old app still serving. As a side effect,
# every deploy also proves its backup is actually restorable.
#
#   BACKUP_ARCHIVE=backups/char-backup-….tar.gz \
#   MIGRATE_IMAGE=char-migrate:production-<sha> \
#   PG_CONTAINER=char-postgres NETWORK=char_internal \
#   POSTGRES_PASSWORD=… BETTER_AUTH_SECRET=… \
#     bash scripts/rehearse-migration.sh
#
# The scratch DB (char_rehearsal) lives in the env's OWN postgres container
# (staging and prod each have their own), is dropped on exit either way, and
# is never the live db — createdb/dropdb by a fixed non-production name.
set -euo pipefail

BACKUP_ARCHIVE="${BACKUP_ARCHIVE:?path to the pre-deploy backup archive}"
MIGRATE_IMAGE="${MIGRATE_IMAGE:?migrator image tag}"
PG_CONTAINER="${PG_CONTAINER:-char-postgres}"
NETWORK="${NETWORK:-char_internal}"
PG_USER="${PG_USER:-char}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:?}"
BETTER_AUTH_SECRET="${BETTER_AUTH_SECRET:?}"
SCRATCH_DB="char_rehearsal"

[ -f "$BACKUP_ARCHIVE" ] || { echo "✗ backup archive not found: $BACKUP_ARCHIVE" >&2; exit 1; }

work="$(mktemp -d)"
cleanup() {
  rm -rf "$work"
  docker exec "$PG_CONTAINER" dropdb -U "$PG_USER" --if-exists "$SCRATCH_DB" >/dev/null 2>&1 || true
}
trap cleanup EXIT

tar -C "$work" -xzf "$BACKUP_ARCHIVE" db.dump
[ -f "$work/db.dump" ] || { echo "✗ archive has no db.dump" >&2; exit 1; }

# Fresh scratch: drop any leftover from a crashed rehearsal, then restore.
docker exec "$PG_CONTAINER" dropdb -U "$PG_USER" --if-exists "$SCRATCH_DB"
docker exec "$PG_CONTAINER" createdb -U "$PG_USER" "$SCRATCH_DB"
docker exec -i "$PG_CONTAINER" pg_restore -U "$PG_USER" -d "$SCRATCH_DB" --no-owner < "$work/db.dump"

# The same migrator the deploy will run, pointed at the scratch copy. The
# compose network's DNS resolves the `postgres` service alias for standalone
# containers too.
if docker run --rm --network "$NETWORK" \
    -e DATABASE_URL="postgres://${PG_USER}:${POSTGRES_PASSWORD}@postgres:5432/${SCRATCH_DB}" \
    -e BETTER_AUTH_SECRET="$BETTER_AUTH_SECRET" \
    "$MIGRATE_IMAGE"; then
  echo "    rehearsal ✓ — migrations apply cleanly to a copy of the live data"
else
  echo "✗ MIGRATION REHEARSAL FAILED — the pending migrations do not apply to the live data." >&2
  echo "  The live database was NOT touched and the running app is unaffected." >&2
  echo "  Fix the migration and redeploy; the scratch copy has been dropped." >&2
  exit 1
fi
