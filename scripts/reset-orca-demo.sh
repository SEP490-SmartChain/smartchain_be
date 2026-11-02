#!/usr/bin/env bash
# Recreate only the dedicated, labelled disposable ORCA demo container.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
container=orca-sprint3-demo
label=orca.sprint3.disposable
if docker container inspect "$container" >/dev/null 2>&1; then
  if [ "$(docker container inspect --format '{{ index .Config.Labels "orca.sprint3.disposable" }}' "$container")" != 1 ]; then
    echo 'Refusing to replace a container not owned by the ORCA demo reset command.' >&2
    exit 1
  fi
  docker container rm -f "$container" >/dev/null
fi
docker run -d --name "$container" --label "$label=1" \
  --publish "127.0.0.1:${ORCA_DEMO_PORT:-55432}:5432" \
  --mount type=tmpfs,destination=/var/lib/postgresql/data \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=orca_demo_local_only \
  -e POSTGRES_DB=orca_demo_test -v "$ROOT:/repo:ro" postgres:16-alpine >/dev/null
ready=0
for attempt in {1..60}; do
  if docker exec "$container" pg_isready -U postgres -d orca_demo_test >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [ "$ready" != 1 ]; then
  echo 'Disposable demo PostgreSQL did not become ready.' >&2
  exit 1
fi
# Never load DATABASE_URL or DIRECT_DATABASE_URL from the project .env.
export DATABASE_URL="postgresql://postgres:orca_demo_local_only@127.0.0.1:${ORCA_DEMO_PORT:-55432}/orca_demo_test"
export DIRECT_DATABASE_URL="$DATABASE_URL"
# Historical migrations grant functions to app_user before the RLS bootstrap.
docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_demo_test \
  -c "CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;"
node_modules/.bin/prisma migrate deploy --schema packages/db/prisma/schema.prisma
docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_demo_test \
  -c "COMMENT ON DATABASE orca_demo_test IS 'orca:sprint3:disposable'"
docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_demo_test \
  -f /repo/scripts/sql/00-rls-bootstrap.sql >/dev/null
docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_demo_test \
  -c "ALTER ROLE app_user WITH LOGIN PASSWORD 'app_password'"
docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_demo_test \
  -c "ALTER ROLE orca_worker_app WITH LOGIN PASSWORD 'change_me_local_only'"
docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_demo_test \
  -f /repo/scripts/sql/15-orca-demo.sql
docker exec "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_demo_test \
  -f /repo/packages/db/prisma/tests/orca-demo.sql
cat <<EOF
ORCA demo is ready (container $container; data is disposable).
DATABASE_URL=postgresql://app_user:app_password@127.0.0.1:${ORCA_DEMO_PORT:-55432}/orca_demo_test
WORKER_DATABASE_URL=postgresql://orca_worker_app:change_me_local_only@127.0.0.1:${ORCA_DEMO_PORT:-55432}/orca_demo_test
Demo password: Demo@123456. Accounts and n8n setup: docs/ORCA-SPRINT3.md
EOF
