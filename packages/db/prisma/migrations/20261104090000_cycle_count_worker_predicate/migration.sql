BEGIN;
SET LOCAL lock_timeout='5s';
-- Shared inventory policies reference this predicate even for worker operations
-- that do not post counts. PostgreSQL still checks EXECUTE for those policy paths.
-- The boolean predicate grants no table access; existing job/action RLS stays in force.
GRANT EXECUTE ON FUNCTION public.orca_count_movement_valid(uuid,uuid,uuid,uuid,text,text,integer,integer)
 TO orca_worker_app;
COMMIT;
