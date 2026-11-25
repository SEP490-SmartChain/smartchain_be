-- SECURITY DEFINER changes current_user to the migration owner (not necessarily postgres).
-- Authenticate the original restricted worker session and retain the exact job/action scope.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $$
DECLARE definition text;
BEGIN
 SELECT pg_get_functiondef('public.orca_p3_lifecycle_guard()'::regprocedure) INTO definition;
 IF position('current_user IN (''postgres'',''orca_worker_app'')' IN definition)=0 THEN
  RAISE EXCEPTION 'Expected failed-return principal guard was not found';
 END IF;
 definition:=replace(definition,
  'current_user IN (''postgres'',''orca_worker_app'')',
  'session_user=''orca_worker_app'' AND a=''returns.create''');
 EXECUTE definition;
END $$;
COMMIT;
