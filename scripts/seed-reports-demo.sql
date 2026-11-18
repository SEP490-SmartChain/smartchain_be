-- Seed script for SS-1029 Role-Scoped Reports & Analytics Demo
BEGIN;

ALTER TABLE shipments DISABLE TRIGGER USER;
ALTER TABLE fulfillment_orders DISABLE TRIGGER USER;
ALTER TABLE inventory_stocks DISABLE TRIGGER USER;
ALTER TABLE inventory_transactions DISABLE TRIGGER USER;
ALTER TABLE billable_events DISABLE TRIGGER USER;

DO $seed$
DECLARE
  v_tenant_id uuid := 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa'; -- SmartChain Demoooo
  v_warehouse_id uuid := '244eb21f-4c97-431e-9ad4-b8c404a08fdc'; -- DEMO-RSV-HN
  v_product_id uuid;
  v_bin_id uuid;
  v_zone_id uuid;
  v_carrier_ghn uuid := '10000000-0000-4000-8000-000000000001';
  v_carrier_ghtk uuid := '10000000-0000-4000-8000-000000000002';
  v_carrier_vtp uuid := '10000000-0000-4000-8000-000000000003';
  v_service_ghn uuid;
  v_service_ghtk uuid;
  v_service_vtp uuid;
  v_acc_ghn uuid := '20000000-0000-4000-8000-000000000001';
  v_acc_ghtk uuid := '20000000-0000-4000-8000-000000000002';
  v_acc_vtp uuid := '20000000-0000-4000-8000-000000000003';
  v_lot_near_expiry uuid := gen_random_uuid();
  v_lot_sellable uuid := gen_random_uuid();
  v_lot_aged uuid := gen_random_uuid();
  v_lot_expired uuid := gen_random_uuid();
  v_stock_1 uuid := gen_random_uuid();
  v_stock_2 uuid := gen_random_uuid();
  v_stock_aged uuid := gen_random_uuid();
  v_tariff_id uuid;
  v_fo_id uuid;
  i int;
  v_order_id uuid;
  v_order_date timestamptz;
