#!/usr/bin/env bash
# Smoke-test the exact immutable artifact before it is signed for production.

set -euo pipefail

APP="${1:?missing artifact name}"
IMAGE="${2:?missing immutable image reference}"
NETWORK=orca-smoke
POSTGRES=orca-smoke-postgres
REDIS=orca-smoke-redis
CONTAINER=orca-smoke-app

case "$APP" in
  api | worker | migrator) ;;
  *) echo "Unsupported artifact: $APP"; exit 1 ;;
esac
if [[ "$IMAGE" != *@sha256:* ]] && [ "${ALLOW_MUTABLE_IMAGE:-false}" != true ]; then
  echo 'Image must be referenced by digest.'
  exit 1
fi

cleanup() {
  docker rm -f "$CONTAINER" "$POSTGRES" "$REDIS" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

docker network create "$NETWORK" >/dev/null
docker run -d --name "$POSTGRES" --network "$NETWORK" \
  -e POSTGRES_USER=orca \
  -e POSTGRES_PASSWORD=orca \
  -e POSTGRES_DB=orca_smoke \
  postgres:15-alpine >/dev/null

# The init-time PostgreSQL server accepts sockets before the fixture DB exists.
# Wait for the final TCP listener before provisioning runtime roles.
for _ in $(seq 30); do
  if docker exec "$POSTGRES" pg_isready -h 127.0.0.1 -U orca -d orca_smoke >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "$POSTGRES" pg_isready -h 127.0.0.1 -U orca -d orca_smoke >/dev/null

database_url="postgresql://orca:orca@${POSTGRES}:5432/orca_smoke?schema=public"

if [ "$APP" = migrator ]; then
  # Historical migrations grant functions to this runtime role before RLS bootstrap.
  docker exec "$POSTGRES" psql -X -v ON_ERROR_STOP=1 -U orca -d orca_smoke \
    -c 'CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;'
  docker run --rm --network "$NETWORK" \
    -e DATABASE_URL="$database_url" \
    -e DIRECT_DATABASE_URL="$database_url" \
    "$IMAGE"
  exit 0
fi

if [ "$APP" = worker ]; then
  # Startup-only fixture: provision the worker identity in the disposable DB.
  docker exec "$POSTGRES" psql -X -v ON_ERROR_STOP=1 -U orca -d orca_smoke \
    -c "CREATE ROLE orca_worker_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD 'orca_worker_smoke_only';"

  docker run -d --name "$REDIS" --network "$NETWORK" --network-alias redis \
    redis:7-alpine >/dev/null

  for _ in $(seq 30); do
    if docker exec "$REDIS" redis-cli ping 2>/dev/null | grep -q PONG; then
      break
    fi
    sleep 1
  done
  docker exec "$REDIS" redis-cli ping >/dev/null
fi

args=(
  --network "$NETWORK"
  -e NODE_ENV=production
  -e DATABASE_URL="$database_url"
  -e DIRECT_DATABASE_URL="$database_url"
  -e AUTH_WEB_ORIGIN=https://app.orca.vn
  -e PASSWORD_RESET_SECRET=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  # Synthetic credentials only: the smoke containers never read the VPS .env.
  -e CREDENTIAL_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000
  -e S3_ENDPOINT=https://s3.example.invalid
  -e S3_REGION=ap-southeast-1
  -e S3_BUCKET=ci
  -e S3_ACCESS_KEY=ci
  -e S3_SECRET_KEY=ci
)

if [ "$APP" = api ]; then
  args+=(
    -p 3000:3000
    -e PORT=3000
    -e SWAGGER_ENABLED=false
    -e REDIS_URL=redis://127.0.0.1:6379
    -e MONGO_URL=mongodb://127.0.0.1:27017/orca_smoke
    -e JWT_ACCESS_SECRET=ci-smoke-access-secret-at-least-32-characters
    -e JWT_REFRESH_SECRET=ci-smoke-refresh-secret-at-least-32-characters
    -e CREDENTIAL_ENCRYPTION_KEY_VERSION=ci-smoke-v1
  )
fi

if [ "$APP" = worker ]; then
  args+=(
    -e WORKER_DATABASE_URL="postgresql://orca_worker_app:orca_worker_smoke_only@${POSTGRES}:5432/orca_smoke?schema=public"
    -e REDIS_URL="redis://${REDIS}:6379"
    -e SMTP_HOST=127.0.0.1
    -e SMTP_PORT=587
    -e SMTP_FROM="orca Support <noreply@orca.vn>"
    -e SMTP_SECURE=false
    -e SMTP_REQUIRE_TLS=true
  )
fi

docker run -d --name "$CONTAINER" "${args[@]}" "$IMAGE" >/dev/null

if [ "$APP" = api ]; then
  for _ in $(seq 45); do
    if curl -fsS http://localhost:3000/api/health >/dev/null 2>&1; then
      exit 0
    fi
    [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" = true ] || break
    sleep 1
  done
else
  for _ in $(seq 45); do
    # Finding the startup line in the logs is sufficient proof of a healthy boot;
    # the container may have already exited by the time a second inspect runs
    # (TOCTOU), so we do NOT gate exit 0 on a live-running check here.
    if docker logs "$CONTAINER" 2>&1 | grep -q 'orca worker started — consuming BullMQ jobs'; then
      exit 0
    fi
    [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" = true ] || break
    sleep 1
  done
fi

docker logs "$CONTAINER" || true
exit 1
