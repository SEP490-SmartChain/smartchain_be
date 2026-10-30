BEGIN;
SET LOCAL lock_timeout='5s';

ALTER TABLE operational_exceptions ADD COLUMN version integer NOT NULL DEFAULT 1,
 ADD COLUMN source_key text;
CREATE UNIQUE INDEX operational_exceptions_source_key_key ON operational_exceptions(source_key);
CREATE INDEX operational_exceptions_status_id_idx ON operational_exceptions(status,id);
CREATE INDEX operational_exceptions_warehouse_id_status_id_idx ON operational_exceptions(warehouse_id,status,id);
CREATE INDEX operational_exceptions_aggregate_type_aggregate_id_status_idx ON operational_exceptions(aggregate_type,aggregate_id,status);
CREATE INDEX operational_exceptions_order_id_status_idx ON operational_exceptions(order_id,status);
ALTER TABLE operational_exceptions ADD CONSTRAINT operational_exception_version_positive CHECK(version>0);
CREATE TABLE exception_operations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),exception_id uuid NOT NULL REFERENCES operational_exceptions(id),
 operation_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES platform_users(id),request_hash text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('NOTE','ASSIGN','RESOLVE','RETRY')),note text NOT NULL CHECK(length(note) BETWEEN 1 AND 2000),
 result jsonb NOT NULL,retry_job jsonb,correction_evidence jsonb,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(exception_id,operation_id),CHECK(request_hash ~ '^[0-9a-f]{64}$'),
 CHECK((kind='RETRY' AND jsonb_typeof(retry_job)='object') OR (kind<>'RETRY' AND retry_job IS NULL)),
 CHECK(correction_evidence IS NULL OR (kind='RETRY' AND jsonb_typeof(correction_evidence)='object'))
);
CREATE INDEX exception_operations_exception_id_created_at_idx ON exception_operations(exception_id,created_at);
ALTER TABLE exception_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE exception_operations FORCE ROW LEVEL SECURITY;

-- Metadata for pre-allocation failures has no warehouse yet. Only assigned Ops
-- and Admin-read may investigate it; Manager sees attributed warehouse work.
CREATE FUNCTION orca_exception_user_warehouse(actor uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.platform_user_warehouses a JOIN public.platform_users u ON u.id=a.platform_user_id
 JOIN public.warehouses w ON w.id=a.warehouse_id WHERE a.platform_user_id=actor AND a.warehouse_id=warehouse
 AND a.revoked_at IS NULL AND u.status='ACTIVE' AND u.deleted_at IS NULL AND w.deleted_at IS NULL)
$$;
CREATE FUNCTION orca_exception_reader() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user IN ('app_user','orca_app') AND current_setting('app.actor_scope',true)='PLATFORM'
 AND current_setting('app.orca_action',true) IN ('exception.read','exception.update')
 AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.system_job',true),'') IS NULL
 AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER','WAREHOUSE_MANAGER','ORCA_ADMIN'])
 AND (public.orca_has_platform_role(ARRAY['ORCA_ADMIN']) OR EXISTS(SELECT 1 FROM public.platform_user_warehouses a
 WHERE a.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
 AND public.orca_exception_user_warehouse(a.platform_user_id,a.warehouse_id)))
$$;
CREATE FUNCTION orca_exception_parent(aggregate_kind text,aggregate_ref uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN lower(aggregate_kind)='order' THEN aggregate_ref
 WHEN lower(aggregate_kind) IN ('packing','package') THEN (SELECT f.parent_order_id FROM public.packing_records p JOIN public.fulfillment_orders f ON f.id=p.fulfillment_order_id WHERE p.id=aggregate_ref)
 WHEN lower(aggregate_kind)='shipment' THEN (SELECT f.parent_order_id FROM public.shipments s JOIN public.fulfillment_orders f ON f.id=s.fulfillment_order_id WHERE s.id=aggregate_ref)
 WHEN lower(aggregate_kind) IN ('fulfillment_order','dispatch') THEN (SELECT f.parent_order_id FROM public.fulfillment_orders f WHERE f.id=aggregate_ref) ELSE NULL END
$$;
CREATE FUNCTION orca_exception_scope(seller uuid,warehouse uuid,parent_ref uuid,aggregate_kind text,aggregate_ref uuid,writing boolean) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid:=nullif(current_setting('app.platform_user',true),'')::uuid; parent uuid; is_admin boolean;
BEGIN
 IF public.orca_exception_reader() IS NOT TRUE THEN RETURN false; END IF;
 IF writing AND (current_setting('app.orca_action',true)<>'exception.update'
  OR public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']) IS NOT TRUE) THEN RETURN false; END IF;
 IF nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
  AND seller IS DISTINCT FROM nullif(current_setting('app.current_tenant',true),'')::uuid THEN RETURN false; END IF;
 IF warehouse IS NOT NULL AND nullif(current_setting('app.warehouse',true),'') IS NOT NULL
  AND warehouse IS DISTINCT FROM nullif(current_setting('app.warehouse',true),'')::uuid THEN RETURN false; END IF;
 is_admin:=NOT writing AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN']);
 IF warehouse IS NOT NULL AND NOT is_admin AND NOT public.orca_exception_user_warehouse(actor,warehouse) THEN RETURN false; END IF;
 parent:=coalesce(parent_ref,public.orca_exception_parent(aggregate_kind,aggregate_ref));
 IF lower(aggregate_kind) IN ('packing','package','shipment','fulfillment_order','dispatch') AND parent IS NULL THEN RETURN false; END IF;
 IF parent IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM public.orders o WHERE o.id=parent AND o.tenant_id=seller) THEN RETURN false; END IF;
  IF is_admin THEN RETURN true; END IF;
  IF EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=parent) THEN
   RETURN NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=parent
    AND NOT public.orca_exception_user_warehouse(actor,f.warehouse_id));
  END IF;
  RETURN public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']) AND EXISTS(SELECT 1 FROM public.platform_user_warehouses a
   WHERE a.platform_user_id=actor AND public.orca_exception_user_warehouse(actor,a.warehouse_id));
 END IF;
 IF warehouse IS NOT NULL THEN RETURN true; END IF;
 RETURN is_admin OR (lower(aggregate_kind)='queue' AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER'])
  AND EXISTS(SELECT 1 FROM public.platform_user_warehouses a WHERE a.platform_user_id=actor
   AND public.orca_exception_user_warehouse(actor,a.warehouse_id)));
