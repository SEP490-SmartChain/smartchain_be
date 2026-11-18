-- Dedicated WF-05 API-key delegation; browser JWT routes remain supported.
BEGIN;
SET LOCAL lock_timeout='3s';
ALTER TABLE public.tenant_api_keys ADD COLUMN notification_owner_user_id uuid;
ALTER TABLE public.tenant_api_keys ADD CONSTRAINT tenant_api_keys_notification_owner_fk
 FOREIGN KEY(tenant_id,notification_owner_user_id) REFERENCES public.users(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE public.tenant_api_keys ADD CONSTRAINT tenant_api_keys_notification_scope_check CHECK (
 (notification_owner_user_id IS NULL AND NOT ('notifications:deliver'=ANY(scopes)))
 OR (notification_owner_user_id IS NOT NULL AND scopes=ARRAY['notifications:deliver']::text[]));
ALTER TABLE public.receipt_notifications ADD COLUMN claimed_by_api_key_id uuid;
ALTER TABLE public.receipt_notifications ADD CONSTRAINT receipt_notifications_api_key_fk
 FOREIGN KEY(tenant_id,claimed_by_api_key_id) REFERENCES public.tenant_api_keys(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE public.receipt_notifications ADD CONSTRAINT receipt_notifications_pending_key_check
 CHECK(status<>'PENDING' OR claimed_by_api_key_id IS NULL);

CREATE FUNCTION public.orca_notification_key_binding_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.notification_owner_user_id IS DISTINCT FROM OLD.notification_owner_user_id THEN
  RAISE EXCEPTION 'Notification key delegation is immutable; revoke and issue a new key' USING ERRCODE='42501';
 END IF;
 IF TG_OP='INSERT' AND NEW.notification_owner_user_id IS NOT NULL AND (
  current_setting('app.actor_scope',true) IS DISTINCT FROM 'TENANT'
  OR NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.current_tenant',true),'')::uuid
  OR NEW.notification_owner_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid
  OR NOT coalesce(public.orca_has_seller_role(ARRAY['SELLER_OWNER']),false)) THEN
  RAISE EXCEPTION 'Only the current Owner may delegate notification delivery' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_notification_key_binding_guard BEFORE INSERT OR UPDATE ON public.tenant_api_keys
 FOR EACH ROW EXECUTE FUNCTION public.orca_notification_key_binding_guard();

-- Boolean-only lookup; no credential/hash or directory data is exposed.
CREATE FUNCTION public.orca_notification_key_allowed(seller uuid, owner_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN nullif(current_setting('app.notification_api_key',true),'') IS NULL THEN true ELSE EXISTS (
  SELECT 1 FROM public.tenant_api_keys k JOIN public.tenants t ON t.id=k.tenant_id
  WHERE k.id=nullif(current_setting('app.notification_api_key',true),'')::uuid
   AND k.tenant_id=seller AND k.notification_owner_user_id=owner_user
   AND k.scopes=ARRAY['notifications:deliver']::text[]
   AND k.status='ACTIVE' AND k.revoked_at IS NULL AND k.deleted_at IS NULL
   AND (k.expires_at IS NULL OR k.expires_at>now())
   AND t.deleted_at IS NULL -- accepted-work notifications continue during intake suspension
   AND NOT EXISTS(SELECT 1 FROM public.user_roles g JOIN public.roles r ON r.id=g.role_id
    WHERE g.user_id=owner_user AND r.deleted_at IS NULL
     AND (g.tenant_id<>seller OR r.code NOT IN ('SELLER_OWNER','SELLER_STAFF')))
 ) END;
$$;
REVOKE ALL ON FUNCTION public.orca_notification_key_allowed(uuid,uuid) FROM PUBLIC;
DO $$ DECLARE principal text; BEGIN
 FOREACH principal IN ARRAY ARRAY['app_user','orca_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION public.orca_notification_key_allowed(uuid,uuid) TO %I',principal);
   EXECUTE format('GRANT UPDATE(claimed_by_api_key_id) ON public.receipt_notifications TO %I',principal);
  END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.orca_asn_notification_owner(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='TENANT'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND current_setting('app.orca_action',true) IN ('asn_notification.read','asn_notification.update')
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND public.orca_notification_key_allowed(seller,nullif(current_setting('app.seller_user',true),'')::uuid);
$$;

CREATE OR REPLACE FUNCTION orca_asn_notification_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE review public.receipt_reviews; header public.inbound_receipts; shipment public.inbound_shipments;
 actual bigint; accepted bigint; quarantined bigint; rejected bigint; expected jsonb; owner_email text;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Receipt notification evidence cannot be deleted' USING ERRCODE='42501'; END IF;
 IF TG_OP='INSERT' THEN
  SELECT * INTO review FROM public.receipt_reviews WHERE id=NEW.review_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id
   AND xmin=pg_current_xact_id()::text::xid;
  SELECT * INTO header FROM public.inbound_receipts WHERE id=review.receipt_id;
  SELECT * INTO shipment FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
  SELECT coalesce(sum(received_qty),0) INTO actual FROM public.receipt_counts WHERE receipt_id=header.id AND receiving_round=review.receiving_round;
  SELECT coalesce(sum(accepted_qty),0),coalesce(sum(quarantined_qty),0),coalesce(sum(rejected_qty),0)
   INTO accepted,quarantined,rejected FROM public.receiving_records r WHERE receipt_id=header.id AND EXISTS(SELECT 1 FROM public.receipt_counts c WHERE c.id=r.count_id AND c.receiving_round=review.receiving_round);
  expected=jsonb_build_object('asnId',shipment.id,'asnCode',shipment.asn_code,'receiptId',header.id,'reviewId',review.id,
   'receiptVersion',review.receipt_version,'receivedQty',actual,'acceptedQty',accepted,'quarantinedQty',quarantined,'rejectedQty',rejected);
  IF NOT coalesce(public.orca_asn_review_allowed(NEW.warehouse_id,'create'),false)
   OR review.id IS NULL OR review.decision<>'APPROVE' OR review.reviewed_by_platform_user_id<>nullif(current_setting('app.platform_user',true),'')::uuid
   OR header.receiving_round<>review.receiving_round OR header.status NOT IN ('APPROVED','COMPLETED') OR header.version<>review.receipt_version
   OR shipment.status::text<>(CASE header.status WHEN 'COMPLETED' THEN 'COMPLETED' ELSE 'READY_FOR_PUTAWAY' END)
   OR actual<>accepted+quarantined+rejected OR NEW.payload IS DISTINCT FROM expected
   OR NEW.status<>'PENDING' OR NEW.claim_ref IS NOT NULL OR NEW.claimed_by_user_id IS NOT NULL OR NEW.recipient IS NOT NULL
   OR NEW.claimed_at IS NOT NULL OR NEW.completed_at IS NOT NULL OR NEW.claimed_by_api_key_id IS NOT NULL THEN
   RAISE EXCEPTION 'Receipt notification requires the current approved physical evidence' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['status','claim_ref','claimed_by_user_id','claimed_by_api_key_id','recipient','claimed_at','completed_at','updated_at'])
  IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','claim_ref','claimed_by_user_id','claimed_by_api_key_id','recipient','claimed_at','completed_at','updated_at'])
  OR NOT coalesce(public.orca_asn_notification_owner(NEW.tenant_id),false) THEN
  RAISE EXCEPTION 'Notification identity, seller and payload are immutable' USING ERRCODE='42501'; END IF;
 IF OLD.status='PENDING' AND NEW.status='CLAIMED' THEN
  SELECT email INTO owner_email FROM public.users WHERE tenant_id=NEW.tenant_id AND id=nullif(current_setting('app.seller_user',true),'')::uuid
   AND status='ACTIVE' AND deleted_at IS NULL;
  IF NEW.claimed_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid
   OR NEW.claimed_by_api_key_id IS DISTINCT FROM nullif(current_setting('app.notification_api_key',true),'')::uuid
   OR NEW.recipient IS DISTINCT FROM owner_email OR NEW.claim_ref IS NULL OR NEW.claimed_at IS NULL
   OR NEW.claimed_at<OLD.created_at OR NEW.completed_at IS NOT NULL THEN
   RAISE EXCEPTION 'Claim recipient must be the authenticated active Owner' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.status='CLAIMED' AND NEW.status IN ('DELIVERED','FAILED','UNKNOWN')
  AND (NEW.claim_ref,NEW.claimed_by_user_id,NEW.claimed_by_api_key_id,NEW.recipient,NEW.claimed_at) IS NOT DISTINCT FROM (OLD.claim_ref,OLD.claimed_by_user_id,OLD.claimed_by_api_key_id,OLD.recipient,OLD.claimed_at)
  AND NEW.claimed_by_user_id=nullif(current_setting('app.seller_user',true),'')::uuid
  AND NEW.claimed_by_api_key_id IS NOT DISTINCT FROM nullif(current_setting('app.notification_api_key',true),'')::uuid
  AND NEW.completed_at IS NOT NULL AND NEW.completed_at>=NEW.claimed_at THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'Notification delivery requires its original claim; uncertain delivery cannot be reset' USING ERRCODE='42501';
END $$;

-- Physical putaway accepts the expected product's unambiguous barcode as well as its SKU.

COMMIT;
