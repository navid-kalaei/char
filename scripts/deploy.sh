#!/usr/bin/env bash
# Gated deploy for char. Validates the env file AND the managed model catalog,
# takes an UNCONDITIONAL pre-migration backup, REHEARSES the migrations against
# a restored copy of that backup (a migration that would fail on live data
# fails there, with the live DB untouched and the old app still serving), and
# only on success builds + starts the containers, then smoke-probes the result.
# Any failed check aborts BEFORE anything is deployed (set -e). This is the one
# deploy path — run by hand on the host or by the deploy-staging/deploy-prod
# workflows on the self-hosted runner; both are the same script, so testing it
# locally IS testing the pipeline (R12).
#
#   ./scripts/deploy.sh                      # .env.production (or its .enc) + docker-compose.prod.yml
#   ./scripts/deploy.sh .env.staging.enc     # SOPS-encrypted env file (decrypted transiently)
#   COMPOSE_FILE=docker-compose.yml ./scripts/deploy.sh
#   BACKUP_DIR=$HOME/char-ops/production/backups ./scripts/deploy.sh   # backups + deploys.log home
#   CATALOG_FILE=$HOME/char-ops/production/char-models.yaml ./scripts/deploy.sh  # host-side catalog to validate
#
# Needs on the host: node (for the checks), docker compose, git, and — only for
# .enc env files — sops + the project age key in ~/.config/sops/age/keys.txt.
set -euo pipefail

ENV_FILE="${1:-.env.production}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
BACKUP_DIR="${BACKUP_DIR:-backups}"

# ── 1/8 Resolve + (if SOPS-encrypted) transiently decrypt the env file ───────
# A plaintext name whose sibling .enc exists falls through to the .enc, so
# `./scripts/deploy.sh .env.production` keeps working after the SOPS migration.
if [ ! -f "$ENV_FILE" ] && [ -f "$ENV_FILE.enc" ]; then ENV_FILE="$ENV_FILE.enc"; fi
if [ ! -f "$ENV_FILE" ]; then
  echo "✗ env file not found: $ENV_FILE" >&2
  exit 1
fi

PLAIN=""
CATALOG_PLAIN=""
IMAGE_CATALOG_PLAIN=""
cleanup() {
  if [ -n "$PLAIN" ]; then rm -f "$PLAIN"; fi
  if [ -n "$CATALOG_PLAIN" ]; then rm -f "$CATALOG_PLAIN"; fi
  if [ -n "$IMAGE_CATALOG_PLAIN" ]; then rm -f "$IMAGE_CATALOG_PLAIN"; fi
}
trap cleanup EXIT   # plaintext never persists on disk past this run
case "$ENV_FILE" in
  *.enc)
    if ! command -v sops >/dev/null 2>&1; then
      echo "✗ $ENV_FILE is SOPS-encrypted but sops is not installed (brew/apt install sops + the age key)" >&2
      exit 1
    fi
    echo "==> 1/8 Decrypting $ENV_FILE (sops → transient tmp, removed on exit)"
    PLAIN="$(mktemp)"
    chmod 600 "$PLAIN"
    sops -d --input-type dotenv --output-type dotenv "$ENV_FILE" > "$PLAIN"
    ENV_FILE="$PLAIN"
    ;;
  *)
    echo "==> 1/8 Using plaintext env file $ENV_FILE"
    ;;
esac

# Read one value from the env file (last write wins, quotes stripped — matches
# scripts/check-env.mjs's parser).
envval() {
  grep -E "^[[:space:]]*$1=" "$ENV_FILE" 2>/dev/null | tail -1 | sed -E 's/^[^=]+=//; s/^["'\'']//; s/["'\'']$//' || true
}

CHAR_ENV="$(envval CHAR_ENV)"
ENV_NAME="${CHAR_ENV:-production}"
PREFIX="$(envval CHAR_CONTAINER_PREFIX)"; PREFIX="${PREFIX:-char}"
PROJECT="$(envval COMPOSE_PROJECT_NAME)"
GIT_SHA="$(git rev-parse --short=12 HEAD 2>/dev/null || echo unknown)"
export GIT_SHA   # compose interpolates it into the image tags + build arg

