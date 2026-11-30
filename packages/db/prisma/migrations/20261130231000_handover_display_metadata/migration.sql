BEGIN;

-- Read only the labels for ready parcels. Keep the carrier account and order tables
-- behind their existing policies instead of granting packing users table access.
CREATE FUNCTION public.orca_handover_display(p_shipment_ids uuid[])
RETURNS TABLE(
  "shipmentId" uuid,
  "carrierName" text,
  "accountEnvironment" text,
  "orderCode" text,
  "sequenceNo" integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT s.id, c.name, a.environment::text, o.external_order_code, f.sequence_no
  FROM public.shipments AS s
  JOIN public.fulfillment_orders AS f
    ON f.id=s.fulfillment_order_id AND f.tenant_id=s.tenant_id AND f.warehouse_id=s.warehouse_id
  JOIN public.orders AS o ON o.id=f.parent_order_id AND o.tenant_id=f.tenant_id
  JOIN public.carriers AS c ON c.id=s.carrier_id
  LEFT JOIN public.carrier_accounts AS a
    ON a.id=s.carrier_account_id AND a.warehouse_id=s.warehouse_id AND a.carrier_id=s.carrier_id
  WHERE session_user IN ('app_user','orca_app')
    AND current_setting('app.orca_action',true)='handover.read'
    AND public.orca_pack_actor(nullif(current_setting('app.warehouse',true),'')::uuid)
    AND s.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
    AND cardinality(p_shipment_ids) BETWEEN 1 AND 100
    AND s.id=ANY(p_shipment_ids)
    AND s.active AND s.booking_state='CONFIRMED' AND s.direction='OUTBOUND'
    AND s.status='LABEL_CREATED' AND f.status='LABEL_CREATED'
    AND NOT EXISTS (
      SELECT 1 FROM public.manifest_shipments AS m WHERE m.shipment_id=s.id
    )
$$;

REVOKE ALL ON FUNCTION public.orca_handover_display(uuid[]) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
  FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_handover_display(uuid[]) TO %I',principal);
    END IF;
  END LOOP;
END $$;

COMMIT;
