#!/usr/bin/env bash
# Bootstrap a VPS dedicated to SmartChain. Run once as root/sudo.

set -euo pipefail

DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/smartchain}"
DEPLOY_USER="${DEPLOY_USER:-${SUDO_USER:-smartchain}}"

log() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }

[ "$(id -u)" -eq 0 ] || { echo 'Run this script with sudo/root.'; exit 1; }
id "$DEPLOY_USER" >/dev/null 2>&1 || { echo "Missing deploy user: $DEPLOY_USER"; exit 1; }
command -v docker >/dev/null 2>&1 || { echo 'Docker Engine is not installed.'; exit 1; }
docker compose version >/dev/null

DEPLOY_GROUP="$(id -gn "$DEPLOY_USER")"

log '1/5 · Directories and permissions'
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_GROUP" "$DEPLOY_ROOT"
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_GROUP" "$DEPLOY_ROOT/infrastructure" "$DEPLOY_ROOT/scripts"
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_GROUP" /var/backups/smartchain

log '2/5 · Docker networks'
for network in smartchain-edge smartchain-data smartchain-staging-data; do
  docker network inspect "$network" >/dev/null 2>&1 || docker network create "$network"
done

log '3/5 · Docker group'
if ! id -nG "$DEPLOY_USER" | tr ' ' '\n' | grep -qx docker; then
  usermod -aG docker "$DEPLOY_USER"
  echo "Re-login user $DEPLOY_USER before deploying."
fi

log '4/5 · Protected environment files'
for env_file in "$DEPLOY_ROOT/.env" "$DEPLOY_ROOT/.env.staging"; do
  if [ ! -f "$env_file" ]; then
    install -m 600 -o "$DEPLOY_USER" -g "$DEPLOY_GROUP" /dev/null "$env_file"
  else
    chmod 600 "$env_file"
    chown "$DEPLOY_USER:$DEPLOY_GROUP" "$env_file"
  fi
done

log '5/5 · Traefik route directory'
ROUTES_TEMPLATE="$DEPLOY_ROOT/infrastructure/traefik/routes.yml.template"
if [ -f "$ROUTES_TEMPLATE" ]; then
  install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_GROUP" \
    "$DEPLOY_ROOT/infrastructure/traefik/dynamic"
  chown -R "$DEPLOY_USER:$DEPLOY_GROUP" "$DEPLOY_ROOT"
else
  echo 'Infrastructure has not been synchronized yet; run bootstrap again after sync.'
fi

echo "Bootstrap complete. Fill $DEPLOY_ROOT/.env and .env.staging, then start data and Traefik."
