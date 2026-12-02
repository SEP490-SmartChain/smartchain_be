BEGIN;
SET LOCAL lock_timeout = '5s';

-- Make Manager putaway label verification optional: keep the table and helper
-- function for optional audits on web without blocking putaway confirmation.
DROP TRIGGER IF EXISTS orca_putaway_require_labels ON public.putaway_actions;
DROP FUNCTION IF EXISTS public.orca_putaway_require_labels();

COMMIT;
