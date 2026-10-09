#!/usr/bin/env bash
# Origin lockdown (O2) as a Hetzner Cloud Firewall: inbound 80/443 from
# Cloudflare's published ranges ONLY, SSH from $SSH_SOURCES, nothing else in.
# Outbound stays unrestricted (no outbound rules = allow all — adding even one
# would cut Stripe/OpenRouter/R2/the runner). Idempotent: first run creates the
# firewall, later runs refresh the Cloudflare ranges; it is applied by LABEL, so
# every server carrying it (now or later) is covered. See
# docs/operations/origin-lockdown.md for the why and the outside-in verify.
#
#   ./scripts/hetzner-firewall.sh --dry-run        # print the rules, touch nothing
#   ./scripts/hetzner-firewall.sh                  # create/refresh + apply
#   SSH_SOURCES="203.0.113.7/32" ./scripts/hetzner-firewall.sh   # SSH from one IP
#
# Needs: curl, jq, hcloud + a project token (HCLOUD_TOKEN or `hcloud context`).
# A token is per Hetzner project — switch it to apply in another project.
# Label a server with: hcloud server add-label <server> role=web
set -euo pipefail

FIREWALL_NAME="${FIREWALL_NAME:-cloudflare-only}"
LABEL="${LABEL:-role=web}"
SSH_SOURCES="${SSH_SOURCES:-0.0.0.0/0 ::/0}"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

# ── 1. Cloudflare's current ranges — refuse an empty/garbled list ────────────
# An empty source list would leave 80/443 open to nobody: a full outage.
fetch_ranges() {
  curl -fsS --max-time 15 "$1" | tr -d '\r' | grep -E '^[0-9a-fA-F:.]+/[0-9]{1,3}$' || true
}
V4="$(fetch_ranges https://www.cloudflare.com/ips-v4)"
V6="$(fetch_ranges https://www.cloudflare.com/ips-v6)"
V4_COUNT=$(printf '%s' "$V4" | grep -c . || true)
V6_COUNT=$(printf '%s' "$V6" | grep -c . || true)
if [ "$V4_COUNT" -lt 5 ] || [ "$V6_COUNT" -lt 2 ]; then
  echo "✗ Cloudflare range fetch looks wrong (v4=$V4_COUNT, v6=$V6_COUNT) — aborting, nothing changed." >&2
  exit 1
fi

# ── 2. Build the rule set ─────────────────────────────────────────────────────
RULES_FILE="$(mktemp)"
trap 'rm -f "$RULES_FILE"' EXIT
printf '%s\n%s\n' "$V4" "$V6" | jq -Rn --arg ssh "$SSH_SOURCES" '
  [inputs | select(length > 0)] as $cf
  | ($ssh | split(" ") | map(select(length > 0))) as $sshsrc
  | [
      {direction: "in", protocol: "tcp", port: "22",  source_ips: $sshsrc, description: "ssh"},
      {direction: "in", protocol: "tcp", port: "80",  source_ips: $cf,     description: "http via Cloudflare only"},
      {direction: "in", protocol: "tcp", port: "443", source_ips: $cf,     description: "https via Cloudflare only"}
    ]' > "$RULES_FILE"

if [ "$DRY_RUN" = 1 ]; then
  cat "$RULES_FILE"
  echo "dry run: $V4_COUNT v4 + $V6_COUNT v6 Cloudflare ranges, SSH from: $SSH_SOURCES — nothing applied."
  exit 0
fi

command -v hcloud >/dev/null || { echo "✗ hcloud not installed (brew install hcloud)." >&2; exit 1; }

# ── 3. Create or refresh ──────────────────────────────────────────────────────
if hcloud firewall describe "$FIREWALL_NAME" >/dev/null 2>&1; then
  hcloud firewall replace-rules --rules-file "$RULES_FILE" "$FIREWALL_NAME"
  echo "✓ refreshed rules on '$FIREWALL_NAME'"
else
  hcloud firewall create --name "$FIREWALL_NAME" --rules-file "$RULES_FILE"
  echo "✓ created '$FIREWALL_NAME'"
fi

# ── 4. Apply by label (skip if already applied) ───────────────────────────────
if hcloud firewall describe -o json "$FIREWALL_NAME" \
   | jq -e --arg sel "$LABEL" 'any(.applied_to[]?; .type == "label_selector" and .label_selector.selector == $sel)' >/dev/null; then
  echo "✓ already applied to label '$LABEL'"
else
  hcloud firewall apply-to-resource --type label_selector --label-selector "$LABEL" "$FIREWALL_NAME"
  echo "✓ applied to label '$LABEL'"
fi

# ── 5. Record what was applied ────────────────────────────────────────────────
echo "Cloudflare ranges fetched $(date -u +%Y-%m-%dT%H:%MZ): $V4_COUNT v4 + $V6_COUNT v6. SSH from: $SSH_SOURCES"
echo "Servers matching '$LABEL':"
MATCHED="$(hcloud server list --selector "$LABEL" -o noheader -o columns=name,ipv4)"
if [ -z "$MATCHED" ]; then
  echo "  ⚠ none — label a server: hcloud server add-label <server> $LABEL"
else
  printf '  %s\n' "$MATCHED"
fi
echo "Now verify from OUTSIDE (docs/operations/origin-lockdown.md → 'Verify after applying')."
