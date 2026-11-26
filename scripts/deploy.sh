#!/usr/bin/env bash
# In-place production deploy with rollback to the previous immutable images.

set -euo pipefail

VERSION="${1:?missing version}"
DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/orca}"
COMPOSE="$DEPLOY_ROOT/infrastructure/docker/docker-compose.prod.yml"
PROJECT=orca-production
SLOT=production
READY_TIMEOUT="${READY_TIMEOUT:-90}"

export SLOT APP_VERSION="$VERSION"

log() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }

wait_healthy() {
  local service="$1" image="$2" container="production-$1"
  for _ in $(seq "$READY_TIMEOUT"); do
    if [ "$(docker inspect --format '{{.Config.Image}} {{.State.Health.Status}}' "$container" 2>/dev/null || true)" = "$image healthy" ]; then
      echo "  ✓ $service"
      return 0
    fi
    sleep 1
  done
  echo "::error::$container is not healthy on the expected image"
  return 1
}

PREVIOUS_API="$(docker inspect --format '{{.Config.Image}}' production-api 2>/dev/null || true)"
PREVIOUS_WORKER="$(docker inspect --format '{{.Config.Image}}' production-worker 2>/dev/null || true)"

deploy_service() {
  local service="$1" image="$2"
  docker compose -p "$PROJECT" -f "$COMPOSE" up -d --no-deps "$service" && wait_healthy "$service" "$image"
}

rollback_service() {
  local service="$1" image="$2"
  if [ -z "$image" ]; then
    echo "::error::No previous production $service image to restore."
    return 1
  fi
  log "Rolling back production $service"
  if [ "$service" = api ]; then
    export IMAGE_API="$image"
  else
    export IMAGE_WORKER="$image"
  fi
  deploy_service "$service" "$image"
}

log "Deploying production $VERSION"
docker compose -p "$PROJECT" -f "$COMPOSE" pull --quiet
if ! deploy_service worker "$IMAGE_WORKER"; then
  rollback_service worker "$PREVIOUS_WORKER"
  exit 1
fi
if ! deploy_service api "$IMAGE_API"; then
  rollback_service api "$PREVIOUS_API"
  # Keep the healthy worker available for jobs the attempted API may have published.
  exit 1
fi
docker image prune -f --filter 'dangling=true' >/dev/null || true
log "Production $VERSION is ready"