END $$;
CREATE FUNCTION orca_exception_authorized(exception_ref uuid,writing boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.operational_exceptions e WHERE e.id=exception_ref
 AND public.orca_exception_scope(e.tenant_id,e.warehouse_id,e.order_id,e.aggregate_type,e.aggregate_id,writing))
$$;
CREATE FUNCTION orca_exception_assignee_allowed(exception_ref uuid,target_actor uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions; parent uuid;
BEGIN
 IF public.orca_exception_authorized(exception_ref,false) IS NOT TRUE THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.platform_user_roles g JOIN public.roles r ON r.id=g.role_id
 JOIN public.platform_users u ON u.id=g.platform_user_id WHERE u.id=target_actor AND u.status='ACTIVE'
 AND u.deleted_at IS NULL AND g.revoked_at IS NULL AND r.deleted_at IS NULL AND r.code='OPS_DISPATCHER') THEN RETURN false; END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF e.warehouse_id IS NOT NULL AND NOT public.orca_exception_user_warehouse(target_actor,e.warehouse_id) THEN RETURN false; END IF;
 parent:=coalesce(e.order_id,public.orca_exception_parent(e.aggregate_type,e.aggregate_id));
 IF parent IS NOT NULL AND EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=parent) THEN
  RETURN NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=parent
   AND NOT public.orca_exception_user_warehouse(target_actor,f.warehouse_id));
 END IF;
 RETURN EXISTS(SELECT 1 FROM public.platform_user_warehouses a WHERE a.platform_user_id=target_actor
  AND public.orca_exception_user_warehouse(target_actor,a.warehouse_id));
