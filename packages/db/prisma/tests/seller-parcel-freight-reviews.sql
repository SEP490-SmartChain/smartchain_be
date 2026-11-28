-- D11 §8.7. Standalone synthetic fixture on a migrated, bootstrapped test database.
BEGIN;
\set shop '68700000-0000-4000-8000-000000000001'
\set other '68700000-0000-4000-8000-000000000002'
\set owner '68700000-0000-4000-8000-000000000003'
\set staff '68700000-0000-4000-8000-000000000004'
\set other_owner '68700000-0000-4000-8000-000000000005'
\set wh '68700000-0000-4000-8000-000000000006'
\set packer '68700000-0000-4000-8000-000000000007'
\set sale '68700000-0000-4000-8000-000000000008'
\set automatic '68700000-0000-4000-8000-000000000009'
\set parcel '68700000-0000-4000-8000-000000000010'
\set sibling '68700000-0000-4000-8000-000000000011'
\set packing '68700000-0000-4000-8000-000000000012'
\set choice '68700000-0000-4000-8000-000000000013'
\set review '68700000-0000-4000-8000-000000000014'
\set option '68700000-0000-4000-8000-000000000015'
\set carrier '68700000-0000-4000-8000-000000000016'
\set service '68700000-0000-4000-8000-000000000017'
\set account '68700000-0000-4000-8000-000000000018'
\set shipment '68700000-0000-4000-8000-000000000019'
\set auto_parcel '68700000-0000-4000-8000-000000000020'
\set auto_packing '68700000-0000-4000-8000-000000000021'
\set auto_tariff '68700000-0000-4000-8000-000000000022'

CREATE FUNCTION pg_temp.assert_freight(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', label; END IF;
  RAISE NOTICE 'PASS: %', label;
END $$;

INSERT INTO tenants(id, name, slug, updated_at) VALUES
  (:'shop', 'Test seller A', 'd11-display-a', now()), (:'other', 'Test seller B', 'd11-display-b', now());
INSERT INTO users(id, tenant_id, email, password_hash, full_name, updated_at) VALUES
  (:'owner', :'shop', 'owner@d11-display.test', 'fixture', 'Owner', now()),
  (:'staff', :'shop', 'staff@d11-display.test', 'fixture', 'Staff', now()),
  (:'other_owner', :'other', 'other@d11-display.test', 'fixture', 'Owner', now());
INSERT INTO user_roles(user_id, role_id, tenant_id, created_at, updated_at)
SELECT u.id, r.id, u.tenant_id, now(), now() FROM users u
JOIN roles r ON r.code = CASE WHEN u.id = :'staff' THEN 'SELLER_STAFF' ELSE 'SELLER_OWNER' END
WHERE u.id IN (:'owner', :'other_owner', :'staff');
INSERT INTO warehouses(id, code, name, address, province_code, ward_code, daily_capacity,
  updated_at, latitude, longitude, operating_start_minute, operating_end_minute, cutoff_minute)
VALUES (:'wh', 'D11-DISPLAY', 'Test warehouse', 'Test', 'TEST', 'TEST', 100, now(), 0, 0, 0, 1440, 1439);
INSERT INTO platform_users(id, email, password_hash, full_name, updated_at)
VALUES (:'packer', 'packer@d11-display.test', 'fixture', 'Packer', now());
INSERT INTO orders(id, tenant_id, external_order_code, source_channel, recipient_name, recipient_phone,
  recipient_address, to_province_code, to_ward_code, declared_value, cod_amount, total_amount, customer_shipping_fee, shipping_fee_payer, updated_at)
VALUES (:'automatic', :'shop', 'D11-AUTO', 'Excel', 'Test', '0900000009', 'Test', 'TEST', 'TEST', 10000, 0, 10000, 0, 'SENDER', now());
INSERT INTO seller_dispatch_settings(tenant_id, auto_confirm, version, updated_at) VALUES (:'shop', false, 2, now());
INSERT INTO orders(id, tenant_id, external_order_code, status, source_channel, recipient_name, recipient_phone,
  recipient_address, to_province_code, to_ward_code, declared_value, cod_amount, total_amount, customer_shipping_fee, shipping_fee_payer, updated_at)
VALUES (:'sale', :'shop', 'D11-MANUAL', 'ALLOCATED', 'Excel', 'Test', '0900000009', 'Test', 'TEST', 'TEST', 10000, 0, 10000, 0, 'SENDER', now());
INSERT INTO fulfillment_orders(id, tenant_id, parent_order_id, warehouse_id, sequence_no, cod_amount,
  chargeable_weight_g, status, updated_at) VALUES
  (:'parcel', :'shop', :'sale', :'wh', 1, 0, 500, 'PACKED', now()),
  (:'sibling', :'shop', :'sale', :'wh', 2, 0, 500, 'STOCK_RESERVED', now());
INSERT INTO seller_dispatch_options(id, tenant_id, order_id, order_version, source_revision, delivery_tier,
  markup_version, parcels, expires_at)
VALUES (:'choice', :'shop', :'sale', 1, 'd11-test', 'ECONOMY', 1, jsonb_build_array(
  jsonb_build_object('parcelRef', :'parcel', 'warehouseId', :'wh', 'amountVnd', '23000', 'purchaseVnd', '18000'),
  jsonb_build_object('parcelRef', :'sibling', 'warehouseId', :'wh', 'amountVnd', '24000')), now() + interval '5 minutes');
CREATE TEMP VIEW display_freight WITH (security_invoker=true) AS
  SELECT * FROM public.orca_seller_parcel_freight_reviews(ARRAY[:'sale', :'automatic']::uuid[]);
GRANT SELECT ON display_freight TO orca_app;

SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT set_config('app.actor_scope','TENANT', true), set_config('app.current_tenant', :'shop', true),
  set_config('app.seller_user', :'owner', true), set_config('app.orca_action','orders.read', true);
SELECT pg_temp.assert_freight(NOT EXISTS (SELECT FROM display_freight), 'unapproved estimate is never an approval');
RESET SESSION AUTHORIZATION;
UPDATE seller_dispatch_options SET approved_at = now(), approved_by = :'owner' WHERE id = :'choice';
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT count(*) = 2 AND bool_and("orderId" = :'sale') FROM display_freight),
  'manual order only has its two approved parcels');
