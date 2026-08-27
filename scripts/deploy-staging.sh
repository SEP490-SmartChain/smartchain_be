#!/usr/bin/env bash

set -euo pipefail

VERSION="${1:?missing version}"
DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/smartchain}"
APP_COMPOSE="$DEPLOY_ROOT/infrastructure/docker/docker-compose.staging.yml"
DATA_COMPOSE="$DEPLOY_ROOT/infrastructure/docker/docker-compose.staging-data.yml"
ENV_FILE="$DEPLOY_ROOT/.env.staging"
READY_TIMEOUT="${READY_TIMEOUT:-90}"

test -s "$ENV_FILE" || { echo "Missing or empty $ENV_FILE"; exit 1; }
docker network inspect smartchain-staging-data >/dev/null 2>&1 || docker network create smartchain-staging-data
docker compose -p smartchain-staging-data -f "$DATA_COMPOSE" --env-file "$ENV_FILE" up -d --wait --wait-timeout 90
docker compose -p smartchain-staging -f "$APP_COMPOSE" --env-file "$ENV_FILE" pull --quiet
APP_VERSION="$VERSION" docker compose -p smartchain-staging -f "$APP_COMPOSE" --env-file "$ENV_FILE" up -d --remove-orphans

for service in api worker mock3pl; do
  ok=0
  for _ in $(seq "$READY_TIMEOUT"); do
    if [ "$(docker inspect --format '{{.State.Health.Status}}' "staging-${service}" 2>/dev/null || true)" = healthy ]; then
      ok=1
      break
    fi
    sleep 1
  done
  if [ "$ok" -ne 1 ]; then
    docker logs --tail 100 "staging-${service}" 2>/dev/null || true
    echo "Staging $service is not healthy."
    exit 1
  fi
done

echo "Staging $VERSION is ready."