END $$;
CREATE FUNCTION orca_exception_warehouses() RETURNS TABLE(id uuid,name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT w.id,w.name FROM public.warehouses w WHERE w.deleted_at IS NULL AND public.orca_exception_reader()
 AND (public.orca_has_platform_role(ARRAY['ORCA_ADMIN']) OR public.orca_exception_user_warehouse(nullif(current_setting('app.platform_user',true),'')::uuid,w.id))
 ORDER BY w.name,w.id LIMIT 1000
$$;
CREATE FUNCTION orca_exception_assignees(exception_ref uuid) RETURNS TABLE(id uuid,name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT u.id,u.full_name FROM public.platform_users u WHERE public.orca_exception_authorized(exception_ref,false)
 AND public.orca_exception_assignee_allowed(exception_ref,u.id) ORDER BY u.full_name,u.id LIMIT 200
$$;

-- Source resolution is independently verified; an investigation note is never
CREATE FUNCTION orca_exception_sources(refs uuid[]) RETURNS TABLE(id uuid,reference text,"sellerName" text,"sourceStatus" text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF cardinality(refs)>50 OR public.orca_exception_reader() IS NOT TRUE THEN RAISE EXCEPTION 'Invalid exception projection scope' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT e.id,
  left(coalesce(o.external_order_code,upper(e.aggregate_type)||'-'||left(e.id::text,8))||CASE WHEN f.id IS NOT NULL THEN ' / '||f.sequence_no::text ELSE '' END,160),
  left(t.name,200),coalesce(s.booking_state::text,f.status::text,r.status,o.status::text,
   CASE WHEN e.evidence_refs->>'queueState' IN ('FAILED','DLQ','COMPLETED') THEN e.evidence_refs->>'queueState' ELSE NULL END)
 FROM public.operational_exceptions e
 LEFT JOIN public.packing_records p ON lower(e.aggregate_type) IN ('packing','package') AND p.id=e.aggregate_id
 LEFT JOIN public.shipments s ON lower(e.aggregate_type)='shipment' AND s.id=e.aggregate_id
 LEFT JOIN public.fulfillment_orders f ON f.id=coalesce(p.fulfillment_order_id,s.fulfillment_order_id,CASE WHEN lower(e.aggregate_type) IN ('fulfillment_order','dispatch') THEN e.aggregate_id ELSE NULL END)
 LEFT JOIN public.orders o ON o.id=coalesce(e.order_id,public.orca_exception_parent(e.aggregate_type,e.aggregate_id))
 LEFT JOIN public.pick_wave_requests r ON lower(e.aggregate_type)='pick_wave_request' AND r.id=e.aggregate_id
 LEFT JOIN public.tenants t ON t.id=e.tenant_id
 WHERE e.id=ANY(refs) AND public.orca_exception_authorized(e.id,false);
END $$;
-- Source resolution is independently verified; an investigation note is never
-- evidence of a successful carrier/stock/payment operation.
CREATE FUNCTION orca_exception_business_resolved(exception_ref uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions;
BEGIN
 IF public.orca_exception_authorized(exception_ref,false) IS NOT TRUE THEN RETURN false; END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF lower(e.aggregate_type)='order' THEN
  RETURN EXISTS(SELECT 1 FROM public.orders o WHERE o.id=coalesce(e.order_id,e.aggregate_id) AND o.tenant_id=e.tenant_id
   AND o.status::text IN ('VALIDATED','BACKORDER','ALLOCATED','PICKING','PACKED','DISPATCHED','IN_TRANSIT','PARTIALLY_DELIVERED','DELIVERED','RETURNED','CANCELLED')
   AND (o.status='CANCELLED' OR (e.reason_code NOT LIKE 'ALLOCATION%' AND coalesce(e.evidence_refs->>'queueKind','')<>'ALLOCATE')
    OR EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id)));
 ELSIF lower(e.aggregate_type) IN ('packing','shipment','package','fulfillment_order','dispatch') THEN
  RETURN EXISTS(SELECT 1 FROM public.fulfillment_orders f JOIN public.shipments s ON s.fulfillment_order_id=f.id
   WHERE ((lower(e.aggregate_type)='shipment' AND s.id=e.aggregate_id)
    OR (lower(e.aggregate_type) IN ('packing','package') AND s.packing_record_id=e.aggregate_id)
    OR (lower(e.aggregate_type) IN ('fulfillment_order','dispatch') AND f.id=e.aggregate_id))
   AND f.tenant_id=e.tenant_id AND s.active AND s.booking_state='CONFIRMED' AND s.label_url IS NOT NULL);
 ELSIF lower(e.aggregate_type)='pick_wave_request' THEN
  RETURN EXISTS(SELECT 1 FROM public.pick_wave_requests r WHERE r.id=e.aggregate_id AND r.status='COMPLETED' AND r.wave_id IS NOT NULL);
 ELSIF lower(e.aggregate_type)='queue' THEN
  RETURN e.evidence_refs->>'queueState'='COMPLETED';
 END IF;
 RETURN false;
END $$;

-- Preserve every existing picking/dispatch/disposition producer extension,
-- including the original permissive/restrictive attributes and target roles.
DO $$ DECLARE policy record; permitted text; prefix text; BEGIN
 prefix:='current_setting(''app.actor_scope'',true)=''PLATFORM'' AND current_setting(''app.orca_action'',true) IN (''exception.read'',''exception.update'')';
 FOR policy IN SELECT polname,polcmd,pg_get_expr(polqual,polrelid) AS using_expression,
 pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid='public.operational_exceptions'::regclass
 AND polname IN ('orca_read','orca_read_guard','orca_create','orca_create_guard','orca_update','orca_update_guard','orca_delete','orca_delete_guard') LOOP
  permitted:=CASE WHEN policy.polcmd='r' THEN 'public.orca_exception_scope(tenant_id,warehouse_id,order_id,aggregate_type,aggregate_id,false)'
   WHEN policy.polcmd='w' THEN 'public.orca_exception_scope(tenant_id,warehouse_id,order_id,aggregate_type,aggregate_id,true)' ELSE 'false' END;
  IF policy.using_expression IS NOT NULL THEN
   EXECUTE format('ALTER POLICY %I ON public.operational_exceptions USING (CASE WHEN %s THEN (%s) ELSE (%s) END)',policy.polname,prefix,permitted,policy.using_expression);
  END IF;
  IF policy.checked IS NOT NULL THEN
   EXECUTE format('ALTER POLICY %I ON public.operational_exceptions WITH CHECK (CASE WHEN %s THEN (%s) ELSE (%s) END)',policy.polname,prefix,permitted,policy.checked);
  END IF;
 END LOOP;
END $$;
CREATE POLICY exception_operation_read ON exception_operations FOR SELECT USING(public.orca_exception_authorized(exception_id,false));
CREATE POLICY exception_operation_insert ON exception_operations FOR INSERT WITH CHECK(
 actor_id=nullif(current_setting('app.platform_user',true),'')::uuid AND public.orca_exception_authorized(exception_id,true));
DO $$ DECLARE actor_role text; BEGIN
 FOREACH actor_role IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=actor_role) THEN EXECUTE format('GRANT SELECT,INSERT ON public.exception_operations TO %I',actor_role); END IF;
 END LOOP;
END $$;

-- Domain-owned gateways only prepare known operations. They never accept a
-- queue name, caller payload, replacement booking reference or financial value.
CREATE FUNCTION orca_order_exception_recover(exception_ref uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions;o public.orders;next_state public."OrderStatus";job_kind text;
BEGIN
 IF public.orca_exception_authorized(exception_ref,true) IS NOT TRUE THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF lower(e.aggregate_type)<>'order' OR e.status='RESOLVED' THEN RETURN jsonb_build_object('error','RETRY_UNSUPPORTED'); END IF;
 SELECT * INTO o FROM public.orders WHERE id=coalesce(e.order_id,e.aggregate_id) AND tenant_id=e.tenant_id FOR UPDATE;
 IF o.id IS NULL OR NOT EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=o.tenant_id AND t.status='ACTIVE' AND t.deleted_at IS NULL)
 THEN RETURN jsonb_build_object('error','SOURCE_UNAVAILABLE'); END IF;
 IF EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id)
 THEN RETURN jsonb_build_object('error','EXECUTION_EXISTS'); END IF;
 IF o.status='FAILED' AND (o.hold_reason IS NULL OR o.hold_reason='VALIDATION_FAILED') THEN next_state:='RECEIVED';job_kind:='NORMALIZE';
 ELSIF o.status='MANUAL_REVIEW' AND (o.hold_reason IS NULL OR o.hold_reason LIKE 'ALLOCATION%') THEN next_state:='VALIDATED';job_kind:='ALLOCATE';
 ELSIF o.status='RECEIVED' AND o.hold_reason IS NULL AND e.evidence_refs->>'queueKind'='NORMALIZE'
  AND e.evidence_refs->>'queueState' IN ('FAILED','DLQ') THEN next_state:='RECEIVED';job_kind:='NORMALIZE';
 ELSIF o.status::text IN ('VALIDATED','BACKORDER') AND o.hold_reason IS NULL AND e.evidence_refs->>'queueKind'='ALLOCATE'
  AND e.evidence_refs->>'queueState' IN ('FAILED','DLQ') THEN next_state:='VALIDATED';job_kind:='ALLOCATE';
 ELSE RETURN jsonb_build_object('error','SOURCE_STATE_CHANGED'); END IF;
 UPDATE public.orders SET status=next_state,hold_reason=NULL,version=version+1,updated_at=now() WHERE id=o.id;
 INSERT INTO public.order_status_history(id,tenant_id,order_id,from_status,to_status,reason,actor_scope,changed_by_platform_user_id,system_reference,updated_at)
 VALUES(gen_random_uuid(),o.tenant_id,o.id,o.status,next_state,'OPERATIONS.RETRY_REQUESTED','PLATFORM',nullif(current_setting('app.platform_user',true),'')::uuid,exception_ref::text,now());
 RETURN jsonb_build_object('kind',job_kind,'tenantId',o.tenant_id,'orderId',o.id);
END $$;

-- UC-114 exposes only the address being corrected, only to live Ops, and only
-- before any child execution/label. Manager/Admin read models never contain it.
CREATE FUNCTION orca_order_exception_correction_view(exception_ref uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions;o public.orders;
BEGIN
 IF public.orca_exception_authorized(exception_ref,true) IS NOT TRUE THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF lower(e.aggregate_type)<>'order' OR e.status='RESOLVED' THEN RETURN jsonb_build_object('error','CORRECTION_UNAVAILABLE'); END IF;
 SELECT * INTO o FROM public.orders WHERE id=coalesce(e.order_id,e.aggregate_id) AND tenant_id=e.tenant_id;
 IF o.id IS NULL OR o.kind::text<>'SALES' OR o.status::text NOT IN ('FAILED','MANUAL_REVIEW')
 OR (o.hold_reason IS NOT NULL AND o.hold_reason<>'VALIDATION_FAILED' AND o.hold_reason NOT LIKE 'ALLOCATION%')
 OR EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id)
 OR NOT EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=o.tenant_id AND t.status='ACTIVE' AND t.deleted_at IS NULL)
 THEN RETURN jsonb_build_object('error','CORRECTION_UNAVAILABLE'); END IF;
 RETURN jsonb_build_object('exceptionVersion',e.version,'orderVersion',o.version,'recipientAddress',o.recipient_address,'toProvinceCode',o.to_province_code,'toWardCode',o.to_ward_code);
