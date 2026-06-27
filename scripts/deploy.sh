#!/usr/bin/env bash
# Gated deploy for char. Validates the env file AND the managed model catalog,
# and only on success builds + starts the containers. Any failed check aborts
# BEFORE anything is deployed (set -e). This is the one command to run on the
# deploy host so the pre-flight checks can't be skipped.
#
#   ./scripts/deploy.sh                 # uses .env.production + docker-compose.prod.yml
#   ./scripts/deploy.sh .env.staging    # different env file
#   COMPOSE_FILE=docker-compose.yml ./scripts/deploy.sh
#
# Needs: node (for the checks) + docker compose, on the host.
set -euo pipefail

ENV_FILE="${1:-.env.production}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"

if [ ! -f "$ENV_FILE" ]; then
  echo "✗ env file not found: $ENV_FILE" >&2
  exit 1
fi

echo "==> 1/3 Validating $ENV_FILE (check:env)"
node scripts/check-env.mjs "$ENV_FILE"

echo "==> 2/3 Validating managed model catalog — reasoning reserves (check:catalog)"
# Hand the catalog check the managed key for AUTHORITATIVE OpenRouter detection.
# (It also falls back to the catalog's own key / a static name list, so this is
# best-effort — a blank key just means the static fallback + a warning.)
OR_KEY="$(grep -E '^[[:space:]]*OPENROUTER_MANAGED_KEY=' "$ENV_FILE" 2>/dev/null | head -1 | sed -E 's/^[^=]+=//; s/^["'\'']//; s/["'\'']$//' || true)"
OPENROUTER_MANAGED_KEY="$OR_KEY" node scripts/check-catalog.mjs

DC="docker compose --env-file $ENV_FILE -f $COMPOSE_FILE"

echo "==> 3/4 Build images + bootstrap DB + start"
# Ordering is enforced by compose: postgres (wait healthy) → migrate (must exit 0)
# → char. If the migration fails, `up` exits non-zero and the app NEVER starts —
# set -e stops the deploy right here.
if ! $DC up -d --build; then
  echo "✗ deploy failed during build/migrate/start. Migration log:" >&2
  $DC logs migrate 2>&1 | tail -40 >&2 || true
  exit 1
fi

echo "==> Migration status (from the one-shot migrate service):"
$DC logs migrate 2>&1 | sed 's/^/    /' | tail -25

echo "==> 4/4 Waiting for the app to report healthy"
for i in $(seq 1 60); do
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' char-app 2>/dev/null || echo missing)"
  if [ "$status" = "healthy" ]; then echo "    app healthy ✓"; break; fi
  if [ "$status" = "unhealthy" ]; then echo "✗ app is UNHEALTHY — logs:" >&2; $DC logs --tail=60 char >&2; exit 1; fi
  if [ "$i" -eq 60 ]; then echo "✗ app did not become healthy within ~2m — logs:" >&2; $DC logs --tail=60 char >&2; exit 1; fi
  sleep 2
done

echo "==> Deploy complete + healthy. Tail: $DC logs -f char"
