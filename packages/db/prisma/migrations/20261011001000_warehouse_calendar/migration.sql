BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE warehouses
 ADD COLUMN working_days integer[] NOT NULL DEFAULT ARRAY[1,2,3,4,5,6,7],
 ADD COLUMN closed_dates text[] NOT NULL DEFAULT ARRAY[]::text[];

CREATE FUNCTION orca_valid_warehouse_calendar(days integer[], dates text[]) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public AS $$
DECLARE d text;
BEGIN
 IF days IS NULL OR dates IS NULL OR cardinality(days) NOT BETWEEN 1 AND 7
  OR cardinality(dates)>366 OR array_position(days,NULL) IS NOT NULL
  OR array_position(dates,NULL) IS NOT NULL
  OR EXISTS(SELECT 1 FROM unnest(days) x WHERE x NOT BETWEEN 1 AND 7)
  OR cardinality(days)<>(SELECT count(DISTINCT x) FROM unnest(days) x)
  OR cardinality(dates)<>(SELECT count(DISTINCT x) FROM unnest(dates) x) THEN RETURN false; END IF;
 FOREACH d IN ARRAY dates LOOP
  IF d !~ '^\d{4}-\d{2}-\d{2}$' OR (d::date)::text<>d THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RETURN false;
END $$;
ALTER TABLE warehouses ADD CONSTRAINT warehouse_business_calendar_check
 CHECK (orca_valid_warehouse_calendar(working_days,closed_dates));