echo "==> 2/8 Validating env file (check:env + live Stripe/Discord/GlitchTip/PhotoDNA/R2/NOWPayments preflights)"
node scripts/check-env.mjs "$ENV_FILE"
# Live half: the key authenticates, mode matches CHAR_ENV, and the webhook
# endpoint subscribes to every handled event. Blocks only on PROVEN misconfig;
# a Stripe outage warns and lets the deploy through.
node scripts/stripe-preflight.mjs "$ENV_FILE"
# Same semantics for the money-alert channel: a POSTed ping proves the webhook
# still exists (401/403/404 = deleted/rotated → block); a Discord outage warns.
node scripts/discord-preflight.mjs "$ENV_FILE"
# The membership bot token (when set): a read-only GET of the guild proves the
# token is live AND the bot is in the server (401/403/404 → block; outage warns).
node scripts/discord-bot-preflight.mjs "$ENV_FILE"
# STRICTER semantics for the error backend (owner call 2026-08-22): the boot
# gate (src/lib/observability-gate.ts) refuses to start without a live DSN, so
# an unreachable/rejecting GlitchTip blocks the deploy too — shipping would
# only produce containers that refuse to boot. Also deep-verifies (API token):
# canary event actually STORED + ≥1 alert rule exists.
node scripts/glitchtip-preflight.mjs "$ENV_FILE"
# Trace platform (Langfuse, only when CHAR_PROMPT_PLATFORM=langfuse): same
# self-hosted block-on-anything posture. Docker-internal hosts defer to the
# in-network boot gate (which still fails the deploy at step 7).
node scripts/langfuse-preflight.mjs "$ENV_FILE"
# The CSAM upload screen's provider (only when CHAR_CSAM_PROVIDER=photodna):
# POSTs a synthetic image — a rejected key (401/403) or a Status code that
# says the request shape is wrong blocks (every upload would be refused);
# a PhotoDNA outage warns.
node scripts/photodna-preflight.mjs "$ENV_FILE"
# Image store: put → read back → delete a probe object with the env's R2 key
# (a 4xx or a dead endpoint blocks; an R2 outage warns). Under production it
# also refuses a bucket, R2 key or restic repo shared with staging.
node scripts/r2-preflight.mjs "$ENV_FILE"
# Crypto rail: the API key authenticates against the production API (a
# rejected/sandbox key blocks; ⊘ when the rail is off).
node scripts/nowpayments-preflight.mjs "$ENV_FILE"

echo "==> 3/8 Validating managed model catalog — reasoning reserves (check:catalog)"
# Hand the catalog check the managed key for AUTHORITATIVE OpenRouter detection.
# (It also falls back to the catalog's own key / a static name list, so this is
# best-effort — a blank key just means the static fallback + a warning.)
# CATALOG_FILE is a HOST path, deliberately NOT the env file's
# CHAR_MODELS_CONFIG — that one is resolved inside the container (compose passes
# it to the app, where data/ is the char-data volume), so reusing it here would
# check the wrong filesystem. data/char-models.yaml is gitignored, so a workflow
# deploy's fresh actions/checkout never has it: point CATALOG_FILE at a copy
# kept outside the runner workdir (see deployment.md §0b), the same way
# BACKUP_DIR is. CHAR_ENV turns "file missing" from a silent skip into a hard
# error when the env sells managed inference — see check-catalog.mjs.
# Encrypted-in-repo catalog (preferred): data/char-models.<env>.enc.yaml is
# committed sops-encrypted (.sops.yaml ciphers the credentials block, so the
# model/price roster still diffs in git). Every fresh checkout — the
# runner's included — carries it, which retires the host-side
# ~/char-ops/<env>/char-models.yaml copy. An explicitly set CATALOG_FILE wins.
ENC_CATALOG="data/char-models.${ENV_NAME}.enc.yaml"
if [ -z "${CATALOG_FILE:-}" ] && [ -f "$ENC_CATALOG" ]; then
  echo "    using encrypted catalog $ENC_CATALOG (sops → transient tmp, removed on exit)"
  CATALOG_PLAIN="$(mktemp)"
  chmod 600 "$CATALOG_PLAIN"
  sops -d "$ENC_CATALOG" > "$CATALOG_PLAIN"
  CATALOG_FILE="$CATALOG_PLAIN"
