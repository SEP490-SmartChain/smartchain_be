BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE products ADD COLUMN barcode text, ADD COLUMN deactivation_reason text, ADD COLUMN deactivated_at timestamptz(6), ADD COLUMN deactivated_by_user_id uuid;
ALTER TABLE products ADD CONSTRAINT product_deactivation_actor_fkey FOREIGN KEY (tenant_id,deactivated_by_user_id) REFERENCES users(tenant_id,id) ON DELETE RESTRICT;
CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text, seller uuid, warehouse uuid, operation text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE is_read boolean := operation='read'; seller_match boolean; action text;
  actor_scope text; related_read boolean; related_write boolean;
  p_admin boolean; p_ops boolean; p_manager boolean; p_staff boolean; p_accountant boolean;
  s_owner boolean; s_staff boolean; w_allowed boolean;
BEGIN
  action=current_setting('app.orca_action',true);
  actor_scope=current_setting('app.actor_scope',true);
  IF actor_scope='TENANT' THEN
    IF nullif(current_setting('app.seller_user',true),'') IS NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSIF actor_scope='PLATFORM' THEN
    IF nullif(current_setting('app.platform_user',true),'') IS NULL OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSIF actor_scope='SYSTEM' THEN
    -- RÀNG BUỘC SỐNG CÒN 1: Chỉ chấp nhận khi kết nối từ database role orca_worker_app
    IF current_user <> 'orca_worker_app' THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Cannot write under SYSTEM scope as %', current_user USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    -- RÀNG BUỘC SỐNG CÒN 2: Bắt buộc cả seller_user và platform_user đều phải rỗng
    IF nullif(current_setting('app.seller_user',true),'') IS NOT NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Cannot write under SYSTEM scope with dirty user context' USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    -- RÀNG BUỘC 3: Action phải tương thích với resource và operation (cho phép read khi đang update)
    IF NOT coalesce(action = resource || '.' || operation OR (is_read AND action = resource || '.update'), false) THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Action % does not match %.%', action, resource, operation USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    -- RÀNG BUỘC 4: Kiểm tra job allowlist
    IF NOT public.orca_system_job_allowed(
      current_setting('app.system_job', true),
      resource,
      operation
    ) THEN
      IF NOT is_read THEN RAISE EXCEPTION 'Job % is not allowed to % %', current_setting('app.system_job', true), operation, resource USING ERRCODE = '42501'; END IF;
      RETURN false;
    END IF;
    RETURN true;
  ELSE RETURN false;
  END IF;
  -- A physical transaction touches parent metadata and occupancy as well as stock.
  -- These explicit dependencies still go through each resource's role/warehouse check.
  related_read=is_read AND resource IN ('warehouse','bin_occupancy','inventory','lot','execution','execution_internal','count_internal','asn','returns','disposition')
    AND split_part(action,'.',1) IN ('inventory','lot','execution','execution_internal','count_internal','asn','returns','disposition','shipment');
  -- The seller reservation read model shows the parent order code (SRS §3.10.2). That read is gated by the
  -- orders policy itself: sellers read their own orders; warehouse roles have no orders access (no warehouse column).
  related_read=related_read OR (is_read AND resource='orders' AND split_part(action,'.',1)='inventory');
  related_write=resource IN ('inventory','bin_occupancy') AND operation<>'read'
    AND split_part(action,'.',1) IN ('inventory','execution','execution_internal','returns','disposition')
    AND split_part(action,'.',2) IN ('create','update','delete');
  related_write=related_write OR (resource='warehouse' AND operation='update'
    AND split_part(action,'.',1) IN ('inventory','execution','execution_internal','returns','disposition')
    AND split_part(action,'.',2) IN ('create','update','delete'));
  related_write=related_write OR (resource='execution' AND operation='update'
    AND split_part(action,'.',1)='shipment' AND split_part(action,'.',2) IN ('create','update'));
  related_write=related_write OR (resource IN ('finance','tariff','execution') AND operation='update'
    AND action=resource||'.create'); -- Parent locks during line/allocation creation.
  related_write=related_write OR (resource='outbox' AND operation='create'
    AND split_part(action,'.',1) IN ('inventory','lot','execution','execution_internal','asn','orders','shipment',
      'returns','disposition','claim','contract','finance','statement_review','payout_review','tariff','rule','exception',
      'staff','api_key','workspace','seller_status','warehouse','profile','catalog')
    AND split_part(action,'.',2) IN ('create','update','delete'));
  IF NOT coalesce(action=resource||'.'||operation OR related_read OR related_write
    OR (is_read AND action=ANY(ARRAY[resource||'.create',resource||'.update',resource||'.delete'])),false) THEN RETURN false; END IF;
  seller_match=seller IS NOT NULL AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid;
  s_owner=public.orca_has_seller_role(ARRAY['SELLER_OWNER']);
  s_staff=public.orca_has_seller_role(ARRAY['SELLER_STAFF']);
  p_admin=public.orca_has_platform_role(ARRAY['ORCA_ADMIN']);
  p_ops=public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']);
  p_manager=public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']);
  p_staff=public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']);
  p_accountant=public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']);
  w_allowed=public.orca_warehouse_allowed(warehouse);
  CASE resource
    WHEN 'catalog' THEN RETURN seller_match AND s_owner;
    WHEN 'staff' THEN RETURN (seller_match AND s_owner) OR p_admin;
    WHEN 'api_key' THEN RETURN seller_match AND s_owner;
    WHEN 'workspace' THEN RETURN seller_match AND s_owner;
    WHEN 'seller_status' THEN RETURN p_admin;
    -- Own-profile edit (UC-16): any Seller role may audit a change to its own profile. The row-level
    -- "own profile only" rule is enforced by orca_outbox_profile_scope_guard on outbox_events.
    WHEN 'profile' THEN RETURN seller_match AND (s_owner OR s_staff);
    WHEN 'warehouse' THEN RETURN (is_read AND ((s_owner OR s_staff) OR (w_allowed AND (p_admin OR p_ops OR p_manager OR p_staff))))
      OR (NOT is_read AND (p_admin OR (related_write AND w_allowed AND (p_manager OR p_staff))));
    WHEN 'bin_occupancy' THEN RETURN w_allowed AND (p_admin AND is_read OR p_ops AND is_read OR p_manager OR p_staff);
    WHEN 'inventory' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR (w_allowed AND ((is_read AND (p_admin OR p_ops OR p_accountant)) OR p_manager OR p_staff));
    WHEN 'lot' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR
      (public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid)
        AND ((is_read AND (p_admin OR p_ops OR p_manager OR p_staff)) OR p_ops OR p_manager OR (operation='create' AND p_staff)));
    WHEN 'asn' THEN RETURN (seller_match AND (s_owner OR s_staff)) OR (is_read AND w_allowed AND (p_admin OR p_ops OR p_manager OR p_staff));
    WHEN 'execution' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR (related_write AND p_ops) OR p_manager OR p_staff));
    WHEN 'execution_internal' THEN RETURN w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff);
    WHEN 'count_internal' THEN RETURN w_allowed AND (p_manager OR p_staff OR (is_read AND p_admin));
    WHEN 'returns' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff));
    WHEN 'disposition' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff));
    WHEN 'claim' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR p_accountant OR (w_allowed AND p_ops) OR (is_read AND p_admin);
    WHEN 'contract' THEN RETURN (seller_match AND s_owner AND (is_read OR operation IN ('create','update'))) OR p_admin OR p_accountant OR (is_read AND p_ops);
    WHEN 'finance' THEN RETURN (is_read AND seller_match AND s_owner) OR p_accountant OR (is_read AND p_admin);
    WHEN 'payout_review' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR p_accountant OR (is_read AND p_admin);
    WHEN 'statement_review' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='update')) OR p_accountant OR (is_read AND p_admin);
    WHEN 'tariff' THEN RETURN p_admin OR p_accountant OR (is_read AND s_owner);
    WHEN 'carrier' THEN RETURN p_admin OR (is_read AND p_accountant);
    WHEN 'carrier_purchase' THEN RETURN p_admin OR p_accountant;
    WHEN 'rule' THEN RETURN p_admin OR (p_ops AND (warehouse IS NULL OR w_allowed));
    WHEN 'orders' THEN RETURN (seller_match AND s_owner) OR (is_read AND seller_match AND s_staff) OR (is_read AND (p_admin OR p_accountant)) OR
      (warehouse IS NOT NULL AND w_allowed AND ((is_read AND (p_admin OR p_accountant OR p_staff)) OR p_ops OR p_manager));
    WHEN 'shipment' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR
      (w_allowed AND (p_ops OR (is_read AND (p_admin OR p_manager OR p_staff OR p_accountant))));
    WHEN 'reconciliation' THEN RETURN p_accountant OR (is_read AND p_admin);
    WHEN 'outbox' THEN
      IF related_write THEN RETURN public.orca_resource_allowed(split_part(action,'.',1),seller,warehouse,split_part(action,'.',2)); END IF;
      RETURN is_read AND p_admin;
    WHEN 'exception' THEN RETURN w_allowed AND (p_ops OR p_manager OR (is_read AND p_admin));
    WHEN 'ai' THEN RETURN (seller_match AND s_owner) OR p_admin OR p_accountant OR (w_allowed AND (p_ops OR p_manager));
    ELSE RETURN false;
  END CASE;
