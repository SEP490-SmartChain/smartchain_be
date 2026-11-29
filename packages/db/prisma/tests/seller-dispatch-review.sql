BEGIN;

-- Use a dedicated Manager because the shared fixture tests warehouse revocation.
INSERT INTO platform_users (id, email, password_hash, full_name, updated_at)
VALUES ('00006360-0000-4000-8000-000000000001', 'dispatch-review-manager@example.test',
  'synthetic-fixture-hash', 'Dispatch review test Manager', now());
INSERT INTO platform_user_roles (id, platform_user_id, role_id, updated_at)
SELECT gen_random_uuid(), '00006360-0000-4000-8000-000000000001', id, now()
FROM roles WHERE code = 'WAREHOUSE_MANAGER' AND deleted_at IS NULL;
INSERT INTO platform_user_warehouses (id, platform_user_id, warehouse_id, updated_at)
VALUES (gen_random_uuid(), '00006360-0000-4000-8000-000000000001',
  '00000400-0000-0000-0000-000000000001', now());

SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT set_config('app.actor_scope', 'TENANT', true),
  set_config('app.current_tenant', '00000100-0000-0000-0000-000000000001', true),
  set_config('app.seller_user', '00000200-0000-0000-0000-000000000001', true),
  set_config('app.orca_action', 'order_policy.update', true);
SELECT orca_test_assert(orca_seller_dispatch_policy() = '{"autoConfirm":true,"version":1}',
  'D11 defaults to automatic');
SELECT orca_test_assert(orca_save_seller_dispatch_policy(1, false) = '{"autoConfirm":false,"version":2}',
  'D11 Owner saves the own-shop dispatch setting');
SELECT orca_test_assert(orca_save_seller_dispatch_policy(1, true) IS NULL,
  'D11 stale dispatch setting fails compare and swap');
SELECT orca_test_error($q$SELECT orca_save_freight_markup(1, '7000')$q$, '42501',
  'D11 Seller cannot edit freight markup');

SELECT set_config('app.current_tenant', '00000100-0000-0000-0000-000000000002', true);
SELECT orca_test_error($q$SELECT orca_seller_dispatch_policy()$q$, '42501',
  'D11 Owner cannot read another shop policy');
SELECT set_config('app.seller_user', '00000200-0000-0000-0000-000000000003', true);
SELECT orca_test_assert(orca_seller_dispatch_policy() = '{"autoConfirm":true,"version":1}',
  'D11 changing one shop leaves the second shop at the default');

SELECT set_config('app.actor_scope', 'PLATFORM', true),
  set_config('app.current_tenant', '', true), set_config('app.seller_user', '', true),
  set_config('app.platform_user', '00000300-0000-0000-0000-000000000001', true),
  set_config('app.orca_action', 'tariff.update', true);
SELECT orca_test_assert(orca_freight_markup() = '{"markupVnd":"5000","version":1}',
  'D11 default freight markup is 5000 VND');
SELECT orca_test_assert(orca_save_freight_markup(1, '7000') = '{"markupVnd":"7000","version":2}',
  'D11 Admin can update freight markup');
SELECT orca_test_assert(orca_save_freight_markup(1, '8000') IS NULL,
  'D11 stale freight-markup version cannot overwrite the new price');

RESET SESSION AUTHORIZATION;
INSERT INTO orders (id, tenant_id, external_order_code, source_channel, recipient_name,
  recipient_phone, recipient_address, to_province_code, to_ward_code, declared_value,
  cod_amount, total_amount, customer_shipping_fee, shipping_fee_payer, updated_at)
SELECT gen_random_uuid(), tenant, 'D11-SNAPSHOT', 'Excel', 'Synthetic recipient',
  '0900000009', 'Synthetic address', 'TEST', 'TEST', 200000, 200000, 200000, 0, 'SENDER', now()
FROM unnest(ARRAY['00000100-0000-0000-0000-000000000001', '00000100-0000-0000-0000-000000000002']::uuid[]) tenant;
SELECT orca_test_assert(
  (SELECT array_agg(dispatch_mode ORDER BY tenant_id) = ARRAY['SELLER_REVIEW', 'AUTO']
   FROM orders WHERE external_order_code = 'D11-SNAPSHOT'),
  'D11 new orders capture their own shop mode');
