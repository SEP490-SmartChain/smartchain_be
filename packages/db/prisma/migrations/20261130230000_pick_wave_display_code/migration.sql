BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.pick_waves ADD COLUMN display_code text;
CREATE UNIQUE INDEX pick_waves_display_code_key ON public.pick_waves (display_code);

-- Keep the namespace if the catalog reuses a retired warehouse code on the same day.
CREATE TABLE public.pick_wave_daily_counters (
  warehouse_code text NOT NULL,
  wave_date date NOT NULL,
  last_number bigint NOT NULL CHECK (last_number > 0),
  PRIMARY KEY (warehouse_code, wave_date)
);
-- Runtime roles have no policy on this table. The request-bound trigger owns the only write path.
ALTER TABLE public.pick_wave_daily_counters ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.orca_set_pick_wave_display_code() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  warehouse_code_snapshot text;
  local_date date;
  daily_number text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.display_code IS DISTINCT FROM OLD.display_code THEN
      RAISE EXCEPTION 'Pick wave display code is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.display_code IS NOT NULL THEN
    RAISE EXCEPTION 'Pick wave display code is assigned by the database' USING ERRCODE = '23514';
  END IF;

  -- Only the existing committed worker request can mint a display reference.
  IF session_user <> 'orca_worker_app' OR current_setting('app.system_job', true) IS DISTINCT FROM 'pick_wave' THEN
    RETURN NEW;
  END IF;
  IF NEW.wave_code IS DISTINCT FROM 'PICK-' || current_setting('app.job_id', true)
    OR NOT COALESCE(public.orca_pick_wave_worker_actor(NEW.created_by_platform_user_id, NEW.warehouse_id), false) THEN
    RAISE EXCEPTION 'Wave display reference requires matching worker request' USING ERRCODE = '42501';
  END IF;

  SELECT upper(w.code) INTO STRICT warehouse_code_snapshot
  FROM public.warehouses w
  JOIN public.pick_wave_requests r ON r.warehouse_id = w.id
  WHERE w.id = NEW.warehouse_id
    AND r.id = current_setting('app.job_id', true)::uuid
    AND r.status = 'PENDING'
    AND r.assignee_id = NEW.assigned_to_platform_user_id;

  -- The warehouse catalog supports Asia/Ho_Chi_Minh as its business timezone.
  local_date := (NEW.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  INSERT INTO public.pick_wave_daily_counters AS counter (warehouse_code, wave_date, last_number)
  VALUES (warehouse_code_snapshot, local_date, 1)
  ON CONFLICT (warehouse_code, wave_date)
  DO UPDATE SET last_number = counter.last_number + 1
  RETURNING last_number::text INTO daily_number;

  NEW.display_code := 'PICK-' || warehouse_code_snapshot || '-' || to_char(local_date, 'YYYYMMDD')
    || '-' || lpad(daily_number, greatest(3, length(daily_number)), '0');
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.orca_set_pick_wave_display_code() FROM PUBLIC;
CREATE TRIGGER orca_pick_wave_display_code
BEFORE INSERT OR UPDATE OF display_code ON public.pick_waves
FOR EACH ROW EXECUTE FUNCTION public.orca_set_pick_wave_display_code();

COMMIT;
