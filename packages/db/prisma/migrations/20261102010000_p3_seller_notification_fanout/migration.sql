BEGIN;
SET LOCAL lock_timeout='3s';

-- Retain the seller-notification delivery intent added on develop alongside P3.
-- This is only the restrictive topic gate: existing worker/action and tenant
-- policies still decide whether the row can be read or updated.
ALTER POLICY fanout_outbox_topic_guard ON outbox_events
USING(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received',
 'seller.notification_requested','return.requested','return.expected','return.disposition_reminded','return.reverse_booked',
 'return.tracking_changed','lot.recalled','recall.customer_notification')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)))
WITH CHECK(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received',
 'seller.notification_requested','return.requested','return.expected','return.disposition_reminded','return.reverse_booked',
 'return.tracking_changed','lot.recalled','recall.customer_notification')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)));

COMMIT;