SELECT orca_test_error($q$UPDATE orders SET dispatch_mode = NULL WHERE external_order_code = 'D11-SNAPSHOT'$q$,
  '23514', 'D11 captured order mode cannot be edited');

UPDATE orders SET status = 'ALLOCATED' WHERE external_order_code = 'D11-SNAPSHOT' AND dispatch_mode = 'SELLER_REVIEW';
INSERT INTO fulfillment_orders (id, tenant_id, parent_order_id, warehouse_id, sequence_no,
  cod_amount, chargeable_weight_g, status, updated_at)
SELECT p.id, o.tenant_id, o.id, '00000400-0000-0000-0000-000000000001', seq, 100000, 500, 'PACKED', now()
FROM orders o CROSS JOIN (VALUES
  ('00006310-0000-4000-8000-000000000001'::uuid, 1),
  ('00006310-0000-4000-8000-000000000002'::uuid, 2)) p(id, seq)
WHERE o.external_order_code = 'D11-SNAPSHOT' AND o.dispatch_mode = 'SELLER_REVIEW';
INSERT INTO packing_records (id, tenant_id, fulfillment_order_id, content_verified_at, actual_weight_g,
  actual_length_cm, actual_width_cm, actual_height_cm, packed_by_platform_user_id, packed_at, warehouse_id, updated_at)
SELECT p.id, f.tenant_id, f.id, now(), 500, 10, 10, 10, '00000300-0000-0000-0000-000000000004', now(), f.warehouse_id, now()
FROM fulfillment_orders f JOIN (VALUES
  ('00006320-0000-4000-8000-000000000001'::uuid, '00006310-0000-4000-8000-000000000001'::uuid),
  ('00006320-0000-4000-8000-000000000002'::uuid, '00006310-0000-4000-8000-000000000002'::uuid)) p(id, parcel)
ON f.id = p.parcel;

CREATE TEMP TABLE d11_target AS
SELECT id, version, jsonb_build_array(jsonb_build_object('orderId', id,
  'optionRef', '00006301-0000-4000-8000-000000000001')) AS request
FROM orders WHERE external_order_code = 'D11-SNAPSHOT' AND dispatch_mode = 'SELLER_REVIEW';
GRANT SELECT ON d11_target TO orca_app;

SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
  set_config('app.platform_user', '00006360-0000-4000-8000-000000000001', true),
  set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
  set_config('app.current_tenant', '', true), set_config('app.seller_user', '', true),
  set_config('app.orca_action', 'execution.read', true);
SELECT orca_test_assert(NOT orca_pick_parent_ready('00006310-0000-4000-8000-000000000001'),
  'D11 warehouse cannot pick before Seller confirmation');
RESET SESSION AUTHORIZATION;

SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT set_config('app.actor_scope', 'TENANT', true),
  set_config('app.current_tenant', '00000100-0000-0000-0000-000000000001', true),
  set_config('app.seller_user', '00000200-0000-0000-0000-000000000001', true),
  set_config('app.platform_user', '', true), set_config('app.orca_action', 'freight_quote.read', true);
SELECT orca_test_assert(orca_store_dispatch_offer('00006301-0000-4000-8000-000000000001', id,
  version, 'source-revision', 'EXPRESS', 2, '[
    {"parcelRef":"00006310-0000-4000-8000-000000000001","parcelVersion":1,"warehouseId":"00000400-0000-0000-0000-000000000001",
     "carrierId":"00001000-0000-0000-0000-000000000001","serviceId":"00001010-0000-0000-0000-000000000001",
     "carrierName":"GHN","serviceName":"GHN test","amountVnd":"25000"},
    {"parcelRef":"00006310-0000-4000-8000-000000000002","parcelVersion":1,"warehouseId":"00000400-0000-0000-0000-000000000001",
     "carrierId":"00001000-0000-0000-0000-000000000001","serviceId":"00001010-0000-0000-0000-000000000001",
     "carrierName":"GHN","serviceName":"GHN test","amountVnd":"25000"}]', clock_timestamp() + interval '5 minutes'),
  'D11 persists own approved-offer candidates') FROM d11_target;
