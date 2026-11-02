BEGIN;
SET LOCAL lock_timeout='5s';
CREATE FUNCTION orca_pack_actor(warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM'
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL
 AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.system_job',true),'') IS NULL
 AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid
 AND public.orca_warehouse_allowed(warehouse)
 AND ((current_setting('app.orca_action',true) IN ('packing.read','handover.read','handover.create') AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF','WAREHOUSE_MANAGER']))
 OR (current_setting('app.orca_action',true) IN ('packing.create','handover.update') AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF'])))
$$;
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure);
 EXECUTE replace(definition,'CREATE OR REPLACE FUNCTION public.orca_resource_allowed(','CREATE FUNCTION public.orca_resource_allowed_before_packing(');
END $$;
CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE a text:=current_setting('app.orca_action',true);
BEGIN
 IF split_part(a,'.',1) IN ('packing','handover') THEN
  RETURN public.orca_pack_actor(warehouse) AND (
   (operation='read' AND resource IN ('execution','execution_internal','shipment','catalog'))
   OR (a='packing.create' AND resource='execution' AND operation IN ('create','update'))
   OR (a='handover.create' AND resource='execution_internal' AND operation IN ('create','update'))
   OR (a='handover.update' AND resource IN ('execution','execution_internal','shipment') AND operation='update')
   OR (a IN ('packing.create','handover.update') AND resource='outbox' AND operation='create'));
 END IF;
 RETURN public.orca_resource_allowed_before_packing(resource,seller,warehouse,operation);
END $$;

CREATE TABLE fulfillment_operations (
 warehouse_id uuid NOT NULL REFERENCES warehouses(id),operation_key uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES platform_users(id),kind text NOT NULL CHECK(kind IN ('PACK','MANIFEST','HANDOVER')),
 request_hash text NOT NULL CHECK(request_hash~'^[a-f0-9]{64}$'),result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(warehouse_id,operation_key)
);
ALTER TABLE fulfillment_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE fulfillment_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY fulfillment_operation_read ON fulfillment_operations FOR SELECT USING(public.orca_pack_actor(warehouse_id));
CREATE POLICY fulfillment_operation_guard ON fulfillment_operations AS RESTRICTIVE USING(public.orca_pack_actor(warehouse_id)) WITH CHECK(public.orca_pack_actor(warehouse_id));
CREATE POLICY fulfillment_operation_create ON fulfillment_operations FOR INSERT WITH CHECK(public.orca_pack_actor(warehouse_id)
 AND actor_id=nullif(current_setting('app.platform_user',true),'')::uuid
 AND ((kind='PACK' AND current_setting('app.orca_action',true)='packing.create') OR (kind='MANIFEST' AND current_setting('app.orca_action',true)='handover.create') OR (kind='HANDOVER' AND current_setting('app.orca_action',true)='handover.update')));
GRANT SELECT,INSERT ON fulfillment_operations TO app_user;

-- A deliberately small operational projection: no COD, price, invoice or secret.
CREATE FUNCTION orca_fulfillment_parent(parcel uuid,lock_parent boolean) RETURNS TABLE(id uuid,status text,ready boolean,code text,"recipientName" text,"recipientPhone" text,"recipientAddress" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE own public.fulfillment_orders; parent public.orders;
BEGIN
 SELECT * INTO own FROM public.fulfillment_orders WHERE fulfillment_orders.id=parcel;
 IF own.id IS NULL OR public.orca_pack_actor(own.warehouse_id) IS NOT TRUE THEN RETURN; END IF;
 IF lock_parent THEN SELECT * INTO parent FROM public.orders WHERE orders.id=own.parent_order_id FOR UPDATE;
 ELSE SELECT * INTO parent FROM public.orders WHERE orders.id=own.parent_order_id; END IF;
 RETURN QUERY SELECT parent.id,parent.status::text,parent.status::text IN ('ALLOCATED','DISPATCHED') AND parent.hold_reason IS NULL,
 parent.external_order_code,parent.recipient_name,parent.recipient_phone,parent.recipient_address;
END $$;
CREATE FUNCTION orca_pack_product(seller uuid,product uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_pack_actor(nullif(current_setting('app.warehouse',true),'')::uuid)
 AND EXISTS(SELECT 1 FROM public.fulfillment_order_items i WHERE i.tenant_id=seller AND i.product_id=product
  AND i.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid)
$$;
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polqual,polrelid) q FROM pg_policy WHERE polrelid='public.products'::regclass AND polcmd IN ('r','*') LOOP
  EXECUTE format('ALTER POLICY %I ON products USING ((%s) OR public.orca_pack_product(tenant_id,id))',p.polname,coalesce(p.q,'false'));
 END LOOP;
END $$;

-- Freeze physical pack evidence so retry/booking cannot rewrite billable quantities.
CREATE FUNCTION orca_packed_evidence_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Packed physical evidence is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER packed_record_immutable BEFORE UPDATE OR DELETE ON packing_records FOR EACH ROW WHEN(OLD.packed_at IS NOT NULL) EXECUTE FUNCTION orca_packed_evidence_immutable();
CREATE TRIGGER packed_material_immutable BEFORE UPDATE OR DELETE ON packing_material_usages FOR EACH ROW EXECUTE FUNCTION orca_packed_evidence_immutable();

CREATE FUNCTION orca_pack_billing_intent(package_ref uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE packed public.packing_records; material public.packing_material_usages; contract uuid;
BEGIN
 SELECT * INTO packed FROM public.packing_records WHERE id=package_ref;
 IF packed.id IS NULL OR packed.packed_at IS NULL OR public.orca_pack_actor(packed.warehouse_id) IS NOT TRUE
 OR current_setting('app.orca_action',true)<>'packing.create' OR packed.packed_by_platform_user_id::text<>current_setting('app.platform_user',true)
 THEN RAISE EXCEPTION 'Committed staff pack required' USING ERRCODE='42501'; END IF;
 SELECT current_contract_id INTO contract FROM public.tenants WHERE id=packed.tenant_id;
 IF contract IS NULL THEN RAISE EXCEPTION 'Pack contract required' USING ERRCODE='23514'; END IF;
 FOR material IN SELECT * FROM public.packing_material_usages WHERE packing_record_id=packed.id LOOP
  IF material.qty<>trunc(material.qty) OR material.unit<>'UNIT' THEN RAISE EXCEPTION 'Material billing needs whole units' USING ERRCODE='23514'; END IF;
  INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
  VALUES(md5(material.id::text||':material-source')::uuid,packed.tenant_id,packed.warehouse_id,'TENANT','packing_material',material.id,'packing.material_recorded',
  jsonb_build_object('tenantId',packed.tenant_id,'type','PACKING_MATERIAL','qty',trim(trailing '.' from trim(trailing '0' from material.qty::text)),
   'refType','PACKING_MATERIAL','refId',material.id,'contractId',contract,'eventAt',to_char(packed.packed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),now()) ON CONFLICT(id) DO NOTHING;
 END LOOP;
END $$;
CREATE FUNCTION orca_pack_billing_relay() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE affected integer;
BEGIN
 IF session_user<>'orca_worker_app' OR current_setting('app.actor_scope',true)<>'SYSTEM'
 OR current_setting('app.system_job',true)<>'allocation_relay' OR current_setting('app.orca_action',true)<>'outbox.read'
 THEN RAISE EXCEPTION 'Scoped billing relay required' USING ERRCODE='42501'; END IF;
 INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,payload,updated_at)
 SELECT md5(e.aggregate_id::text||':material-billing')::uuid,e.tenant_id,e.warehouse_id,'TENANT','service_usage',e.aggregate_id,'billing.service_requested',e.payload,now()
 FROM public.outbox_events e JOIN public.packing_material_usages m ON m.id=e.aggregate_id AND m.tenant_id=e.tenant_id
 JOIN public.packing_records p ON p.id=m.packing_record_id AND p.packed_at IS NOT NULL
 WHERE e.type='packing.material_recorded' AND NOT EXISTS(SELECT 1 FROM public.outbox_events b WHERE b.id=md5(e.aggregate_id::text||':material-billing')::uuid)
 ORDER BY e.created_at,e.id LIMIT 100 ON CONFLICT(id) DO NOTHING;
 GET DIAGNOSTICS affected=ROW_COUNT; RETURN affected;
END $$;
REVOKE ALL ON FUNCTION orca_pack_actor(uuid),orca_fulfillment_parent(uuid,boolean),orca_pack_product(uuid,uuid),orca_pack_billing_intent(uuid),orca_pack_billing_relay() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_pack_actor(uuid),orca_pack_product(uuid,uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION orca_fulfillment_parent(uuid,boolean),orca_pack_billing_intent(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION orca_pack_billing_relay() TO orca_worker_app;
COMMIT;
