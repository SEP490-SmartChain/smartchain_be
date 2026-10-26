BEGIN;
SET LOCAL lock_timeout='3s';

CREATE TABLE seller_notifications (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 dedup_key text NOT NULL CHECK(length(dedup_key) BETWEEN 1 AND 240),
 family text NOT NULL CHECK(family IN ('BILLING','ORDERS')),
 payload jsonb NOT NULL,
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','CLAIMED','DELIVERED','FAILED','UNKNOWN','SUPPRESSED')),
 claim_ref uuid,claimed_by_user_id uuid,recipient text,claimed_at timestamptz(6),completed_at timestamptz(6),
 created_at timestamptz(6) NOT NULL DEFAULT now(),updated_at timestamptz(6) NOT NULL,
 FOREIGN KEY(id) REFERENCES outbox_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(tenant_id,claimed_by_user_id) REFERENCES users(tenant_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK((status IN ('PENDING','SUPPRESSED') AND claim_ref IS NULL AND claimed_by_user_id IS NULL AND recipient IS NULL AND claimed_at IS NULL
   AND ((status='PENDING' AND completed_at IS NULL) OR (status='SUPPRESSED' AND completed_at IS NOT NULL)))
 OR (status IN ('CLAIMED','DELIVERED','FAILED','UNKNOWN') AND claim_ref IS NOT NULL AND claimed_by_user_id IS NOT NULL
   AND length(recipient) BETWEEN 3 AND 320 AND claimed_at IS NOT NULL
   AND ((status='CLAIMED' AND completed_at IS NULL) OR (status<>'CLAIMED' AND completed_at>=claimed_at)))),
 CHECK(payload->>'topic' IN ('invoice.issued','invoice.due_soon','payout.sent','payout.approved','payout.review_reminder','order.on_hold','order.backorder','order.hold_reminder','order.backorder_followup')),
 CHECK((family='ORDERS')=(payload->>'topic' LIKE 'order.%')),
 CHECK(dedup_key=(payload->>'topic')||':'||(payload->>'resourceId')||':'||(payload->>'sourceVersion'))
);
CREATE UNIQUE INDEX seller_notifications_tenant_id_dedup_key_key ON seller_notifications(tenant_id,dedup_key);
CREATE INDEX seller_notifications_tenant_id_family_status_created_at_id_idx ON seller_notifications(tenant_id,family,status,created_at,id);

CREATE FUNCTION orca_seller_notification_owner(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='TENANT'
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND current_setting('app.orca_action',true) IN ('seller_notification.read','seller_notification.create','seller_notification.update','finance.read','orders.read')
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER']);
$$;
ALTER TABLE seller_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE seller_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY orca_read ON seller_notifications FOR SELECT USING(orca_seller_notification_owner(tenant_id));
CREATE POLICY orca_read_guard ON seller_notifications AS RESTRICTIVE FOR SELECT USING(orca_seller_notification_owner(tenant_id));
CREATE POLICY orca_create ON seller_notifications FOR INSERT WITH CHECK(orca_seller_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='seller_notification.create');
CREATE POLICY orca_create_guard ON seller_notifications AS RESTRICTIVE FOR INSERT WITH CHECK(orca_seller_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='seller_notification.create');
CREATE POLICY orca_update ON seller_notifications FOR UPDATE USING(orca_seller_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='seller_notification.update') WITH CHECK(orca_seller_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='seller_notification.update');
CREATE POLICY orca_update_guard ON seller_notifications AS RESTRICTIVE FOR UPDATE USING(orca_seller_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='seller_notification.update') WITH CHECK(orca_seller_notification_owner(tenant_id) AND current_setting('app.orca_action',true)='seller_notification.update');
CREATE POLICY orca_delete_guard ON seller_notifications AS RESTRICTIVE FOR DELETE USING(false);

CREATE FUNCTION orca_seller_notification_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE owner_email text;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Notification delivery evidence cannot be deleted' USING ERRCODE='42501'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'PENDING' OR NEW.claim_ref IS NOT NULL OR NEW.claimed_at IS NOT NULL OR NEW.completed_at IS NOT NULL
   OR NEW.payload IS DISTINCT FROM jsonb_build_object('topic',NEW.payload->>'topic','resourceId',NEW.payload->>'resourceId','sourceVersion',NEW.payload->>'sourceVersion',
     'occurredAt',NEW.payload->>'occurredAt','notBefore',NEW.payload->>'notBefore','expiresAt',NEW.payload->>'expiresAt')
   OR (NEW.payload->>'resourceId')::uuid IS NULL OR length(NEW.payload->>'sourceVersion') NOT BETWEEN 1 AND 100
   OR (NEW.payload->>'occurredAt')::timestamptz IS NULL OR (NEW.payload->>'notBefore')::timestamptz IS NULL THEN
   RAISE EXCEPTION 'Notification requires a closed versioned source projection' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['status','claim_ref','claimed_by_user_id','recipient','claimed_at','completed_at','updated_at'])
  IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','claim_ref','claimed_by_user_id','recipient','claimed_at','completed_at','updated_at']) THEN
  RAISE EXCEPTION 'Notification source and seller are immutable' USING ERRCODE='42501'; END IF;
 IF OLD.status='PENDING' AND NEW.status='SUPPRESSED' AND NEW.completed_at IS NOT NULL THEN RETURN NEW; END IF;
 IF OLD.status='PENDING' AND NEW.status='CLAIMED' THEN
  SELECT email INTO owner_email FROM users WHERE tenant_id=NEW.tenant_id AND id=nullif(current_setting('app.seller_user',true),'')::uuid AND status='ACTIVE' AND deleted_at IS NULL;
  IF NEW.claimed_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid OR NEW.recipient IS DISTINCT FROM owner_email
   OR NEW.claim_ref IS NULL OR NEW.claimed_at IS NULL OR NEW.claimed_at<OLD.created_at OR NEW.completed_at IS NOT NULL THEN
   RAISE EXCEPTION 'Claim requires the authenticated active Owner' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.status='CLAIMED' AND NEW.status IN ('DELIVERED','FAILED','UNKNOWN')
  AND (NEW.claim_ref,NEW.claimed_by_user_id,NEW.recipient,NEW.claimed_at) IS NOT DISTINCT FROM (OLD.claim_ref,OLD.claimed_by_user_id,OLD.recipient,OLD.claimed_at)
  AND NEW.claimed_by_user_id=nullif(current_setting('app.seller_user',true),'')::uuid
  AND NEW.completed_at>=NEW.claimed_at THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'A delivery cannot be reset or claimed twice' USING ERRCODE='42501';
END $$;
CREATE TRIGGER orca_seller_notification_guard BEFORE INSERT OR UPDATE OR DELETE ON seller_notifications FOR EACH ROW EXECUTE FUNCTION orca_seller_notification_guard();

CREATE FUNCTION orca_seller_notification_outbox_allowed(event_type text,aggregate_type text,aggregate uuid,seller uuid,warehouse uuid,owner_scope text,event_id uuid,event_payload jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 -- Keep unrelated financial/order workers outside this table's ACL entirely.
 IF event_type IS DISTINCT FROM 'seller.notification_requested' OR aggregate_type IS DISTINCT FROM 'seller_notification'
  OR aggregate IS DISTINCT FROM event_id OR warehouse IS NOT NULL OR owner_scope IS DISTINCT FROM 'TENANT'
  OR current_setting('app.orca_action',true) IS DISTINCT FROM 'seller_notification.create'
  OR NOT coalesce(public.orca_seller_notification_owner(seller),false) THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.seller_notifications n WHERE n.id=event_id AND n.tenant_id=seller AND n.xmin=pg_current_xact_id()::text::xid AND n.status='PENDING'
  AND event_payload=jsonb_build_object('eventId',event_id,'eventType',event_type,'schemaVersion',1,'occurredAt',event_payload->>'occurredAt',
   'recordedAt',event_payload->>'recordedAt','ownerScope','TENANT','tenantId',seller,'warehouseId',NULL,'payload',n.payload));
END
$$;
DO $$ DECLARE p record; BEGIN
 FOR p IN SELECT polname,pg_get_expr(polwithcheck,polrelid) AS checked FROM pg_policy WHERE polrelid='outbox_events'::regclass AND polcmd='a' LOOP
  EXECUTE format('ALTER POLICY %I ON outbox_events WITH CHECK ((%s) OR public.orca_seller_notification_outbox_allowed(type,aggregate_type,aggregate_id,tenant_id,warehouse_id,owner_scope::text,id,payload))',p.polname,p.checked);
 END LOOP;
END $$;
-- Narrow definer reads only the paired event at commit; no request role gains outbox SELECT.
CREATE FUNCTION orca_seller_notification_commit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.outbox_events e WHERE e.id=NEW.id AND e.tenant_id=NEW.tenant_id AND e.aggregate_id=NEW.id
  AND e.aggregate_type='seller_notification' AND e.type='seller.notification_requested' AND e.owner_scope='TENANT' AND e.warehouse_id IS NULL AND e.schema_version=1
  AND e.payload->'payload'=NEW.payload) THEN RAISE EXCEPTION 'Notification requires its matching durable event' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION orca_seller_notification_commit_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER orca_seller_notification_commit_guard AFTER INSERT ON seller_notifications DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orca_seller_notification_commit_guard();

ALTER POLICY fanout_outbox_topic_guard ON outbox_events
USING(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received','seller.notification_requested')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)))
WITH CHECK(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received','seller.notification_requested')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)));
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('app_user','orca_app') LOOP
  EXECUTE format('GRANT SELECT,INSERT ON seller_notifications TO %I',r);
  EXECUTE format('GRANT UPDATE(status,claim_ref,claimed_by_user_id,recipient,claimed_at,completed_at,updated_at) ON seller_notifications TO %I',r);
 END LOOP;
END $$;
COMMIT;
