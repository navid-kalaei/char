#!/usr/bin/env bash
# Disk-usage alarm (proposal §13.5): the host accumulates images, backups, and
# volumes — this is the pre-Grafana tripwire. Cron it on the deploy host; it
# pings the Discord ops webhook (and exits 1, so cron mail fires too) when any
# watched filesystem crosses the threshold.
#
#   */30 * * * *  cd /opt/char && sops exec-env /root/char-ops/staging.env './scripts/disk-alarm.sh'
#   (a .env-suffixed symlink to the .enc file — sops exec-env can't parse *.enc;
#   see deployment.md "Off-host backups")
#
#   DISK_ALARM_THRESHOLD  percent-full trigger (default 85)
set -euo pipefail

THRESHOLD="${DISK_ALARM_THRESHOLD:-85}"

# A mount that doesn't exist (e.g. /var/lib/docker on a Mac) must yield empty,
# not kill the script via pipefail — hence the guarded df.
pct() { { df -P "$1" 2>/dev/null || true; } | awk 'NR==2 {gsub("%","",$5); print $5}'; }

worst=0; worst_mount="/"
for mount in / /var/lib/docker; do
  p="$(pct "$mount")"
  [ -n "$p" ] || continue
  if [ "$p" -gt "$worst" ]; then worst="$p"; worst_mount="$mount"; fi
done

if [ "$worst" -ge "$THRESHOLD" ]; then
  msg="⚠ disk ${worst}% full at ${worst_mount} on $(hostname) (threshold ${THRESHOLD}%) — prune images/backups (deployment.md §0b)"
  "$(dirname "$0")/notify-discord.sh" "$msg"
  echo "$msg" >&2
  exit 1
fi
echo "disk ok: ${worst}% at ${worst_mount} (threshold ${THRESHOLD}%)"