-- Internal facts contain aggregates only. Access is exposed through a role-checked wrapper.
CREATE FUNCTION orca_warehouse_calendar_facts(warehouse uuid, at_time timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE w public.warehouses; local_time timestamp; minute integer; used integer; reasons text[]:=ARRAY[]::text[];
 active boolean; workday boolean; hours boolean; down boolean; eligible boolean;
BEGIN
 SELECT * INTO w FROM public.warehouses WHERE id=warehouse AND ownership_scope='PLATFORM' AND deleted_at IS NULL;
 IF NOT FOUND OR at_time IS NULL THEN RETURN NULL; END IF;
 local_time=at_time AT TIME ZONE w.time_zone;
 minute=extract(hour FROM local_time)::integer*60+extract(minute FROM local_time)::integer;
 active=w.status='ACTIVE';
 workday=extract(isodow FROM local_time)::integer=ANY(w.working_days) AND NOT local_time::date::text=ANY(w.closed_dates);
 hours=minute>=w.operating_start_minute AND minute<w.operating_end_minute;
 down=EXISTS(SELECT 1 FROM public.warehouse_blackouts b WHERE b.warehouse_id=w.id AND b.start_at<=at_time AND b.end_at>at_time);
 SELECT count(*)::integer INTO used FROM public.fulfillment_orders f WHERE f.warehouse_id=w.id
  AND f.status<>'CANCELLED'
  AND f.created_at>=local_time::date::timestamp AT TIME ZONE w.time_zone
  AND f.created_at<(local_time::date+1)::timestamp AT TIME ZONE w.time_zone;
 eligible=active AND workday AND hours AND NOT down;
 IF NOT active THEN reasons=array_append(reasons,'INACTIVE'); END IF;
 IF NOT workday THEN reasons=array_append(reasons,'CLOSED_DAY'); END IF;
 IF NOT hours THEN reasons=array_append(reasons,'OUTSIDE_HOURS'); END IF;
 IF down THEN reasons=array_append(reasons,'DOWNTIME'); END IF;
 IF used>=w.daily_capacity THEN reasons=array_append(reasons,'CAPACITY_REACHED'); END IF;
 IF minute>=w.cutoff_minute THEN reasons=array_append(reasons,'AFTER_CUTOFF'); END IF;
 RETURN jsonb_build_object(
  'warehouseId',w.id,'version',w.version,'workingDays',w.working_days,'closedDates',w.closed_dates,
  'timeZone',w.time_zone,'operatingStartMinute',w.operating_start_minute,'operatingEndMinute',w.operating_end_minute,
  'cutoffMinute',w.cutoff_minute,'dailyCapacity',w.daily_capacity,
  'checkedAt',to_char(at_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'localDate',local_time::date::text,'localMinute',minute,
  'intakeEligible',eligible,'allocationEligible',eligible AND used<w.daily_capacity,
  'sameDayHandoverEligible',eligible AND used<w.daily_capacity AND minute<w.cutoff_minute,
  'capacityUsed',used,'capacityRemaining',greatest(w.daily_capacity-used,0),'reasons',reasons);
END $$;
REVOKE ALL ON FUNCTION orca_warehouse_calendar_facts(uuid,timestamptz) FROM PUBLIC;

CREATE FUNCTION orca_warehouse_calendar(warehouse uuid, at_time timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.orca_resource_allowed('warehouse',NULL::uuid,warehouse,'read') THEN RETURN NULL; END IF;
 RETURN public.orca_warehouse_calendar_facts(warehouse,at_time);
END $$;
REVOKE ALL ON FUNCTION orca_warehouse_calendar(uuid,timestamptz) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT EXECUTE ON FUNCTION orca_warehouse_calendar(uuid,timestamptz) TO app_user;
END IF; END $$;

CREATE FUNCTION orca_asn_intake_available(warehouse uuid, planned_time timestamptz) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE facts jsonb;
BEGIN
 IF current_setting('app.actor_scope',true)<>'TENANT'
  OR current_setting('app.orca_action',true) NOT IN ('asn.create','asn.update')
  OR NOT public.orca_resource_allowed('asn',nullif(current_setting('app.current_tenant',true),'')::uuid,warehouse,'read')
  OR NOT public.orca_resource_allowed('warehouse',NULL::uuid,warehouse,'read') THEN RETURN false; END IF;
 PERFORM 1 FROM public.warehouses WHERE id=warehouse FOR UPDATE;
 facts=public.orca_warehouse_calendar_facts(warehouse,coalesce(planned_time,CURRENT_TIMESTAMP));
 RETURN facts IS NOT NULL AND NOT (facts->'reasons' ?| ARRAY['INACTIVE','CLOSED_DAY','DOWNTIME'])
  AND (planned_time IS NULL OR (facts->>'intakeEligible')::boolean);
END $$;
REVOKE ALL ON FUNCTION orca_asn_intake_available(uuid,timestamptz) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT EXECUTE ON FUNCTION orca_asn_intake_available(uuid,timestamptz) TO app_user;
END IF; END $$;

-- Serialize ASN eligibility with calendar/downtime/status edits on the warehouse row.
-- A draft without an ETA has no booked arrival slot; hours apply once a slot is supplied.
CREATE FUNCTION orca_asn_calendar_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE facts jsonb; check_time timestamptz;
BEGIN
 IF TG_OP='UPDATE' AND NOT (
   (OLD.status='DRAFT' AND NEW.status='SUBMITTED')
   OR (NEW.status='DRAFT' AND NEW.expected_arrival_at IS DISTINCT FROM OLD.expected_arrival_at)) THEN RETURN NEW; END IF;
 IF NEW.status NOT IN ('DRAFT','SUBMITTED') THEN RETURN NEW; END IF;
 PERFORM 1 FROM public.warehouses WHERE id=NEW.warehouse_id FOR UPDATE;
 check_time=coalesce(NEW.expected_arrival_at,CURRENT_TIMESTAMP);
 facts=public.orca_warehouse_calendar_facts(NEW.warehouse_id,check_time);
 IF facts IS NULL OR facts->'reasons' ?| ARRAY['INACTIVE','CLOSED_DAY','DOWNTIME']
  OR (NEW.expected_arrival_at IS NOT NULL AND NOT (facts->>'intakeEligible')::boolean) THEN
  RAISE EXCEPTION 'ASN warehouse calendar is unavailable' USING ERRCODE='23514', CONSTRAINT='asn_warehouse_calendar';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_asn_calendar_guard() FROM PUBLIC;
CREATE TRIGGER orca_asn_calendar_guard BEFORE INSERT OR UPDATE ON inbound_shipments
 FOR EACH ROW EXECUTE FUNCTION orca_asn_calendar_guard();

-- Creation of a fulfillment child consumes one daily processing slot. Cancellation
-- releases that slot; historical children are evaluated in their own local date.
CREATE OR REPLACE FUNCTION orca_allocation_warehouse_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE facts jsonb; available boolean;
BEGIN
 PERFORM 1 FROM public.warehouses WHERE id=NEW.warehouse_id FOR UPDATE;
 facts=public.orca_warehouse_calendar_facts(NEW.warehouse_id,CURRENT_TIMESTAMP);
 available=coalesce((facts->>'intakeEligible')::boolean,false);
 IF TG_TABLE_NAME='fulfillment_orders' THEN available=available AND coalesce((facts->>'allocationEligible')::boolean,false); END IF;
 IF NOT available THEN RAISE EXCEPTION 'Warehouse calendar or capacity blocks allocation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_allocation_warehouse_guard() FROM PUBLIC;

CREATE OR REPLACE FUNCTION orca_stock_warehouse_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE active boolean; facts jsonb;
BEGIN
 IF NEW.position_kind='LEGACY_UNMAPPED' OR (TG_OP='UPDATE' AND NEW.on_hand_qty<=OLD.on_hand_qty AND NEW.reserved_qty<=OLD.reserved_qty AND (NEW.warehouse_id,NEW.bin_id) IS NOT DISTINCT FROM (OLD.warehouse_id,OLD.bin_id)) THEN RETURN NEW; END IF;
 SELECT status='ACTIVE' AND deleted_at IS NULL INTO active FROM public.warehouses WHERE id=NEW.warehouse_id FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM public.bin_locations b JOIN public.warehouse_zones z ON z.id=b.zone_id WHERE b.id=NEW.bin_id AND b.warehouse_id=NEW.warehouse_id AND b.is_active AND z.is_active) THEN RAISE EXCEPTION 'New stock requires an active bin and zone' USING ERRCODE='23514'; END IF;
 IF active IS DISTINCT FROM true THEN RAISE EXCEPTION 'Inactive warehouse cannot receive new stock or reservations' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND NEW.reserved_qty>OLD.reserved_qty THEN
  facts=public.orca_warehouse_calendar_facts(NEW.warehouse_id,CURRENT_TIMESTAMP);
  IF NOT coalesce((facts->>'intakeEligible')::boolean,false) THEN RAISE EXCEPTION 'Calendar blocks new reservation' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_stock_warehouse_guard() FROM PUBLIC;
COMMIT;
