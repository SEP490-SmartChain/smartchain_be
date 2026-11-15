-- SS-1307 / D03 / C11: reverse waybill cancellation on the RETURN leg.
-- Synthetic fixtures only; runs after ss-1315-waybill-cancel.sql in the disposable SQL runner.
-- ss-1315 keeps outbound behavior; this file pins the new RETURN admission boundary, the
-- return-freight void identity and the widened dispatch-discovery RLS policy.
BEGIN;

-- Owner-only fixtures: no actor context, so the ORCA lifecycle guards return early. ------------
-- Tenant A is the seller of the original parcel; tenant B is a second seller in the same
-- platform warehouse, used only to prove discovery/read isolation.
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO orders (id, tenant_id, external_order_code, source_channel, recipient_name, recipient_phone, recipient_address, to_province_code, to_ward_code, declared_value, cod_amount, total_amount, customer_shipping_fee, updated_at, shipping_fee_payer)
 VALUES ('00006700-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000002','TEST-RETURN-B','TEST','Synthetic B Recipient','0000000000','Synthetic B Address','TEST','TEST',100,0,100,0,now(),'SENDER');
INSERT INTO fulfillment_orders (id, tenant_id, parent_order_id, warehouse_id, sequence_no, cod_amount, chargeable_weight_g, updated_at, status)
 VALUES ('00006710-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000002','00006700-0000-4000-8000-000000000001','00000400-0000-0000-0000-000000000001',1,0,10,now(),'PACKED');
-- A reverse parcel whose origin warehouse is outside the assigned Ops warehouse (W2).
INSERT INTO fulfillment_orders (id, tenant_id, parent_order_id, warehouse_id, sequence_no, cod_amount, chargeable_weight_g, updated_at, status)
 VALUES ('00006710-0000-4000-8000-000000000002','00000100-0000-0000-0000-000000000001','00001030-0000-0000-0000-000000000001','00000400-0000-0000-0000-000000000002',3,0,10,now(),'PICKED');