SELECT pg_temp.assert_freight((SELECT freight = '{"state":"APPROVED","amountVnd":"23000"}'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'initial approval exposes only the frozen sale amount');
SELECT set_config('app.seller_user', :'staff', true);
SELECT pg_temp.assert_freight(NOT EXISTS (SELECT FROM display_freight), 'Seller Staff cannot read amounts');
SELECT set_config('app.current_tenant', :'other', true), set_config('app.seller_user', :'other_owner', true);
SELECT pg_temp.assert_freight(NOT EXISTS (SELECT FROM display_freight), 'another shop Owner cannot read amounts');
SELECT set_config('app.current_tenant', :'shop', true), set_config('app.seller_user', :'owner', true),
  set_config('app.api_key_id', :'choice', true);
SELECT pg_temp.assert_freight(NOT EXISTS (SELECT FROM display_freight), 'an API key cannot read amounts');
SELECT set_config('app.api_key_id', '', true), set_config('app.orca_action','orders.update', true);
SELECT pg_temp.assert_freight(NOT EXISTS (SELECT FROM display_freight), 'other actions cannot read amounts');
SELECT set_config('app.orca_action','orders.read', true);
SELECT pg_temp.assert_freight(NOT has_function_privilege('orca_worker_app',
  'public.orca_seller_parcel_freight_reviews(uuid[])', 'EXECUTE'), 'worker cannot execute the Seller reader');
RESET SESSION AUTHORIZATION;
INSERT INTO packing_records(id, tenant_id, fulfillment_order_id, content_verified_at, actual_weight_g,
  actual_length_cm, actual_width_cm, actual_height_cm, packed_by_platform_user_id, packed_at, warehouse_id, updated_at)
VALUES (:'packing', :'shop', :'parcel', now(), 500, 10, 10, 10, :'packer', now(), :'wh', now());
INSERT INTO packed_seller_dispatch_reviews(id, tenant_id, order_id, fulfillment_order_id, packing_record_id,
  order_version, packing_version, reason, previous_amount_vnd, offers, expires_at)
VALUES (:'review', :'shop', :'sale', :'parcel', :'packing', 1, 1, 'PRICE_CHANGED', 23000,
  jsonb_build_array(jsonb_build_object('amountVnd','26000','markupVersion',1,'optionRef',:'option','codVnd','0')),
  now() + interval '5 minutes');
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT freight =
  '{"state":"REVIEW_REQUIRED","reason":"PRICE_CHANGED","previousAmountVnd":"23000","newAmountVnd":"26000","canChoose":true}'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'price increase returns old and new sale amounts');
