BEGIN;
SET LOCAL lock_timeout='3s';

CREATE OR REPLACE FUNCTION orca_expiry_digest_scope(seller uuid,business_day date,digest_payload jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT session_user='orca_worker_app'
 AND current_setting('app.actor_scope',true)='SYSTEM'
 AND current_setting('app.system_job',true)='expiry_scan'
 AND nullif(current_setting('app.current_tenant',true),'')::uuid=seller
 AND EXISTS(SELECT 1 FROM product_lots l WHERE l.id::text=current_setting('app.job_id',true) AND l.tenant_id=seller)
 AND digest_payload->>'businessDate'=business_day::text
 AND jsonb_typeof(digest_payload->'alerts')='array'
 AND EXISTS(
   SELECT 1 FROM jsonb_array_elements(digest_payload->'alerts') e
   JOIN inventory_alerts a ON a.id=(e->>'alertId')::uuid
     AND a.tenant_id=seller AND a.business_date=business_day AND a.payload=e
   WHERE a.lot_id::text=current_setting('app.job_id',true))
 AND NOT EXISTS(
   SELECT 1 FROM jsonb_array_elements(digest_payload->'alerts') e
   WHERE NOT EXISTS(SELECT 1 FROM inventory_alerts a WHERE a.id=(e->>'alertId')::uuid
     AND a.tenant_id=seller AND a.business_date=business_day AND a.payload=e));
$$;
REVOKE ALL ON FUNCTION orca_expiry_digest_scope(uuid,date,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_expiry_digest_scope(uuid,date,jsonb) TO PUBLIC;

DROP POLICY digest_read ON inventory_notification_digests;
CREATE POLICY digest_read ON inventory_notification_digests FOR SELECT USING(
 current_setting('app.actor_scope',true)='TENANT'
 AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
 AND current_setting('app.orca_action',true) IN ('stock_notification.read','stock_notification.update')
 AND orca_has_seller_role(ARRAY['SELLER_OWNER']));
CREATE POLICY digest_worker_read ON inventory_notification_digests FOR SELECT
 USING(orca_expiry_digest_scope(tenant_id,business_date,payload));
CREATE POLICY digest_worker_insert ON inventory_notification_digests FOR INSERT
 WITH CHECK(orca_expiry_digest_scope(tenant_id,business_date,payload));
CREATE POLICY digest_worker_update ON inventory_notification_digests FOR UPDATE
 USING(orca_expiry_digest_scope(tenant_id,business_date,payload))
 WITH CHECK(orca_expiry_digest_scope(tenant_id,business_date,payload));
CREATE POLICY digest_owner_update ON inventory_notification_digests FOR UPDATE
 USING(current_setting('app.actor_scope',true)='TENANT'
   AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
   AND current_setting('app.orca_action',true)='stock_notification.update'
   AND orca_has_seller_role(ARRAY['SELLER_OWNER']))
 WITH CHECK(current_setting('app.actor_scope',true)='TENANT'
   AND tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
   AND current_setting('app.orca_action',true)='stock_notification.update'
   AND orca_has_seller_role(ARRAY['SELLER_OWNER']));

CREATE FUNCTION orca_inventory_digest_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF session_user='orca_worker_app' AND current_setting('app.system_job',true)='expiry_scan' THEN
  IF TG_OP='INSERT' THEN
   IF NEW.status<>'PENDING' OR NEW.attempts<>0 OR NEW.claim_ref IS NOT NULL OR NEW.completed_at IS NOT NULL
    OR NEW.last_error IS NOT NULL OR NOT orca_expiry_digest_scope(NEW.tenant_id,NEW.business_date,NEW.payload)
   THEN RAISE EXCEPTION 'Expiry may only append a source-backed pending digest' USING ERRCODE='42501';END IF;
  ELSIF (to_jsonb(NEW)-'payload') IS DISTINCT FROM (to_jsonb(OLD)-'payload')
   OR OLD.status<>'PENDING' OR NEW.status<>'PENDING'
   OR NOT orca_expiry_digest_scope(NEW.tenant_id,NEW.business_date,NEW.payload)
  THEN RAISE EXCEPTION 'Expiry may only append source-backed digest alerts' USING ERRCODE='42501';END IF;
  RETURN NEW;
 END IF;
 IF TG_OP<>'UPDATE'
  OR NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id OR NEW.business_date<>OLD.business_date
  OR NEW.channel<>OLD.channel OR NEW.recipient<>OLD.recipient OR NEW.payload<>OLD.payload
  OR NEW.created_at<>OLD.created_at
 THEN RAISE EXCEPTION 'Digest delivery identity and payload are immutable' USING ERRCODE='42501';END IF;
 IF OLD.status='PENDING' AND NEW.status='CLAIMED'
  AND OLD.attempts+1=NEW.attempts AND OLD.claim_ref IS NULL AND NEW.claim_ref IS NOT NULL
  AND NEW.claimed_at IS NOT NULL AND NEW.completed_at IS NULL AND NEW.last_error IS NULL THEN RETURN NEW;END IF;
 IF OLD.status='CLAIMED' AND NEW.claim_ref=OLD.claim_ref AND NEW.claimed_at=OLD.claimed_at
  AND OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL
  AND NEW.attempts=OLD.attempts AND NEW.status IN ('DELIVERED','FAILED','UNKNOWN') THEN RETURN NEW;END IF;
 IF OLD.status=NEW.status AND OLD.claim_ref=NEW.claim_ref AND OLD.claimed_at=NEW.claimed_at
  AND OLD.completed_at=NEW.completed_at AND OLD.attempts=NEW.attempts AND OLD.last_error=NEW.last_error THEN RETURN NEW;END IF;
 RAISE EXCEPTION 'Invalid digest delivery transition' USING ERRCODE='42501';
END $$;
CREATE TRIGGER orca_inventory_digest_guard BEFORE INSERT OR UPDATE ON inventory_notification_digests
 FOR EACH ROW EXECUTE FUNCTION orca_inventory_digest_guard();

GRANT INSERT ON inventory_notification_digests TO orca_worker_app;
GRANT SELECT(tenant_id,business_date,channel,status,payload) ON inventory_notification_digests TO orca_worker_app;
GRANT UPDATE(payload) ON inventory_notification_digests TO orca_worker_app;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN
 GRANT UPDATE(status,claim_ref,claimed_at,completed_at,attempts,last_error) ON inventory_notification_digests TO app_user;
END IF;END $$;
COMMIT;