INSERT INTO packing_records (id, tenant_id, fulfillment_order_id, content_verified_at, actual_weight_g, actual_length_cm, actual_width_cm, actual_height_cm, packed_by_platform_user_id, packed_at, warehouse_id, updated_at)
 VALUES ('00006720-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO packing_records (id, tenant_id, fulfillment_order_id, content_verified_at, actual_weight_g, actual_length_cm, actual_width_cm, actual_height_cm, packed_by_platform_user_id, packed_at, warehouse_id, updated_at)
 VALUES ('00006720-0000-4000-8000-000000000002','00000100-0000-0000-0000-000000000002','00006710-0000-4000-8000-000000000001',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO packing_records (id, tenant_id, fulfillment_order_id, content_verified_at, actual_weight_g, actual_length_cm, actual_width_cm, actual_height_cm, packed_by_platform_user_id, packed_at, warehouse_id, updated_at)
 VALUES ('00006720-0000-4000-8000-000000000003','00000100-0000-0000-0000-000000000001','00006710-0000-4000-8000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000002',now());
INSERT INTO carrier_accounts (id, warehouse_id, carrier_id, encrypted_credentials, masked_preview, pickup_mapping, key_version, updated_at, environment, auth_type, status)
 VALUES ('00006770-0000-4000-8000-000000000001','00000400-0000-0000-0000-000000000002','00001000-0000-0000-0000-000000000001','{}','synthetic W2','{}','TEST',now(),'SANDBOX','API_TOKEN','CONNECTED');
-- The outbound shipment of tenant A shares the same packing record as the reverse shipment so a
-- wrongly keyed return void would be visible on the outbound fee.
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, booking_state, cod_amount_vnd, rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at, last_event_at)
 VALUES ('00006740-0000-4000-8000-000000000003','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006720-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'LABEL_CREATED','TRACK-1307-OUT','s1307-out','CONFIRMED',0,'{"test":true}','{"test":true}',19000,21000,now(),'2026-11-13T01:00:00Z');
-- Authorized return cases. RO_A is the cancellation subject; the others diverge on exactly one
-- admission fact so the function's RETURN branch is exercised in isolation.
INSERT INTO return_orders (id, tenant_id, fulfillment_order_id, origin_warehouse_id, return_kind, status, requested_at, authorized_by_platform_user_id, reverse_parcel, reason, pickup_address, updated_at)
 VALUES ('00006730-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic authorized reverse','{"line1":"Synthetic origin"}',now());
INSERT INTO return_orders (id, tenant_id, fulfillment_order_id, origin_warehouse_id, return_kind, status, requested_at, authorized_by_platform_user_id, reverse_parcel, reason, pickup_address, updated_at)
 VALUES ('00006730-0000-4000-8000-000000000002','00000100-0000-0000-0000-000000000002','00006710-0000-4000-8000-000000000001','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic tenant B reverse','{"line1":"Synthetic B origin"}',now());
INSERT INTO return_orders (id, tenant_id, fulfillment_order_id, origin_warehouse_id, return_kind, status, requested_at, authorized_by_platform_user_id, reverse_parcel, reason, pickup_address, arrived_at, inspection_due_at, updated_at)
 VALUES ('00006730-0000-4000-8000-000000000003','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','ARRIVED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic arrived reverse','{"line1":"Synthetic origin"}',now(),now()+interval '48 hours',now());
INSERT INTO return_orders (id, tenant_id, fulfillment_order_id, origin_warehouse_id, return_kind, status, requested_at, reverse_parcel, reason, pickup_address, updated_at)
 VALUES ('00006730-0000-4000-8000-000000000004','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic unauthorized reverse','{"line1":"Synthetic origin"}',now());
INSERT INTO return_orders (id, tenant_id, fulfillment_order_id, origin_warehouse_id, return_kind, status, requested_at, authorized_by_platform_user_id, reason, pickup_address, updated_at)
 VALUES ('00006730-0000-4000-8000-000000000005','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','Synthetic unmeasured reverse','{"line1":"Synthetic origin"}',now());
INSERT INTO return_orders (id, tenant_id, fulfillment_order_id, origin_warehouse_id, return_kind, status, requested_at, reason, pickup_address, updated_at)
 VALUES ('00006730-0000-4000-8000-000000000006','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','REQUESTED',now(),'Synthetic unapproved reverse','{"line1":"Synthetic origin"}',now());
INSERT INTO return_orders (id, tenant_id, fulfillment_order_id, origin_warehouse_id, return_kind, status, requested_at, authorized_by_platform_user_id, reverse_parcel, reason, pickup_address, updated_at)
 VALUES ('00006730-0000-4000-8000-000000000007','00000100-0000-0000-0000-000000000001','00006710-0000-4000-8000-000000000002','00000400-0000-0000-0000-000000000002','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic W2 reverse','{"line1":"Synthetic W2 origin"}',now());
-- Valid authorized reverse waybills: the RETURN admission requires the return case binding,
-- measured reverse parcel, frozen dispatch evidence and zero COD.
INSERT INTO return_orders (id, tenant_id, fulfillment_order_id, origin_warehouse_id, return_kind, status, requested_at, authorized_by_platform_user_id, reverse_parcel, reason, pickup_address, updated_at)
 VALUES ('00006730-0000-4000-8000-000000000009','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic uncertain retry reverse','{"line1":"Synthetic origin"}',now());
INSERT INTO return_orders (id, tenant_id, fulfillment_order_id, origin_warehouse_id, return_kind, status, requested_at, authorized_by_platform_user_id, reverse_parcel, reason, pickup_address, updated_at)
 VALUES ('00006730-0000-4000-8000-000000000008','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','POST_DELIVERY','AUTHORIZED',now(),'00000300-0000-0000-0000-000000000002','{"weightG":500,"lengthCm":10,"widthCm":10,"heightCm":10}','Synthetic binding probe reverse','{"line1":"Synthetic origin"}',now());
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, direction, return_order_id, booking_state, cod_amount_vnd, rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at, last_event_at)
 VALUES ('00006740-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006720-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,15500,'LABEL_CREATED','TRACK-1307-R','orca-r-'||'00006730-0000-4000-8000-000000000001','RETURN','00006730-0000-4000-8000-000000000001','CONFIRMED',0,'{"test":true}','{"test":true}',15500,15500,now(),'2026-11-13T01:00:00Z');
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, direction, return_order_id, booking_state, cod_amount_vnd, rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at, last_event_at)
 VALUES ('00006740-0000-4000-8000-000000000002','00000100-0000-0000-0000-000000000002','00006710-0000-4000-8000-000000000001','00000400-0000-0000-0000-000000000001','00006720-0000-4000-8000-000000000002','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,15500,'LABEL_CREATED','TRACK-1307-RB','orca-r-'||'00006730-0000-4000-8000-000000000002','RETURN','00006730-0000-4000-8000-000000000002','CANCEL_REQUESTED',0,'{"test":true}','{"test":true}',15500,15500,now(),'2026-11-13T01:00:00Z');
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, direction, return_order_id, booking_state, cod_amount_vnd, rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at, last_event_at)
 VALUES ('00006740-0000-4000-8000-000000000008','00000100-0000-0000-0000-000000000001','00006710-0000-4000-8000-000000000002','00000400-0000-0000-0000-000000000002','00006720-0000-4000-8000-000000000003','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00006770-0000-4000-8000-000000000001',500,15500,'LABEL_CREATED','TRACK-1307-W2','orca-r-'||'00006730-0000-4000-8000-000000000007','RETURN','00006730-0000-4000-8000-000000000007','CONFIRMED',0,'{"test":true}','{"test":true}',15500,15500,now(),'2026-11-13T01:00:00Z');
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, packing_record_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, direction, return_order_id, booking_state, cod_amount_vnd, rating_snapshot, dispatch_snapshot, purchase_expected_fee_vnd, seller_freight_snapshot_vnd, updated_at, last_event_at)
 VALUES ('00006740-0000-4000-8000-000000000009','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006720-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,15500,'LABEL_CREATED','TRACK-1307-CU','orca-r-'||'00006730-0000-4000-8000-000000000009','RETURN','00006730-0000-4000-8000-000000000009','CONFIRMED',0,'{"test":true}','{"test":true}',15500,15500,now(),'2026-11-13T01:00:00Z');
-- Negative admission fixtures: no packing record keeps them outside the reverse booking trigger;
-- the handler must still refuse them from the return-case evidence alone.
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, direction, return_order_id, booking_state, cod_amount_vnd, updated_at)
 VALUES ('00006740-0000-4000-8000-000000000004','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,0,'LABEL_CREATED','TRACK-1307-ARR','orca-r-'||'00006730-0000-4000-8000-000000000003','RETURN','00006730-0000-4000-8000-000000000003','CONFIRMED',0,now());
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, direction, return_order_id, booking_state, cod_amount_vnd, updated_at)
 VALUES ('00006740-0000-4000-8000-000000000005','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,0,'LABEL_CREATED','TRACK-1307-UNAUTH','orca-r-'||'00006730-0000-4000-8000-000000000004','RETURN','00006730-0000-4000-8000-000000000004','CONFIRMED',0,now());
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, direction, return_order_id, booking_state, cod_amount_vnd, updated_at)
 VALUES ('00006740-0000-4000-8000-000000000006','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,0,'LABEL_CREATED','TRACK-1307-NOPARCEL','orca-r-'||'00006730-0000-4000-8000-000000000005','RETURN','00006730-0000-4000-8000-000000000005','CONFIRMED',0,now());
INSERT INTO shipments (id, tenant_id, fulfillment_order_id, warehouse_id, carrier_id, service_id, carrier_account_id, chargeable_weight_g, shipping_fee, status, tracking_number, booking_ref, direction, return_order_id, booking_state, cod_amount_vnd, updated_at)
 VALUES ('00006740-0000-4000-8000-000000000007','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,0,'LABEL_CREATED','TRACK-1307-REQ','orca-r-'||'00006730-0000-4000-8000-000000000006','RETURN','00006730-0000-4000-8000-000000000006','CONFIRMED',0,now());
-- Frozen freight ledger rows: one reverse return-freight fee and one outbound fee on the shared
-- packing record, so direction-based identity mistakes are detectable.
INSERT INTO billable_events (id, tenant_id, fee_type, ref_type, ref_id, component_key, event_at, tariff_version_ref, freight_tariff_version_id, quantity, unit, unit_price_vnd, amount_vnd, calculation_snapshot)
 VALUES ('00006760-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','FREIGHT','RETURN_ORDER','00006730-0000-4000-8000-000000000001','return-freight',now(),'00000913-0000-0000-0000-000000000001','00000913-0000-0000-0000-000000000001',1,'PARCEL',15500,15500,'{}');
INSERT INTO billable_events (id, tenant_id, fee_type, ref_type, ref_id, component_key, event_at, tariff_version_ref, freight_tariff_version_id, quantity, unit, unit_price_vnd, amount_vnd, calculation_snapshot)
 VALUES ('00006760-0000-4000-8000-000000000002','00000100-0000-0000-0000-000000000001','FREIGHT','PACKING_RECORD','00006720-0000-4000-8000-000000000001','outbound-freight',now(),'00000913-0000-0000-0000-000000000001','00000913-0000-0000-0000-000000000001',1,'PARCEL',21000,21000,'{}');

-- UC-101 outbound behavior is unchanged by the RETURN branch. --------------------------------
UPDATE fulfillment_orders SET status='LABEL_CREATED' WHERE id='00001050-0000-0000-0000-000000000002';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.warehouse','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_assert(orca_request_waybill_cancel('00006740-0000-4000-8000-000000000003')='REQUESTED','SS-1307 outbound waybill cancellation still records intent');
SELECT orca_test_assert(orca_request_waybill_cancel('00006740-0000-4000-8000-000000000003')='ALREADY_REQUESTED','SS-1307 outbound cancellation stays idempotent');
RESET SESSION AUTHORIZATION;
SELECT set_config('app.actor_scope','',true),set_config('app.platform_user','',true),
 set_config('app.warehouse','',true),set_config('app.orca_action','',true);
UPDATE shipments SET booking_state='CONFIRMED' WHERE id='00006740-0000-4000-8000-000000000003';

-- RETURN admission: authorized Ops/Admin only, before handover, on a live authorized case. ----
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000003',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006740-0000-4000-8000-000000000001')$q$,'42501','SS-1307 a warehouse manager cannot cancel a reverse waybill');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),set_config('app.orca_action','shipment.read',true);
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006740-0000-4000-8000-000000000001')$q$,'42501','SS-1307 reverse cancellation requires the shipment.update action');
SELECT set_config('app.orca_action','shipment.update',true);
RESET SESSION AUTHORIZATION;
SELECT set_config('app.actor_scope','',true),set_config('app.platform_user','',true),set_config('app.orca_action','',true);
UPDATE shipments SET picked_up_at=now() WHERE id='00006740-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006740-0000-4000-8000-000000000001')$q$,'23514','SS-1307 a reverse waybill cannot be cancelled after carrier pickup');
RESET SESSION AUTHORIZATION;
SELECT set_config('app.actor_scope','',true),set_config('app.platform_user','',true),set_config('app.orca_action','',true);
UPDATE shipments SET picked_up_at=NULL,delivered_at=now() WHERE id='00006740-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006740-0000-4000-8000-000000000001')$q$,'23514','SS-1307 a delivered reverse waybill cannot be cancelled');
RESET SESSION AUTHORIZATION;
SELECT set_config('app.actor_scope','',true),set_config('app.platform_user','',true),set_config('app.orca_action','',true);
UPDATE shipments SET delivered_at=NULL WHERE id='00006740-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_assert(orca_request_waybill_cancel('00006740-0000-4000-8000-000000000001')='REQUESTED','SS-1307 Ops requests cancellation of an authorized reverse waybill');
SELECT orca_test_assert(orca_request_waybill_cancel('00006740-0000-4000-8000-000000000001')='ALREADY_REQUESTED','SS-1307 a repeated reverse cancellation request is idempotent');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT booking_state::text='CANCEL_REQUESTED' AND active FROM shipments WHERE id='00006740-0000-4000-8000-000000000001'),'SS-1307 the reverse request only records intent; the booking stays active');
SELECT set_config('app.actor_scope','',true),set_config('app.platform_user','',true),set_config('app.orca_action','',true);
UPDATE shipments SET booking_state='CONFIRMED' WHERE id='00006740-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_assert(orca_request_waybill_cancel('00006740-0000-4000-8000-000000000001')='REQUESTED','SS-1307 Admin can request reverse cancellation');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true);
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006740-0000-4000-8000-000000000004')$q$,'23514','SS-1307 an arrived reverse parcel cannot be cancelled');
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006740-0000-4000-8000-000000000005')$q$,'23514','SS-1307 an unauthorized return case cannot be cancelled');
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006740-0000-4000-8000-000000000006')$q$,'23514','SS-1307 an unmeasured return parcel cannot be cancelled');
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006740-0000-4000-8000-000000000007')$q$,'23514','SS-1307 a return case still in REQUESTED cannot be cancelled');
SELECT orca_test_error($q$SELECT orca_request_waybill_cancel('00006740-0000-4000-8000-000000000008')$q$,'P0002','SS-1307 Ops outside the reverse parcel warehouse cannot cancel it');
RESET SESSION AUTHORIZATION;
-- The composite FK on (tenant_id,return_order_id,warehouse_id) makes a reverse shipment bound to
-- another tenant/warehouse impossible before the handler runs; the DB itself refuses it.
SELECT orca_test_error($q$INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,direction,return_order_id,booking_state,cod_amount_vnd,updated_at,active) VALUES('00006740-0000-4000-8000-000000000099','00000100-0000-0000-0000-000000000002','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,0,'LABEL_CREATED','TRACK-1307-XT','orca-r-'||'00006730-0000-4000-8000-000000000008','RETURN','00006730-0000-4000-8000-000000000008','CONFIRMED',0,now(),false)$q$,'23503','SS-1307 a reverse shipment cannot bind another tenant return case');
SELECT orca_test_error($q$INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,direction,return_order_id,booking_state,cod_amount_vnd,updated_at) VALUES('00006740-0000-4000-8000-000000000098','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000002','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,0,'LABEL_CREATED','TRACK-1307-XW','orca-r-'||'00006730-0000-4000-8000-000000000008','RETURN','00006730-0000-4000-8000-000000000008','CONFIRMED',0,now())$q$,'23514','SS-1307 a reverse shipment cannot move to another warehouse');

-- Operator retry after an uncertain reverse cancellation must reset the bounded verify counter;
-- otherwise the dispatch relay due() predicate (verify_count < 5) keeps excluding the shipment and
-- RETRY_SCHEDULED would report success without any retry. -----------------------------------------
SELECT set_config('app.actor_scope','',true),set_config('app.platform_user','',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.warehouse','',true),
 set_config('app.orca_action','',true),set_config('app.system_job','',true),set_config('app.job_id','',true);
UPDATE shipments SET booking_state='CANCEL_UNKNOWN',verify_count=5,next_attempt_at=now()+interval '1 hour'
 WHERE id='00006740-0000-4000-8000-000000000009';
SELECT orca_test_assert((SELECT count(*)=0 FROM shipments WHERE id='00006740-0000-4000-8000-000000000009'
 AND booking_state='CANCEL_UNKNOWN' AND verify_count<5 AND next_attempt_at<=now() AND active AND packing_record_id IS NOT NULL),
 'SS-1307 an exhausted CANCEL_UNKNOWN reverse row is outside the relay due predicate before the retry');
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),
 set_config('app.orca_action','shipment.read',true),set_config('app.job_id','',true),set_config('app.current_tenant','',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM shipments WHERE id='00006740-0000-4000-8000-000000000009'),
 'SS-1307 discovery hides the exhausted reverse cancellation before the retry');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.warehouse','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_assert(orca_request_waybill_cancel('00006740-0000-4000-8000-000000000009')='RETRY_SCHEDULED',
 'SS-1307 Ops retry of an uncertain reverse cancellation schedules the relay again');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT verify_count=0 AND next_attempt_at<=now() AND version=2 AND booking_state='CANCEL_UNKNOWN' AND active
 FROM shipments WHERE id='00006740-0000-4000-8000-000000000009'),
 'SS-1307 the retry resets the verify counter, makes the row due and advances the version');
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.warehouse','',true),set_config('app.orca_action','shipment.update',true);
SELECT orca_test_assert(orca_request_waybill_cancel('00006740-0000-4000-8000-000000000009')='RETRY_SCHEDULED',
 'SS-1307 a repeated uncertain reverse retry stays idempotent');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT verify_count=0 AND next_attempt_at<=now() AND version=3 AND booking_state='CANCEL_UNKNOWN'
 FROM shipments WHERE id='00006740-0000-4000-8000-000000000009'),
 'SS-1307 the second retry keeps the verify counter reset and only advances the version');
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),
 set_config('app.orca_action','shipment.read',true),set_config('app.job_id','',true),set_config('app.current_tenant','',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true);