fi
CATALOG_FILE="${CATALOG_FILE:-data/char-models.yaml}"
# Same custody for the image-generation catalog (holds the Novita key) —
# decrypt now, validate below (check:catalog static + check:novita live), sync
# after `up`.
ENC_IMAGE_CATALOG="data/image-models.${ENV_NAME}.enc.yaml"
if [ -f "$ENC_IMAGE_CATALOG" ]; then
  IMAGE_CATALOG_PLAIN="$(mktemp)"
  chmod 600 "$IMAGE_CATALOG_PLAIN"
  sops -d "$ENC_IMAGE_CATALOG" > "$IMAGE_CATALOG_PLAIN"
fi
CHAR_ENV="$CHAR_ENV" \
  OPENROUTER_MANAGED_KEY="$(envval OPENROUTER_MANAGED_KEY)" \
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/check-catalog.mjs "$CATALOG_FILE"
# The IMAGE catalog gets the same gate. It was previously synced into the volume
# without ever being validated, so a scaffolded roster (placeholder Novita key)
# would deploy and fail every generation at run time. The script short-circuits
# on the image shape: it only checks the credential, because the image margin
# ratio is enforced structurally by assertLiveCostsMeasured on the write path.
if [ -n "${IMAGE_CATALOG_PLAIN:-}" ]; then
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/check-catalog.mjs "$IMAGE_CATALOG_PLAIN"
  # LIVE half: the key still AUTHENTICATES (a rotated key passes every static
  # check and then fails 100% of paid renders). Third-party posture: 401/403
  # blocks, a Novita outage warns — a vendor must not stop a security fix.
  node scripts/novita-preflight.mjs "$IMAGE_CATALOG_PLAIN"
  # Runpod serverless (the ComfyUI endpoint behind the runpod rows): the same
  # vendor doctrine — a revoked key or a deleted endpoint blocks, an outage warns.
  node scripts/runpod-preflight.mjs "$IMAGE_CATALOG_PLAIN"
  # Venice (the hosted SDXL rows): same doctrine — a revoked key or a retired
  # model id blocks, an outage warns. fal.ai has no cheap read-only auth probe;
  # its post-deploy check is the $1 smoke in docs/operations/evals.md.
  node scripts/venice-preflight.mjs "$IMAGE_CATALOG_PLAIN"
fi

DC="docker compose --env-file $ENV_FILE -f $COMPOSE_FILE${PROJECT:+ -p $PROJECT}"

# ── 4/8 Pre-migration backup — unconditional (R4) ────────────────────────────
# It is structurally impossible to run a migration without a fresh backup:
# there is deliberately NO --no-backup escape hatch, and a backup failure
# aborts the deploy (set -e) — the correct behavior when the safety net is
# broken. Skipped ONLY when the database container doesn't exist yet (first
# deploy: nothing to back up).
echo "==> 4/8 Pre-migration backup (tag: pre-deploy-${ENV_NAME}-${GIT_SHA})"
if [ "$(docker inspect --format '{{.State.Running}}' "${PREFIX}-postgres" 2>/dev/null || echo false)" = "true" ]; then
  PG_CONTAINER="${PREFIX}-postgres" BACKUP_DIR="$BACKUP_DIR" \
    bash scripts/backup.sh --tag "pre-deploy-${ENV_NAME}-${GIT_SHA}"
  # Bounded history: keep the newest 10 pre-deploy backups for this env.
  ls -1t "$BACKUP_DIR"/char-backup-*-pre-deploy-"${ENV_NAME}"-*.tar.gz 2>/dev/null | tail -n +11 | while read -r old; do
    echo "    pruning old pre-deploy backup: $old"
    rm -f "$old"
  done
else
  echo "    ${PREFIX}-postgres is not running — first deploy, nothing to back up yet"
fi

# Rollback seam: tag the image the app container is CURRENTLY running before we
# build over it. Every tag is env-scoped (char-app:<env>-<sha>), so the rollback
# alias slots into the same scheme: GIT_SHA=previous $DC up -d --no-build char
prev_id="$(docker inspect --format '{{.Image}}' "${PREFIX}-app" 2>/dev/null || true)"
if [ -n "$prev_id" ]; then
  docker tag "$prev_id" "char-app:${ENV_NAME}-previous"
fi

