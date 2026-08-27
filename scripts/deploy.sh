#!/usr/bin/env bash
# In-place production deploy with rollback to the previous immutable images.

set -euo pipefail

VERSION="${1:?missing version}"
DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/smartchain}"
COMPOSE="$DEPLOY_ROOT/infrastructure/docker/docker-compose.prod.yml"
PROJECT=smartchain-production
SLOT=production
READY_TIMEOUT="${READY_TIMEOUT:-90}"

export SLOT APP_VERSION="$VERSION"

log() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }

wait_healthy() {
  local service container ok
  for service in api worker; do
    container="production-${service}"
    ok=0
    for _ in $(seq "$READY_TIMEOUT"); do
      if [ "$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || true)" = healthy ]; then
        ok=1
        break
      fi
      sleep 1
    done
    if [ "$ok" -ne 1 ]; then
      echo "::error::$container is not healthy"
      docker logs --tail 100 "$container" 2>/dev/null || true
      return 1
    fi
    echo "  ✓ $service"
  done
}

PREVIOUS_API="$(docker inspect --format '{{.Config.Image}}' production-api 2>/dev/null || true)"
PREVIOUS_WORKER="$(docker inspect --format '{{.Config.Image}}' production-worker 2>/dev/null || true)"

rollback() {
  if [ -z "$PREVIOUS_API" ] || [ -z "$PREVIOUS_WORKER" ]; then
    echo '::error::First production deploy has no previous images to restore.'
    return
  fi
  log 'Rolling back previous production images'
  export IMAGE_API="$PREVIOUS_API" IMAGE_WORKER="$PREVIOUS_WORKER"
  docker compose -p "$PROJECT" -f "$COMPOSE" up -d --remove-orphans
  wait_healthy
}

log "Deploying production $VERSION"
docker compose -p "$PROJECT" -f "$COMPOSE" pull --quiet
if ! docker compose -p "$PROJECT" -f "$COMPOSE" up -d --remove-orphans; then
  rollback
  exit 1
fi
if ! wait_healthy; then
  rollback
  exit 1
fi
docker image prune -f --filter 'dangling=true' >/dev/null || true
log "Production $VERSION is ready"
