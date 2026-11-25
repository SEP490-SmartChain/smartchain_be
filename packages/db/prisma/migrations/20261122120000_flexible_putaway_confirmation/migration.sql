BEGIN;
SET LOCAL lock_timeout = '3s';

-- Old confirms retain the scan evidence and legacy response. New confirms bind each
-- stock move to the actual bin and record its cumulative task quantity for replay.
ALTER TABLE public.putaway_actions
  ADD COLUMN destination_bin_id uuid,
  ADD COLUMN result_confirmed_qty integer CHECK (result_confirmed_qty >= 0),
  ADD COLUMN reason text CHECK (reason = trim(reason) AND length(reason) BETWEEN 3 AND 500),
  ADD CONSTRAINT putaway_action_destination_fkey
    FOREIGN KEY (destination_bin_id, warehouse_id)
    REFERENCES public.bin_locations(id, warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- The scoped caller sees only the usable unit count for its own assigned task.
-- The write trigger calls this again under the same ordered bin locks as stock moves.
CREATE FUNCTION public.orca_putaway_bin_units(task_id uuid, bin_id uuid)
RETURNS integer LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT coalesce((
  SELECT greatest(0, least(
   t.qty - t.confirmed_qty, s.available_qty,
   floor((b.max_weight_g - used.weight - held.weight) / nullif(s.unit_weight_g,0)),
   floor((b.max_volume_m3 - used.volume - held.volume) / nullif(s.unit_volume_m3,0))
  ))::integer
  FROM public.putaway_tasks t
  JOIN public.receiving_records r
   ON r.id=t.receiving_record_id AND r.tenant_id=t.tenant_id AND r.warehouse_id=t.warehouse_id
  JOIN public.inventory_transactions received
   ON received.ref_id=r.id AND received.tenant_id=t.tenant_id AND received.warehouse_id=t.warehouse_id
   AND received.type='RECEIVE' AND received.ref_type='receiving_record'
   AND received.bin_id=t.from_bin_id AND received.on_hand_delta=r.accepted_qty
  JOIN public.inventory_stocks s ON s.id=received.stock_id AND s.tenant_id=t.tenant_id
   AND s.lot_id=t.lot_id AND s.bin_id=t.from_bin_id AND s.stock_state='RECEIVING'
   AND s.unit_weight_g IS NOT NULL AND s.unit_volume_m3 IS NOT NULL
  JOIN public.bin_locations b ON b.id=$2 AND b.warehouse_id=t.warehouse_id AND b.is_active
  JOIN public.warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=t.warehouse_id
   AND z.is_active AND z.zone_type='STORAGE'
  LEFT JOIN public.bin_occupancies o ON o.bin_id=b.id
  CROSS JOIN LATERAL (
   SELECT coalesce(sum(i.on_hand_qty::numeric*i.unit_weight_g),0) weight,
          coalesce(sum(i.on_hand_qty::numeric*i.unit_volume_m3),0) volume
   FROM public.inventory_stocks i WHERE i.bin_id=b.id
  ) used
  CROSS JOIN LATERAL (
   SELECT coalesce(sum((p.qty-p.confirmed_qty)::numeric*i.unit_weight_g),0) weight,
          coalesce(sum((p.qty-p.confirmed_qty)::numeric*i.unit_volume_m3),0) volume
   FROM public.putaway_tasks p
   JOIN public.inventory_stocks i ON i.tenant_id=p.tenant_id AND i.lot_id=p.lot_id
    AND i.bin_id=p.from_bin_id AND i.stock_state='RECEIVING'
   WHERE p.to_bin_id=b.id AND p.id<>t.id AND p.task_kind='INBOUND'
    AND p.status IN ('OPEN','ASSIGNED')
  ) held
  WHERE t.id=$1 AND t.task_kind='INBOUND' AND t.operation_key LIKE 'putaway-plan:%'
   AND t.status='ASSIGNED' AND t.assigned_to_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
   AND current_setting('app.orca_action',true)='inventory.update'
   AND public.orca_putaway_task_ready(t.id)
   AND public.orca_putaway_staff(t.assigned_to_platform_user_id,t.warehouse_id)
   AND (o.tenant_id IS NULL OR o.tenant_id=t.tenant_id)
   AND NOT EXISTS (
    SELECT 1 FROM public.inventory_stocks existing
    WHERE existing.bin_id=b.id AND existing.tenant_id=t.tenant_id AND existing.lot_id=t.lot_id
     AND (existing.stock_state<>'SELLABLE' OR
       (existing.on_hand_qty>0 AND (existing.unit_weight_g IS DISTINCT FROM s.unit_weight_g
         OR existing.unit_volume_m3 IS DISTINCT FROM s.unit_volume_m3)))
   )
   AND (s.unit_weight_g>0 OR b.max_weight_g>=used.weight+held.weight)
   AND (s.unit_volume_m3>0 OR b.max_volume_m3>=used.volume+held.volume)
   LIMIT 1
 ),0)
$$;
-- Validate the physical destination on the scan evidence. The unchanged planned
-- destination can now be unavailable, but the remainder remains tied to the source.
DO $$ DECLARE definition text; anchor constant text := ' -- Deterministic parent-bin locks';
BEGIN
 SELECT pg_get_functiondef('public.orca_putaway_planning_guard()'::regprocedure) INTO definition;
 IF strpos(definition,anchor)=0 THEN RAISE EXCEPTION 'Expected putaway planning guard'; END IF;
 EXECUTE replace(definition,anchor,
  ' IF TG_OP=''UPDATE'' AND (
    NEW.confirmed_qty>OLD.confirmed_qty
    OR (OLD.confirmed_qty>0 AND NEW.to_bin_id=OLD.to_bin_id AND NEW.status=''ASSIGNED'')
  ) THEN RETURN NEW; END IF;'||chr(10)||anchor);
END $$;

CREATE OR REPLACE FUNCTION orca_putaway_action_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t public.putaway_tasks;l public.product_lots;p public.products;f public.bin_locations;b public.bin_locations;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Putaway scan and assignment evidence is immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO t FROM public.putaway_tasks WHERE id=NEW.task_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id FOR UPDATE;
 IF t.id IS NULL OR t.operation_key NOT LIKE 'putaway-plan:%' OR t.status NOT IN ('OPEN','ASSIGNED')
 OR t.version<>NEW.expected_version OR t.task_kind<>'INBOUND'
 OR current_setting('app.actor_scope',true)<>'PLATFORM'
 OR NEW.actor_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
 OR NEW.warehouse_id IS DISTINCT FROM nullif(current_setting('app.warehouse',true),'')::uuid
 OR NOT public.orca_warehouse_allowed(NEW.warehouse_id)
 OR NOT public.orca_putaway_staff(NEW.assignee_id,NEW.warehouse_id)
 OR NEW.operation_key NOT LIKE 'putaway-'||lower(NEW.kind)||':'||t.id::text||':'||NEW.actor_id::text||':%'
 OR NOT public.orca_putaway_ready(t.receiving_record_id) THEN
  RAISE EXCEPTION 'Live scoped putaway task/actor/source is required' USING ERRCODE='42501'; END IF;
 IF NEW.kind='ASSIGN' THEN
  IF NEW.destination_bin_id IS NOT NULL OR NEW.reason IS NOT NULL
   OR coalesce(NEW.result_confirmed_qty,t.confirmed_qty)<>t.confirmed_qty
   OR current_setting('app.orca_action',true)<>'putaway.update'
   OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
   OR (NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AND (t.status<>'OPEN' OR NEW.assignee_id<>NEW.actor_id)) THEN
   RAISE EXCEPTION 'Only Manager assignment or Staff self-claim is permitted' USING ERRCODE='42501'; END IF;
 ELSE
  IF current_setting('app.orca_action',true)<>'inventory.update' OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
   OR t.status<>'ASSIGNED' OR t.assigned_to_platform_user_id IS DISTINCT FROM NEW.actor_id OR NEW.assignee_id<>NEW.actor_id
   OR NEW.qty IS NULL OR NEW.qty<1 OR NEW.qty>t.qty-t.confirmed_qty
   THEN RAISE EXCEPTION 'Assigned Staff and valid remaining quantity are required' USING ERRCODE='42501'; END IF;
  NEW.destination_bin_id := coalesce(NEW.destination_bin_id,t.to_bin_id);
  NEW.result_confirmed_qty := coalesce(NEW.result_confirmed_qty,t.confirmed_qty+NEW.qty);
  IF NEW.result_confirmed_qty<>t.confirmed_qty+NEW.qty
   OR (NEW.destination_bin_id<>t.to_bin_id AND NEW.reason IS NULL) THEN
   RAISE EXCEPTION 'Physical quantity and alternate-bin reason are required' USING ERRCODE='23514'; END IF;
  -- Lock the source, the planned hold and the scanned destination in one order.
  PERFORM id FROM public.bin_locations
   WHERE warehouse_id=t.warehouse_id AND id IN(t.from_bin_id,t.to_bin_id,NEW.destination_bin_id)
   ORDER BY id FOR UPDATE;
  IF public.orca_putaway_bin_units(t.id,NEW.destination_bin_id)<NEW.qty THEN
   RAISE EXCEPTION 'Scanned bin is incompatible or has insufficient free capacity' USING ERRCODE='23514'; END IF;
  SELECT * INTO l FROM public.product_lots WHERE id=t.lot_id AND tenant_id=t.tenant_id;
  SELECT * INTO p FROM public.products WHERE id=l.product_id AND tenant_id=t.tenant_id;
  SELECT * INTO f FROM public.bin_locations WHERE id=t.from_bin_id AND warehouse_id=t.warehouse_id;
  SELECT * INTO b FROM public.bin_locations WHERE id=NEW.destination_bin_id AND warehouse_id=t.warehouse_id;
  IF p.id IS NULL OR f.id IS NULL OR b.id IS NULL OR NEW.to_bin_scan IS NULL
    OR NEW.to_bin_scan NOT IN (b.code,coalesce(b.barcode,b.code)) THEN
   RAISE EXCEPTION 'Physical storage bin does not match task' USING ERRCODE='23514'; END IF;
  IF NEW.from_bin_scan IS NOT NULL AND (
    NEW.from_bin_scan NOT IN (f.code,coalesce(f.barcode,f.code))
   OR (NEW.sku_scan<>p.sku AND (
     NEW.sku_scan IS DISTINCT FROM p.barcode
     OR EXISTS(SELECT 1 FROM public.products other
      WHERE other.tenant_id=p.tenant_id AND other.id<>p.id
       AND (other.sku=NEW.sku_scan OR other.barcode=NEW.sku_scan))))
   OR NEW.lot_scan<>l.lot_code) THEN
   RAISE EXCEPTION 'Physical bin/SKU/lot scans do not match task' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_putaway_assignment_transition_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a public.putaway_actions;
BEGIN
 IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
 -- Destination replanning has its own existing proof and trigger.
 IF OLD.operation_key LIKE 'putaway-plan:%' AND NEW.to_bin_id IS DISTINCT FROM OLD.to_bin_id THEN
  RETURN NEW;
 END IF;
 IF OLD.operation_key NOT LIKE 'putaway-plan:%' THEN
  IF current_setting('app.orca_action',true)='inventory.update' THEN RAISE EXCEPTION 'Inventory cannot edit legacy task metadata' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO a FROM public.putaway_actions WHERE task_id=OLD.id AND expected_version=OLD.version AND xmin::text=pg_current_xact_id()::text;
 IF a.id IS NULL OR NEW.version<>OLD.version+1 OR OLD.status='COMPLETED'
 OR (to_jsonb(NEW)-ARRAY['status','confirmed_qty','assigned_to_platform_user_id','updated_at','version']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['status','confirmed_qty','assigned_to_platform_user_id','updated_at','version'])
 OR NEW.assigned_to_platform_user_id IS DISTINCT FROM a.assignee_id
 OR (a.kind='ASSIGN' AND (NEW.status<>'ASSIGNED' OR NEW.confirmed_qty<>OLD.confirmed_qty))
 OR (a.kind='CONFIRM' AND (
    NEW.confirmed_qty<>OLD.confirmed_qty+a.qty OR NEW.confirmed_qty<>a.result_confirmed_qty
    OR (NEW.confirmed_qty=NEW.qty AND NEW.status<>'COMPLETED')
    OR (NEW.confirmed_qty<NEW.qty AND NEW.status<>'ASSIGNED'))) THEN
  RAISE EXCEPTION 'Task transition requires immutable same-transaction assignment/scan evidence' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION orca_putaway_action_commit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t public.putaway_tasks; negative bigint;positive bigint;effects bigint;
BEGIN
 SELECT * INTO t FROM public.putaway_tasks WHERE id=NEW.task_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id;
 IF t.version<>NEW.expected_version+1 OR t.assigned_to_platform_user_id IS DISTINCT FROM NEW.assignee_id
 OR (NEW.kind='ASSIGN' AND (t.status<>'ASSIGNED' OR
     (NEW.result_confirmed_qty IS NOT NULL AND t.confirmed_qty<>NEW.result_confirmed_qty))) THEN
  RAISE EXCEPTION 'Putaway evidence must commit with its task transition' USING ERRCODE='23514'; END IF;
 IF NEW.kind='CONFIRM' THEN
  SELECT count(*),sum(CASE WHEN on_hand_delta<0 THEN -on_hand_delta ELSE 0 END),sum(CASE WHEN on_hand_delta>0 THEN on_hand_delta ELSE 0 END)
   INTO effects,negative,positive FROM public.inventory_transactions
   WHERE tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id AND ref_type='putaway_task' AND ref_id=t.id
    AND type='PUTAWAY' AND actor_platform_user_id=NEW.actor_id AND lot_id=t.lot_id
    AND (
      (operation_key=NEW.operation_key||':source' AND bin_id=t.from_bin_id AND on_hand_delta<0)
      OR (operation_key=NEW.operation_key||':destination' AND bin_id=NEW.destination_bin_id AND on_hand_delta>0)
    );
  IF t.confirmed_qty<>NEW.result_confirmed_qty
   OR (t.confirmed_qty=t.qty AND t.status<>'COMPLETED')
   OR (t.confirmed_qty<t.qty AND t.status<>'ASSIGNED')
   OR effects<>2 OR negative<>NEW.qty OR positive<>NEW.qty
   OR NOT EXISTS(SELECT 1 FROM public.inventory_operation_records WHERE tenant_id=NEW.tenant_id AND operation_key=NEW.operation_key) THEN
   RAISE EXCEPTION 'Scan confirmation requires atomic paired physical ledger and durable operation' USING ERRCODE='23514'; END IF;
  -- Completing in another bin releases a hold only when nothing else needs it.
  IF t.status='COMPLETED' AND NEW.destination_bin_id<>t.to_bin_id THEN
   DELETE FROM public.bin_occupancies o
    WHERE o.bin_id=t.to_bin_id AND o.tenant_id=t.tenant_id AND o.warehouse_id=t.warehouse_id
     AND NOT EXISTS(SELECT 1 FROM public.inventory_stocks i
       WHERE i.bin_id=o.bin_id AND (i.on_hand_qty>0 OR i.reserved_qty>0))
     AND NOT EXISTS(SELECT 1 FROM public.putaway_tasks w
       WHERE w.to_bin_id=o.bin_id AND w.status IN ('OPEN','ASSIGNED') AND w.confirmed_qty<w.qty);
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.orca_inbound_receipt_fulfilled(header uuid, round_number integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM public.receiving_records r
    JOIN public.receipt_counts c ON c.id = r.count_id AND c.receipt_id = r.receipt_id
    LEFT JOIN LATERAL (
      SELECT sum(j.on_hand_delta) AS quantity,
        sum(j.on_hand_delta) FILTER (WHERE s.stock_state = 'RECEIVING') AS awaiting_storage
      FROM public.inventory_transactions j
      JOIN public.inventory_stocks s ON s.id = j.stock_id AND s.tenant_id = j.tenant_id
      WHERE j.tenant_id = r.tenant_id AND j.warehouse_id = r.warehouse_id
        AND j.ref_type = 'receiving_record' AND j.ref_id = r.id
        AND j.type = 'RECEIVE' AND j.on_hand_delta > 0
    ) received ON true
    LEFT JOIN LATERAL (
      SELECT sum(j.on_hand_delta) AS quantity
      FROM public.putaway_tasks t
      JOIN public.inventory_transactions j
        ON j.tenant_id = t.tenant_id AND j.warehouse_id = t.warehouse_id
        AND j.ref_type = 'putaway_task' AND j.ref_id = t.id
        AND j.type = 'PUTAWAY' AND j.on_hand_delta > 0
      WHERE t.tenant_id = r.tenant_id AND t.warehouse_id = r.warehouse_id
        AND t.receiving_record_id = r.id AND t.task_kind = 'INBOUND' AND t.status = 'COMPLETED'
    ) stored ON true
    WHERE r.receipt_id = header AND c.receiving_round = round_number
      AND (
        r.qc_state <> 'APPROVED'
        OR coalesce(received.quantity, 0) <> r.accepted_qty + r.quarantined_qty
        OR coalesce(stored.quantity, 0) <> coalesce(received.awaiting_storage, 0)
      )
  );
$$;

-- An authorized replan changes only the destination of the unplaced balance.
DO $$ DECLARE definition text; BEGIN
 SELECT pg_get_functiondef('public.orca_putaway_override_guard()'::regprocedure) INTO definition;
 IF strpos(definition,'t.confirmed_qty<>0')=0 THEN RAISE EXCEPTION 'Expected override balance guard'; END IF;
 EXECUTE replace(definition,'t.confirmed_qty<>0','t.confirmed_qty>=t.qty');

 SELECT pg_get_functiondef('public.orca_putaway_transition_guard()'::regprocedure) INTO definition;
 IF strpos(definition,'OLD.confirmed_qty<>0')=0 THEN RAISE EXCEPTION 'Expected override transition guard'; END IF;
 EXECUTE replace(definition,'OLD.confirmed_qty<>0','OLD.confirmed_qty>=OLD.qty');

 SELECT pg_get_functiondef('public.orca_putaway_override_commit_guard()'::regprocedure) INTO definition;
 IF strpos(definition,'confirmed_qty=0')=0 THEN RAISE EXCEPTION 'Expected override commit guard'; END IF;
 EXECUTE replace(definition,'confirmed_qty=0','confirmed_qty<qty');
END $$;

COMMIT;