# ── 5/8 Migration rehearsal — the backup just taken + the new migrator, on a
# scratch DB. A migration that would fail against live data fails HERE, before
# anything live is touched: the live DB is unmodified, the old app container is
# still serving, and there is nothing to roll back. Also proves, every deploy,
# that the backup we just wrote is actually restorable. Skipped only on first
# deploy (no backup to rehearse against — the live migrate runs on an empty DB).
echo "==> 5/8 Migration rehearsal against a restored copy of the backup"
ARCHIVE="$(ls -1t "$BACKUP_DIR"/char-backup-*-pre-deploy-"${ENV_NAME}"-"${GIT_SHA}".tar.gz 2>/dev/null | head -1)"
if [ -n "$ARCHIVE" ]; then
  echo "    building migrator image (char-migrate:${ENV_NAME}-${GIT_SHA})"
  $DC build migrate
  BACKUP_ARCHIVE="$ARCHIVE" \
  MIGRATE_IMAGE="char-migrate:${ENV_NAME}-${GIT_SHA}" \
  PG_CONTAINER="${PREFIX}-postgres" \
  NETWORK="${PROJECT:-char}_internal" \
  POSTGRES_PASSWORD="$(envval POSTGRES_PASSWORD)" \
  BETTER_AUTH_SECRET="$(envval BETTER_AUTH_SECRET)" \
    bash scripts/rehearse-migration.sh
else
  echo "    no pre-deploy backup (first deploy) — nothing to rehearse against"
fi

echo "==> 6/8 Build images (char-app:${ENV_NAME}-${GIT_SHA}) + bootstrap DB + start"
# Ordering is enforced by compose: postgres (wait healthy) → migrate (must exit 0)
# → char. If the migration fails, `up` exits non-zero and the app NEVER starts —
# set -e stops the deploy right here. Restore path: scripts/restore.sh with the
# pre-deploy backup above + the ${ENV_NAME}-previous image tag.
if ! $DC up -d --build; then
  echo "✗ deploy failed during build/migrate/start. Migration log:" >&2
  $DC logs migrate 2>&1 | tail -40 >&2 || true
  exit 1
fi

echo "==> Migration status (from the one-shot migrate service):"
$DC logs migrate 2>&1 | sed 's/^/    /' | tail -25

# Sync the decrypted catalog into the char-data volume, where the app reads it
# (CHAR_MODELS_CONFIG defaults to data/char-models.yaml under /app). After `up`
# so compose owns volume creation/ownership. Uses the app image itself — no
# extra image pull on the host.
#
# ⚠ THIS DOES NOT UPDATE AN ALREADY-SEEDED ENVIRONMENT. Postgres (char_catalog)
# is the source of truth and the YAML is SEED-ONLY: `seedCatalogIfAbsent` writes
# it only when the doc is ABSENT, so on every environment past its first boot
# this sync updates a file nothing subsequently reads. (This comment used to
# claim "the NEXT boot seeds Postgres from it (reads fall back to the YAML until
# then)" — both halves are false once seeded, and that assumption cost two red
# staging deploys on 2026-08-16: a committed catalog fix that never reached the
# running app.)
#
# So the encrypted catalog in git is the source of truth (owner decision
# 2026-10-12): right after the sync, every deploy FORCE-re-imports it into
# Postgres (below). This CLOBBERS edits made at /admin/models — they last until
# the next deploy; make durable changes in data/char-models.<env>.enc.yaml.
# The re-import runs in the migrator image, whose compose env carries the same
# CHAR_SECRETS_KEY as the app (secret-box prefers it over BETTER_AUTH_SECRET;
# the wrong key leaves a catalog the app cannot decrypt). The running app
# re-probes the doc's updated_at and picks it up within CHAR_MODELS_RELOAD_TTL_MS.
VOL="${PROJECT:-char}_char-data"   # prod's compose project defaults to the checkout dir name "char"
sync_into_volume() {              # $1 = decrypted tmpfile, $2 = filename inside the volume
  echo "==> Syncing catalog into volume ${VOL} (as data/$2)"
  docker run --rm -i --user root --entrypoint sh -v "$VOL:/data" \
    "char-app:${ENV_NAME}-${GIT_SHA}" -c "umask 022; cat > /data/$2" < "$1"
}
if [ -n "$CATALOG_PLAIN" ]; then sync_into_volume "$CATALOG_PLAIN" char-models.yaml; fi
if [ -n "$IMAGE_CATALOG_PLAIN" ]; then sync_into_volume "$IMAGE_CATALOG_PLAIN" image-models.yaml; fi
if [ -n "$CATALOG_PLAIN" ]; then
  echo "==> Re-importing managed catalog into Postgres (git is the source of truth)"
  $DC run --rm --no-deps -T --name "${PREFIX}-catalog-seed" \
    -v "$CATALOG_PLAIN:/tmp/char-models.yaml:ro" \
    -e CHAR_MODELS_CONFIG=/tmp/char-models.yaml -e CHAR_ENV="$ENV_NAME" \
    migrate npm run -s catalog:seed -- --force
