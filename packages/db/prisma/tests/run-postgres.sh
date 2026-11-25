#!/bin/sh
# Run only in a disposable postgres:15/16-alpine container, with the repo read-only.
set -eu
if [ "${ORCA_DISPOSABLE_DB:-}" != "1" ] || ! command -v su-exec >/dev/null 2>&1; then
  echo 'Run this script in the documented disposable PostgreSQL container.' >&2
  exit 1
fi
repo=/repo
pgdata=/tmp/orca-postgres-data
mkdir -p "$pgdata" /tmp/orca-postgres-socket
chown -R postgres:postgres "$pgdata" /tmp/orca-postgres-socket
su-exec postgres initdb -D "$pgdata" -A trust >/tmp/orca-init.log
su-exec postgres pg_ctl -D "$pgdata" -l /tmp/orca-postgres.log -o "-k /tmp/orca-postgres-socket -c listen_addresses='' -c max_connections=160" -w start >/dev/null
trap 'su-exec postgres pg_ctl -D "$pgdata" -m immediate -w stop >/dev/null' EXIT
export PGHOST=/tmp/orca-postgres-socket PGUSER=postgres
# Historical migrations grant functions to this principal before RLS bootstrap.
psql -X -v ON_ERROR_STOP=1 -q -d postgres -c 'CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;'
migrations="$repo/packages/db/prisma/migrations"
for db in orca_fresh orca_upgrade; do
  createdb "$db"
  for migration in "$migrations"/[0-9]*/migration.sql; do
    version=${migration%/migration.sql}
    version=${version##*/}
    version=${version%%_*}
    [ "$version" -lt 20261000000000 ] || continue
    psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$migration" >/tmp/orca-migration.log 2>&1 || { cat /tmp/orca-migration.log; exit 1; }
  done
  if [ "$db" = orca_upgrade ]; then
    psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$repo/scripts/sql/10-demo-account.sql" >/tmp/orca-seed.log 2>&1 || { cat /tmp/orca-seed.log; exit 1; }
    psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$repo/scripts/sql/13-demo-inventory-reservations.sql" >/tmp/orca-seed.log 2>&1 || { cat /tmp/orca-seed.log; exit 1; }
  fi
  for migration in "$migrations"/[0-9]*/migration.sql; do
    version=${migration%/migration.sql}
    version=${version##*/}
    version=${version%%_*}
    [ "$version" -ge 20261000000000 ] || continue
    psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$migration" >/tmp/orca-migration.log 2>&1 || { echo "$migration"; cat /tmp/orca-migration.log; exit 1; }
  done
  echo "PASS: migration replay $db"
  psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$repo/packages/db/prisma/tests/on-demand-payout-operation.sql"
  psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$repo/packages/db/prisma/tests/failed-return-session-principal.sql"
done
sh "$repo/packages/db/prisma/tests/run-order-intake-upgrade.sh"
psql -X -v ON_ERROR_STOP=1 -q -d orca_upgrade -f "$repo/packages/db/prisma/tests/legacy-preservation.sql"
# Match CI: provision the alternate restricted API role only after migrations.
psql -X -v ON_ERROR_STOP=1 -q -d postgres -c 'CREATE ROLE orca_app NOLOGIN NOSUPERUSER NOBYPASSRLS;'
psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/scripts/sql/00-rls-bootstrap.sql" >/tmp/orca-bootstrap.log 2>&1 || { cat /tmp/orca-bootstrap.log; exit 1; }
# SS-985: bootstrap is idempotent and must preserve restrictive ORCA policies.
psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/scripts/sql/00-rls-bootstrap.sql" >/tmp/orca-bootstrap.log 2>&1 || { cat /tmp/orca-bootstrap.log; exit 1; }
psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/allocation-application-grants.sql"
psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -c "ALTER ROLE app_user WITH LOGIN PASSWORD 'app_password';"
psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -c "ALTER ROLE orca_worker_app WITH LOGIN PASSWORD 'change_me_local_only';"
if [ -f "$repo/packages/db/prisma/tests/orca-invariants.sql" ]; then
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/orca-invariants.sql" >/tmp/orca-invariants.log 2>&1 || { cat /tmp/orca-invariants.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-invariants.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/managed-order-sheets.sql" >/tmp/orca-managed-sheets.log 2>&1 || { cat /tmp/orca-managed-sheets.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-managed-sheets.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/two-scope-rls.sql" >/tmp/orca-two-scope.log 2>&1 || { cat /tmp/orca-two-scope.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-two-scope.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/order-idempotency-rls.sql" >/tmp/orca-order-idempotency.log 2>&1 || { cat /tmp/orca-order-idempotency.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-order-idempotency.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/commercial-signing.sql" >/tmp/orca-commercial.log 2>&1 || { cat /tmp/orca-commercial.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-commercial.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/demo-onboarding-payment.sql" >/tmp/orca-demo-payment.log 2>&1 || { cat /tmp/orca-demo-payment.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-demo-payment.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/shipping-and-provenance.sql" >/tmp/orca-shipping.log 2>&1 || { cat /tmp/orca-shipping.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-shipping.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/platform-staff-assignment.sql" >/tmp/orca-staff.log 2>&1 || { cat /tmp/orca-staff.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-staff.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/platform-profile.sql" >/tmp/orca-profile.log 2>&1 || { cat /tmp/orca-profile.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-profile.log
  sh "$repo/packages/db/prisma/tests/concurrency.sh"
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/sprint4-tariffs.sql" >/tmp/orca-sprint4.log 2>&1 || { cat /tmp/orca-sprint4.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-sprint4.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/sprint5-dispatch.sql" >/tmp/orca-sprint5.log 2>&1 || { cat /tmp/orca-sprint5.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-sprint5.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/carrier-charged-freight.sql" >/tmp/orca-charged-freight.log 2>&1 || { cat /tmp/orca-charged-freight.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-charged-freight.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1266-carrier-tracking.sql" >/tmp/orca-ss-1266-tracking.log 2>&1 || { cat /tmp/orca-ss-1266-tracking.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1266-tracking.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1318-sepay-webhook.sql" >/tmp/orca-ss-1318-sepay.log 2>&1 || { cat /tmp/orca-ss-1318-sepay.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1318-sepay.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1315-waybill-cancel.sql" >/tmp/orca-ss-1315-cancel.log 2>&1 || { cat /tmp/orca-ss-1315-cancel.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1315-cancel.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1307-reverse-waybill-cancel.sql" >/tmp/orca-ss-1307-cancel.log 2>&1 || { cat /tmp/orca-ss-1307-cancel.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1307-cancel.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1288-settlement-streaming.sql" >/tmp/orca-ss-1288-streaming.log 2>&1 || { cat /tmp/orca-ss-1288-streaming.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1288-streaming.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1288-settlement-review.sql" >/tmp/orca-ss-1288-review.log 2>&1 || { cat /tmp/orca-ss-1288-review.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1288-review.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/reconciliation-booked-cost.sql" >/tmp/orca-recon-booked-cost.log 2>&1 || { cat /tmp/orca-recon-booked-cost.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-recon-booked-cost.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/recon-remittance-verification.sql" >/tmp/orca-recon-funding.log 2>&1 || { cat /tmp/orca-recon-funding.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-recon-funding.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1319-sla-exceptions.sql" >/tmp/orca-ss-1319-sla.log 2>&1 || { cat /tmp/orca-ss-1319-sla.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1319-sla.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1317-channel-available-stock.sql" >/tmp/orca-ss-1317-stock.log 2>&1 || { cat /tmp/orca-ss-1317-stock.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1317-stock.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1266-simulator-tracking.sql" >/tmp/orca-ss-1266-simulator.log 2>&1 || { cat /tmp/orca-ss-1266-simulator.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1266-simulator.log
fi
# SS-1294: opt-in settlement ingestion benchmark (database stage), e.g. ORCA_RECON_BENCH_ROWS=1000000.
if [ "${ORCA_RECON_BENCH_ROWS:-0}" != "0" ]; then
  psql -X -q -d orca_fresh -v rows="$ORCA_RECON_BENCH_ROWS" -f "$repo/packages/db/prisma/tests/bench-settlement.sql"
fi
