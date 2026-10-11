BEGIN;
SET LOCAL lock_timeout='3s';

-- An inline policy subquery requires inbound SELECT even for a non-arrival producer.
-- Keep the lookup behind a procedural, invoker-rights gate: no privilege expansion,
-- no SECURITY DEFINER and no ASN lookup for inventory/background actions.
CREATE FUNCTION orca_asn_arrival_outbox_allowed(shipment uuid, seller uuid, warehouse uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF public.orca_asn_arrival_allowed(warehouse) IS NOT TRUE THEN RETURN false; END IF;
 RETURN EXISTS (SELECT 1 FROM public.inbound_shipments s
  WHERE s.id=shipment AND s.tenant_id=seller AND s.warehouse_id=warehouse AND s.status='ARRIVED');
END $$;

-- Rebuild only the three INSERT checks extended by the arrival migration. Preserve
-- the pre-arrival resource, reservation-sweep and warehouse-evidence branches.
ALTER POLICY orca_create ON outbox_events WITH CHECK (
 CASE
  WHEN current_setting('app.system_job',true)='reservation_sweep' THEN public.orca_reservation_sweep_scope(tenant_id,warehouse_id)
  WHEN current_setting('app.orca_action',true)='asn_arrival.create' THEN
   type='asn.arrived' AND aggregate_type='asn' AND owner_scope='TENANT'
   AND public.orca_asn_arrival_outbox_allowed(aggregate_id,tenant_id,warehouse_id)
  ELSE public.orca_resource_allowed('outbox',tenant_id,warehouse_id,'create')
 END
);
ALTER POLICY orca_create_guard ON outbox_events WITH CHECK (
 CASE
  WHEN current_setting('app.system_job',true)='reservation_sweep' THEN public.orca_reservation_sweep_scope(tenant_id,warehouse_id)
  WHEN current_setting('app.orca_action',true)='asn_arrival.create' THEN
   type='asn.arrived' AND aggregate_type='asn' AND owner_scope='TENANT'
   AND public.orca_asn_arrival_outbox_allowed(aggregate_id,tenant_id,warehouse_id)
  ELSE public.orca_resource_allowed('outbox',tenant_id,warehouse_id,'create')
 END
);
ALTER POLICY orca_warehouse_outbox_evidence ON outbox_events WITH CHECK (
 CASE
  WHEN current_setting('app.system_job',true)='reservation_sweep' THEN public.orca_reservation_sweep_scope(tenant_id,warehouse_id)
  WHEN current_setting('app.orca_action',true)='asn_arrival.create' THEN
   type='asn.arrived' AND aggregate_type='asn' AND owner_scope='TENANT'
   AND public.orca_asn_arrival_outbox_allowed(aggregate_id,tenant_id,warehouse_id)
  ELSE
   split_part(current_setting('app.orca_action',true),'.',1) NOT IN ('warehouse','warehouse_status','warehouse_layout','warehouse_downtime') OR (
    owner_scope='PLATFORM' AND tenant_id IS NULL AND current_setting('app.actor_scope',true)='PLATFORM'
    AND payload->>'actorPlatformUserId'=current_setting('app.platform_user',true)
    AND (
     (current_setting('app.orca_action',true)='warehouse.create' AND type='warehouse.created' AND aggregate_type='warehouse' AND aggregate_id=warehouse_id)
     OR (current_setting('app.orca_action',true)='warehouse.update' AND type='warehouse.updated' AND aggregate_type='warehouse' AND aggregate_id=warehouse_id)
     OR (current_setting('app.orca_action',true)='warehouse_status.update' AND type='warehouse.status_changed' AND aggregate_type='warehouse' AND aggregate_id=warehouse_id)
     OR (current_setting('app.orca_action',true)='warehouse_downtime.create' AND type='warehouse.downtime_scheduled' AND aggregate_type='warehouse' AND aggregate_id=warehouse_id)
     OR (current_setting('app.orca_action',true) IN ('warehouse_layout.create','warehouse_layout.update') AND (
      (type='warehouse.zone_changed' AND aggregate_type='warehouse_zone' AND EXISTS(SELECT 1 FROM warehouse_zones z WHERE z.id=aggregate_id AND z.warehouse_id=outbox_events.warehouse_id))
      OR (type='warehouse.bin_changed' AND aggregate_type='warehouse_bin' AND EXISTS(SELECT 1 FROM bin_locations b WHERE b.id=aggregate_id AND b.warehouse_id=outbox_events.warehouse_id))
     ))
    )
   )
 END
);
COMMIT;