END $$;
CREATE FUNCTION orca_order_exception_can_correct(exception_ref uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.operational_exceptions e JOIN public.orders o ON o.id=coalesce(e.order_id,e.aggregate_id) AND o.tenant_id=e.tenant_id
 WHERE e.id=exception_ref AND lower(e.aggregate_type)='order' AND e.status<>'RESOLVED' AND o.kind::text='SALES' AND o.status::text IN ('FAILED','MANUAL_REVIEW')
 AND (o.hold_reason IS NULL OR o.hold_reason='VALIDATION_FAILED' OR o.hold_reason LIKE 'ALLOCATION%')
 AND public.orca_exception_authorized(e.id,false) AND public.orca_exception_assignee_allowed(e.id,nullif(current_setting('app.platform_user',true),'')::uuid)
 AND EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=o.tenant_id AND t.status='ACTIVE' AND t.deleted_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id))
$$;
CREATE FUNCTION orca_order_exception_correct(exception_ref uuid,operation_ref uuid,expected_order_version integer,new_address text,province text,ward text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions;o public.orders;before_values jsonb;after_values jsonb;
BEGIN
 IF public.orca_exception_authorized(exception_ref,true) IS NOT TRUE THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
 IF operation_ref IS NULL OR expected_order_version IS NULL OR expected_order_version<1 OR new_address IS NULL OR length(btrim(new_address)) NOT BETWEEN 5 AND 500
 OR province IS NULL OR length(province) NOT BETWEEN 1 AND 20 OR ward IS NULL OR length(ward) NOT BETWEEN 1 AND 20
 THEN RETURN jsonb_build_object('error','INVALID_CORRECTION'); END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 SELECT * INTO o FROM public.orders WHERE id=coalesce(e.order_id,e.aggregate_id) AND tenant_id=e.tenant_id FOR UPDATE;
 before_values:=public.orca_order_exception_correction_view(exception_ref);
 IF before_values ? 'error' THEN RETURN before_values; END IF;
 IF o.version<>expected_order_version THEN RETURN jsonb_build_object('error','STALE_VERSION'); END IF;
 UPDATE public.orders SET recipient_address=btrim(new_address),to_province_code=province,to_ward_code=ward,to_district_code=NULL,
  address_normalized_at=NULL,validated_at=NULL,status='RECEIVED',hold_reason=NULL,version=version+1,updated_at=now() WHERE id=o.id;
 after_values:=jsonb_build_object('exceptionVersion',e.version+1,'orderVersion',o.version+1,'recipientAddress',btrim(new_address),'toProvinceCode',province,'toWardCode',ward);
 INSERT INTO public.order_status_history(id,tenant_id,order_id,from_status,to_status,reason,actor_scope,changed_by_platform_user_id,system_reference,updated_at)
 VALUES(gen_random_uuid(),o.tenant_id,o.id,o.status,'RECEIVED','OPERATIONS.ADDRESS_CORRECTED','PLATFORM',nullif(current_setting('app.platform_user',true),'')::uuid,operation_ref::text,now());
 RETURN jsonb_build_object('job',jsonb_build_object('kind','NORMALIZE','tenantId',o.tenant_id,'orderId',o.id),
  'evidence',jsonb_build_object('before',before_values,'after',after_values));
END $$;

CREATE FUNCTION orca_dispatch_exception_recover(exception_ref uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions;p public.packing_records;f public.fulfillment_orders;o public.orders;s public.shipments;packing_ref uuid;
BEGIN
 IF public.orca_exception_authorized(exception_ref,true) IS NOT TRUE THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF e.status='RESOLVED' THEN RETURN jsonb_build_object('error','ALREADY_RESOLVED'); END IF;
 IF lower(e.aggregate_type)='shipment' THEN SELECT packing_record_id INTO packing_ref FROM public.shipments WHERE id=e.aggregate_id AND tenant_id=e.tenant_id;
 ELSIF lower(e.aggregate_type) IN ('packing','package') THEN packing_ref:=e.aggregate_id;
 ELSIF lower(e.aggregate_type) IN ('fulfillment_order','dispatch') THEN SELECT id INTO packing_ref FROM public.packing_records WHERE fulfillment_order_id=e.aggregate_id AND tenant_id=e.tenant_id;
 ELSE RETURN jsonb_build_object('error','RETRY_UNSUPPORTED'); END IF;
 SELECT * INTO p FROM public.packing_records WHERE id=packing_ref AND tenant_id=e.tenant_id;
 IF p.id IS NULL OR p.packed_at IS NULL OR p.content_verified_at IS NULL OR p.warehouse_id IS DISTINCT FROM e.warehouse_id
 THEN RETURN jsonb_build_object('error','PACKED_EVIDENCE_REQUIRED'); END IF;
 SELECT o1.* INTO o FROM public.orders o1 JOIN public.fulfillment_orders f1 ON f1.parent_order_id=o1.id WHERE f1.id=p.fulfillment_order_id FOR UPDATE OF o1;
 SELECT * INTO f FROM public.fulfillment_orders WHERE id=p.fulfillment_order_id FOR UPDATE;
 IF o.id IS NULL OR o.status::text IN ('CANCELLED','FAILED','ON_HOLD','MANUAL_REVIEW','DELIVERED','RETURNED','COMPLETED_WITH_EXCEPTION')
 OR o.hold_reason IS NOT NULL OR f.status::text NOT IN ('PACKED','PACKED_AWAITING_LABEL','LABEL_VERIFYING','LABEL_CREATED') OR f.handed_over_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM public.tenants t WHERE t.id=o.tenant_id AND t.status='ACTIVE' AND t.deleted_at IS NULL)
 THEN RETURN jsonb_build_object('error','SOURCE_STATE_CHANGED'); END IF;
 SELECT * INTO s FROM public.shipments WHERE tenant_id=p.tenant_id AND packing_record_id=p.id ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE;
 IF s.id IS NOT NULL THEN
  IF lower(e.aggregate_type)='shipment' AND s.id<>e.aggregate_id THEN RETURN jsonb_build_object('error','SOURCE_SUPERSEDED'); END IF;
  IF s.label_url IS NOT NULL OR s.picked_up_at IS NOT NULL OR s.delivered_at IS NOT NULL OR s.cancelled_at IS NOT NULL
   OR s.booking_state::text NOT IN ('INTENT','FAILED','REQUESTED','UNKNOWN','CONFIRMED')
   OR EXISTS(SELECT 1 FROM public.shipments other WHERE other.fulfillment_order_id=f.id AND other.active AND other.id<>s.id)
  THEN RETURN jsonb_build_object('error','ALREADY_COMPLETED'); END IF;
  IF s.lease_until>clock_timestamp() THEN RETURN jsonb_build_object('error','RETRY_IN_PROGRESS'); END IF;
  IF s.dispatch_snapshot IS NULL OR s.booking_ref IS NULL THEN RETURN jsonb_build_object('error','SOURCE_UNAVAILABLE'); END IF;
  -- Only a definitely FAILED booking returns to INTENT. UNKNOWN/REQUESTED must
  -- execute the existing resolve(stable booking_ref) path before any creation.
  UPDATE public.shipments SET active=true,booking_state=CASE WHEN booking_state='FAILED' THEN 'INTENT'::public."BookingState" ELSE booking_state END,
   retry_count=0,verify_count=0,next_attempt_at=now(),lease_token=NULL,lease_until=NULL,version=version+1,updated_at=now() WHERE id=s.id;
 END IF;
 RETURN jsonb_build_object('kind','DISPATCH','tenantId',p.tenant_id,'packageId',p.id);
END $$;

CREATE FUNCTION orca_pick_wave_exception_recover(exception_ref uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions;r public.pick_wave_requests;
BEGIN
 IF public.orca_exception_authorized(exception_ref,true) IS NOT TRUE THEN RETURN jsonb_build_object('error','FORBIDDEN'); END IF;
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF lower(e.aggregate_type)<>'pick_wave_request' OR e.status='RESOLVED' THEN RETURN jsonb_build_object('error','RETRY_UNSUPPORTED'); END IF;
 SELECT * INTO r FROM public.pick_wave_requests WHERE id=e.aggregate_id FOR UPDATE;
 IF r.id IS NULL OR r.warehouse_id IS DISTINCT FROM e.warehouse_id THEN RETURN jsonb_build_object('error','SOURCE_UNAVAILABLE'); END IF;
 IF r.status<>'FAILED' OR r.wave_id IS NOT NULL OR EXISTS(SELECT 1 FROM public.pick_waves w WHERE w.warehouse_id=r.warehouse_id AND w.wave_code='PICK-'||r.id::text)
 THEN RETURN jsonb_build_object('error','ALREADY_COMPLETED'); END IF;
 IF NOT public.orca_exception_user_warehouse(r.actor_id,r.warehouse_id) OR NOT public.orca_putaway_staff(r.assignee_id,r.warehouse_id)
 OR NOT EXISTS(SELECT 1 FROM public.platform_user_roles g JOIN public.roles role ON role.id=g.role_id JOIN public.platform_users u ON u.id=g.platform_user_id
 WHERE u.id=r.actor_id AND u.status='ACTIVE' AND u.deleted_at IS NULL AND g.revoked_at IS NULL AND role.deleted_at IS NULL AND role.code='WAREHOUSE_MANAGER')
 THEN RETURN jsonb_build_object('error','ASSIGNMENT_REVOKED'); END IF;
 UPDATE public.pick_wave_requests SET status='PENDING',error_code=NULL WHERE id=r.id;
 RETURN jsonb_build_object('kind','PICK_WAVE','requestId',r.id);
END $$;

CREATE FUNCTION orca_exception_retry_job_valid(exception_ref uuid,job jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e public.operational_exceptions;
BEGIN
 SELECT * INTO e FROM public.operational_exceptions WHERE id=exception_ref;
 IF e.id IS NULL OR jsonb_typeof(job) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
 IF job->>'kind' IN ('NORMALIZE','ALLOCATE') THEN
  RETURN lower(e.aggregate_type)='order' AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=coalesce(e.order_id,e.aggregate_id)
   AND o.tenant_id=e.tenant_id AND o.hold_reason IS NULL AND o.status::text=CASE WHEN job->>'kind'='NORMALIZE' THEN 'RECEIVED' ELSE 'VALIDATED' END
   AND job=jsonb_build_object('kind',job->>'kind','tenantId',o.tenant_id,'orderId',o.id)
   AND NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id));
 ELSIF job->>'kind'='DISPATCH' THEN
  RETURN EXISTS(SELECT 1 FROM public.packing_records p JOIN public.fulfillment_orders f ON f.id=p.fulfillment_order_id
   WHERE p.tenant_id=e.tenant_id AND p.warehouse_id=e.warehouse_id AND p.packed_at IS NOT NULL AND p.content_verified_at IS NOT NULL
   AND ((lower(e.aggregate_type) IN ('packing','package') AND p.id=e.aggregate_id)
    OR (lower(e.aggregate_type)='shipment' AND EXISTS(SELECT 1 FROM public.shipments s WHERE s.id=e.aggregate_id AND s.packing_record_id=p.id))
    OR (lower(e.aggregate_type) IN ('fulfillment_order','dispatch') AND f.id=e.aggregate_id))
   AND job=jsonb_build_object('kind','DISPATCH','tenantId',p.tenant_id,'packageId',p.id));
 ELSIF job->>'kind'='PICK_WAVE' THEN
  RETURN lower(e.aggregate_type)='pick_wave_request' AND EXISTS(SELECT 1 FROM public.pick_wave_requests r
   WHERE r.id=e.aggregate_id AND r.warehouse_id=e.warehouse_id AND r.status='PENDING' AND r.wave_id IS NULL
   AND job=jsonb_build_object('kind','PICK_WAVE','requestId',r.id));
 END IF;
 RETURN false;
END $$;
CREATE FUNCTION orca_exception_operation_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Exception operations are immutable' USING ERRCODE='42501'; END IF;
 IF public.orca_exception_authorized(NEW.exception_id,true) IS NOT TRUE
 OR NEW.actor_id IS DISTINCT FROM nullif(current_setting('app.platform_user',true),'')::uuid
 OR (NEW.kind='RETRY' AND public.orca_exception_retry_job_valid(NEW.exception_id,NEW.retry_job) IS NOT TRUE)
 THEN RAISE EXCEPTION 'Invalid exception operation authority or target' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exception_operation_immutable BEFORE INSERT OR UPDATE OR DELETE ON exception_operations
 FOR EACH ROW EXECUTE FUNCTION orca_exception_operation_guard();
CREATE FUNCTION orca_exception_update_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.actor_scope',true)='PLATFORM' AND current_setting('app.orca_action',true) IN ('exception.read','exception.update') THEN
  IF public.orca_exception_authorized(OLD.id,true) IS NOT TRUE OR NEW.version<>OLD.version+1
  OR (to_jsonb(NEW)-ARRAY['version','status','assigned_to_platform_user_id','resolution_ref','updated_at'])
   IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','status','assigned_to_platform_user_id','resolution_ref','updated_at'])
  OR (NEW.assigned_to_platform_user_id IS DISTINCT FROM OLD.assigned_to_platform_user_id AND NEW.assigned_to_platform_user_id IS NOT NULL
   AND public.orca_exception_assignee_allowed(OLD.id,NEW.assigned_to_platform_user_id) IS NOT TRUE)
  OR (OLD.status='RESOLVED' AND (NEW.status,NEW.assigned_to_platform_user_id,NEW.resolution_ref) IS DISTINCT FROM (OLD.status,OLD.assigned_to_platform_user_id,OLD.resolution_ref))
  OR (NEW.status='RESOLVED' AND OLD.status<>'RESOLVED' AND public.orca_exception_business_resolved(OLD.id) IS NOT TRUE)
  THEN RAISE EXCEPTION 'Invalid exception state transition' USING ERRCODE='42501'; END IF;
 ELSIF NEW.version=OLD.version THEN
  -- Existing business owners may resolve their own exceptions through their
  -- original actions. Their changes must invalidate stale investigation forms.
  NEW.version:=OLD.version+1;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exception_update_guard BEFORE UPDATE ON operational_exceptions FOR EACH ROW EXECUTE FUNCTION orca_exception_update_guard();

CREATE FUNCTION orca_exception_retry_event_allowed(event_ref uuid,exception_ref uuid,seller uuid,warehouse uuid,owner text,event_type text,event_payload jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.orca_action',true)='exception.update' AND owner=CASE WHEN seller IS NULL THEN 'PLATFORM' ELSE 'TENANT' END AND event_type='operations.retry_requested'
 AND public.orca_exception_authorized(exception_ref,true) AND EXISTS(SELECT 1 FROM public.exception_operations op
 JOIN public.operational_exceptions e ON e.id=op.exception_id WHERE op.exception_id=exception_ref AND op.operation_id=event_ref AND op.kind='RETRY'
 AND op.actor_id=nullif(current_setting('app.platform_user',true),'')::uuid AND e.tenant_id IS NOT DISTINCT FROM seller AND e.warehouse_id IS NOT DISTINCT FROM warehouse
 AND event_payload=jsonb_build_object('schemaVersion',1,'operationId',op.operation_id,'exceptionId',op.exception_id,'job',op.retry_job))
$$;
-- Preserve every producer extension already added by intake, receipts, billing
-- and notifications. Only the new exception action takes the new branch.
DO $$ DECLARE policy record; BEGIN
 FOR policy IN SELECT polname,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy
 WHERE polrelid='public.outbox_events'::regclass AND polname IN ('orca_create','orca_create_guard') LOOP
  EXECUTE format('ALTER POLICY %I ON public.outbox_events WITH CHECK (CASE WHEN current_setting(''app.orca_action'',true) IN (''exception.read'',''exception.update'') THEN aggregate_type=''exception'' AND public.orca_exception_retry_event_allowed(id,aggregate_id,tenant_id,warehouse_id,owner_scope::text,type,payload) ELSE (%s) END)',policy.polname,policy.checked);
 END LOOP;
END $$;

CREATE FUNCTION orca_operations_worker(job text,action text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL AND nullif(current_setting('app.seller_user',true),'') IS NULL
 AND nullif(current_setting('app.current_tenant',true),'') IS NULL AND nullif(current_setting('app.warehouse',true),'') IS NULL
 AND current_setting('app.system_job',true)=job AND current_setting('app.orca_action',true)=action
 AND ((job='exception_collect' AND action='exception.create') OR (job='exception_retry_relay' AND action IN ('outbox.read','outbox.update')))
$$;
CREATE FUNCTION orca_operations_pending_retries() RETURNS TABLE(id uuid,job jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.orca_operations_worker('exception_retry_relay','outbox.read') IS NOT TRUE THEN RAISE EXCEPTION 'Invalid operations relay' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT ev.id,op.retry_job FROM public.outbox_events ev JOIN public.exception_operations op
 ON op.operation_id=ev.id AND op.exception_id=ev.aggregate_id WHERE ev.type='operations.retry_requested'
 AND ev.owner_scope::text=CASE WHEN ev.tenant_id IS NULL THEN 'PLATFORM' ELSE 'TENANT' END AND ev.aggregate_type='exception' AND ev.status='PENDING' AND ev.available_at<=now()
 AND ev.payload=jsonb_build_object('schemaVersion',1,'operationId',op.operation_id,'exceptionId',op.exception_id,'job',op.retry_job)
 ORDER BY ev.created_at,ev.id LIMIT 100;
END $$;
CREATE FUNCTION orca_operations_retry_published(event_ref uuid,succeeded boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.orca_operations_worker('exception_retry_relay','outbox.update') IS NOT TRUE THEN RAISE EXCEPTION 'Invalid operations relay result' USING ERRCODE='42501'; END IF;
 UPDATE public.outbox_events ev SET status=CASE WHEN succeeded THEN 'PUBLISHED'::public."OutboxStatus" ELSE ev.status END,
  attempts=attempts+1,published_at=CASE WHEN succeeded THEN now() ELSE NULL END,
  available_at=CASE WHEN succeeded THEN available_at ELSE now()+interval '5 seconds'*least(60,attempts+1) END,
  last_error=CASE WHEN succeeded THEN NULL ELSE 'OPERATIONS.RETRY_QUEUE_UNAVAILABLE' END,updated_at=now()
 WHERE ev.id=event_ref AND ev.type='operations.retry_requested' AND ev.owner_scope::text=CASE WHEN ev.tenant_id IS NULL THEN 'PLATFORM' ELSE 'TENANT' END
 AND ev.aggregate_type='exception' AND ev.status='PENDING' AND EXISTS(SELECT 1 FROM public.exception_operations op
  WHERE op.operation_id=ev.id AND op.exception_id=ev.aggregate_id AND op.kind='RETRY'
  AND ev.payload=jsonb_build_object('schemaVersion',1,'operationId',op.operation_id,'exceptionId',op.exception_id,'job',op.retry_job));
END $$;

CREATE TABLE operations_collection_state(id integer PRIMARY KEY DEFAULT 1 CHECK(id=1),
 status text NOT NULL DEFAULT 'NOT_READY' CHECK(status IN ('NOT_READY','AVAILABLE','UNAVAILABLE','PARTIAL')),
 queues_scanned integer NOT NULL DEFAULT 0 CHECK(queues_scanned BETWEEN 0 AND 1000),checked_at timestamptz,last_success_at timestamptz);
INSERT INTO operations_collection_state(id) VALUES(1);
ALTER TABLE operations_collection_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations_collection_state FORCE ROW LEVEL SECURITY;
CREATE FUNCTION orca_operations_collection_health(state text,scanned integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.orca_operations_worker('exception_collect','exception.create') IS NOT TRUE THEN RAISE EXCEPTION 'Invalid operations collector' USING ERRCODE='42501'; END IF;
 IF state NOT IN ('AVAILABLE','UNAVAILABLE','PARTIAL') OR scanned NOT BETWEEN 0 AND 1000 THEN RAISE EXCEPTION 'Invalid collection health' USING ERRCODE='22023'; END IF;
 UPDATE public.operations_collection_state SET status=state,queues_scanned=scanned,checked_at=now(),
 last_success_at=CASE WHEN state='AVAILABLE' THEN now() ELSE last_success_at END WHERE id=1;
END $$;
CREATE FUNCTION orca_operations_collection_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.orca_exception_reader() IS NOT TRUE THEN RAISE EXCEPTION 'Invalid exception reader' USING ERRCODE='42501'; END IF;
 RETURN (SELECT jsonb_build_object('status',status,'queuesScanned',queues_scanned,'checkedAt',checked_at,'lastSuccessAt',last_success_at) FROM public.operations_collection_state WHERE id=1);
END $$;
CREATE FUNCTION orca_operations_collect_sources() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE inserted_orders integer;inserted_waves integer;
BEGIN
 IF public.orca_operations_worker('exception_collect','exception.create') IS NOT TRUE THEN RAISE EXCEPTION 'Invalid operations collector' USING ERRCODE='42501'; END IF;
 INSERT INTO public.operational_exceptions(id,tenant_id,aggregate_type,aggregate_id,reason_code,status,correlation_id,evidence_refs,order_id,source_key,updated_at)
 SELECT gen_random_uuid(),o.tenant_id,'order',o.id,
 CASE WHEN o.hold_reason ~ '^[A-Z0-9_.-]{1,80}$' THEN o.hold_reason ELSE 'ORDER.'||o.status::text END,
 'OPEN',o.id::text,jsonb_build_object('source','FAILED_ORDER','sourceVersion',o.version),o.id,'order:'||o.id::text||':'||o.version::text,now()
 FROM public.orders o WHERE o.status::text IN ('FAILED','MANUAL_REVIEW')
 AND NOT EXISTS(SELECT 1 FROM public.operational_exceptions e WHERE (e.order_id=o.id OR (e.aggregate_type='order' AND e.aggregate_id=o.id)) AND e.status<>'RESOLVED')
 ORDER BY o.updated_at,o.id LIMIT 500 ON CONFLICT(source_key) DO NOTHING;
 GET DIAGNOSTICS inserted_orders=ROW_COUNT;
 INSERT INTO public.operational_exceptions(id,warehouse_id,aggregate_type,aggregate_id,reason_code,status,correlation_id,evidence_refs,source_key,updated_at)
 SELECT gen_random_uuid(),r.warehouse_id,'pick_wave_request',r.id,'PICK.QUEUE_FAILED','OPEN',r.id::text,
 jsonb_build_object('source','FAILED_WAVE_REQUEST'),'pick-wave:'||r.id::text||':'||coalesce(r.error_code,'UNKNOWN'),now()
 FROM public.pick_wave_requests r WHERE r.status='FAILED' AND NOT EXISTS(SELECT 1 FROM public.operational_exceptions e
 WHERE e.aggregate_type='pick_wave_request' AND e.aggregate_id=r.id AND e.status<>'RESOLVED')
 ORDER BY r.created_at,r.id LIMIT 500 ON CONFLICT(source_key) DO NOTHING;
 GET DIAGNOSTICS inserted_waves=ROW_COUNT;
 RETURN inserted_orders+inserted_waves;
END $$;
CREATE FUNCTION orca_operations_collect_jobs(events jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE item jsonb;fingerprint text;kind text;state text;ref uuid;seller uuid;warehouse uuid;aggregate_kind text;aggregate_ref uuid;parent uuid;handled integer:=0;
BEGIN
 IF public.orca_operations_worker('exception_collect','exception.create') IS NOT TRUE THEN RAISE EXCEPTION 'Invalid operations collector' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(events) IS DISTINCT FROM 'array' OR jsonb_array_length(events)>500 THEN RAISE EXCEPTION 'Invalid collection batch' USING ERRCODE='22023'; END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(events) LOOP
  fingerprint:=item->>'fingerprint';kind:=item->>'kind';state:=item->>'state';
  IF fingerprint IS NULL OR fingerprint !~ '^[0-9a-f]{64}$' OR kind IS NULL OR kind NOT IN ('NORMALIZE','ALLOCATE','DISPATCH','PICK_WAVE','OTHER')
   OR state IS NULL OR state NOT IN ('FAILED','DLQ','COMPLETED') THEN RAISE EXCEPTION 'Invalid sanitized job metadata' USING ERRCODE='22023'; END IF;
  IF state='COMPLETED' THEN
   UPDATE public.operational_exceptions SET evidence_refs=evidence_refs||jsonb_build_object('queueState','COMPLETED'),version=version+1,updated_at=now()
    WHERE source_key='queue:'||fingerprint AND evidence_refs->>'queueState' IS DISTINCT FROM 'COMPLETED';
   CONTINUE;
  END IF;
  seller:=NULL;warehouse:=NULL;parent:=NULL;ref:=NULL;aggregate_kind:='queue';aggregate_ref:=gen_random_uuid();
  IF item->>'sourceId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' THEN ref:=(item->>'sourceId')::uuid; END IF;
  IF kind IN ('NORMALIZE','ALLOCATE') AND ref IS NOT NULL THEN
   SELECT o.tenant_id,o.id INTO seller,parent FROM public.orders o WHERE o.id=ref AND o.tenant_id::text=item->>'tenantId';
   IF parent IS NOT NULL THEN aggregate_kind:='order';aggregate_ref:=parent; END IF;
  ELSIF kind='DISPATCH' AND ref IS NOT NULL THEN
   SELECT p.tenant_id,p.warehouse_id INTO seller,warehouse FROM public.packing_records p WHERE p.id=ref AND p.tenant_id::text=item->>'tenantId';
   IF warehouse IS NOT NULL THEN aggregate_kind:='packing';aggregate_ref:=ref; END IF;
  ELSIF kind='PICK_WAVE' AND ref IS NOT NULL THEN
   SELECT r.warehouse_id INTO warehouse FROM public.pick_wave_requests r WHERE r.id=ref;
   IF warehouse IS NOT NULL THEN aggregate_kind:='pick_wave_request';aggregate_ref:=ref; END IF;
  END IF;
  IF aggregate_kind<>'queue' AND EXISTS(SELECT 1 FROM public.operational_exceptions e WHERE e.aggregate_type=aggregate_kind AND e.aggregate_id=aggregate_ref AND e.status<>'RESOLVED') THEN CONTINUE; END IF;
  INSERT INTO public.operational_exceptions(id,tenant_id,warehouse_id,aggregate_type,aggregate_id,order_id,reason_code,status,correlation_id,evidence_refs,source_key,updated_at)
  VALUES(gen_random_uuid(),seller,warehouse,aggregate_kind,aggregate_ref,parent,'QUEUE.'||state,'OPEN',fingerprint,
   jsonb_build_object('source','QUEUE','queueKind',kind,'queueState',state,'sourceDigest',fingerprint),'queue:'||fingerprint,now())
  ON CONFLICT(source_key) DO NOTHING;
  handled:=handled+1;
 END LOOP;
 RETURN handled;
END $$;

-- Explicit grants: internal helpers are not callable by arbitrary DB principals.
DO $$ DECLARE fn record; BEGIN
 FOR fn IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND (p.proname LIKE 'orca_exception_%' OR p.proname LIKE 'orca_operations_%'
  OR p.proname IN ('orca_order_exception_recover','orca_order_exception_correction_view','orca_order_exception_correct','orca_order_exception_can_correct','orca_dispatch_exception_recover','orca_pick_wave_exception_recover')) LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',fn.signature);
 END LOOP;
END $$;
DO $$ DECLARE actor_role text; BEGIN
 FOREACH actor_role IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=actor_role) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION orca_exception_reader(),orca_exception_scope(uuid,uuid,uuid,text,uuid,boolean),orca_exception_authorized(uuid,boolean),orca_exception_assignee_allowed(uuid,uuid),orca_exception_warehouses(),orca_exception_assignees(uuid),orca_exception_sources(uuid[]),orca_exception_business_resolved(uuid),orca_exception_retry_event_allowed(uuid,uuid,uuid,uuid,text,text,jsonb),orca_operations_collection_status(),orca_order_exception_recover(uuid),orca_dispatch_exception_recover(uuid),orca_pick_wave_exception_recover(uuid) TO %I',actor_role);
   EXECUTE format('GRANT EXECUTE ON FUNCTION orca_order_exception_correction_view(uuid),orca_order_exception_correct(uuid,uuid,integer,text,text,text),orca_order_exception_can_correct(uuid) TO %I',actor_role);
  END IF;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION orca_operations_pending_retries(),orca_operations_retry_published(uuid,boolean),
 orca_operations_collection_health(text,integer),orca_operations_collect_sources(),orca_operations_collect_jobs(jsonb) TO orca_worker_app;
-- PostgreSQL checks function privileges while preparing policy expressions,
-- including CASE branches belonging to another action. These predicates deny
-- worker sessions through orca_exception_reader; they grant no API impersonation.
GRANT EXECUTE ON FUNCTION orca_exception_scope(uuid,uuid,uuid,text,uuid,boolean),
 orca_exception_retry_event_allowed(uuid,uuid,uuid,uuid,text,text,jsonb) TO orca_worker_app;
COMMIT;