SELECT set_config('app.orca_action', 'orders.read', true);
SELECT orca_test_assert((SELECT state = 'AWAITING_INITIAL' FROM orca_dispatch_review_states(ARRAY[id])),
  'D11 initial approval appears on Seller orders') FROM d11_target;
SELECT set_config('app.orca_action', 'orders.update', true);
SELECT orca_test_assert(orca_confirm_dispatch_offers('d11-fixture', request)->0->>'state' = 'ACCEPTED',
  'D11 initial two-parcel offer can be confirmed') FROM d11_target;
SELECT orca_test_assert(orca_confirm_dispatch_offers('d11-fixture', request)->0->>'state' = 'ACCEPTED',
  'D11 repeated confirmation returns saved result') FROM d11_target;
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT o.delivery_tier = 'EXPRESS' AND o.version = f.version + 1
  FROM d11_target f JOIN orders o ON o.id = f.id), 'D11 confirmation persists the chosen tier once');
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT set_config('app.actor_scope', 'PLATFORM', true),
  set_config('app.platform_user', '00006360-0000-4000-8000-000000000001', true),
  set_config('app.warehouse', '00000400-0000-0000-0000-000000000001', true),
  set_config('app.current_tenant', '', true), set_config('app.seller_user', '', true),
  set_config('app.orca_action', 'execution.read', true);
SELECT orca_test_assert(orca_pick_parent_ready('00006310-0000-4000-8000-000000000001'),
  'D11 warehouse can pick after Seller confirmation');
RESET SESSION AUTHORIZATION;

SET LOCAL SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope', 'SYSTEM', true), set_config('app.system_job', 'dispatch_booking', true),
  set_config('app.platform_user', '', true), set_config('app.warehouse', '', true),
  set_config('app.seller_user', '', true), set_config('app.orca_action', 'shipment.update', true),
  set_config('app.current_tenant', '00000100-0000-0000-0000-000000000001', true),
  set_config('app.job_id', '00006320-0000-4000-8000-000000000001', true);
SELECT orca_test_assert(orca_read_packed_dispatch_terms()->'estimated'->>'amountVnd' = '25000',
  'D11 packed worker reads the correct parcel approval');
SELECT orca_test_assert(orca_stage_packed_dispatch_review(2, 1, 'PRICE_CHANGED', '[
  {"optionRef":"00006330-0000-4000-8000-000000000001","carrierId":"00001000-0000-0000-0000-000000000001",
   "serviceId":"00001010-0000-0000-0000-000000000001","carrierName":"GHN","serviceName":"GHN test",
   "amountVnd":"23000","codVnd":"100000","markupVersion":2}]', clock_timestamp() + interval '2 minutes'),
  'D11 packed price decrease stages approval and Bell event');
SELECT orca_test_assert(orca_stage_packed_dispatch_review(2, 1, 'PRICE_CHANGED', '[
  {"optionRef":"00006330-0000-4000-8000-000000000002","carrierId":"00001000-0000-0000-0000-000000000001",
   "serviceId":"00001010-0000-0000-0000-000000000001","carrierName":"GHN","serviceName":"GHN test",
   "amountVnd":"23000","codVnd":"100000","markupVersion":2}]', clock_timestamp() + interval '2 minutes'),
  'D11 identical worker retries retain the current review');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*) = 1 AND bool_and(payload->>'amountVnd' = '23000'
  AND payload->>'previousAmountVnd' = '25000'
  AND payload->>'previousCarrierName' = 'GHN'
  AND payload->>'previousServiceName' = 'GHN test')
  FROM outbox_events WHERE type = 'shipment.seller_review_required'
    AND aggregate_id = '00006320-0000-4000-8000-000000000001'),
  'D11 exactly one Seller event carries service, old and new sale price');

