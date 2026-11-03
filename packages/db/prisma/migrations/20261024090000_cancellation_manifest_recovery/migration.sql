BEGIN;
SET LOCAL lock_timeout='5s';

-- Bound to the cancellation lease and its already-locked parent. Signed evidence
-- is never removed; draft membership and its count change in the stock transaction.
CREATE FUNCTION orca_detach_cancellation_manifests(parent_ref uuid,token uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE manifest_ref uuid; state public."ManifestStatus";
BEGIN
 IF public.orca_cancel_lease(parent_ref,token) IS NOT TRUE THEN
  RAISE EXCEPTION 'Cancellation lease required' USING ERRCODE='42501';
 END IF;
 FOR manifest_ref IN
  SELECT DISTINCT m.id FROM public.manifests m
  JOIN public.manifest_shipments ms ON ms.manifest_id=m.id
  JOIN public.shipments s ON s.id=ms.shipment_id
  JOIN public.fulfillment_orders f ON f.id=s.fulfillment_order_id
  WHERE f.parent_order_id=parent_ref AND f.tenant_id::text=current_setting('app.current_tenant',true)
  ORDER BY m.id
 LOOP
  SELECT status INTO state FROM public.manifests WHERE id=manifest_ref FOR UPDATE;
  IF state IS DISTINCT FROM 'DRAFT'::public."ManifestStatus" THEN
   RAISE EXCEPTION 'Signed manifest cannot be cancelled' USING ERRCODE='23514';
  END IF;
  DELETE FROM public.manifest_shipments ms USING public.shipments s,public.fulfillment_orders f
  WHERE ms.manifest_id=manifest_ref AND ms.shipment_id=s.id AND s.fulfillment_order_id=f.id
   AND f.parent_order_id=parent_ref AND f.tenant_id::text=current_setting('app.current_tenant',true);
  UPDATE public.manifests SET parcel_count=(SELECT count(*) FROM public.manifest_shipments WHERE manifest_id=manifest_ref),updated_at=now()
  WHERE id=manifest_ref;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION orca_detach_cancellation_manifests(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_detach_cancellation_manifests(uuid,uuid) TO orca_worker_app;

-- Ops has no seller identity. This bounded projection uses the same live,
-- all-child warehouse gate as cancellation commands, including scope revocation.
CREATE FUNCTION orca_cancellation_candidates(search_code text,after_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF current_setting('app.actor_scope',true) IS DISTINCT FROM 'PLATFORM'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'order_cancel.read'
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.system_job',true),'') IS NOT NULL
  OR public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']) IS NOT TRUE
 THEN RAISE EXCEPTION 'Ops cancellation scope required' USING ERRCODE='42501'; END IF;
 IF search_code IS NOT NULL AND length(search_code)>120 THEN
  RAISE EXCEPTION 'Invalid order search' USING ERRCODE='22023';
 END IF;
 WITH candidates AS (
  SELECT o.id,o.external_order_code,o.status,o.version,o.hold_reason,t.name AS seller_name,
   ARRAY(SELECT DISTINCT w.name FROM public.fulfillment_orders f JOIN public.warehouses w ON w.id=f.warehouse_id
     WHERE f.parent_order_id=o.id ORDER BY w.name) AS warehouses
  FROM public.orders o JOIN public.tenants t ON t.id=o.tenant_id
  WHERE public.orca_cancel_actor(o.id)
   AND o.status::text NOT IN ('DISPATCHED','IN_TRANSIT','PARTIALLY_DELIVERED','DELIVERED','RETURNED','CANCELLED')
   AND NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f WHERE f.parent_order_id=o.id AND
    (f.handed_over_at IS NOT NULL OR f.status::text IN ('HANDED_OVER','DISPATCHED','RETURN_PENDING')))
   AND NOT EXISTS(SELECT 1 FROM public.fulfillment_orders f JOIN public.shipments s ON s.fulfillment_order_id=f.id
    WHERE f.parent_order_id=o.id AND (s.picked_up_at IS NOT NULL OR s.delivered_at IS NOT NULL))
   AND (nullif(search_code,'') IS NULL OR o.external_order_code=search_code)
   AND (after_id IS NULL OR o.id>after_id)
  ORDER BY o.id LIMIT 51
 ), page AS (SELECT * FROM candidates ORDER BY id LIMIT 50)
 SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(jsonb_build_object(
  'id',id,'orderCode',external_order_code,'status',status,'version',version,'holdReason',hold_reason,
  'sellerName',seller_name,'warehouses',warehouses) ORDER BY id) FROM page),'[]'::jsonb),
  'nextCursor',CASE WHEN (SELECT count(*) FROM candidates)>50 THEN (SELECT id FROM page ORDER BY id DESC LIMIT 1) ELSE NULL END)
 INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION orca_cancellation_candidates(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_cancellation_candidates(text,uuid) TO app_user;
COMMIT;
