#!/usr/bin/env bash
# One-time cutover tool: carry LOGIN CREDENTIALS ONLY from the old production
# database into a freshly-migrated instance.
#
#   scripts/carry-credentials.sh export <src-container> <file.sql>
#   scripts/carry-credentials.sh import <dst-container> <file.sql>
#   scripts/carry-credentials.sh verify <dst-container>
#
# What moves: `user` (email, name, emailVerified, role, birthdate, gender,
# ban state) + `account` (scrypt password hashes, Discord OAuth links).
# What does NOT move, deliberately (see docs/archive/audits/prod-server-audit-2026-08-06.md):
# chats, messages, character cards, personas, wallets, analytics, twoFactor.
#
# Why a plain data-only dump is safe here: no migration between the old SHA and
# main DROPs or RENAMEs a column on either table, so the old schema is a strict
# SUBSET of the new one, and pg_dump emits explicit column lists — the missing
# columns (handle, bio, avatar_image_hash, …) take their defaults.
#
# ⚠ Order matters: account.userId → user.id is a live FK, and pg_dump would
# emit `account` first alphabetically. We dump `user` first, then append
# `account`, so a single psql run loads without a FK violation.
#
# ⚠ Import into a FRESH database BEFORE anyone registers. An account created on
# the new instance with an email that also exists here fails the unique index —
# and the old admins carry role='admin' across, so the first-user-becomes-admin
# rule is not needed.
set -euo pipefail

MODE="${1:?usage: $0 export|import|verify <container> [file]}"
CONTAINER="${2:?container name required}"
FILE="${3:-}"
PG_USER="${PG_USER:-char}"
PG_DB="${PG_DB:-char}"

counts() {
  docker exec -i "$1" psql -U "$PG_USER" -d "$PG_DB" -t -A -F' | ' <<'SQL'
SELECT 'users',                    count(*)::text FROM "user"
UNION ALL SELECT 'verified',       count(*)::text FROM "user" WHERE "emailVerified"
UNION ALL SELECT 'admins',         count(*)::text FROM "user" WHERE role = 'admin'
UNION ALL SELECT 'password logins',count(*)::text FROM account WHERE password IS NOT NULL
UNION ALL SELECT 'oauth logins',   count(*)::text FROM account WHERE password IS NULL
UNION ALL SELECT '2FA flag set (must be 0 after import)',
       count(*)::text FROM "user" WHERE "twoFactorEnabled" IS TRUE
UNION ALL SELECT 'orphaned accounts (must be 0)',
       count(*)::text FROM account a LEFT JOIN "user" u ON u.id = a."userId" WHERE u.id IS NULL;
SQL
}

case "$MODE" in
  export)
    : "${FILE:?output file required}"
    echo "==> source counts ($CONTAINER)"; counts "$CONTAINER"
    # user FIRST, then account — see the FK note above.
    docker exec "$CONTAINER" pg_dump -a -U "$PG_USER" -t '"user"'  "$PG_DB" >  "$FILE"
    docker exec "$CONTAINER" pg_dump -a -U "$PG_USER" -t 'account' "$PG_DB" >> "$FILE"
    chmod 600 "$FILE"   # contains emails + password hashes
    echo "==> wrote $FILE ($(wc -c < "$FILE") bytes, mode 600)"
    grep -c '^COPY' "$FILE" | sed 's/^/    COPY blocks: /'
    ;;
  import)
    : "${FILE:?input file required}"
    echo "==> target BEFORE ($CONTAINER)"; counts "$CONTAINER"
    # ON_ERROR_STOP so a FK/unique violation aborts loudly instead of half-loading.
    docker exec -i "$CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 --single-transaction < "$FILE"
    # ⚠ HARD LOCKOUT GUARD. The dump carries user."twoFactorEnabled"=true, but the
    # `twoFactor` table (encrypted secret + backup codes) is deliberately NOT
    # carried. Left as-is, Better Auth demands a TOTP code at sign-in and there is
    # no secret to satisfy it — both admins locked out, and admins are exactly who
    # requireAdmin/withAdmin force 2FA on. Reset the flag so they simply re-enrol.
    echo "==> clearing stale twoFactorEnabled (secrets were not carried — re-enrol after first login)"
    docker exec -i "$CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 \
      -c 'UPDATE "user" SET "twoFactorEnabled" = false WHERE "twoFactorEnabled" IS TRUE;'
    echo "==> target AFTER"; counts "$CONTAINER"
    ;;
  verify)
    counts "$CONTAINER"
    ;;
  *) echo "unknown mode: $MODE" >&2; exit 1 ;;
esac
