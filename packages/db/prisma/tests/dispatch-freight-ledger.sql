-- Run only in the dedicated synthetic regression DB after orca-invariants.sql.
-- Business/effect/concurrency scenarios use actual worker/app logins in
-- outputs/freight-ledger-fix/disposable-test.cjs; this file checks SQL capabilities.
BEGIN;
SELECT orca_test_assert((SELECT NOT prosecdef FROM pg_proc WHERE oid='public.orca_dispatch_post_freight()'::regprocedure),'Freight posting remains SECURITY INVOKER and forced RLS applies');
SELECT orca_test_assert(has_function_privilege('orca_worker_app','public.orca_dispatch_post_freight()','EXECUTE'),'Restricted dispatch worker can invoke source-derived freight posting');
SELECT orca_test_assert(NOT has_function_privilege('app_user','public.orca_dispatch_post_freight()','EXECUTE'),'API role cannot invoke worker freight posting');
SELECT orca_test_assert(NOT has_function_privilege('app_user','public.orca_dispatch_freight_source()','EXECUTE'),'API role cannot discover private freight source evidence');
SELECT orca_test_assert(NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace,LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE n.nspname='public' AND p.proname IN ('orca_dispatch_post_freight','orca_dispatch_freight_source','orca_dispatch_freight_ledger_read','orca_dispatch_freight_ledger_write') AND a.grantee=0 AND a.privilege_type='EXECUTE'),'No new freight helper grants EXECUTE to PUBLIC');
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),set_config('app.orca_action','shipment.update',true),set_config('app.current_tenant','',true),set_config('app.job_id','',true),set_config('app.platform_user','',true),set_config('app.seller_user','',true);
SELECT orca_test_error('SELECT * FROM public.orca_dispatch_post_freight()','42501','Discovery context cannot post freight without seller/package identity');
SELECT orca_test_assert((SELECT count(*)=0 FROM public.orca_dispatch_freight_source()),'Missing scope cannot disclose a freight source');
RESET SESSION AUTHORIZATION;
ROLLBACK;
