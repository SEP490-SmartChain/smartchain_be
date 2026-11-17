BEGIN;
SET LOCAL lock_timeout = '3s';

-- Destination-only confirmations record the actual bin and the persisted task quantity.
-- Historical full-scan confirmations keep their original evidence and request hash.
ALTER TABLE putaway_actions
  DROP CONSTRAINT putaway_actions_check,
  ADD CONSTRAINT putaway_actions_confirmation_evidence_check CHECK (
    (kind = 'ASSIGN' AND qty IS NULL AND to_bin_scan IS NULL
      AND from_bin_scan IS NULL AND sku_scan IS NULL AND lot_scan IS NULL)
    OR (kind = 'CONFIRM' AND qty IS NOT NULL AND qty > 0
      AND to_bin_scan IS NOT NULL AND length(to_bin_scan) BETWEEN 1 AND 128
      AND (
        (from_bin_scan IS NULL AND sku_scan IS NULL AND lot_scan IS NULL)
        OR (from_bin_scan IS NOT NULL AND length(from_bin_scan) BETWEEN 1 AND 128
          AND sku_scan IS NOT NULL AND length(sku_scan) BETWEEN 1 AND 128
          AND lot_scan IS NOT NULL AND length(lot_scan) BETWEEN 1 AND 128)
      ))
  );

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
  IF current_setting('app.orca_action',true)<>'putaway.update'
   OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])
   OR (NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AND (t.status<>'OPEN' OR NEW.assignee_id<>NEW.actor_id)) THEN
   RAISE EXCEPTION 'Only Manager assignment or Staff self-claim is permitted' USING ERRCODE='42501'; END IF;
 ELSE
  IF current_setting('app.orca_action',true)<>'inventory.update' OR NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])
   OR t.status<>'ASSIGNED' OR t.assigned_to_platform_user_id IS DISTINCT FROM NEW.actor_id OR NEW.assignee_id<>NEW.actor_id
   OR NEW.qty<>t.qty THEN RAISE EXCEPTION 'Assigned Staff and exact task quantity are required' USING ERRCODE='42501'; END IF;
  SELECT * INTO l FROM public.product_lots WHERE id=t.lot_id AND tenant_id=t.tenant_id;
  SELECT * INTO p FROM public.products WHERE id=l.product_id AND tenant_id=t.tenant_id;
  SELECT * INTO f FROM public.bin_locations WHERE id=t.from_bin_id AND warehouse_id=t.warehouse_id;
  SELECT * INTO b FROM public.bin_locations WHERE id=t.to_bin_id AND warehouse_id=t.warehouse_id;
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

COMMIT;
