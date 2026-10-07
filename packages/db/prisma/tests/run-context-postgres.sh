#!/bin/sh
# Host-side Prisma tests against a newly created loopback-only PostgreSQL DB.
# Serialize fixture mutations across projects and Jest files; do not share test state concurrently.
set -eu
repo=$(CDPATH='' cd -- "$(dirname -- "$0")/../../../.." && pwd)
cd "$repo"
image=${ORCA_DB_TEST_IMAGE:-postgres:16-alpine}
case "$image" in
  postgres:15-alpine|postgres:16-alpine) ;;
  *) echo 'Use postgres:15-alpine or postgres:16-alpine.' >&2; exit 1 ;;
esac

container=$(docker run --detach --publish 127.0.0.1::5432 \
  --env POSTGRES_DB=orca_context_test --env POSTGRES_PASSWORD=orca-test-only \
  "$image")
trap 'docker rm --force "$container" >/dev/null' EXIT
attempt=0
until docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d orca_context_test >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then docker logs "$container"; exit 1; fi
  sleep 1
done

# Stream synthetic fixtures only; no host bind mount, .env or existing DB URL.
tar -cf - packages/db/prisma/migrations packages/db/prisma/tests scripts/sql | \
  docker exec --interactive "$container" sh -c 'mkdir /repo; tar -xf - -C /repo'
docker exec --interactive "$container" sh <<'SETUP'
set -eu
export PGUSER=postgres PGDATABASE=orca_context_test PGHOST=127.0.0.1 PGPASSWORD=orca-test-only
for migration in /repo/packages/db/prisma/migrations/*/migration.sql; do
  psql -X -q -v ON_ERROR_STOP=1 -f "$migration" >/tmp/migration.log 2>&1 || { cat /tmp/migration.log; exit 1; }
done
psql -X -q -v ON_ERROR_STOP=1 -f /repo/scripts/sql/00-rls-bootstrap.sql >/tmp/bootstrap.log 2>&1 || { cat /tmp/bootstrap.log; exit 1; }
psql -X -q -v ON_ERROR_STOP=1 -f /repo/packages/db/prisma/tests/orca-invariants.sql >/tmp/fixtures.log 2>&1 || { cat /tmp/fixtures.log; exit 1; }
psql -X -q -v ON_ERROR_STOP=1 -f /repo/packages/db/prisma/tests/sprint3-fixtures.sql >/tmp/sprint3-fixtures.log 2>&1 || { cat /tmp/sprint3-fixtures.log; exit 1; }
psql -X -q -v ON_ERROR_STOP=1 -f /repo/packages/db/prisma/tests/warehouse-operations.sql >/tmp/warehouse.log 2>&1 || { cat /tmp/warehouse.log; exit 1; }
psql -X -q -v ON_ERROR_STOP=1 -c "ALTER ROLE app_user PASSWORD 'orca-test-only';"
SETUP
port=$(docker port "$container" 5432/tcp | sed -n 's/^127\.0\.0\.1://p')
test_url="postgresql://app_user:orca-test-only@127.0.0.1:$port/orca_context_test"
env DATABASE_URL="$test_url" DIRECT_DATABASE_URL="$test_url" \
  ORCA_DB_TEST_OWNER_URL="postgresql://postgres:orca-test-only@127.0.0.1:$port/orca_context_test" ORCA_DB_TEST_APP_URL="$test_url" npm exec nx -- run-many -t test --projects=db,catalog,inventory,platform,iam --skipNxCache --parallel=1 --runInBand