BEGIN
  -- 1. Ensure Product exists for tenant
  SELECT id INTO v_product_id FROM products WHERE tenant_id = v_tenant_id LIMIT 1;
  IF v_product_id IS NULL THEN
    v_product_id := gen_random_uuid();
    INSERT INTO products (
      id, tenant_id, sku, name, weight_g, length_cm, width_cm, height_cm, declared_value,
      is_active, min_inbound_shelf_life_pct, min_outbound_days, near_expiry_days, version, created_at, updated_at
    )
    VALUES (
      v_product_id, v_tenant_id, 'SKU-DEMO-01', 'Smart Áo Thun Cao Cấp', 200, 20.0, 15.0, 5.0, 150000,
      true, 50.0, 30, 30, 1, now(), now()
    );
  END IF;

  -- 2. Ensure Zones and Bins in DEMO-RSV-HN
  SELECT id INTO v_zone_id FROM warehouse_zones WHERE warehouse_id = v_warehouse_id LIMIT 1;
  IF v_zone_id IS NULL THEN
    v_zone_id := gen_random_uuid();
    INSERT INTO warehouse_zones (id, warehouse_id, code, zone_type, is_active, updated_at)
    VALUES (v_zone_id, v_warehouse_id, 'STORAGE-01', 'STORAGE', true, now());
  END IF;

  SELECT id INTO v_bin_id FROM bin_locations WHERE warehouse_id = v_warehouse_id LIMIT 1;
  IF v_bin_id IS NULL THEN
    v_bin_id := gen_random_uuid();
    INSERT INTO bin_locations (id, warehouse_id, zone_id, code, barcode, max_weight_g, max_volume_m3, is_active, updated_at)
    VALUES (v_bin_id, v_warehouse_id, v_zone_id, 'BIN-A1-01', 'BIN-A1-01', 500000, 2, true, now());
  END IF;

  -- 3. Seed Production Carrier Accounts for DEMO-RSV-HN
  INSERT INTO carrier_accounts (
    id, warehouse_id, carrier_id, environment, auth_type,
    encrypted_credentials, masked_preview, pickup_mapping, status, key_version, created_at, updated_at
  )
  VALUES
    (v_acc_ghn, v_warehouse_id, v_carrier_ghn, 'PRODUCTION', 'API_TOKEN', '{"token":"demo"}'::jsonb, 'GHN-PROD-***', '{}'::jsonb, 'CONNECTED', 'v1', now(), now()),
    (v_acc_ghtk, v_warehouse_id, v_carrier_ghtk, 'PRODUCTION', 'API_TOKEN', '{"token":"demo"}'::jsonb, 'GHTK-PROD-***', '{}'::jsonb, 'CONNECTED', 'v1', now(), now()),
    (v_acc_vtp, v_warehouse_id, v_carrier_vtp, 'PRODUCTION', 'API_TOKEN', '{"token":"demo"}'::jsonb, 'VTP-PROD-***', '{}'::jsonb, 'CONNECTED', 'v1', now(), now())
  ON CONFLICT (warehouse_id, carrier_id, environment) WHERE status <> 'REVOKED'
  DO UPDATE SET updated_at = now();

  -- Get service IDs
  SELECT id INTO v_service_ghn FROM carrier_services WHERE carrier_id = v_carrier_ghn LIMIT 1;
  SELECT id INTO v_service_ghtk FROM carrier_services WHERE carrier_id = v_carrier_ghtk LIMIT 1;
  SELECT id INTO v_service_vtp FROM carrier_services WHERE carrier_id = v_carrier_vtp LIMIT 1;

  -- Ensure shipment statuses exist
  INSERT INTO standard_shipment_statuses (code, name, updated_at)
  VALUES 
    ('DELIVERED', 'Delivered', now()),
    ('IN_TRANSIT', 'In Transit', now()),
    ('FAILED', 'Delivery Failed', now()),
    ('RETURNED', 'Returned to Warehouse', now()),
    ('CANCELLED', 'Cancelled', now())
  ON CONFLICT (code) DO NOTHING;

  -- 4. Seed Product Lots (Ageing & Expiry cohorts)
  INSERT INTO product_lots (id, tenant_id, product_id, lot_code, status, first_received_at, expires_on, code_source, version, created_at, updated_at)
  VALUES
    (v_lot_near_expiry, v_tenant_id, v_product_id, 'LOT-OCT-NEAR-EXP-' || substr(gen_random_uuid()::text, 1, 6), 'NEAR_EXPIRY', now() - interval '10 days', (now() + interval '18 days')::date, 'UNSPECIFIED', 1, now() - interval '10 days', now()),
    (v_lot_sellable, v_tenant_id, v_product_id, 'LOT-OCT-FRESH-' || substr(gen_random_uuid()::text, 1, 6), 'SELLABLE', now() - interval '25 days', (now() + interval '200 days')::date, 'UNSPECIFIED', 1, now() - interval '25 days', now()),
    (v_lot_aged, v_tenant_id, v_product_id, 'LOT-AUG-AGED-' || substr(gen_random_uuid()::text, 1, 6), 'SELLABLE', now() - interval '75 days', (now() + interval '120 days')::date, 'UNSPECIFIED', 1, now() - interval '75 days', now()),
    (v_lot_expired, v_tenant_id, v_product_id, 'LOT-JUN-EXPIRED-' || substr(gen_random_uuid()::text, 1, 6), 'EXPIRED', now() - interval '110 days', (now() - interval '5 days')::date, 'UNSPECIFIED', 1, now() - interval '110 days', now());

  -- 5. Seed Inventory Stocks
  INSERT INTO inventory_stocks (
    id, tenant_id, warehouse_id, product_id, lot_id, bin_id,
    on_hand_qty, reserved_qty, stock_state, position_kind, unit_weight_g, unit_volume_m3, version, updated_at
  )
  VALUES
    (v_stock_1, v_tenant_id, v_warehouse_id, v_product_id, v_lot_near_expiry, v_bin_id, 45, 5, 'SELLABLE', 'LOT_BIN', 200, 0.0015, 1, now()),
    (v_stock_2, v_tenant_id, v_warehouse_id, v_product_id, v_lot_sellable, v_bin_id, 180, 20, 'SELLABLE', 'LOT_BIN', 200, 0.0015, 1, now()),
    (v_stock_aged, v_tenant_id, v_warehouse_id, v_product_id, v_lot_aged, v_bin_id, 80, 0, 'SELLABLE', 'LOT_BIN', 200, 0.0015, 1, now()),
    (gen_random_uuid(), v_tenant_id, v_warehouse_id, v_product_id, v_lot_expired, v_bin_id, 25, 0, 'QUARANTINE', 'LOT_BIN', 200, 0.0015, 1, now());

  -- 6. Seed Inventory Transactions (Receipts, Picks, Recorded Losses)
  INSERT INTO inventory_transactions (
    id, tenant_id, warehouse_id, product_id, lot_id, bin_id, stock_id,
    type, on_hand_delta, reserved_delta, on_hand_after, reserved_after,
    ref_type, ref_id, actor_scope, system_reference, created_at, updated_at
  )
  VALUES
    (gen_random_uuid(), v_tenant_id, v_warehouse_id, v_product_id, v_lot_sellable, v_bin_id, v_stock_2, 'RECEIVE', 350, 0, 350, 0, 'SEED', gen_random_uuid(), 'SYSTEM', 'REPORT_SEED', now() - interval '20 days', now()),
    (gen_random_uuid(), v_tenant_id, v_warehouse_id, v_product_id, v_lot_near_expiry, v_bin_id, v_stock_1, 'RECEIVE', 150, 0, 150, 0, 'SEED', gen_random_uuid(), 'SYSTEM', 'REPORT_SEED', now() - interval '10 days', now()),
    (gen_random_uuid(), v_tenant_id, v_warehouse_id, v_product_id, v_lot_sellable, v_bin_id, v_stock_2, 'PICK', -120, 0, 230, 0, 'SEED', gen_random_uuid(), 'SYSTEM', 'REPORT_SEED', now() - interval '7 days', now()),
    (gen_random_uuid(), v_tenant_id, v_warehouse_id, v_product_id, v_lot_sellable, v_bin_id, v_stock_2, 'PICK', -80, 0, 150, 0, 'SEED', gen_random_uuid(), 'SYSTEM', 'REPORT_SEED', now() - interval '3 days', now()),
    (gen_random_uuid(), v_tenant_id, v_warehouse_id, v_product_id, v_lot_aged, v_bin_id, v_stock_aged, 'DISPOSE', -12, 0, 68, 0, 'SEED', gen_random_uuid(), 'SYSTEM', 'REPORT_SEED', now() - interval '5 days', now());

  -- 7. Seed Orders & Fulfillment Orders across recent 20 days
  FOR i IN 1..25 LOOP
    v_order_id := gen_random_uuid();
    v_order_date := now() - ( (26 - i) * interval '18 hours' );
    
    INSERT INTO orders (
      id, tenant_id, external_order_code, source_channel, recipient_name, recipient_phone,
      recipient_address, to_province_code, to_ward_code, declared_value, cod_amount,
      total_amount, shipping_fee_payer, customer_shipping_fee, status, version,
      created_at, updated_at
    )
    VALUES (
      v_order_id,
      v_tenant_id,
      'ORD-REP-' || substr(gen_random_uuid()::text, 1, 8),
      'MANUAL',
      'Khách Hàng ' || i,
      '0901234' || lpad(i::text, 3, '0'),
      'Số ' || i || ' Đường Demo, Quận 1',
      '01',
      '00004',
      350000 + (i * 25000),
      350000 + (i * 25000),
      350000 + (i * 25000),
      'SENDER'::"ShippingFeePayer",
      0,
      CASE 
        WHEN i <= 15 THEN 'DELIVERED'
        WHEN i <= 20 THEN 'DISPATCHED'
        WHEN i <= 23 THEN 'ALLOCATED'
        ELSE 'CANCELLED'
      END::"OrderStatus",
      1,
      v_order_date,
      v_order_date + interval '2 hours'
    );

    v_fo_id := gen_random_uuid();
    INSERT INTO fulfillment_orders (
      id, tenant_id, parent_order_id, warehouse_id, sequence_no,
      cod_amount, chargeable_weight_g, status, picked_at, handed_over_at, version,
      created_at, updated_at
    )
    VALUES (
      v_fo_id,
      v_tenant_id,
      v_order_id,
      v_warehouse_id,
      1,
      0,
      500,
      CASE 
        WHEN i <= 15 THEN 'HANDED_OVER'
        WHEN i <= 20 THEN 'HANDED_OVER'
        WHEN i <= 23 THEN 'PACKED'
        ELSE 'CANCELLED'
      END::"FulfillmentOrderStatus",
      v_order_date + interval '1 hour',
      CASE WHEN i <= 20 THEN v_order_date + interval '3 hours 30 mins' ELSE NULL END,
      1,
      v_order_date,
      v_order_date + interval '4 hours'
    );

    -- 8. Seed Outbound Shipments with Production Carriers
    IF i <= 20 AND v_service_ghn IS NOT NULL THEN
      INSERT INTO shipments (
        id, tenant_id, fulfillment_order_id, warehouse_id,
        carrier_id, service_id, carrier_account_id,
        direction, booking_state, active, status,
        chargeable_weight_g, shipping_fee,
        seller_freight_snapshot_vnd, purchase_expected_fee_vnd, reconciled_cost_vnd,
        picked_up_at, delivered_at, created_at, updated_at
      )
      VALUES (
        gen_random_uuid(),
        v_tenant_id,
        v_fo_id,
        v_warehouse_id,
        CASE (i % 3)
          WHEN 0 THEN v_carrier_ghn
          WHEN 1 THEN v_carrier_ghtk
          ELSE v_carrier_vtp
        END,
        CASE (i % 3)
          WHEN 0 THEN v_service_ghn
          WHEN 1 THEN v_service_ghtk
          ELSE v_service_vtp
        END,
        CASE (i % 3)
          WHEN 0 THEN v_acc_ghn
          WHEN 1 THEN v_acc_ghtk
          ELSE v_acc_vtp
        END,
        'OUTBOUND',
        'COMPLETED',
        true,
        CASE 
          WHEN i <= 14 THEN 'DELIVERED'
          WHEN i <= 17 THEN 'IN_TRANSIT'
          WHEN i = 18 THEN 'RETURNED'
          ELSE 'FAILED'
        END,
        500,
        35000,
        35000 + ((i % 5) * 5000), -- 35k to 55k seller freight
        28000 + ((i % 5) * 4000), -- 28k to 44k expected fee
        28000 + ((i % 5) * 4000), -- 28k to 44k reconciled cost -> ~7k to 11k margin
        v_order_date + interval '4 hours',
        CASE WHEN i <= 14 THEN v_order_date + interval '36 hours' ELSE NULL END,
        v_order_date + interval '2 hours',
        now()
      );
    END IF;
  END LOOP;

  -- 9. Seed Billable Events (Accrued Service Fees for Finance Report)
  SELECT id INTO v_tariff_id FROM service_tariff_versions LIMIT 1;
  IF v_tariff_id IS NOT NULL THEN
    INSERT INTO billable_events (
      id, tenant_id, fee_type, ref_type, ref_id, component_key,
      event_at, tariff_version_ref, service_tariff_version_id,
      quantity, unit, unit_price_vnd, amount_vnd, calculation_snapshot, created_at
    )
    VALUES
      (gen_random_uuid(), v_tenant_id, 'FULFILLMENT', 'ORDER', gen_random_uuid(), 'fulfillment-charge', now() - interval '14 days', v_tariff_id, v_tariff_id, 1, 'order', 1850000, 1850000, '{}'::jsonb, now()),
      (gen_random_uuid(), v_tenant_id, 'STORAGE', 'MONTH', gen_random_uuid(), 'storage-charge', now() - interval '12 days', v_tariff_id, v_tariff_id, 1, 'month', 650000, 650000, '{}'::jsonb, now()),
      (gen_random_uuid(), v_tenant_id, 'PICK_PACK', 'PARCEL', gen_random_uuid(), 'pick-pack-charge', now() - interval '8 days', v_tariff_id, v_tariff_id, 1, 'parcel', 920000, 920000, '{}'::jsonb, now()),
      (gen_random_uuid(), v_tenant_id, 'RECEIVING', 'INBOUND', gen_random_uuid(), 'receiving-charge', now() - interval '5 days', v_tariff_id, v_tariff_id, 1, 'inbound', 450000, 450000, '{}'::jsonb, now()),
      (gen_random_uuid(), v_tenant_id, 'FULFILLMENT', 'ORDER', gen_random_uuid(), 'fulfillment-charge-2', now() - interval '2 days', v_tariff_id, v_tariff_id, 1, 'order', 2100000, 2100000, '{}'::jsonb, now()),
      (gen_random_uuid(), v_tenant_id, 'SHIPPING', 'SHIPMENT', gen_random_uuid(), 'shipping-charge', now() - interval '1 days', v_tariff_id, v_tariff_id, 1, 'shipment', 1250000, 1250000, '{}'::jsonb, now())
    ON CONFLICT DO NOTHING;
  END IF;

END;
$seed$;

ALTER TABLE shipments ENABLE TRIGGER USER;
ALTER TABLE fulfillment_orders ENABLE TRIGGER USER;
ALTER TABLE inventory_stocks ENABLE TRIGGER USER;
ALTER TABLE inventory_transactions ENABLE TRIGGER USER;
ALTER TABLE billable_events ENABLE TRIGGER USER;

COMMIT;