fi
# Same rule for the IMAGE catalog (2026-10-17): before this, the image_catalog
# doc was seeded once at boot and never again, so a roster edit in the enc file
# silently never reached a running environment.
if [ -n "$IMAGE_CATALOG_PLAIN" ]; then
  echo "==> Re-importing image catalog into Postgres (git is the source of truth)"
  $DC run --rm --no-deps -T --name "${PREFIX}-image-catalog-seed" \
    -v "$IMAGE_CATALOG_PLAIN:/tmp/image-models.yaml:ro" \
    -e CHAR_IMAGE_MODELS_CONFIG=/tmp/image-models.yaml -e CHAR_ENV="$ENV_NAME" \
    migrate npm run -s image-catalog:seed -- --force
fi

echo "==> 7/8 Waiting for the app to report healthy"
for i in $(seq 1 60); do
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "${PREFIX}-app" 2>/dev/null || echo missing)"
  if [ "$status" = "healthy" ]; then echo "    app healthy ✓"; break; fi
  if [ "$status" = "unhealthy" ]; then echo "✗ app is UNHEALTHY — logs:" >&2; $DC logs --tail=60 char >&2; exit 1; fi
  if [ "$i" -eq 60 ]; then echo "✗ app did not become healthy within ~2m — logs:" >&2; $DC logs --tail=60 char >&2; exit 1; fi
  sleep 2
done

# ── 8/8 Release smoke — read-only functional probes against the origin: the
# deployed SHA answers /api/health, the public pages render, the static assets
# the HTML references actually serve, unauth API → clean 401. Failure fails the
# deploy (rollback: GIT_SHA=previous $DC up -d --no-build char).
echo "==> 8/8 Release smoke (scripts/smoke-release.mjs)"
# Native deps the standalone trace can drop: an import inside the image is the only
# check that sees them, and recall swallowed the failure for months (no network
# needed, so a Hugging Face outage can't block a deploy).
docker exec "${PREFIX}-app" node --input-type=module -e 'await import("@huggingface/transformers")' \
  || { echo "✗ the embedding library does not load in the image (see docs/operations/vector-memory-missing-onnx-2026-10-30.md)" >&2; exit 1; }
HTTP_PORT="$(envval CHAR_HTTP_PORT)"; HTTP_PORT="${HTTP_PORT:-3000}"
node scripts/smoke-release.mjs --base "http://127.0.0.1:${HTTP_PORT}" --sha "$GIT_SHA"

# Traceability postscript (R2): local append-only deploy log + bounded image
# history (keep the newest 5 SHA tags per image; `docker rmi` refuses in-use
# images, so an active rollback target can't be pruned away).
#
# The prune is scoped to THIS env's tags. Staging and prod share one docker
# daemon on this host: an unscoped "newest 5" let five staging deploys evict
# prod's entire rollback history, leaving exactly the :<env>-previous alias.
mkdir -p "$BACKUP_DIR"
echo "$(date -u +%FT%TZ) env=${ENV_NAME} sha=${GIT_SHA} by=$(whoami)" >> "$BACKUP_DIR/deploys.log"
for img in char-app char-migrate; do
  docker images "$img" --format '{{.Tag}}' | grep -E "^${ENV_NAME}-[0-9a-f]{7,40}$" | tail -n +6 \
    | sed "s/^/${img}:/" | xargs docker rmi >/dev/null 2>&1 || true
done

# Build cache gets the same bounded-history treatment: without this it grows
# ~unbounded across deploys (hit 17GB once). A plain prune drops only cache no
# longer referenced by a build result — the active set that keeps rebuilds fast
# survives. (--reserved-space empirically frees nothing on this daemon.)
docker builder prune -f >/dev/null 2>&1 || true

echo "==> Deploy complete + healthy. env=${ENV_NAME} sha=${GIT_SHA}  (log: $BACKUP_DIR/deploys.log)  Tail: $DC logs -f char"