SELECT pg_temp.assert_freight((SELECT freight = '{"state":"APPROVED","amountVnd":"24000"}'
  FROM display_freight WHERE "fulfillmentOrderId" = :'sibling'), 'sibling approval survives another parcel waiting');
RESET SESSION AUTHORIZATION;
UPDATE packed_seller_dispatch_reviews SET offers = jsonb_set(offers,'{0,amountVnd}','"21000"') WHERE id = :'review';
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT freight->>'newAmountVnd' = '21000' AND freight->>'canChoose' = 'true'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'lower price still needs review');
RESET SESSION AUTHORIZATION;
UPDATE packed_seller_dispatch_reviews SET expires_at = now() - interval '1 minute' WHERE id = :'review';
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT freight->'newAmountVnd' = 'null' AND freight->>'canChoose' = 'false'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'expired offer does not appear actionable');
RESET SESSION AUTHORIZATION;
UPDATE packed_seller_dispatch_reviews SET expires_at = now() + interval '5 minutes', reason = 'SERVICE_UNAVAILABLE' WHERE id = :'review';
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT freight =
  '{"state":"REVIEW_REQUIRED","reason":"SERVICE_UNAVAILABLE","previousAmountVnd":"23000","newAmountVnd":null,"canChoose":true}'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'available alternate service does not imply an approved new price');
RESET SESSION AUTHORIZATION;
UPDATE packed_seller_dispatch_reviews SET offers = '[]' WHERE id = :'review';
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT freight->>'reason' = 'SERVICE_UNAVAILABLE'
  AND freight->>'canChoose' = 'false' AND freight->'newAmountVnd' = 'null'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'no alternative means wait for offers');
RESET SESSION AUTHORIZATION;
UPDATE packed_seller_dispatch_reviews SET offers = jsonb_build_array(jsonb_build_object(
  'amountVnd','21000','markupVersion',1,'optionRef',:'option','codVnd','0',
  'carrierId',:'carrier','serviceId',:'service')) WHERE id = :'review';
UPDATE freight_markup_settings SET version = version + 1 WHERE id = 1;
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT freight->>'canChoose' = 'false'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'obsolete markup version cannot invite confirmation');
RESET SESSION AUTHORIZATION;
UPDATE packed_seller_dispatch_reviews SET approved_at = now(), approved_by = :'owner', approved_option_id = :'option'
  WHERE id = :'review';
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT freight = '{"state":"APPROVED","amountVnd":"21000"}'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'packed approval uses selected amount despite markup change');
RESET SESSION AUTHORIZATION;
INSERT INTO carriers(id, code, name, updated_at) VALUES (:'carrier', 'D11-RD', 'Test', now());
INSERT INTO carrier_services(id, carrier_id, code, name, volumetric_divisor, updated_at, transport_mode)
VALUES (:'service', :'carrier', 'D11-RD-SVC', 'Test', 6000, now(), 'ROAD');
INSERT INTO carrier_accounts(id, warehouse_id, carrier_id, encrypted_credentials, masked_preview,
  pickup_mapping, key_version, updated_at, environment, auth_type, status)
VALUES (:'account', :'wh', :'carrier', '{}', 'synthetic', '{}', 'TEST', now(), 'SANDBOX', 'API_TOKEN', 'CONNECTED');
SET LOCAL SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true), set_config('app.system_job','dispatch_booking',true),
  set_config('app.seller_user','',true), set_config('app.job_id',:'packing',true), set_config('app.orca_action','shipment.create',true);
INSERT INTO shipments(id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id,
  carrier_account_id, chargeable_weight_g, shipping_fee, status, booking_ref, booking_state, cod_amount_vnd,
  rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at)
VALUES (:'shipment', :'shop', :'parcel', :'wh', :'packing', :'carrier', :'service', :'account', 500, 16000,
  'BOOKING_PENDING', 'd11-review-reader-test', 'INTENT', 0, '{}', '{"version":2,"candidates":[{}]}', 16000, 21000, now());
RESET SESSION AUTHORIZATION;
INSERT INTO packed_seller_dispatch_reviews(id, tenant_id, order_id, fulfillment_order_id, packing_record_id,
  order_version, packing_version, reason, previous_amount_vnd, offers, expires_at)
VALUES (gen_random_uuid(), :'shop', :'sale', :'parcel', :'packing', 1, 1, 'SERVICE_UNAVAILABLE', 21000, '[]',
  now() + interval '5 minutes');
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT set_config('app.actor_scope','TENANT',true), set_config('app.system_job','',true),
  set_config('app.seller_user',:'owner',true), set_config('app.job_id','',true), set_config('app.orca_action','orders.read',true);
