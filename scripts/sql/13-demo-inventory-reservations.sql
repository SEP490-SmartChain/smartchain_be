-- SmartChain demo active stock reservations (development/test only).
-- Requires the smartchain-demo workspace created by 10-demo-account.sql.
--
-- Run the entire file after Prisma migrations using the database owner:
--   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/13-demo-inventory-reservations.sql
--
-- First run creates warehouse DEMO-RSV-HN, three SKUs with stock and ledger rows, and:
--   DEMO-RSV-1001-1 holds DEMO-TEE x2 + DEMO-MUG x1  (expires in 25 minutes, green badge)
--   DEMO-RSV-1001-2 holds DEMO-CAP x3                (expires in 8 minutes, yellow badge)
--   DEMO-RSV-1002-1 holds DEMO-TEE x1                (expires in 3 minutes, red badge)
-- Re-running never duplicates data: it only restarts the countdown of demo reservations that
-- are still ACTIVE. Released reservations stay released because the ledger is append-only.

BEGIN;

DO $seed$
DECLARE
  -- The pre-ORCA schema (replayed before 202610 migrations in the upgrade test) still
  -- requires a district; the 2-level address model leaves it NULL once that is dropped.
  legacy_district text := (
    SELECT CASE WHEN c.is_nullable = 'NO' THEN '001' END
    FROM information_schema.columns c
    WHERE c.table_schema = 'public' AND c.table_name = 'warehouses'
      AND c.column_name = 'district_code'
  );
  demo_tenant_id uuid;
  demo_warehouse_id uuid := gen_random_uuid();
  tee_product_id uuid := gen_random_uuid();
  mug_product_id uuid := gen_random_uuid();
  cap_product_id uuid := gen_random_uuid();
  order_1001_id uuid := gen_random_uuid();
  order_1002_id uuid := gen_random_uuid();
  fo_1001_1_id uuid := gen_random_uuid();
  fo_1001_2_id uuid := gen_random_uuid();
  fo_1002_1_id uuid := gen_random_uuid();
  tee_1001_reservation_id uuid := gen_random_uuid();
  mug_1001_reservation_id uuid := gen_random_uuid();
  cap_1001_reservation_id uuid := gen_random_uuid();
  tee_1002_reservation_id uuid := gen_random_uuid();
