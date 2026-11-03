BEGIN;
SET LOCAL lock_timeout='3s';

-- SS-1317: 20261102010000_p3_seller_notification_fanout re-listed the fanout topic gate without
-- stock.available_changed, so the fanout worker could no longer claim channel stock events.
-- Restore it next to the P3 and seller-notification topics. This is only the restrictive topic
-- gate: existing worker/action and tenant policies still decide whether a row is readable.
ALTER POLICY fanout_outbox_topic_guard ON outbox_events
USING(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received',
 'stock.available_changed','seller.notification_requested','return.requested','return.expected','return.disposition_reminded',
 'return.reverse_booked','return.tracking_changed','lot.recalled','recall.customer_notification')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)))
WITH CHECK(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received',
 'stock.available_changed','seller.notification_requested','return.requested','return.expected','return.disposition_reminded',
 'return.reverse_booked','return.tracking_changed','lot.recalled','recall.customer_notification')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)));

COMMIT;
