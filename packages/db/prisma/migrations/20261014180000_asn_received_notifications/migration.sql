BEGIN;
SET LOCAL lock_timeout='3s';

CREATE UNIQUE INDEX receipt_reviews_tenant_id_id_warehouse_id_key ON receipt_reviews(tenant_id,id,warehouse_id);
CREATE TABLE receipt_notifications (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL, warehouse_id uuid NOT NULL, review_id uuid NOT NULL UNIQUE,
 payload jsonb NOT NULL, status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','CLAIMED','DELIVERED','FAILED','UNKNOWN')),
 claim_ref uuid, claimed_by_user_id uuid, recipient text, claimed_at timestamptz(6), completed_at timestamptz(6),
 created_at timestamptz(6) NOT NULL DEFAULT now(), updated_at timestamptz(6) NOT NULL,
 FOREIGN KEY(tenant_id,review_id,warehouse_id) REFERENCES receipt_reviews(tenant_id,id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(id) REFERENCES outbox_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(tenant_id,claimed_by_user_id) REFERENCES users(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK ((status='PENDING' AND claim_ref IS NULL AND claimed_by_user_id IS NULL AND recipient IS NULL AND claimed_at IS NULL AND completed_at IS NULL)
 OR (status<>'PENDING' AND claim_ref IS NOT NULL AND claimed_by_user_id IS NOT NULL AND length(recipient) BETWEEN 3 AND 320 AND claimed_at IS NOT NULL
 AND ((status='CLAIMED' AND completed_at IS NULL) OR (status IN ('DELIVERED','FAILED','UNKNOWN') AND completed_at>=claimed_at))))
);
CREATE INDEX receipt_notifications_tenant_id_status_created_at_id_idx ON receipt_notifications(tenant_id,status,created_at,id);
CREATE UNIQUE INDEX receipt_notifications_tenant_id_review_id_warehouse_id_key ON receipt_notifications(tenant_id,review_id,warehouse_id);
CREATE UNIQUE INDEX outbox_asn_received_review_key ON outbox_events(tenant_id,aggregate_id) WHERE type='asn.received';

CREATE FUNCTION orca_asn_notification_owner(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='TENANT'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND current_setting('app.orca_action',true) IN ('asn_notification.read','asn_notification.update')
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']);
$$;
ALTER TABLE receipt_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipt_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read ON receipt_notifications FOR SELECT USING(orca_asn_notification_owner(tenant_id));
CREATE POLICY orca_read_guard ON receipt_notifications AS RESTRICTIVE FOR SELECT USING(orca_asn_notification_owner(tenant_id));
CREATE POLICY orca_insert ON receipt_notifications FOR INSERT WITH CHECK(orca_asn_review_allowed(warehouse_id,'create'));
CREATE POLICY orca_insert_guard ON receipt_notifications AS RESTRICTIVE FOR INSERT WITH CHECK(orca_asn_review_allowed(warehouse_id,'create'));
CREATE POLICY orca_update ON receipt_notifications FOR UPDATE USING(orca_asn_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='asn_notification.update')
 WITH CHECK(orca_asn_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='asn_notification.update');
CREATE POLICY orca_update_guard ON receipt_notifications AS RESTRICTIVE FOR UPDATE USING(orca_asn_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='asn_notification.update')
 WITH CHECK(orca_asn_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='asn_notification.update');
CREATE POLICY orca_delete_guard ON receipt_notifications AS RESTRICTIVE FOR DELETE USING(false);

CREATE FUNCTION orca_asn_notification_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE review public.receipt_reviews; header public.inbound_receipts; shipment public.inbound_shipments;
 actual bigint; accepted bigint; quarantined bigint; rejected bigint; expected jsonb; owner_email text;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Receipt notification evidence cannot be deleted' USING ERRCODE='42501'; END IF;
 IF TG_OP='INSERT' THEN
  SELECT * INTO review FROM public.receipt_reviews WHERE id=NEW.review_id AND tenant_id=NEW.tenant_id AND warehouse_id=NEW.warehouse_id
   AND xmin=pg_current_xact_id()::text::xid;
  SELECT * INTO header FROM public.inbound_receipts WHERE id=review.receipt_id;
  SELECT * INTO shipment FROM public.inbound_shipments WHERE id=header.inbound_shipment_id;
  SELECT coalesce(sum(received_qty),0) INTO actual FROM public.receipt_counts WHERE receipt_id=header.id;
  SELECT coalesce(sum(accepted_qty),0),coalesce(sum(quarantined_qty),0),coalesce(sum(rejected_qty),0)
   INTO accepted,quarantined,rejected FROM public.receiving_records WHERE receipt_id=header.id;
  expected=jsonb_build_object('asnId',shipment.id,'asnCode',shipment.asn_code,'receiptId',header.id,'reviewId',review.id,
   'receiptVersion',review.receipt_version,'receivedQty',actual,'acceptedQty',accepted,'quarantinedQty',quarantined,'rejectedQty',rejected);
  IF NOT coalesce(public.orca_asn_review_allowed(NEW.warehouse_id,'create'),false)
   OR review.id IS NULL OR review.decision<>'APPROVE' OR review.reviewed_by_platform_user_id<>nullif(current_setting('app.platform_user',true),'')::uuid
   OR header.status<>'APPROVED' OR header.version<>review.receipt_version OR shipment.status<>'READY_FOR_PUTAWAY'
   OR actual<>accepted+quarantined+rejected OR NEW.payload IS DISTINCT FROM expected
   OR NEW.status<>'PENDING' OR NEW.claim_ref IS NOT NULL OR NEW.claimed_by_user_id IS NOT NULL OR NEW.recipient IS NOT NULL
   OR NEW.claimed_at IS NOT NULL OR NEW.completed_at IS NOT NULL THEN
   RAISE EXCEPTION 'Receipt notification requires the current approved physical evidence' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['status','claim_ref','claimed_by_user_id','recipient','claimed_at','completed_at','updated_at'])
  IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','claim_ref','claimed_by_user_id','recipient','claimed_at','completed_at','updated_at'])
  OR NOT coalesce(public.orca_asn_notification_owner(NEW.tenant_id),false) THEN
  RAISE EXCEPTION 'Notification identity, seller and payload are immutable' USING ERRCODE='42501'; END IF;
 IF OLD.status='PENDING' AND NEW.status='CLAIMED' THEN
  SELECT email INTO owner_email FROM public.users WHERE tenant_id=NEW.tenant_id AND id=nullif(current_setting('app.seller_user',true),'')::uuid
   AND status='ACTIVE' AND deleted_at IS NULL;
  IF NEW.claimed_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid
   OR NEW.recipient IS DISTINCT FROM owner_email OR NEW.claim_ref IS NULL OR NEW.claimed_at IS NULL
   OR NEW.claimed_at<OLD.created_at OR NEW.completed_at IS NOT NULL THEN
   RAISE EXCEPTION 'Claim recipient must be the authenticated active Owner' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.status='CLAIMED' AND NEW.status IN ('DELIVERED','FAILED','UNKNOWN')
  AND (NEW.claim_ref,NEW.claimed_by_user_id,NEW.recipient,NEW.claimed_at) IS NOT DISTINCT FROM (OLD.claim_ref,OLD.claimed_by_user_id,OLD.recipient,OLD.claimed_at)
  AND NEW.claimed_by_user_id=nullif(current_setting('app.seller_user',true),'')::uuid
  AND NEW.completed_at IS NOT NULL AND NEW.completed_at>=NEW.claimed_at THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'Notification delivery requires its original claim; uncertain delivery cannot be reset' USING ERRCODE='42501';
END $$;
CREATE TRIGGER orca_asn_notification_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_notifications
 FOR EACH ROW EXECUTE FUNCTION orca_asn_notification_guard();

CREATE FUNCTION orca_asn_received_outbox_allowed(event_type text,aggregate_type text,aggregate uuid,seller uuid,warehouse uuid,owner_scope text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT coalesce(public.orca_asn_review_allowed(warehouse,'create'),false) THEN RETURN false; END IF;
 RETURN event_type='asn.received' AND aggregate_type='receipt_review' AND owner_scope='TENANT'
  AND EXISTS(SELECT 1 FROM public.receipt_reviews r WHERE r.id=aggregate AND r.tenant_id=seller AND r.warehouse_id=warehouse
   AND r.decision='APPROVE' AND r.xmin=pg_current_xact_id()::text::xid);
END $$;
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid='outbox_events'::regclass AND polcmd='a' LOOP
  EXECUTE format('ALTER POLICY %I ON outbox_events WITH CHECK ((%s) OR public.orca_asn_received_outbox_allowed(type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text))',p.polname,p.checked);
 END LOOP;
END $$;

-- Narrow deferred checks read only linked evidence; request clients gain no outbox SELECT.
CREATE FUNCTION orca_asn_notification_commit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE event public.outbox_events; review public.receipt_reviews;
BEGIN
 SELECT * INTO event FROM public.outbox_events WHERE id=NEW.id;
 SELECT * INTO review FROM public.receipt_reviews WHERE id=NEW.review_id;
 IF event.id IS NULL OR event.tenant_id<>NEW.tenant_id OR event.warehouse_id<>NEW.warehouse_id
  OR event.type<>'asn.received' OR event.aggregate_type<>'receipt_review' OR event.aggregate_id<>NEW.review_id
  OR event.owner_scope<>'TENANT' OR event.status<>'PENDING' OR event.schema_version<>1
  OR event.payload IS DISTINCT FROM jsonb_build_object('eventId',NEW.id,'eventType','asn.received','schemaVersion',1,
   'occurredAt',event.payload->>'occurredAt','recordedAt',event.payload->>'recordedAt','ownerScope','TENANT',
   'tenantId',NEW.tenant_id,'warehouseId',NEW.warehouse_id,'payload',NEW.payload)
  OR (event.payload->>'occurredAt')::timestamptz IS DISTINCT FROM review.reviewed_at
  OR (event.payload->>'recordedAt')::timestamptz IS DISTINCT FROM review.reviewed_at THEN
  RAISE EXCEPTION 'Received event and source notification must commit together' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION orca_asn_notification_commit_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER orca_asn_notification_commit_guard AFTER INSERT ON receipt_notifications
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_asn_notification_commit_guard();
CREATE FUNCTION orca_asn_received_event_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.type='asn.received' AND NOT EXISTS(SELECT 1 FROM public.receipt_notifications n
  WHERE n.id=NEW.id AND n.review_id=NEW.aggregate_id AND n.tenant_id=NEW.tenant_id AND n.warehouse_id=NEW.warehouse_id
   AND n.xmin=pg_current_xact_id()::text::xid AND NEW.payload->'payload'=n.payload)
 THEN RAISE EXCEPTION 'new row violates row-level security policy for table outbox_events: received event requires its source-backed notification' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION orca_asn_received_event_guard() FROM PUBLIC;
CREATE TRIGGER orca_asn_received_event_guard BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION orca_asn_received_event_guard();
-- Expand phase: old API instances may still approve without the new notice during rollout.
-- New API writes review + notice + received event in its caller-owned transaction;
-- every new notice/event is source-bound and pair integrity is deferred to commit.

DROP POLICY fanout_outbox_topic_guard ON outbox_events;
CREATE POLICY fanout_outbox_topic_guard ON outbox_events AS RESTRICTIVE TO orca_worker_app
USING(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)))
WITH CHECK(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)));
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT SELECT,INSERT ON receipt_notifications TO app_user;
 GRANT UPDATE(status,claim_ref,claimed_by_user_id,recipient,claimed_at,completed_at,updated_at) ON receipt_notifications TO app_user;
END IF; END $$;
COMMIT;
