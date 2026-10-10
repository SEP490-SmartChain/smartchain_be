-- SS-1120 verifies receipt/putaway/count approval remains locked through physical posting.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $$ DECLARE t text; p record; expr text; seller text; BEGIN
 FOREACH t IN ARRAY ARRAY['receiving_records','putaway_tasks','cycle_count_lines','cycle_counts'] LOOP
  seller=CASE WHEN t='cycle_counts' THEN 'NULL::uuid' ELSE 'tenant_id' END;
  FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) AS expression
    FROM pg_policy WHERE polrelid=t::regclass AND polcmd='w' LOOP
   expr='('||p.expression||') OR (current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true)=''inventory.update'' AND public.orca_resource_allowed(''inventory'','||seller||',warehouse_id,''update''))';
   EXECUTE format('ALTER POLICY %I ON %I USING (%s) WITH CHECK (%s)',p.polname,t,expr,expr);
  END LOOP;
  -- The dependency permits row locks only; actual evidence edits remain with its owning workflow.
  EXECUTE format('CREATE TRIGGER orca_inventory_metadata_lock_guard BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orca_inventory_metadata_lock_guard()',t);
 END LOOP;
END $$;
-- BR-05 allows expiry entered directly. Preserve QC rejection below the inbound threshold;
-- a reviewed below-threshold receipt must classify those units as quarantine, never accepted.
CREATE OR REPLACE FUNCTION orca_receipt_shelf_life_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE lot public.product_lots; sku public.products; day date; tz text; total_days integer;
BEGIN
 SELECT * INTO lot FROM public.product_lots WHERE id=NEW.lot_id AND tenant_id=NEW.tenant_id;
 SELECT * INTO sku FROM public.products WHERE id=lot.product_id AND tenant_id=NEW.tenant_id;
 SELECT time_zone INTO tz FROM public.warehouses WHERE id=NEW.warehouse_id;
 day=(NEW.received_at AT TIME ZONE tz)::date;
 IF sku.track_lot AND length(trim(lot.lot_code))=0 THEN RAISE EXCEPTION 'Tracked lot requires code' USING ERRCODE='23514'; END IF;
 IF NEW.accepted_qty>0 AND lot.status IN ('EXPIRED','RECALLED') THEN RAISE EXCEPTION 'Expired or recalled lots cannot be accepted' USING ERRCODE='23514'; END IF;
 IF sku.track_expiry THEN
  IF lot.expires_on IS NULL OR (lot.manufactured_on IS NOT NULL AND (lot.expires_on<=lot.manufactured_on OR lot.manufactured_on>day)) THEN
   RAISE EXCEPTION 'Expiry tracking requires consistent expiry information' USING ERRCODE='23514';
  END IF;
  total_days=coalesce(sku.shelf_life_days,lot.expires_on-lot.manufactured_on);
  IF total_days IS NULL OR total_days<=0 THEN RAISE EXCEPTION 'Shelf-life duration is required for entered expiry' USING ERRCODE='23514'; END IF;
  IF NEW.accepted_qty>0 AND (lot.expires_on-day)*100<total_days*sku.min_inbound_shelf_life_pct THEN
   RAISE EXCEPTION 'Short shelf-life stock must be quarantined' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
COMMIT;