SELECT pg_temp.assert_freight((SELECT freight = '{"state":"APPROVED","amountVnd":"21000"}'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'already active outbound shipment blocks a review prompt');
RESET SESSION AUTHORIZATION;
UPDATE shipments SET booking_state = 'FAILED', active = false WHERE id = :'shipment';
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT freight->>'state' = 'REVIEW_REQUIRED'
  AND freight->>'previousAmountVnd' = '21000' FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'),
  'inactive failed intent allows the latest review for the same parcel');
RESET SESSION AUTHORIZATION;
UPDATE packed_seller_dispatch_reviews SET packing_version = packing_version + 1 WHERE packing_record_id = :'packing';
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT freight = '{"state":"APPROVED","amountVnd":"23000"}'
  FROM display_freight WHERE "fulfillmentOrderId" = :'parcel'), 'stale packing version does not replace initial approval');
RESET SESSION AUTHORIZATION;
INSERT INTO fulfillment_orders(id, tenant_id, parent_order_id, warehouse_id, sequence_no, cod_amount,
  chargeable_weight_g, status, updated_at) VALUES (:'auto_parcel', :'shop', :'automatic', :'wh', 1, 0, 500, 'PACKED', now());
INSERT INTO packing_records(id, tenant_id, fulfillment_order_id, content_verified_at, actual_weight_g,
  actual_length_cm, actual_width_cm, actual_height_cm, packed_by_platform_user_id, packed_at, warehouse_id, updated_at)
VALUES (:'auto_packing', :'shop', :'auto_parcel', now(), 500, 10, 10, 10, :'packer', now(), :'wh', now());
INSERT INTO shipments(id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id,
  carrier_account_id, chargeable_weight_g, shipping_fee, status, booking_ref, booking_state, cod_amount_vnd,
  rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, active,
  tracking_number, delivered_at, updated_at)
VALUES (gen_random_uuid(), :'shop', :'auto_parcel', :'wh', :'auto_packing', :'carrier', :'service', :'account', 500,
  18000, 'DELIVERED', 'd11-reviewed-completed', 'COMPLETED', 0, '{}', '{"version":2}', 18000, 23000,
  false, 'D11-COMPLETED', now(), now()),
  (gen_random_uuid(), :'shop', :'auto_parcel', :'wh', :'auto_packing', :'carrier', :'service', :'account', 500,
  19000, 'BOOKING_PENDING', 'd11-failed-booking', 'FAILED', 0, '{}', '{"version":2}', 19000, 24000,
  false, NULL, NULL, now());
UPDATE fulfillment_orders SET status = 'DISPATCHED' WHERE id = :'auto_parcel';
UPDATE orders SET status = 'DELIVERED' WHERE id = :'automatic';
INSERT INTO seller_freight_tariff_versions(id, code, version_no, effective_from, reference_basis, updated_at, status)
VALUES (:'auto_tariff', 'D11-FREIGHT', 1, now(), '{}', now(), 'PUBLISHED');
INSERT INTO billable_events(id, tenant_id, fee_type, ref_type, ref_id, component_key, event_at, tariff_version_ref,
  quantity, unit, unit_price_vnd, amount_vnd, calculation_snapshot, freight_tariff_version_id)
VALUES (gen_random_uuid(), :'shop', 'FREIGHT', 'PACKING_RECORD', :'auto_packing', 'outbound-freight', now(),
  :'auto_tariff', 1, 'PARCEL', 25000, 25000, '{"source":"CARRIER"}', :'auto_tariff');
SET LOCAL SESSION AUTHORIZATION orca_app;
SELECT pg_temp.assert_freight((SELECT children->0->'recordedFreight'->>'amountVnd' = '25000'
    AND children->0->'outboundShipment'->>'hasConfirmed' = 'true'
    AND children->0->'outboundShipment'->>'trackingNumber' = 'D11-COMPLETED'
  FROM public.orca_seller_order_freight_projection(ARRAY[:'automatic']::uuid[])),
  'delivered AUTO order keeps booked seller-ledger charge instead of purchase or initial estimate');
SELECT pg_temp.assert_freight((SELECT children->0->'outboundShipment'->>'hasPending' = 'false'
  FROM public.orca_seller_order_freight_projection(ARRAY[:'automatic']::uuid[])),
  'an inactive failed booking is not reported as pending');
ROLLBACK;