BEGIN
  SELECT t.id INTO demo_tenant_id
  FROM public.tenants t
  WHERE t.slug = 'smartchain-demo' AND t.deleted_at IS NULL;

  IF demo_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Workspace smartchain-demo not found; run 10-demo-account.sql first.';
  END IF;

  -- Required for tenant-table writes when FORCE ROW LEVEL SECURITY is enabled.
  PERFORM set_config('app.current_tenant', demo_tenant_id::text, true);

  IF EXISTS (
    SELECT 1 FROM public.orders o
    WHERE o.tenant_id = demo_tenant_id AND o.external_order_code = 'DEMO-RSV-1001'
  ) THEN
    UPDATE public.inventory_reservations r
    SET expires_at = now() + CASE
          WHEN o.external_order_code = 'DEMO-RSV-1002' THEN interval '3 minutes'
          WHEN fo.sequence_no = 2 THEN interval '8 minutes'
          ELSE interval '25 minutes'
        END,
        updated_at = now()
    FROM public.fulfillment_orders fo
    JOIN public.orders o ON o.id = fo.parent_order_id
    WHERE r.fulfillment_order_id = fo.id
      AND r.tenant_id = demo_tenant_id
      AND r.status = 'ACTIVE'::"InventoryReservationStatus"
      AND o.external_order_code IN ('DEMO-RSV-1001', 'DEMO-RSV-1002');
    RAISE NOTICE 'Demo reservations already exist; restarted the countdown of ACTIVE ones.';
    RETURN;
  END IF;

  INSERT INTO public.warehouses (
    id, tenant_id, code, name, address, province_code, district_code, ward_code,
    latitude, longitude, daily_capacity, created_at, updated_at
  )
  VALUES (
    demo_warehouse_id, demo_tenant_id, 'DEMO-RSV-HN', 'Demo Reservation Hub',
    '1 Demo Street, Ha Noi', '01', legacy_district, '00004', 21.0285, 105.8542, 500, now(), now()
  );

  INSERT INTO public.products (
    id, tenant_id, sku, name, weight_g, length_cm, width_cm, height_cm, declared_value,
    created_at, updated_at
  )
  VALUES
    (tee_product_id, demo_tenant_id, 'DEMO-TEE', 'Demo Cotton Tee', 250, 30, 25, 2, 150000, now(), now()),
    (mug_product_id, demo_tenant_id, 'DEMO-MUG', 'Demo Ceramic Mug', 400, 12, 12, 10, 90000, now(), now()),
    (cap_product_id, demo_tenant_id, 'DEMO-CAP', 'Demo Baseball Cap', 150, 25, 20, 12, 120000, now(), now());

  INSERT INTO public.inventory_stocks (
    id, tenant_id, warehouse_id, product_id, on_hand_qty, reserved_qty, created_at, updated_at
  )
  VALUES
    (gen_random_uuid(), demo_tenant_id, demo_warehouse_id, tee_product_id, 50, 3, now(), now()),
    (gen_random_uuid(), demo_tenant_id, demo_warehouse_id, mug_product_id, 20, 1, now(), now()),
    (gen_random_uuid(), demo_tenant_id, demo_warehouse_id, cap_product_id, 10, 3, now(), now());

  INSERT INTO public.orders (
    id, tenant_id, external_order_code, source_channel, recipient_name, recipient_phone,
    recipient_address, to_province_code, to_district_code, to_ward_code, declared_value,
    cod_amount, total_amount, shipping_fee_payer, customer_shipping_fee, status,
    created_at, updated_at
  )
  VALUES
    (order_1001_id, demo_tenant_id, 'DEMO-RSV-1001', 'API', 'Nguyen Van A', '0900000001',
     '2 Demo Street, Ha Noi', '01', legacy_district, '00004', 750000, 0, 750000,
     'SENDER'::"ShippingFeePayer", 0, 'ALLOCATED'::"OrderStatus", now(), now()),
    (order_1002_id, demo_tenant_id, 'DEMO-RSV-1002', 'API', 'Tran Thi B', '0900000002',
     '3 Demo Street, Ha Noi', '01', legacy_district, '00004', 150000, 0, 150000,
     'SENDER'::"ShippingFeePayer", 0, 'ALLOCATED'::"OrderStatus", now(), now());

  INSERT INTO public.fulfillment_orders (
    id, tenant_id, parent_order_id, warehouse_id, sequence_no, cod_amount,
    chargeable_weight_g, status, created_at, updated_at
  )
  VALUES
    (fo_1001_1_id, demo_tenant_id, order_1001_id, demo_warehouse_id, 1, 0, 900,
     'STOCK_RESERVED'::"FulfillmentOrderStatus", now(), now()),
    (fo_1001_2_id, demo_tenant_id, order_1001_id, demo_warehouse_id, 2, 0, 450,
     'STOCK_RESERVED'::"FulfillmentOrderStatus", now(), now()),
    (fo_1002_1_id, demo_tenant_id, order_1002_id, demo_warehouse_id, 1, 0, 250,
     'STOCK_RESERVED'::"FulfillmentOrderStatus", now(), now());

  INSERT INTO public.inventory_reservations (
    id, tenant_id, fulfillment_order_id, product_id, warehouse_id, qty, status, expires_at,
    created_at, updated_at
  )
  VALUES
    (tee_1001_reservation_id, demo_tenant_id, fo_1001_1_id, tee_product_id, demo_warehouse_id, 2,
     'ACTIVE'::"InventoryReservationStatus", now() + interval '25 minutes', now(), now()),
    (mug_1001_reservation_id, demo_tenant_id, fo_1001_1_id, mug_product_id, demo_warehouse_id, 1,
     'ACTIVE'::"InventoryReservationStatus", now() + interval '25 minutes', now(), now()),
    (cap_1001_reservation_id, demo_tenant_id, fo_1001_2_id, cap_product_id, demo_warehouse_id, 3,
     'ACTIVE'::"InventoryReservationStatus", now() + interval '8 minutes', now(), now()),
    (tee_1002_reservation_id, demo_tenant_id, fo_1002_1_id, tee_product_id, demo_warehouse_id, 1,
     'ACTIVE'::"InventoryReservationStatus", now() + interval '3 minutes', now(), now());

  -- Ledger khớp số dư: nhập kho (IN) rồi giữ chỗ (RESERVE) cho từng reservation.
  INSERT INTO public.inventory_transactions (
    id, tenant_id, product_id, warehouse_id, type, on_hand_delta, reserved_delta,
    on_hand_after, reserved_after, ref_type, ref_id, created_at, updated_at
  )
  VALUES
    (gen_random_uuid(), demo_tenant_id, tee_product_id, demo_warehouse_id,
     'IN'::"InventoryTransactionType", 50, 0, 50, 0, 'demo_seed', demo_warehouse_id, now(), now()),
    (gen_random_uuid(), demo_tenant_id, mug_product_id, demo_warehouse_id,
     'IN'::"InventoryTransactionType", 20, 0, 20, 0, 'demo_seed', demo_warehouse_id, now(), now()),
    (gen_random_uuid(), demo_tenant_id, cap_product_id, demo_warehouse_id,
     'IN'::"InventoryTransactionType", 10, 0, 10, 0, 'demo_seed', demo_warehouse_id, now(), now()),
    (gen_random_uuid(), demo_tenant_id, tee_product_id, demo_warehouse_id,
     'RESERVE'::"InventoryTransactionType", 0, 2, 50, 2, 'inventory_reservation', tee_1001_reservation_id, now(), now()),
    (gen_random_uuid(), demo_tenant_id, mug_product_id, demo_warehouse_id,
     'RESERVE'::"InventoryTransactionType", 0, 1, 20, 1, 'inventory_reservation', mug_1001_reservation_id, now(), now()),
    (gen_random_uuid(), demo_tenant_id, cap_product_id, demo_warehouse_id,
     'RESERVE'::"InventoryTransactionType", 0, 3, 10, 3, 'inventory_reservation', cap_1001_reservation_id, now(), now()),
    (gen_random_uuid(), demo_tenant_id, tee_product_id, demo_warehouse_id,
     'RESERVE'::"InventoryTransactionType", 0, 1, 50, 3, 'inventory_reservation', tee_1002_reservation_id, now(), now());
END
$seed$;

SELECT o.external_order_code || '-' || fo.sequence_no AS fulfillment_order,
       p.sku, r.qty, r.status, r.expires_at
FROM public.inventory_reservations r
JOIN public.fulfillment_orders fo ON fo.id = r.fulfillment_order_id
JOIN public.orders o ON o.id = fo.parent_order_id
JOIN public.products p ON p.id = r.product_id
JOIN public.tenants t ON t.id = r.tenant_id
WHERE t.slug = 'smartchain-demo'
  AND o.external_order_code IN ('DEMO-RSV-1001', 'DEMO-RSV-1002')
ORDER BY r.expires_at;

COMMIT;
