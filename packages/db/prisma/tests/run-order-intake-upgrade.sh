#!/bin/sh
# Called by run-postgres.sh inside its isolated PostgreSQL container only.
set -eu
test "${ORCA_DISPOSABLE_DB:-}" = 1
test "${PGHOST:-}" = /tmp/orca-postgres-socket
migrations=/repo/packages/db/prisma/migrations
archived=/repo/packages/db/prisma/retired/20261008010000_restore_order_intake_scopes.sql
apply() {
  psql -X -q -v ON_ERROR_STOP=1 -d "$1" -f "$2" >/tmp/intake-upgrade.log 2>&1 || {
    echo "$1: $2"; cat /tmp/intake-upgrade.log; exit 1;
  }
}

# Existing develop already has the commercial wrapper and October 14 intake fix.
createdb orca_develop_upgrade
for migration in "$migrations"/[0-9]*/migration.sql; do
  version=${migration%/migration.sql}
  version=${version##*/}
  version=${version%%_*}
  [ "$version" -lt 20261020000000 ] || continue
  case "$migration" in
    # Exercise the historical bridge before newer migrations consume its schema.
    */20261008011000_*/*|*/20261009010000_*/*|*/20261011010000_*/*|*/20261014105900_*/*|*/20261019100000_*/*) continue ;;
  esac
  apply orca_develop_upgrade "$migration"
done
psql -X -q -v ON_ERROR_STOP=1 -d orca_develop_upgrade <<'SQL'
CREATE TABLE review_policy_before AS
SELECT pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure) AS wrapper,
 pg_get_functiondef('public.orca_resource_allowed_before_ss990(text,uuid,uuid,text)'::regprocedure) AS base;
SQL
for migration in "$migrations"/[0-9]*/migration.sql; do
  case "$migration" in
    */20261008011000_*/*|*/20261009010000_*/*|*/20261011010000_*/*|*/20261014105900_*/*|*/20261019100000_*/*)
      apply orca_develop_upgrade "$migration" ;;
  esac
done
psql -X -q -v ON_ERROR_STOP=1 -d orca_develop_upgrade <<'SQL'
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM review_policy_before WHERE
  wrapper IS DISTINCT FROM pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure)
  OR base IS DISTINCT FROM pg_get_functiondef('public.orca_resource_allowed_before_ss990(text,uuid,uuid,text)'::regprocedure)) THEN
  RAISE EXCEPTION 'Upgrading develop changed existing permission functions';
 END IF;
END $$;
SQL
echo 'PASS: develop upgrade preserves commercial and intake permission functions verbatim'

# Simulate the archived prototype having been applied before SS-990 was deployed.
createdb orca_prototype_upgrade
for migration in "$migrations"/[0-9]*/migration.sql; do
  version=${migration%/migration.sql}
  version=${version##*/}
  version=${version%%_*}
  [ "$version" -lt 20261020000000 ] || continue
  case "$migration" in
    */20261008011000_*/*) apply orca_prototype_upgrade "$archived" ;;
    */20261014105900_*/*)
      psql -X -q -v ON_ERROR_STOP=1 -d orca_prototype_upgrade <<'SQL'
CREATE TABLE _prisma_migrations(migration_name text, finished_at timestamptz, rolled_back_at timestamptz);
INSERT INTO _prisma_migrations VALUES('20261008010000_restore_order_intake_scopes',now(),NULL);
SQL
      ;;
  esac
  apply orca_prototype_upgrade "$migration"
done
psql -X -q -v ON_ERROR_STOP=1 -d orca_prototype_upgrade <<'SQL'
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('public.orca_resource_allowed_before_ss990(text,uuid,uuid,text)'::regprocedure);
 IF (length(definition)-length(replace(definition,'actor_scope=''CHANNEL''','')))/length('actor_scope=''CHANNEL''') <> 1
  OR strpos(definition,'order_normalize')=0 THEN
  RAISE EXCEPTION 'Prototype upgrade lost or duplicated a permission branch';
 END IF;
END $$;
-- Billing wrappers delegate to the preserved commercial implementation. Check
-- behavior through the public entry point, not a helper name in its source text
-- (which could be absent after wrapping, or present only in a comment).
BEGIN;
-- Application roles are bootstrapped later in run-postgres.sh; this stand-in
-- checks the non-worker caller without changing those shared role definitions.
CREATE ROLE orca_upgrade_api NOLOGIN;
SET LOCAL ROLE orca_worker_app;
DO $$ DECLARE
 seller uuid := '00000100-0000-0000-0000-000000000001';
 other_seller uuid := '00000100-0000-0000-0000-000000000002';
 job_id text := '00000994-0000-0000-0000-000000000001';
 test_case record;
BEGIN
 PERFORM set_config('app.actor_scope','SYSTEM',true),
  set_config('app.seller_user','',true), set_config('app.platform_user','',true),
  set_config('app.current_tenant',seller::text,true);
 FOR test_case IN SELECT * FROM (VALUES
  ('commercial_signing','contract.update','contract','update'),
  ('commercial_invoice','finance.create','finance','create'),
  ('commercial_plan_change','contract.update','contract','update')
 ) AS jobs(job,action,resource,operation) LOOP
  PERFORM set_config('app.system_job',test_case.job,true),
   set_config('app.orca_action',test_case.action,true), set_config('app.job_id',job_id,true);
  IF public.orca_resource_allowed(test_case.resource,seller,NULL,test_case.operation) IS DISTINCT FROM true THEN
   RAISE EXCEPTION 'Prototype upgrade lost commercial job %',test_case.job;
  END IF;
  IF public.orca_resource_allowed(test_case.resource,other_seller,NULL,test_case.operation) IS DISTINCT FROM false THEN
   RAISE EXCEPTION 'Prototype upgrade permits cross-seller commercial job %',test_case.job;
  END IF;
  PERFORM set_config('app.job_id','',true);
  IF public.orca_resource_allowed(test_case.resource,seller,NULL,test_case.operation) IS DISTINCT FROM false THEN
   RAISE EXCEPTION 'Prototype upgrade permits commercial job % without a job ID',test_case.job;
  END IF;
 END LOOP;
 PERFORM set_config('app.job_id',job_id,true);
END $$;
SET LOCAL ROLE orca_upgrade_api;
DO $$ BEGIN
 IF public.orca_resource_allowed('contract','00000100-0000-0000-0000-000000000001',NULL,'update') IS DISTINCT FROM false THEN
  RAISE EXCEPTION 'Prototype upgrade permits API role to impersonate a commercial worker';
 END IF;
END $$;
ROLLBACK;
SQL
echo 'PASS: prototype commercial delegation preserves worker, seller and job-ID boundaries'
psql -X -q -v ON_ERROR_STOP=1 -d orca_prototype_upgrade <<'SQL'
INSERT INTO _prisma_migrations VALUES('20261014110000_restore_order_intake_resource_scopes',now(),NULL);
CREATE TABLE review_policy_before AS
SELECT pg_get_functiondef('public.orca_resource_allowed_before_ss990(text,uuid,uuid,text)'::regprocedure) AS base;
SQL
apply orca_prototype_upgrade "$migrations/20261014105900_legacy_intake_scope_bridge/migration.sql"
psql -X -q -v ON_ERROR_STOP=1 -d orca_prototype_upgrade <<'SQL'
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM review_policy_before WHERE base IS DISTINCT FROM
  pg_get_functiondef('public.orca_resource_allowed_before_ss990(text,uuid,uuid,text)'::regprocedure)) THEN
  RAISE EXCEPTION 'Replaying the bridge changed a completed upgrade';
 END IF;
END $$;
SQL
echo 'PASS: archived prototype upgrade restores intake once and bridge replay is a no-op'

# Both historical upgrades must also reach the current schema in migration order.
for db in orca_develop_upgrade orca_prototype_upgrade; do
  for migration in "$migrations"/[0-9]*/migration.sql; do
    version=${migration%/migration.sql}
    version=${version##*/}
    version=${version%%_*}
    [ "$version" -ge 20261020000000 ] || continue
    apply "$db" "$migration"
  done
  echo "PASS: current migrations after intake upgrade $db"
done
