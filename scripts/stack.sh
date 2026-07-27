#!/usr/bin/env bash
# The registry of compose stacks on this host (proposal §7.1): ONE place answers
# "what runs here?". Each stack has its own compose file, project name, env
# file, and backup scope; stacks never reach into each other's containers.
#
#   scripts/stack.sh list
#   scripts/stack.sh <ps|logs|up|down|backup> <stack> [env-file]
#
# Stacks:
#   app        docker-compose.prod.yml       — deploys ONLY via scripts/deploy.sh (gated)
#   langfuse   docker-compose.langfuse.yml   — derived trace mirror (app DB is source of truth)
#   glitchtip  docker-compose.glitchtip.yml  — error monitoring overlay (deployment.md §8)
#
# A future monitoring stack (Prometheus/Grafana) joins as one more case below —
# zero changes to the deploy pipeline.
set -euo pipefail

CMD="${1:-list}"
STACK="${2:-}"
BACKUP_DIR="${BACKUP_DIR:-backups}"

if [ "$CMD" = "list" ]; then
  cat <<'EOF'
stack      compose file                   project         lifecycle
app        docker-compose.prod.yml        char            scripts/deploy.sh (gated) — up/down here refused
langfuse   docker-compose.langfuse.yml    char-langfuse   npm run langfuse:up/down; stack.sh backup langfuse
glitchtip  docker-compose.glitchtip.yml   char            deployment.md §8 (overlay of the app stack)
EOF
  exit 0
fi

[ -n "$STACK" ] || { echo "usage: stack.sh list | stack.sh <ps|logs|up|down|backup> <stack> [env-file]" >&2; exit 1; }

case "$STACK" in
  app)
    DC=(docker compose -f docker-compose.prod.yml -p char)
    ;;
  langfuse)
    ENV_FILE="${3:-.env.langfuse.local}"
    DC=(docker compose -p char-langfuse --env-file "$ENV_FILE" -f docker-compose.langfuse.yml)
    ;;
  glitchtip)
    ENV_FILE="${3:-.env.production}"
    DC=(docker compose --env-file "$ENV_FILE" -f docker-compose.prod.yml -f docker-compose.glitchtip.yml -p char)
    ;;
  *)
    echo "✗ unknown stack: $STACK (run: stack.sh list)" >&2
    exit 1
    ;;
esac

case "$CMD" in
  ps)   "${DC[@]}" ps ;;
  logs) "${DC[@]}" logs -f --tail=50 ;;
  up|down)
    if [ "$STACK" = "app" ]; then
      # The single-deploy-path rule: the app stack is only ever brought up by the
      # gated deploy (check:env → backup → migrate → health). Refuse the bypass.
      echo "✗ the app stack deploys via ./scripts/deploy.sh (gated) — not stack.sh" >&2
      exit 1
    fi
    if [ "$CMD" = "up" ]; then "${DC[@]}" up -d; else "${DC[@]}" down; fi
    ;;
  backup)
    ts="$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$BACKUP_DIR"
    case "$STACK" in
      app)
        bash "$(dirname "$0")/backup.sh" --tag manual
        ;;
      langfuse)
        # Three stores: its Postgres (pg_dump, consistent), ClickHouse + MinIO
        # (volume tars). Langfuse holds DERIVED traces (the app DB is the source
        # of truth), so crash-consistent volume copies are an accepted ceiling —
        # for a guaranteed-consistent copy, `stack.sh down langfuse` first.
        # ponytail: crash-consistent tars; upgrade to native CH BACKUP if Langfuse ever becomes source-of-truth
        docker exec char-langfuse-postgres-1 pg_dump -Fc -U "${LANGFUSE_PG_USER:-postgres}" "${LANGFUSE_PG_DB:-postgres}" \
          > "$BACKUP_DIR/langfuse-pg-$ts.dump"
        for vol in langfuse_clickhouse_data langfuse_minio_data; do
          docker run --rm -v "char-langfuse_${vol}:/src:ro" -v "$PWD/$BACKUP_DIR:/out" alpine \
            tar czf "/out/langfuse-${vol#langfuse_}-$ts.tar.gz" -C /src .
        done
        echo "done: $BACKUP_DIR/langfuse-{pg,clickhouse_data,minio_data}-$ts.*"
        ;;
      *)
        echo "✗ no backup scope defined for stack: $STACK" >&2
        exit 1
        ;;
    esac
    ;;
  *)
    echo "✗ unknown command: $CMD (list|ps|logs|up|down|backup)" >&2
    exit 1
    ;;
esac
