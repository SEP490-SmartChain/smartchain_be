-- SS-1319 / UC-104: overdue warehouse handover and stagnant carrier progress become actionable
-- operational exceptions. Deadlines use the warehouse calendar (SS-1305): business time zone, ISO
-- working days, closed dates, handover cut-off and downtime windows. One SECURITY DEFINER scan,
-- callable only by the worker's sla_monitor job, opens at most one exception per object and reason
-- and resolves it automatically once the condition clears, so re-running the job never spams.
BEGIN;

-- At most one open/assigned SLA exception per object and reason (race-safe dedup for the scan).
CREATE UNIQUE INDEX operational_exceptions_sla_open_key
  ON operational_exceptions(aggregate_type, aggregate_id, reason_code)
  WHERE status IN ('OPEN','ASSIGNED') AND reason_code LIKE 'SLA.%';

-- BR-21: an eligible order before cut-off targets same-day handover. A child becomes eligible when it
-- is created for its warehouse; packing late is the warehouse delay this alert exists to surface.
-- Handover deadline for work ready at p_ready_at: the cut-off instant of the same local working
-- day when ready strictly before cut-off, otherwise of the next working day. Closed dates and days
-- whose cut-off instant falls inside downtime are skipped. NULL if no eligible day within 60 days.
CREATE FUNCTION orca_sla_handover_deadline(p_warehouse_id uuid, p_ready_at timestamptz)
RETURNS timestamptz LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE w public.warehouses%ROWTYPE; local_ready timestamp; day date; candidate timestamptz; i integer;
BEGIN
 SELECT * INTO w FROM public.warehouses WHERE id=p_warehouse_id;
 IF NOT FOUND OR p_ready_at IS NULL THEN RETURN NULL; END IF;
 local_ready:=p_ready_at AT TIME ZONE w.time_zone;
 day:=local_ready::date;
 IF (extract(hour FROM local_ready)*60+extract(minute FROM local_ready))>=w.cutoff_minute THEN day:=day+1; END IF;
 FOR i IN 0..60 LOOP
  candidate:=(day::timestamp+make_interval(mins=>w.cutoff_minute)) AT TIME ZONE w.time_zone;
  IF extract(isodow FROM day)::integer=ANY(w.working_days)
   AND NOT (to_char(day,'YYYY-MM-DD')=ANY(w.closed_dates))
   AND NOT EXISTS(SELECT 1 FROM public.warehouse_blackouts b
     WHERE b.warehouse_id=w.id AND b.start_at<=candidate AND b.end_at>candidate) THEN
   RETURN candidate;
  END IF;
  day:=day+1;
 END LOOP;
 RETURN NULL;
END $$;