END $$;

-- Authorized catalog read model: only aggregate own-seller operational counts leave this function.
CREATE FUNCTION orca_product_outstanding(product uuid) RETURNS TABLE("stockUnits" integer,"openOrders" integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE seller uuid;
BEGIN
 SELECT tenant_id INTO seller FROM public.products WHERE id=product AND deleted_at IS NULL;
 IF seller IS NULL OR NOT public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
   OR seller IS DISTINCT FROM nullif(current_setting('app.current_tenant',true),'')::uuid
   OR current_setting('app.actor_scope',true)<>'TENANT'
   OR current_setting('app.orca_action',true) NOT IN ('catalog.read','catalog.update') THEN
  RAISE EXCEPTION 'Catalog aggregate outside authenticated seller scope' USING ERRCODE='42501';
 END IF;
 RETURN QUERY SELECT
  coalesce((SELECT sum(on_hand_qty) FROM public.inventory_stocks WHERE tenant_id=seller AND product_id=product),0)::integer,
  (SELECT count(DISTINCT i.order_id) FROM public.order_items i JOIN public.orders o ON o.id=i.order_id AND o.tenant_id=i.tenant_id
   WHERE i.tenant_id=seller AND i.product_id=product AND o.status NOT IN ('DELIVERED','RETURNED','CANCELLED','FAILED'))::integer;
END $$;
REVOKE ALL ON FUNCTION orca_product_outstanding(uuid) FROM PUBLIC;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT EXECUTE ON FUNCTION orca_product_outstanding(uuid) TO app_user;
END IF; END $$;

CREATE FUNCTION orca_product_deactivation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.is_active AND NOT NEW.is_active THEN
  IF current_setting('app.orca_action',true) IS DISTINCT FROM 'catalog.update'
    OR NOT public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
    OR NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.current_tenant',true),'')::uuid
    OR NEW.deactivated_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid
    OR NEW.deactivated_at IS NULL OR length(trim(coalesce(NEW.deactivation_reason,'')))<3 THEN
   RAISE EXCEPTION 'SKU deactivation requires authenticated Owner and reason' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
   VALUES(gen_random_uuid(),NEW.tenant_id,'TENANT','product',NEW.id,'product.deactivated',
    jsonb_build_object('actorUserId',NEW.deactivated_by_user_id,'reason',NEW.deactivation_reason,'version',NEW.version),CURRENT_TIMESTAMP);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_product_deactivation BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION orca_product_deactivation_guard();

-- Lock the SKU before new intake so deactivation and new lines cannot race. Existing work can continue.
CREATE FUNCTION orca_active_sku_intake_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE active boolean; weight integer; length numeric; width numeric; height numeric;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.product_id,NEW.tenant_id) IS NOT DISTINCT FROM (OLD.product_id,OLD.tenant_id) THEN RETURN NEW; END IF;
 SELECT is_active,weight_g,length_cm,width_cm,height_cm INTO active,weight,length,width,height
  FROM public.products WHERE id=NEW.product_id AND tenant_id=NEW.tenant_id AND deleted_at IS NULL FOR SHARE;
 IF active IS DISTINCT FROM true OR weight<=0 OR length<=0 OR width<=0 OR height<=0 THEN
  RAISE EXCEPTION 'New ASN/order requires active SKU with physical attributes' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_asn_active_sku BEFORE INSERT OR UPDATE ON inbound_lines FOR EACH ROW EXECUTE FUNCTION orca_active_sku_intake_guard();
