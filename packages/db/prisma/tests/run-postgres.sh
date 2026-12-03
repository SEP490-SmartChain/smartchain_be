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
    if [ "$db" = orca_upgrade ] && [ "$version" = 20261202210000 ]; then
      psql -X -v ON_ERROR_STOP=1 -v seed_shared_bin_upgrade=true -q -d "$db" -f "$repo/packages/db/prisma/tests/shared-bin-upgrade.sql"
    fi
    psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$migration" >/tmp/orca-migration.log 2>&1 || { echo "$migration"; cat /tmp/orca-migration.log; exit 1; }
  done
  if [ "$db" = orca_upgrade ]; then
    psql -X -v ON_ERROR_STOP=1 -v seed_shared_bin_upgrade=false -q -d "$db" -f "$repo/packages/db/prisma/tests/shared-bin-upgrade.sql"
  fi
  echo "PASS: migration replay $db"
  psql -X -v ON_ERROR_STOP=1 -q -d "$db" -c "SELECT to_regprocedure('public.orca_seller_freight_origins()') IS NOT NULL AND to_regprocedure('public.orca_seller_order_freight_projection(uuid[])') IS NOT NULL" >/dev/null
  psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$repo/packages/db/prisma/tests/on-demand-payout-operation.sql"
  psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$repo/packages/db/prisma/tests/failed-return-session-principal.sql"
  psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$repo/packages/db/prisma/tests/return-auto-authorization.sql"
  psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$repo/packages/db/prisma/tests/return-seller-cancel.sql"
  psql -X -v ON_ERROR_STOP=1 -q -d "$db" -f "$repo/packages/db/prisma/tests/payout-queue-read-exception.sql"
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
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/seller-asn-warehouse-selection.sql" >/tmp/orca-seller-wh.log 2>&1 || { cat /tmp/orca-seller-wh.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-seller-wh.log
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
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/excel-carrier-cod.sql" >/tmp/orca-excel-carrier-cod.log 2>&1 || { cat /tmp/orca-excel-carrier-cod.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-excel-carrier-cod.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/carrier-charged-freight.sql" >/tmp/orca-charged-freight.log 2>&1 || { cat /tmp/orca-charged-freight.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-charged-freight.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1266-carrier-tracking.sql" >/tmp/orca-ss-1266-tracking.log 2>&1 || { cat /tmp/orca-ss-1266-tracking.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1266-tracking.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1318-sepay-webhook.sql" >/tmp/orca-ss-1318-sepay.log 2>&1 || { cat /tmp/orca-ss-1318-sepay.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1318-sepay.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/debt-payment-posting.sql" >/tmp/orca-debt-payment.log 2>&1 || { cat /tmp/orca-debt-payment.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-debt-payment.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/seller-cash-withdrawal.sql" >/tmp/orca-cash-withdrawal.log 2>&1 || { cat /tmp/orca-cash-withdrawal.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-cash-withdrawal.log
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
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/orca-exception-worklist.sql" >/tmp/orca-exception-worklist.log 2>&1 || { cat /tmp/orca-exception-worklist.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-exception-worklist.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1317-channel-available-stock.sql" >/tmp/orca-ss-1317-stock.log 2>&1 || { cat /tmp/orca-ss-1317-stock.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1317-stock.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/ss-1266-simulator-tracking.sql" >/tmp/orca-ss-1266-simulator.log 2>&1 || { cat /tmp/orca-ss-1266-simulator.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-ss-1266-simulator.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/uc-166-fulfillment-sla-risk.sql" >/tmp/orca-uc-166-sla-risk.log 2>&1 || { cat /tmp/orca-uc-166-sla-risk.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-uc-166-sla-risk.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -c "GRANT EXECUTE ON FUNCTION public.orca_seller_freight_warehouse_scope(), public.orca_seller_freight_origins(), public.orca_seller_freight_quote_material(uuid, \"DeploymentEnvironment\", text, text), public.orca_seller_order_freight_projection(uuid[]) TO orca_app;"
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/seller-freight-quote.sql" >/tmp/orca-seller-freight-quote.log 2>&1 || { cat /tmp/orca-seller-freight-quote.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-seller-freight-quote.log
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh -f "$repo/packages/db/prisma/tests/seller-dispatch-review.sql" >/tmp/orca-seller-dispatch-review.log 2>&1 || { cat /tmp/orca-seller-dispatch-review.log; exit 1; }
  sed -n '/NOTICE:  PASS:/p' /tmp/orca-seller-dispatch-review.log
  # H1 end-to-end verification: run tools/fulfillment-sla-risk/export.sql using a restricted analytics LOGIN role granted orca_sla_risk_exporter.
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh <<'SQL'
    CREATE ROLE uc166_analytics_login LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD 'export_test_only';
    GRANT CONNECT ON DATABASE orca_fresh TO uc166_analytics_login;
    GRANT orca_sla_risk_exporter TO uc166_analytics_login;
    INSERT INTO public.fulfillment_sla_risk_export_warehouses(warehouse_id)
      VALUES ('00000400-0000-0000-0000-000000000001') ON CONFLICT DO NOTHING;
SQL
  if psql -X -v ON_ERROR_STOP=1 -q -U uc166_analytics_login -d orca_fresh -c 'SELECT count(*) FROM public.orders' >/dev/null 2>&1; then
    echo 'FAIL: uc166_analytics_login must not have direct SELECT on public.orders' >&2
    exit 1
  fi
  if psql -X -v ON_ERROR_STOP=1 -q -U uc166_analytics_login -d orca_fresh -c 'SELECT count(*) FROM public.fulfillment_sla_risk_runs' >/dev/null 2>&1; then
    echo 'FAIL: uc166_analytics_login must not have direct SELECT on fulfillment_sla_risk_runs' >&2
    exit 1
  fi
  psql -X -v ON_ERROR_STOP=1 -U uc166_analytics_login -d orca_fresh \
    -v warehouse_id=00000400-0000-0000-0000-000000000001 \
    -v from_ts=2026-01-01T00:00:00Z \
    -v to_ts=2026-03-01T00:00:00Z \
    -v watermark_ts=2026-03-10T00:00:00Z \
    -v lag_hours=24 \
    -v hmac_key=synthetic-test-hmac-key-012345 \
    -f "$repo/tools/fulfillment-sla-risk/export.sql" >/tmp/uc166-export.csv
  head -n 1 /tmp/uc166-export.csv | grep -q '^warehouse_key,warehouse_time_zone,run_key,run_state,published_at,record_type,parent_group_key,parcel_key,.*outcome_available_at,handed_over_at,cancelled_at$'
  psql -X -t -A -v ON_ERROR_STOP=1 -U uc166_analytics_login -d orca_fresh \
    -v warehouse_id=00000400-0000-0000-0000-000000000001 \
    -v from_ts=2026-01-01T00:00:00Z \
    -v to_ts=2026-03-01T00:00:00Z \
    -v watermark_ts=2026-03-10T00:00:00Z \
    -v lag_hours=24 \
    -v hmac_key=synthetic-test-hmac-key-012345 \
    -f "$repo/tools/fulfillment-sla-risk/export_manifest.sql" >/tmp/uc166-manifest.json
  grep -q '"warehouseId"[[:space:]]*:[[:space:]]*"00000400-0000-0000-0000-000000000001"' /tmp/uc166-manifest.json
  grep -q '"warehouseKey"[[:space:]]*:[[:space:]]*"[0-9a-f]\{64\}"' /tmp/uc166-manifest.json
  if psql -X -v ON_ERROR_STOP=1 -U uc166_analytics_login -d orca_fresh \
    -v warehouse_id=00000400-0000-0000-0000-000000000002 \
    -v from_ts=2026-01-01T00:00:00Z \
    -v to_ts=2026-03-01T00:00:00Z \
    -v watermark_ts=2026-03-10T00:00:00Z \
    -v lag_hours=24 \
    -v hmac_key=synthetic-test-hmac-key-012345 \
    -f "$repo/tools/fulfillment-sla-risk/export.sql" >/dev/null 2>&1; then
    echo 'FAIL: export.sql must fail for non-allowlisted warehouse' >&2
    exit 1
  fi
  psql -X -v ON_ERROR_STOP=1 -q -d orca_fresh <<'SQL'
    DELETE FROM public.fulfillment_sla_risk_export_warehouses WHERE warehouse_id = '00000400-0000-0000-0000-000000000001';
    REVOKE CONNECT ON DATABASE orca_fresh FROM uc166_analytics_login;
    DROP ROLE uc166_analytics_login;
SQL
  echo "PASS: UC-166 export.sql runs with restricted analytics LOGIN role (allowlist enforced)"
fi
# SS-1294: opt-in settlement ingestion benchmark (database stage), e.g. ORCA_RECON_BENCH_ROWS=1000000.
if [ "${ORCA_RECON_BENCH_ROWS:-0}" != "0" ]; then
  psql -X -q -d orca_fresh -v rows="$ORCA_RECON_BENCH_ROWS" -f "$repo/packages/db/prisma/tests/bench-settlement.sql"
fi
