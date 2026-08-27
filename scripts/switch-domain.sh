#!/usr/bin/env bash

set -euo pipefail

DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/smartchain}"
COMPOSE="$DEPLOY_ROOT/infrastructure/docker/docker-compose.traefik.yml"
ROUTES_TEMPLATE="$DEPLOY_ROOT/infrastructure/traefik/routes.yml.template"
ROUTES_DIR="$DEPLOY_ROOT/infrastructure/traefik/dynamic"
ROUTES_FILE="$ROUTES_DIR/routes.yml"

# shellcheck disable=SC1090
set -a; . "$DEPLOY_ROOT/.env"; set +a
: "${SMARTCHAIN_API_HOST:?missing SMARTCHAIN_API_HOST}"
: "${SMARTCHAIN_STAGING_API_HOST:?missing SMARTCHAIN_STAGING_API_HOST}"
: "${TRAEFIK_ACME_EMAIL:?missing TRAEFIK_ACME_EMAIL}"

for host in "$SMARTCHAIN_API_HOST" "$SMARTCHAIN_STAGING_API_HOST"; do
  [[ "$host" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "Invalid hostname: $host"; exit 1; }
done

[ "$SMARTCHAIN_API_HOST" != "$SMARTCHAIN_STAGING_API_HOST" ] || {
  echo 'Production and staging hostnames must be different.'
  exit 1
}

install -d -m 750 "$ROUTES_DIR"
routes_tmp="$(mktemp "$ROUTES_DIR/routes.yml.XXXXXX")"
trap 'rm -f "$routes_tmp"' EXIT
sed \
  -e "s/__PRODUCTION_HOST__/$SMARTCHAIN_API_HOST/g" \
  -e "s/__STAGING_HOST__/$SMARTCHAIN_STAGING_API_HOST/g" \
  "$ROUTES_TEMPLATE" >"$routes_tmp"
chmod 640 "$routes_tmp"
mv "$routes_tmp" "$ROUTES_FILE"
trap - EXIT

docker compose -p smartchain-traefik -f "$COMPOSE" --env-file "$DEPLOY_ROOT/.env" up -d --wait --wait-timeout 60
docker compose -p smartchain-traefik -f "$COMPOSE" --env-file "$DEPLOY_ROOT/.env" \
  exec -T traefik traefik healthcheck --ping
printf 'Loaded domains: %s · %s\n' "$SMARTCHAIN_API_HOST" "$SMARTCHAIN_STAGING_API_HOST"
