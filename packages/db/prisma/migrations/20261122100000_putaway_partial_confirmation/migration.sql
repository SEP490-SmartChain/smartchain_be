-- Partial putaway: Staff may confirm fewer units than planned when the bin holds less.
-- The task closes as COMPLETED with qty shrunk to the confirmed quantity (exactly once, in
-- the confirming transaction). The unconfirmed remainder stays as RECEIVING stock, and the
-- existing planner creates a new task for it, because planning sums non-cancelled task qty.
-- Every other evidence, ledger and capacity invariant is unchanged.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- 1. CONFIRM evidence may carry 1..task qty instead of exactly the task qty.
DO $$
DECLARE definition text; marker text := 'OR NEW.qty<>t.qty THEN RAISE EXCEPTION ''Assigned Staff and exact task quantity are required''';
BEGIN
  SELECT pg_get_functiondef('public.orca_putaway_action_guard()'::regprocedure) INTO definition;
  IF strpos(definition, marker) = 0 THEN RAISE EXCEPTION 'Expected exact-quantity putaway action guard'; END IF;
  EXECUTE replace(definition, marker,
    'OR NEW.qty<1 OR NEW.qty>t.qty THEN RAISE EXCEPTION ''Assigned Staff and a quantity within the task are required''');
END $$;

-- 2. The same-transaction proof guard may shrink qty only on CONFIRM, to the evidenced qty.
DO $$
DECLARE definition text;
  columns text := 'ARRAY[''status'',''confirmed_qty'',''assigned_to_platform_user_id'',''updated_at'',''version'']';
  confirm text := 'OR (a.kind=''CONFIRM'' AND (NEW.status<>''COMPLETED'' OR NEW.confirmed_qty<>NEW.qty)) THEN';
BEGIN
  SELECT pg_get_functiondef('public.orca_putaway_assignment_transition_guard()'::regprocedure) INTO definition;
  IF strpos(definition, columns) = 0 OR strpos(definition, confirm) = 0 THEN
    RAISE EXCEPTION 'Expected putaway assignment transition guard';
  END IF;
  definition := replace(definition, columns,
    'ARRAY[''status'',''confirmed_qty'',''assigned_to_platform_user_id'',''updated_at'',''version'',''qty'']');
  definition := replace(definition, confirm,
    'OR (a.kind=''ASSIGN'' AND NEW.qty<>OLD.qty) OR (a.kind=''CONFIRM'' AND (NEW.status<>''COMPLETED'' OR NEW.confirmed_qty<>NEW.qty OR NEW.qty<>a.qty OR NEW.qty>OLD.qty)) THEN');
  EXECUTE definition;
END $$;

-- 3. Planning guard: qty stays immutable except that one shrinking completion.
DO $$
DECLARE definition text;
  columns text := '''status'',''confirmed_qty'',''assigned_to_platform_user_id'',''updated_at'',''version'',''to_bin_id''';
  completed text := '(OLD.status=''COMPLETED'' AND NEW IS DISTINCT FROM OLD)';
BEGIN
  SELECT pg_get_functiondef('public.orca_putaway_planning_guard()'::regprocedure) INTO definition;
  IF strpos(definition, columns) = 0 OR strpos(definition, completed) = 0 THEN
    RAISE EXCEPTION 'Expected putaway planning guard';
  END IF;
  definition := replace(definition, columns, columns || ',''qty''');
  definition := replace(definition, completed,
    '(NEW.qty<>OLD.qty AND NOT (OLD.status IN (''OPEN'',''ASSIGNED'') AND NEW.status=''COMPLETED'' AND NEW.qty BETWEEN 1 AND OLD.qty)) OR ' || completed);
  EXECUTE definition;
END $$;

COMMIT;