CREATE FUNCTION orca_sla_scan(p_now timestamptz, p_stall_hours integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE opened_handover integer:=0; opened_stall integer:=0; resolved integer:=0; n integer;
BEGIN
 IF session_user<>'orca_worker_app'
  OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
  OR current_setting('app.system_job',true) IS DISTINCT FROM 'sla_monitor'
  OR nullif(current_setting('app.job_id',true),'') IS NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
  OR p_now IS NULL OR p_stall_hours IS NULL OR p_stall_hours NOT BETWEEN 1 AND 720 THEN
  RAISE EXCEPTION 'Invalid SLA monitor context' USING ERRCODE='42501';
 END IF;

 -- Overdue handover: eligible work of the last 30 days, still before handover, deadline passed.
 INSERT INTO public.operational_exceptions(id,tenant_id,warehouse_id,aggregate_type,aggregate_id,reason_code,status,
   correlation_id,evidence_refs,order_id,updated_at)
  SELECT gen_random_uuid(),f.tenant_id,f.warehouse_id,'fulfillment_order',f.id,'SLA.HANDOVER_OVERDUE','OPEN',
   'sla:handover:'||f.id,
   jsonb_build_object('fulfillmentOrderId',f.id,'readyAt',f.created_at,'packedAt',f.packed_at,'deadline',d.deadline,'checkedAt',p_now),
   f.parent_order_id,p_now
  FROM public.fulfillment_orders f
  CROSS JOIN LATERAL (SELECT public.orca_sla_handover_deadline(f.warehouse_id,f.created_at) AS deadline) d
  WHERE f.handed_over_at IS NULL AND f.created_at>p_now-interval '30 days'
   AND f.status::text NOT IN ('CANCELLED','HANDED_OVER','RETURN_PENDING','ALLOCATION_FAILED')
   AND d.deadline IS NOT NULL AND d.deadline<p_now
  ON CONFLICT (aggregate_type,aggregate_id,reason_code) WHERE status IN ('OPEN','ASSIGNED') AND reason_code LIKE 'SLA.%'
  DO NOTHING;
 GET DIAGNOSTICS opened_handover = ROW_COUNT;

 -- Stagnant carrier progress: handed over, active, non-terminal, no carrier event for p_stall_hours.
 INSERT INTO public.operational_exceptions(id,tenant_id,warehouse_id,aggregate_type,aggregate_id,reason_code,status,
   correlation_id,evidence_refs,updated_at)
  SELECT gen_random_uuid(),s.tenant_id,s.warehouse_id,'shipment',s.id,'SLA.TRACKING_STALLED','OPEN',
   'sla:tracking:'||s.id,
   jsonb_build_object('shipmentId',s.id,'lastProgressAt',coalesce(s.last_event_at,f.handed_over_at),
    'stallHours',p_stall_hours,'checkedAt',p_now),
   p_now
  FROM public.shipments s
  JOIN public.fulfillment_orders f ON f.id=s.fulfillment_order_id AND f.tenant_id=s.tenant_id
  WHERE s.active AND s.direction::text='OUTBOUND' AND s.booking_state::text='CONFIRMED'
   AND f.handed_over_at IS NOT NULL
   AND s.status NOT IN ('DELIVERED','RETURNED','CANCELLED')
   AND coalesce(s.last_event_at,f.handed_over_at)<p_now-make_interval(hours=>p_stall_hours)
  ON CONFLICT (aggregate_type,aggregate_id,reason_code) WHERE status IN ('OPEN','ASSIGNED') AND reason_code LIKE 'SLA.%'
  DO NOTHING;
 GET DIAGNOSTICS opened_stall = ROW_COUNT;

 -- Auto-resolve with evidence once the condition no longer holds.
 UPDATE public.operational_exceptions e SET status='RESOLVED',resolution_ref='AUTO:HANDED_OVER',updated_at=p_now,
   evidence_refs=e.evidence_refs||jsonb_build_object('resolvedAt',p_now,'handedOverAt',f.handed_over_at)
  FROM public.fulfillment_orders f
  WHERE e.reason_code='SLA.HANDOVER_OVERDUE' AND e.status IN ('OPEN','ASSIGNED') AND e.aggregate_type='fulfillment_order'
   AND f.id=e.aggregate_id AND (f.handed_over_at IS NOT NULL OR f.status::text IN ('CANCELLED','HANDED_OVER','RETURN_PENDING','ALLOCATION_FAILED'));
 GET DIAGNOSTICS n = ROW_COUNT; resolved:=resolved+n;
 UPDATE public.operational_exceptions e SET status='RESOLVED',resolution_ref='AUTO:CARRIER_PROGRESS',updated_at=p_now,
   evidence_refs=e.evidence_refs||jsonb_build_object('resolvedAt',p_now,'lastProgressAt',s.last_event_at,'status',s.status)
  FROM public.shipments s
  WHERE e.reason_code='SLA.TRACKING_STALLED' AND e.status IN ('OPEN','ASSIGNED') AND e.aggregate_type='shipment'
   AND s.id=e.aggregate_id AND (NOT s.active OR s.status IN ('DELIVERED','RETURNED','CANCELLED')
    OR s.last_event_at>=p_now-make_interval(hours=>p_stall_hours));
 GET DIAGNOSTICS n = ROW_COUNT; resolved:=resolved+n;

 RETURN jsonb_build_object('openedHandoverOverdue',opened_handover,'openedTrackingStalled',opened_stall,'resolved',resolved);
END $$;
REVOKE ALL ON FUNCTION orca_sla_scan(timestamptz,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_sla_scan(timestamptz,integer) TO orca_worker_app;

COMMIT;
