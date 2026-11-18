#!/bin/sh
# Host-side Prisma tests against a newly created loopback-only PostgreSQL DB.
# Serialize fixture mutations across projects and Jest files; do not share test state concurrently.
set -eu
release=false
case "${1:-}" in
  '') ;;
  --release) release=true ;;
  *) echo 'Usage: run-context-postgres.sh [--release]' >&2; exit 1 ;;
esac
repo=$(CDPATH='' cd -- "$(dirname -- "$0")/../../../.." && pwd)
cd "$repo"
image=${ORCA_DB_TEST_IMAGE:-postgres:16-alpine}
case "$image" in
  postgres:15-alpine|postgres:16-alpine) ;;
  *) echo 'Use postgres:15-alpine or postgres:16-alpine.' >&2; exit 1 ;;
esac

container=$(docker run --detach --memory=768m --memory-swap=768m --cpus=1 \
  --publish 127.0.0.1::5432 \
  --env POSTGRES_DB=orca_test --env POSTGRES_PASSWORD=orca-test-only \
  "$image")
redis_container=''
cleanup() {
  if [ -n "$redis_container" ]; then docker rm --force "$redis_container" >/dev/null; fi
  docker rm --force "$container" >/dev/null
}
trap cleanup EXIT
attempt=0
until docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d orca_test >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then docker logs "$container"; exit 1; fi
  sleep 1
done

# Stream synthetic fixtures only; no host bind mount, .env or existing DB URL.
tar -cf - packages/db/prisma/migrations packages/db/prisma/tests scripts/sql | \
  docker exec --interactive "$container" sh -c 'mkdir /repo; tar -xf - -C /repo'
docker exec --interactive "$container" sh <<'SETUP'
set -eu
export PGUSER=postgres PGDATABASE=orca_test PGHOST=127.0.0.1 PGPASSWORD=orca-test-only
# Historical migrations grant functions to app_user before the RLS bootstrap.
psql -X -q -v ON_ERROR_STOP=1 -d postgres -c 'CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;'
for migration in /repo/packages/db/prisma/migrations/*/migration.sql; do
  psql -X -q -v ON_ERROR_STOP=1 -f "$migration" >/tmp/migration.log 2>&1 || { cat /tmp/migration.log; exit 1; }
done
SETUP
port=$(docker port "$container" 5432/tcp | sed -n 's/^127\.0\.0\.1://p')
owner_url="postgresql://postgres:orca-test-only@127.0.0.1:$port/orca_test"
# Match CI: provision the restricted role after migrations, then bootstrap RLS.
env DATABASE_URL="$owner_url" DIRECT_DATABASE_URL="$owner_url" node scripts/provision-rls-test-role.mjs
docker exec --interactive "$container" sh <<'SETUP'
set -eu
export PGUSER=postgres PGDATABASE=orca_test PGHOST=127.0.0.1 PGPASSWORD=orca-test-only
psql -X -q -v ON_ERROR_STOP=1 -f /repo/scripts/sql/00-rls-bootstrap.sql >/tmp/bootstrap.log 2>&1 || { cat /tmp/bootstrap.log; exit 1; }
psql -X -q -v ON_ERROR_STOP=1 -f /repo/packages/db/prisma/tests/orca-invariants.sql >/tmp/fixtures.log 2>&1 || { cat /tmp/fixtures.log; exit 1; }
psql -X -q -v ON_ERROR_STOP=1 -f /repo/packages/db/prisma/tests/sprint3-fixtures.sql >/tmp/sprint3-fixtures.log 2>&1 || { cat /tmp/sprint3-fixtures.log; exit 1; }
psql -X -q -v ON_ERROR_STOP=1 -f /repo/packages/db/prisma/tests/warehouse-operations.sql >/tmp/warehouse.log 2>&1 || { cat /tmp/warehouse.log; exit 1; }
psql -X -q -v ON_ERROR_STOP=1 -f /repo/packages/db/prisma/tests/warehouse-ci-regressions.sql >/tmp/warehouse-ci.log 2>&1 || { cat /tmp/warehouse-ci.log; exit 1; }
sed -n '/NOTICE:  PASS:/p' /tmp/warehouse-ci.log
psql -X -q -v ON_ERROR_STOP=1 -c "ALTER ROLE app_user PASSWORD 'orca-test-only';"
SETUP
test_url="postgresql://orca_app:orca_app@127.0.0.1:$port/orca_test"
worker_url="postgresql://orca_worker_app:orca_worker_ci_test_only@127.0.0.1:$port/orca_test"
# TTL acceptance requires its own disposable Redis, never the project instance.
# If 16379 is occupied, Docker fails rather than reusing or flushing another service.
redis_container=$(docker run --detach --memory=128m --memory-swap=128m --cpus=1 \
  --publish 127.0.0.1:16379:6379 redis:7-alpine redis-server --save '' --appendonly no)
attempt=0
until docker exec "$redis_container" redis-cli ping >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then docker logs "$redis_container"; exit 1; fi
  sleep 1
done
export ORCA_DISPOSABLE_DB=1 \
  DATABASE_URL="$test_url" DIRECT_DATABASE_URL="$test_url" \
  ORCA_DB_TEST_OWNER_URL="$owner_url" ORCA_DB_TEST_APP_URL="$test_url" \
  AUTH_TEST_OWNER_URL="$owner_url" AUTH_TEST_APP_URL="$test_url" \
  CATALOG_TEST_OWNER_URL="$owner_url" CATALOG_TEST_APP_URL="$test_url" \
  INVENTORY_TEST_OWNER_URL="$owner_url" INVENTORY_TEST_APP_URL="$test_url" \
  INVENTORY_TEST_WORKER_URL="$worker_url" INVENTORY_TEST_REDIS_PORT=16379
npm exec nx -- run-many -t test --projects=db,catalog,inventory,platform,iam --skipNxCache --parallel=1 --runInBand
# Exercise the separate CI integration targets as well as suites in the unit target.
npm exec nx -- run-many -t integration --projects=catalog,inventory --parallel=1
npm exec nx -- run iam:integration --testPathPatterns=prisma-api-key --testPathPatterns=tenant-management --testPathPatterns=prisma-staff-account --testPathPatterns=worker-privileges
# The IAM privilege suite disables its temporary worker login during teardown.
env DATABASE_URL="$owner_url" DIRECT_DATABASE_URL="$owner_url" node scripts/provision-rls-test-role.mjs
# Cross-package receipt/carton billing uses only the disposable URLs above.
npm exec nx -- run api:test --testPathPatterns=receipt-carton.integration --runInBand --skipNxCache --passWithNoTests=false

if [ "$release" = true ]; then
  npm exec nx -- run rules:integration
  e2e_port=$(node -e 'const server = require("node:net").createServer(); server.listen(0, "127.0.0.1", () => { console.log(server.address().port); server.close(); });')
  env NODE_ENV=development CI=true HOST=127.0.0.1 PORT="$e2e_port" \
    DATABASE_URL="$owner_url" DIRECT_DATABASE_URL="$owner_url" WORKER_DATABASE_URL="$worker_url" \
    REDIS_URL=redis://127.0.0.1:16379 DOTENV_CONFIG_PATH=/dev/null ORCA_E2E_ISOLATED=1 \
    npm exec nx -- run api-e2e:e2e --parallel=1
fi
