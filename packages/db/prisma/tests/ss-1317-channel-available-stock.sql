-- Synthetic fixtures only; SS-1317 / UC-70 available-stock publication through the outbox.
BEGIN;
INSERT INTO webhook_endpoints(id,tenant_id,url,secret,event_types,is_active,updated_at)
 VALUES('00006600-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','https://channel.example.test/hook',
  'synthetic-encrypted-secret',ARRAY['stock.available_changed'],true,now());
CREATE TEMP TABLE tmp_stock(name text PRIMARY KEY,qty integer) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_stock TO orca_worker_app;

SELECT orca_test_error($q$SELECT orca_channel_stock_publish(now(),100)$q$,'42501','SS-1317 stock publication requires the worker channel_stock_sync job');
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','fanout_webhook',true),set_config('app.job_id','stock-sync',true),
 set_config('app.orca_action','outbox.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_error($q$SELECT orca_channel_stock_publish(now(),100)$q$,'42501','SS-1317 stock another worker job cannot publish stock');
SELECT set_config('app.system_job','channel_stock_sync',true);
SELECT orca_test_error($q$SELECT orca_channel_stock_publish(now(),0)$q$,'42501','SS-1317 stock publication batch size is bounded');
SELECT orca_test_assert(orca_channel_stock_publish(now(),100)>=1,'SS-1317 stock the first run publishes subscribed SKUs that have stock');
SELECT orca_test_assert(orca_channel_stock_publish(now(),100)=0,'SS-1317 stock re-running without inventory change publishes nothing');
RESET SESSION AUTHORIZATION;

INSERT INTO tmp_stock SELECT 'first',(payload->'payload'->>'availableQty')::integer FROM outbox_events
 WHERE type='stock.available_changed' AND aggregate_id='00000500-0000-0000-0000-000000000001';
SELECT orca_test_assert((SELECT count(*)=1 FROM tmp_stock),'SS-1317 stock one event per seller SKU, not per warehouse');
SELECT orca_test_assert((SELECT count(*)=0 FROM outbox_events WHERE type='stock.available_changed' AND tenant_id='00000100-0000-0000-0000-000000000002'),
 'SS-1317 stock a seller without a subscribed channel is not computed');
SELECT orca_test_assert((SELECT e.warehouse_id IS NULL AND e.owner_scope='TENANT' AND e.payload->>'warehouseId' IS NULL AND e.payload->'payload'->>'version'='1'
  AND e.payload->'payload'->>'sku'='TEST-SKU' AND (e.payload->>'eventId')::uuid=e.id
  AND p.available_qty=(e.payload->'payload'->>'availableQty')::integer AND p.version=1 AND p.last_event_id=e.id
  FROM outbox_events e JOIN channel_stock_publications p ON p.product_id=e.aggregate_id AND p.tenant_id=e.tenant_id
  WHERE e.type='stock.available_changed' AND e.aggregate_id='00000500-0000-0000-0000-000000000001'),'SS-1317 stock event and projection agree on value and version 1');
SELECT orca_test_assert((SELECT qty=(SELECT coalesce(sum(available_qty),0) FROM inventory_stocks WHERE product_id='00000500-0000-0000-0000-000000000001'
   AND stock_state='SELLABLE' AND position_kind='LOT_BIN' AND available_qty>0) OR qty<(SELECT sum(on_hand_qty) FROM inventory_stocks WHERE product_id='00000500-0000-0000-0000-000000000001')
  FROM tmp_stock WHERE name='first'),'SS-1317 stock published quantity is unreserved sellable stock, never on-hand');

-- Reserving one unit lowers available; the channel receives version 2 with the new value.
UPDATE inventory_stocks SET reserved_qty=reserved_qty+1 WHERE id='00000700-0000-0000-0000-000000000003';
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','channel_stock_sync',true),set_config('app.job_id','stock-sync',true),
 set_config('app.orca_action','outbox.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert(orca_channel_stock_publish(now(),100)=1,'SS-1317 stock a reservation publishes a new version');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT (payload->'payload'->>'availableQty')::integer=(SELECT qty-1 FROM tmp_stock WHERE name='first')
  FROM outbox_events WHERE type='stock.available_changed' AND aggregate_id='00000500-0000-0000-0000-000000000001' AND payload->'payload'->>'version'='2'),
 'SS-1317 stock version 2 carries the reduced available quantity');

-- Quarantined stock is not available to sell.
UPDATE inventory_stocks SET reserved_qty=reserved_qty-1,stock_state='QUARANTINE' WHERE id='00000700-0000-0000-0000-000000000003';
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','channel_stock_sync',true),set_config('app.job_id','stock-sync',true),
 set_config('app.orca_action','outbox.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_channel_stock_publish(now(),100);
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT max((payload->'payload'->>'version')::integer)=3 FROM outbox_events WHERE type='stock.available_changed' AND aggregate_id='00000500-0000-0000-0000-000000000001'),
 'SS-1317 stock quarantining a position publishes version 3');
SELECT orca_test_assert((SELECT available_qty<(SELECT qty-1 FROM tmp_stock WHERE name='first') AND version=3 FROM channel_stock_publications WHERE product_id='00000500-0000-0000-0000-000000000001'),
 'SS-1317 stock quarantined quantity is excluded');
SELECT orca_test_error($q$INSERT INTO outbox_events(id,tenant_id,owner_scope,aggregate_type,aggregate_id,type,schema_version,payload,updated_at)
  SELECT gen_random_uuid(),tenant_id,'TENANT','product',aggregate_id,type,1,payload,now() FROM outbox_events
  WHERE type='stock.available_changed' AND aggregate_id='00000500-0000-0000-0000-000000000001' AND payload->'payload'->>'version'='3'$q$,
 '23505','SS-1317 stock a version is published at most once');

-- The fanout worker claims and reads the seller-level event with its usual scoped context.
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','fanout_webhook',true),set_config('app.job_id','fanout',true),
 set_config('app.orca_action','outbox.update',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((SELECT count(*)>=3 FROM outbox_events WHERE type='stock.available_changed' AND status='PENDING'),'SS-1317 stock fanout can claim available stock events');
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.orca_action','outbox.read',true);
SELECT orca_test_assert((SELECT count(*)>=3 FROM outbox_events WHERE type='stock.available_changed' AND tenant_id='00000100-0000-0000-0000-000000000001'),'SS-1317 stock fanout reads the seller events in tenant context');
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM outbox_events WHERE type='stock.available_changed' AND tenant_id='00000100-0000-0000-0000-000000000001'),'SS-1317 stock another seller context cannot read them');
RESET SESSION AUTHORIZATION;
ROLLBACK;