SET LOCAL SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.orca_action', 'shipment.create', true);
SELECT orca_test_error($q$
  INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id,
    carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, booking_ref,
    booking_state, cod_amount_vnd, rating_snapshot, dispatch_snapshot,
    purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at)
  VALUES (gen_random_uuid(), '00000100-0000-0000-0000-000000000001', '00006310-0000-4000-8000-000000000001',
    '00000400-0000-0000-0000-000000000001', '00006320-0000-4000-8000-000000000001',
    '00001000-0000-0000-0000-000000000001', '00001010-0000-0000-0000-000000000001',
    '00001020-0000-0000-0000-000000000001', 500, 16000, 'BOOKING_PENDING', 'd11-parcel-blocked',
    'INTENT', 100000, '{}', '{"version":2,"candidates":[{}]}', 16000, 23000, now())
$q$, '23514', 'D11 worker cannot prepare changed terms before Seller approval');
SELECT set_config('app.job_id', '00006320-0000-4000-8000-000000000002', true);
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id,
  carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, booking_ref,
  booking_state, cod_amount_vnd, rating_snapshot, dispatch_snapshot,
  purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at)
VALUES (gen_random_uuid(), '00000100-0000-0000-0000-000000000001', '00006310-0000-4000-8000-000000000002',
  '00000400-0000-0000-0000-000000000001', '00006320-0000-4000-8000-000000000002',
  '00001000-0000-0000-0000-000000000001', '00001010-0000-0000-0000-000000000001',
  '00001020-0000-0000-0000-000000000001', 500, 18000, 'BOOKING_PENDING', 'd11-parcel-allowed',
  'INTENT', 100000, '{}', '{"version":2,"candidates":[{}]}', 18000, 25000, now());
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*) = 1 FROM shipments WHERE booking_ref = 'd11-parcel-allowed'),
  'D11 the other parcel keeps its booking clearance');

UPDATE orders SET status = 'IN_TRANSIT', version = version + 1
  WHERE id = (SELECT id FROM d11_target);
SET LOCAL SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope', 'SYSTEM', true), set_config('app.system_job', 'dispatch_booking', true),
  set_config('app.current_tenant', '00000100-0000-0000-0000-000000000001', true),
  set_config('app.seller_user', '', true), set_config('app.platform_user', '', true),
  set_config('app.orca_action', 'shipment.update', true),
  set_config('app.job_id', '00006320-0000-4000-8000-000000000001', true);
SELECT orca_test_assert(orca_stage_packed_dispatch_review(3, 1, 'PRICE_CHANGED', '[
  {"optionRef":"00006330-0000-4000-8000-000000000003","carrierId":"00001000-0000-0000-0000-000000000001",
   "serviceId":"00001010-0000-0000-0000-000000000001","carrierName":"GHN","serviceName":"GHN test",
   "amountVnd":"23000","codVnd":"100000","markupVersion":2}]', clock_timestamp() + interval '6 minutes'),
  'D11 sibling rollup keeps dedup without emitting a duplicate notice');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*) = 1 FROM outbox_events
  WHERE type = 'shipment.seller_review_required'
    AND aggregate_id = '00006320-0000-4000-8000-000000000001'),
  'D11 still only one Seller notice after sibling parcel enters transit');

SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT set_config('app.actor_scope', 'TENANT', true), set_config('app.system_job', '', true),
  set_config('app.job_id', '', true), set_config('app.seller_user', '00000200-0000-0000-0000-000000000001', true),
  set_config('app.orca_action', 'orders.update', true);
SELECT orca_test_assert(jsonb_array_length(orca_seller_dispatch_review(id)->'parcels') = 1,
  'D11 pending parcel stays visible after sibling parcel enters transit') FROM d11_target;
SELECT orca_test_assert(
  orca_seller_dispatch_review(id)->'parcels'->0->>'expiresAt' LIKE '%Z'
  AND orca_seller_dispatch_review(id)->'parcels'->0->'options'->0->'codVnd' = 'null'::jsonb,
  'D11 Seller sees ISO UTC expiry and no separate COD amount for shop-paid freight') FROM d11_target;