SELECT orca_test_assert((SELECT count(*)=1 FROM shipments WHERE id='00006740-0000-4000-8000-000000000009'
 AND booking_state='CANCEL_UNKNOWN' AND verify_count<5 AND next_attempt_at<=now() AND active AND packing_record_id IS NOT NULL),
 'SS-1307 the dispatch relay due predicate picks the retried reverse cancellation again');
SELECT orca_test_assert((SELECT count(*)=1 FROM shipments WHERE id='00006740-0000-4000-8000-000000000009'),
 'SS-1307 discovery RLS exposes the retried CANCEL_UNKNOWN reverse row');
RESET SESSION AUTHORIZATION;

-- Dispatch discovery RLS: the dispatch_booking worker sees the operator cancel states. ---------
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),
 set_config('app.orca_action','shipment.read',true),set_config('app.job_id','',true),set_config('app.current_tenant','',true),
 set_config('app.seller_user','',true),set_config('app.platform_user','',true);
SELECT orca_test_assert((SELECT count(*)=2 FROM shipments WHERE booking_state='CANCEL_REQUESTED' AND direction='RETURN'),'SS-1307 system discovery lists the requested reverse cancellations');
SELECT orca_test_assert((SELECT count(*)=1 FROM shipments WHERE id='00006740-0000-4000-8000-000000000001'),'SS-1307 discovery sees the tenant A reverse cancellation row');
SELECT orca_test_assert((SELECT count(*)=1 FROM shipments WHERE id='00006740-0000-4000-8000-000000000002'),'SS-1307 discovery sees the tenant B reverse cancellation row');
SELECT set_config('app.job_id','00006730-0000-4000-8000-000000000001',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true);
SELECT orca_test_assert((SELECT count(*)=1 FROM shipments WHERE id='00006740-0000-4000-8000-000000000001'),'SS-1307 job-scoped discovery sees its own reverse cancellation row');
SELECT orca_test_assert((SELECT count(*)=0 FROM shipments WHERE id='00006740-0000-4000-8000-000000000002'),'SS-1307 job-scoped discovery hides another tenant reverse cancellation row');
SELECT set_config('app.job_id','00006740-0000-4000-8000-000000000099',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM shipments WHERE id IN ('00006740-0000-4000-8000-000000000001','00006740-0000-4000-8000-000000000002')),'SS-1307 a non-matching dispatch job cannot discover cancel rows');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true),
 set_config('app.platform_user','',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),
 set_config('app.warehouse','',true),set_config('app.system_job','',true),set_config('app.job_id','',true),set_config('app.orca_action','shipment.read',true);
