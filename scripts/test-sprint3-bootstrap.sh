#!/bin/sh
# Only for the disposable, explicitly named Sprint 3 test database.
set -eu
[ "${POSTGRES_DB:-}" = "orca_sprint3_test" ] || { echo 'Dedicated test database required' >&2; exit 1; }
for migration in /repo/packages/db/prisma/migrations/2026*/migration.sql; do
  case "$migration" in
    */20261007010000_fanout_webhook_delivery/migration.sql)
      psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_sprint3_test -q -f /repo/scripts/sql/00-rls-bootstrap.sql >/tmp/orca-bootstrap.log 2>&1 || { cat /tmp/orca-bootstrap.log; exit 1; } ;;
  esac
  psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_sprint3_test -q -f "$migration" >/tmp/orca-migration.log 2>&1 || { cat /tmp/orca-migration.log; exit 1; }
done
psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_sprint3_test -q -f /repo/scripts/sql/00-rls-bootstrap.sql >/tmp/orca-bootstrap.log 2>&1 || { cat /tmp/orca-bootstrap.log; exit 1; }
psql -X -v ON_ERROR_STOP=1 -U postgres -d orca_sprint3_test -q -c "ALTER ROLE app_user WITH LOGIN PASSWORD 'change_me_local_only'; ALTER ROLE orca_worker_app WITH LOGIN PASSWORD 'change_me_local_only';"
echo 'Sprint 3 disposable test database ready'