SELECT orca_test_assert(orca_confirm_packed_dispatch_review(id,
  (orca_seller_dispatch_review(id)->'parcels'->0->>'reviewRef')::uuid, '00006330-0000-4000-8000-000000000001'),
  'D11 Owner can confirm latest packed sale price even after sibling transit') FROM d11_target;
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT approved_at IS NOT NULL AND approved_option_id::text = offers->0->>'optionRef'
  FROM packed_seller_dispatch_reviews
  WHERE packing_record_id = '00006320-0000-4000-8000-000000000001'),
  'D11 confirmation saves the approved option from the active review');

UPDATE shipments SET lease_token = '00006340-0000-4000-8000-000000000001', lease_until = now() + interval '1 minute'
  WHERE booking_ref = 'd11-parcel-allowed';
INSERT INTO public.outbox_events (id, tenant_id, owner_scope, aggregate_type, aggregate_id, type, payload, status, published_at, updated_at)
  VALUES ('00006350-0000-4000-8000-000000000001', '00000100-0000-0000-0000-000000000001', 'TENANT', 'package',
  '00006320-0000-4000-8000-000000000002', 'package.packed',
  '{"version":1,"packageId":"00006320-0000-4000-8000-000000000002"}', 'PUBLISHED', now(), now());
SET LOCAL SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope', 'SYSTEM', true), set_config('app.system_job', 'dispatch_booking', true),
  set_config('app.seller_user', '', true), set_config('app.orca_action', 'shipment.update', true),
  set_config('app.job_id', '00006320-0000-4000-8000-000000000002', true);
SELECT orca_test_assert(orca_reopen_manual_dispatch(
  (SELECT id FROM shipments WHERE booking_ref = 'd11-parcel-allowed'),
  '00006340-0000-4000-8000-000000000001', 'DISPATCH.SELLER_REQUOTE_REQUIRED'),
  'D11 worker can re-quote an unsubmitted intent fenced by its lease');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT status = 'PENDING' AND published_at IS NULL FROM outbox_events
  WHERE id = '00006350-0000-4000-8000-000000000001'), 'D11 re-quote reactivates only the packed event');

UPDATE orders SET status = 'PARTIALLY_DELIVERED', version = version + 1
  WHERE id = (SELECT id FROM d11_target);
SELECT orca_test_assert((SELECT public.orca_p4_parent_ready(o) FROM orders o JOIN d11_target f ON o.id = f.id),
  'D11 manual parcel stays eligible when the parent is partially delivered');
SET LOCAL SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope', 'SYSTEM', true), set_config('app.system_job', 'dispatch_booking', true),
  set_config('app.current_tenant', '00000100-0000-0000-0000-000000000001', true),
  set_config('app.seller_user', '', true), set_config('app.platform_user', '', true),
  set_config('app.orca_action', 'shipment.update', true),
  set_config('app.job_id', '00006320-0000-4000-8000-000000000001', true);
SELECT orca_test_assert(orca_read_packed_dispatch_terms()->'approved'->>'amountVnd' = '23000',
  'D11 same packing retains its Seller approval as other parcels travel');
SELECT set_config('app.orca_action', 'shipment.create', true);
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id,
  carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, booking_ref,
  booking_state, cod_amount_vnd, rating_snapshot, dispatch_snapshot,
  purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at)
VALUES (gen_random_uuid(), '00000100-0000-0000-0000-000000000001', '00006310-0000-4000-8000-000000000001',
  '00000400-0000-0000-0000-000000000001', '00006320-0000-4000-8000-000000000001',
  '00001000-0000-0000-0000-000000000001', '00001010-0000-0000-0000-000000000001',
  '00001020-0000-0000-0000-000000000001', 500, 16000, 'BOOKING_PENDING', 'd11-parcel-reapproved',
  'INTENT', 100000, '{}', '{"version":2,"candidates":[{}]}', 16000, 23000, now());
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT seller_freight_snapshot_vnd = 23000
  FROM shipments WHERE booking_ref = 'd11-parcel-reapproved'), 'D11 only the approved new price enters the booking intent');

ROLLBACK;
