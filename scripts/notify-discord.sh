#!/usr/bin/env bash
# Post a one-line ops message to the Discord ops webhook (failure notifications
# for deploys/nightly/offsite-backup/disk-alarm — proposal §13.6). Deliberately
# a NO-OP (exit 0) when DISCORD_OPS_WEBHOOK_URL is unset, so every caller can
# invoke it unconditionally and the feature is pure opt-in.
#
#   DISCORD_OPS_WEBHOOK_URL=https://discord.com/api/webhooks/… \
#     scripts/notify-discord.sh "❌ deploy-staging failed: <link>"
#
# A notify failure must never fail the caller (the deploy/backup result matters
# more than the message about it) — curl errors are warned, not propagated.
set -euo pipefail

MSG="${1:?usage: notify-discord.sh <message>}"
URL="${DISCORD_OPS_WEBHOOK_URL:-}"
if [ -z "$URL" ]; then exit 0; fi

# Minimal JSON string escaping (backslash, quote, newline) — no jq dependency.
esc="$(printf '%s' "$MSG" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | awk '{printf "%s\\n", $0}' | sed 's/\\n$//')"
curl -sf -m 10 -H 'Content-Type: application/json' \
  -d "{\"content\":\"${esc}\"}" "$URL" >/dev/null \
  || echo "⚠ discord notify failed (non-fatal)" >&2