CREATE TRIGGER orca_order_active_sku BEFORE INSERT OR UPDATE ON order_items FOR EACH ROW EXECUTE FUNCTION orca_active_sku_intake_guard();

-- Submitting a previously drafted ASN is new intake, unlike work already accepted.
CREATE FUNCTION orca_asn_sku_submission_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE sku record;
BEGIN
 IF NEW.status='SUBMITTED' AND (TG_OP='INSERT' OR OLD.status='DRAFT') THEN
  FOR sku IN SELECT p.is_active,p.weight_g,p.length_cm,p.width_cm,p.height_cm
   FROM public.products p JOIN public.inbound_lines l ON l.product_id=p.id AND l.tenant_id=p.tenant_id
   WHERE l.inbound_shipment_id=NEW.id AND l.tenant_id=NEW.tenant_id ORDER BY p.id FOR SHARE OF p LOOP
   IF NOT sku.is_active OR sku.weight_g<=0 OR sku.length_cm<=0 OR sku.width_cm<=0 OR sku.height_cm<=0 THEN
    RAISE EXCEPTION 'ASN submission requires active SKUs with physical attributes' USING ERRCODE='23514';
   END IF;
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_asn_sku_submission BEFORE INSERT OR UPDATE ON inbound_shipments FOR EACH ROW EXECUTE FUNCTION orca_asn_sku_submission_guard();

-- Future accepted receipts must honor the SKU configuration; old receipts and lot dispositions are untouched.
CREATE FUNCTION orca_receipt_shelf_life_guard() RETURNS trigger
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
  IF lot.manufactured_on IS NULL OR lot.expires_on IS NULL OR lot.expires_on<=lot.manufactured_on OR lot.manufactured_on>day THEN
   RAISE EXCEPTION 'Expiry tracking requires consistent manufacture and expiry dates' USING ERRCODE='23514';
  END IF;
  total_days=coalesce(sku.shelf_life_days,lot.expires_on-lot.manufactured_on);
  IF NEW.accepted_qty>0 AND ((lot.expires_on-day)*100<total_days*sku.min_inbound_shelf_life_pct OR lot.status IN ('EXPIRED','RECALLED')) THEN
   RAISE EXCEPTION 'Short shelf-life, expired or recalled stock cannot be accepted as sellable' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_receipt_shelf_life_guard() FROM PUBLIC;
CREATE TRIGGER orca_receipt_shelf_life BEFORE INSERT ON receiving_records FOR EACH ROW EXECUTE FUNCTION orca_receipt_shelf_life_guard();
COMMIT;
