#!/usr/bin/env bash

set -euo pipefail

DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/orca}"
COMPOSE="$DEPLOY_ROOT/infrastructure/docker/docker-compose.traefik.yml"
PGADMIN_COMPOSE="$DEPLOY_ROOT/infrastructure/docker/docker-compose.pgadmin.yml"
ROUTES_TEMPLATE="$DEPLOY_ROOT/infrastructure/traefik/routes.yml.template"
ROUTES_DIR="$DEPLOY_ROOT/infrastructure/traefik/dynamic"
ROUTES_FILE="$ROUTES_DIR/routes.yml"

# shellcheck disable=SC1090
set -a; . "$DEPLOY_ROOT/.env"; set +a
: "${orca_API_HOST:?missing orca_API_HOST}"
: "${N8N_HOST:?missing N8N_HOST}"
: "${TRAEFIK_ACME_EMAIL:?missing TRAEFIK_ACME_EMAIL}"

for hostname in "$orca_API_HOST" "$N8N_HOST"; do
  [[ "$hostname" =~ ^[A-Za-z0-9.-]+$ ]] || {
    echo "Invalid hostname: $hostname"
    exit 1
  }
done

pgadmin_host="$(printf '%s' "${PGADMIN_HOST:-}" | LC_ALL=C tr 'A-Z' 'a-z')"
pgadmin_route_args=()
if [ -n "$pgadmin_host" ]; then
  dns_hostname='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
  if [[ ! "$pgadmin_host" =~ $dns_hostname || ${#pgadmin_host} -gt 253 ]]; then
    echo 'PGADMIN_HOST must be a valid DNS hostname.' >&2
    exit 1
  fi
  for hostname in "$orca_API_HOST" "$N8N_HOST"; do
    existing_host="$(printf '%s' "${hostname%.}" | LC_ALL=C tr 'A-Z' 'a-z')"
    if [ "$pgadmin_host" = "$existing_host" ]; then
      echo 'PGADMIN_HOST must differ from the API and n8n hostnames.' >&2
      exit 1
    fi
  done
  : "${POSTGRES_USER:?missing POSTGRES_USER}" "${POSTGRES_PASSWORD:?missing POSTGRES_PASSWORD}"
  docker compose -p orca-pgadmin -f "$PGADMIN_COMPOSE" --env-file "$DEPLOY_ROOT/.env" \
    up -d --wait --wait-timeout 120
  pgadmin_route_args=(-e "s/__PGADMIN_HOST__/$pgadmin_host/g")
else
  pgadmin_route_args=(-e '/^[[:space:]]*# BEGIN PGADMIN$/,/^[[:space:]]*# END PGADMIN$/d')
fi

install -d -m 750 "$ROUTES_DIR"
routes_tmp="$(mktemp "$ROUTES_DIR/routes.yml.XXXXXX")"
trap 'rm -f "$routes_tmp"' EXIT
sed \
  -e "s/__PRODUCTION_HOST__/$orca_API_HOST/g" \
  -e "s/__N8N_HOST__/$N8N_HOST/g" \
  "${pgadmin_route_args[@]}" \
  "$ROUTES_TEMPLATE" >"$routes_tmp"
chmod 640 "$routes_tmp"
mv "$routes_tmp" "$ROUTES_FILE"
trap - EXIT

docker compose -p orca-traefik -f "$COMPOSE" --env-file "$DEPLOY_ROOT/.env" up -d --wait --wait-timeout 60
docker compose -p orca-traefik -f "$COMPOSE" --env-file "$DEPLOY_ROOT/.env" \
  exec -T traefik traefik healthcheck --ping
printf 'Loaded production domains: API=%s n8n=%s\n' "$orca_API_HOST" "$N8N_HOST"
