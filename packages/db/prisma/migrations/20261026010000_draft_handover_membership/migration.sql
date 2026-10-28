BEGIN;
SET LOCAL lock_timeout='5s';
-- Narrow capability: current assigned staff/manager can remove only a member of an unsigned draft.
-- No generic DELETE grant or resource-policy widening.
CREATE FUNCTION orca_remove_draft_manifest_shipment(warehouse_ref uuid,manifest_ref uuid,shipment_ref uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE state public."ManifestStatus"; affected integer;
BEGIN
 IF current_setting('app.orca_action',true)<>'handover.create'
 OR public.orca_pack_actor(warehouse_ref) IS NOT TRUE THEN
  RAISE EXCEPTION 'Assigned draft handover authority required' USING ERRCODE='42501';
 END IF;
 SELECT status INTO state FROM public.manifests WHERE id=manifest_ref AND warehouse_id=warehouse_ref FOR UPDATE;
 IF state IS DISTINCT FROM 'DRAFT'::public."ManifestStatus" THEN RETURN false; END IF;
 DELETE FROM public.manifest_shipments WHERE manifest_id=manifest_ref AND shipment_id=shipment_ref AND warehouse_id=warehouse_ref;
 GET DIAGNOSTICS affected=ROW_COUNT;
 IF affected<>1 THEN RETURN false; END IF;
 UPDATE public.manifests SET parcel_count=(SELECT count(*) FROM public.manifest_shipments WHERE manifest_id=manifest_ref),updated_at=now() WHERE id=manifest_ref;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION orca_remove_draft_manifest_shipment(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_remove_draft_manifest_shipment(uuid,uuid,uuid) TO app_user;
COMMIT;