SELECT orca_test_assert((SELECT count(*)=1 FROM shipments WHERE id='00006740-0000-4000-8000-000000000001'),'SS-1307 seller A can read only its own reverse cancellation row');
SELECT orca_test_assert((SELECT count(*)=0 FROM shipments WHERE id='00006740-0000-4000-8000-000000000002'),'SS-1307 seller A cannot read the tenant B reverse cancellation row');
SELECT set_config('app.seller_user','00000200-0000-0000-0000-000000000003',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((SELECT count(*)=1 FROM shipments WHERE id='00006740-0000-4000-8000-000000000002'),'SS-1307 seller B can read its own reverse cancellation row');
SELECT orca_test_assert((SELECT count(*)=0 FROM shipments WHERE id='00006740-0000-4000-8000-000000000001'),'SS-1307 seller B cannot read the tenant A reverse cancellation row');
RESET SESSION AUTHORIZATION;

-- Freight reversal: the return-freight fee is voided once, keyed by the return case. -----------
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),
 set_config('app.orca_action','shipment.update',true),set_config('app.job_id','00006730-0000-4000-8000-000000000001',true),
 set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true);
SELECT orca_test_error($q$SELECT orca_dispatch_void_freight('00006740-0000-4000-8000-000000000001')$q$,'42501','SS-1307 return freight is not voided before the waybill is CANCELLED');
RESET SESSION AUTHORIZATION;
SELECT set_config('app.actor_scope','',true),set_config('app.system_job','',true),set_config('app.job_id','',true),
 set_config('app.current_tenant','',true),set_config('app.orca_action','',true);
UPDATE shipments SET booking_state='CANCELLED',status='CANCELLED',active=false,cancelled_at=now() WHERE id='00006740-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),
 set_config('app.orca_action','shipment.update',true),set_config('app.job_id','00006730-0000-4000-8000-000000000001',true),
 set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true);
SELECT orca_test_assert(orca_dispatch_void_freight('00006740-0000-4000-8000-000000000001')='VOIDED','SS-1307 a cancelled reverse waybill voids its return-freight fee');
SELECT orca_test_assert(orca_dispatch_void_freight('00006740-0000-4000-8000-000000000001')='ALREADY_VOIDED','SS-1307 repeating the return void only reverses the fee once');
SELECT set_config('app.job_id','somebody-else',true);
SELECT orca_test_error($q$SELECT orca_dispatch_void_freight('00006740-0000-4000-8000-000000000001')$q$,'42501','SS-1307 return freight void rejects another job context');
SELECT set_config('app.job_id','00006720-0000-4000-8000-000000000001',true);
SELECT orca_test_error($q$SELECT orca_dispatch_void_freight('00006740-0000-4000-8000-000000000001')$q$,'42501','SS-1307 the outbound packing identity cannot void return freight');
SELECT set_config('app.job_id','00006730-0000-4000-8000-000000000001',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000002',true);
SELECT orca_test_error($q$SELECT orca_dispatch_void_freight('00006740-0000-4000-8000-000000000001')$q$,'42501','SS-1307 return freight void rejects another tenant context');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 AND bool_and(amount_vnd=15500 AND reason='WAYBILL_CANCELLED' AND billable_event_id='00006760-0000-4000-8000-000000000001') FROM freight_fee_reversals WHERE shipment_id='00006740-0000-4000-8000-000000000001'),'SS-1307 exactly one reversal of the full return-freight amount');
SELECT orca_test_assert((SELECT count(*)=0 FROM freight_fee_reversals WHERE billable_event_id='00006760-0000-4000-8000-000000000002'),'SS-1307 the shared outbound fee is not voided by the return cancellation');
SELECT orca_test_assert((SELECT amount_vnd=15500 FROM billable_events WHERE id='00006760-0000-4000-8000-000000000001'),'SS-1307 the original return-freight event is untouched');
SELECT orca_test_assert((SELECT amount_vnd=21000 FROM billable_events WHERE id='00006760-0000-4000-8000-000000000002'),'SS-1307 the shared outbound-freight event is untouched');
SELECT orca_test_error($q$UPDATE billable_events SET amount_vnd=0 WHERE id='00006760-0000-4000-8000-000000000001'$q$,'23514','SS-1307 billable events are append-only');
SELECT orca_test_error($q$UPDATE freight_fee_reversals SET amount_vnd=0$q$,'23514','SS-1307 freight reversals are append-only');
-- The outbound branch still voids the outbound-freight fee of the shared packing record.
UPDATE shipments SET booking_state='CANCELLED',status='CANCELLED',active=false,cancelled_at=now() WHERE id='00006740-0000-4000-8000-000000000003';
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','dispatch_booking',true),
 set_config('app.orca_action','shipment.update',true),set_config('app.job_id','00006720-0000-4000-8000-000000000001',true),
 set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true);
SELECT orca_test_assert(orca_dispatch_void_freight('00006740-0000-4000-8000-000000000003')='VOIDED','SS-1307 outbound freight void still uses the packing-record identity');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 AND bool_and(amount_vnd=21000) FROM freight_fee_reversals WHERE shipment_id='00006740-0000-4000-8000-000000000003'),'SS-1307 the outbound fee is voided only by its own outbound cancellation');
SELECT orca_test_assert((SELECT count(*)=1 FROM freight_fee_reversals WHERE shipment_id='00006740-0000-4000-8000-000000000001'),'SS-1307 the reverse cancellation keeps its single reversal');
ROLLBACK;
