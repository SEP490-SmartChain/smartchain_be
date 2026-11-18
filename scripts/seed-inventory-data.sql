BEGIN;

-- 1. Ensure second warehouse (ORCA-WH-HCM)
INSERT INTO warehouses (
    id, tenant_id, code, name, address,
    province_code, district_code, ward_code,
    latitude, longitude, daily_capacity, priority,
    status, ownership_scope, region, time_zone,
    operating_start_minute, operating_end_minute, cutoff_minute,
    version, working_days, closed_dates, created_at, updated_at
) VALUES (
    '3127394c-22a8-4235-9b52-f949434c7fb8', NULL, 'ORCA-WH-HCM', 'Kho Trung tâm ORCA Tân Bình', '123 Cộng Hòa, Phường 12, Quận Tân Bình, TP. Hồ Chí Minh',
    '79', '766', '26887',
    10.801, 106.652, 5000, 1,
    'ACTIVE', 'PLATFORM', 'SOUTH', 'Asia/Ho_Chi_Minh',
    480, 1080, 840,
    1, ARRAY[1,2,3,4,5,6,7], ARRAY[]::text[], NOW(), NOW()
) ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE', deleted_at = NULL;

-- 2. Warehouse Zones
INSERT INTO warehouse_zones (id, warehouse_id, code, zone_type, is_active, created_at, updated_at)
VALUES
    ('7011234a-1111-4234-9a51-f949434c7001', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 'ZONE-STORAGE-HN', 'STORAGE', true, NOW(), NOW()),
    ('7011234a-2222-4234-9a51-f949434c7002', '3127394c-22a8-4235-9b52-f949434c7fb8', 'ZONE-STORAGE-HCM', 'STORAGE', true, NOW(), NOW())
ON CONFLICT (id) DO UPDATE SET is_active = true, zone_type = 'STORAGE';

-- 3. Bin Locations
INSERT INTO bin_locations (id, warehouse_id, zone_id, code, barcode, max_weight_g, max_volume_m3, is_active, version, created_at, updated_at)
VALUES
    ('8011234a-1111-4234-9a51-f949434c7001', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '7011234a-1111-4234-9a51-f949434c7001', 'BIN-HN-A01-01', 'BIN-HN-A01-01', 50000000, 100.0, true, 1, NOW(), NOW()),
    ('8011234a-1111-4234-9a51-f949434c7002', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '7011234a-1111-4234-9a51-f949434c7001', 'BIN-HN-A01-02', 'BIN-HN-A01-02', 50000000, 100.0, true, 1, NOW(), NOW()),
    ('8011234a-1111-4234-9a51-f949434c7003', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '7011234a-1111-4234-9a51-f949434c7001', 'BIN-HN-A02-01', 'BIN-HN-A02-01', 50000000, 100.0, true, 1, NOW(), NOW()),
    ('8011234a-2222-4234-9a51-f949434c7004', '3127394c-22a8-4235-9b52-f949434c7fb8', '7011234a-2222-4234-9a51-f949434c7002', 'BIN-HCM-B01-01', 'BIN-HCM-B01-01', 50000000, 100.0, true, 1, NOW(), NOW()),
    ('8011234a-2222-4234-9a51-f949434c7005', '3127394c-22a8-4235-9b52-f949434c7fb8', '7011234a-2222-4234-9a51-f949434c7002', 'BIN-HCM-B01-02', 'BIN-HCM-B01-02', 50000000, 100.0, true, 1, NOW(), NOW())
ON CONFLICT (id) DO UPDATE SET is_active = true;

-- 4. Products for seller c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa
INSERT INTO products (
    id, tenant_id, sku, name, weight_g,
    length_cm, width_cm, height_cm, declared_value,
    is_active, track_lot, track_expiry, shelf_life_days,
    min_outbound_days, near_expiry_days, min_inbound_shelf_life_pct,
    version, created_at, updated_at
) VALUES
    ('9011234a-0001-4234-9a51-f949434c7001', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'AO-THUN-POLO-TRANG-L', 'Áo Thun Polo Regular Fit Trắng - Size L', 250, 30.0, 20.0, 3.0, 290000, true, true, false, NULL, 30, 30, 50, 1, NOW(), NOW()),
    ('9011234a-0002-4234-9a51-f949434c7002', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'AO-THUN-POLO-DEN-M', 'Áo Thun Polo Regular Fit Đen - Size M', 250, 30.0, 20.0, 3.0, 290000, true, true, false, NULL, 30, 30, 50, 1, NOW(), NOW()),
    ('9011234a-0003-4234-9a51-f949434c7003', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'QUAN-JEAN-SLIM-31', 'Quần Jean Nam Slim Fit Xanh Indigo - Size 31', 550, 35.0, 25.0, 4.0, 450000, true, true, false, NULL, 30, 30, 50, 1, NOW(), NOW()),
    ('9011234a-0004-4234-9a51-f949434c7004', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'GIAY-SNEAKER-TRANG-42', 'Giày Sneaker Da Minimalist Trắng - Size 42', 850, 32.0, 20.0, 12.0, 750000, true, true, false, NULL, 30, 30, 50, 1, NOW(), NOW()),
    ('9011234a-0005-4234-9a51-f949434c7005', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'VITAMIN-C-SERUM-30ML', 'Serum Sáng Da Vitamin C Pure 20% 30ml', 120, 10.0, 5.0, 5.0, 380000, true, true, true, 720, 30, 45, 50, 1, NOW(), NOW())
ON CONFLICT (id) DO UPDATE SET is_active = true, deleted_at = NULL;

-- 5. Product Lots
INSERT INTO product_lots (
    id, tenant_id, product_id, lot_code, code_source,
    manufactured_on, expires_on, first_received_at, status, version,
    created_at, updated_at
) VALUES
    ('a011234a-0001-4234-9a51-f949434c7001', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0001-4234-9a51-f949434c7001', 'LOT-202610-POLO-W', 'RECEIVING', '2026-09-01', NULL, NOW() - INTERVAL '15 days', 'SELLABLE', 1, NOW(), NOW()),
    ('a011234a-0002-4234-9a51-f949434c7002', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0002-4234-9a51-f949434c7002', 'LOT-202610-POLO-B', 'RECEIVING', '2026-09-01', NULL, NOW() - INTERVAL '15 days', 'SELLABLE', 1, NOW(), NOW()),
    ('a011234a-0003-4234-9a51-f949434c7003', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0003-4234-9a51-f949434c7003', 'LOT-202609-JEAN-01', 'RECEIVING', '2026-08-15', NULL, NOW() - INTERVAL '20 days', 'SELLABLE', 1, NOW(), NOW()),
    ('a011234a-0004-4234-9a51-f949434c7004', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0004-4234-9a51-f949434c7004', 'LOT-202610-SNK-42', 'RECEIVING', '2026-09-10', NULL, NOW() - INTERVAL '10 days', 'SELLABLE', 1, NOW(), NOW()),
    ('a011234a-0005-4234-9a51-f949434c7005', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0005-4234-9a51-f949434c7005', 'LOT-202606-VTC-NEW', 'RECEIVING', '2026-06-01', (CURRENT_DATE + INTERVAL '300 days')::date, NOW() - INTERVAL '10 days', 'SELLABLE', 1, NOW(), NOW()),
    ('a011234a-0006-4234-9a51-f949434c7006', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0005-4234-9a51-f949434c7005', 'LOT-202511-VTC-NEAR', 'RECEIVING', '2025-11-01', (CURRENT_DATE + INTERVAL '35 days')::date, NOW() - INTERVAL '60 days', 'NEAR_EXPIRY', 1, NOW(), NOW())
ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, expires_on = EXCLUDED.expires_on;

-- 6. Inventory Stocks
INSERT INTO inventory_stocks (
    id, tenant_id, warehouse_id, product_id,
    lot_id, bin_id, position_kind, stock_state,
    on_hand_qty, reserved_qty, unit_weight_g, unit_volume_m3,
    version, created_at, updated_at
) VALUES
    ('b011234a-0001-4234-9a51-f949434c7001', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '9011234a-0001-4234-9a51-f949434c7001', 'a011234a-0001-4234-9a51-f949434c7001', '8011234a-1111-4234-9a51-f949434c7001', 'LOT_BIN', 'SELLABLE', 350, 0, 250, 0.001800, 1, NOW(), NOW()),
    ('b011234a-0002-4234-9a51-f949434c7002', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '3127394c-22a8-4235-9b52-f949434c7fb8', '9011234a-0001-4234-9a51-f949434c7001', 'a011234a-0001-4234-9a51-f949434c7001', '8011234a-2222-4234-9a51-f949434c7004', 'LOT_BIN', 'SELLABLE', 200, 0, 250, 0.001800, 1, NOW(), NOW()),
    ('b011234a-0003-4234-9a51-f949434c7003', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '9011234a-0002-4234-9a51-f949434c7002', 'a011234a-0002-4234-9a51-f949434c7002', '8011234a-1111-4234-9a51-f949434c7002', 'LOT_BIN', 'SELLABLE', 180, 0, 250, 0.001800, 1, NOW(), NOW()),
    ('b011234a-0004-4234-9a51-f949434c7004', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '9011234a-0003-4234-9a51-f949434c7003', 'a011234a-0003-4234-9a51-f949434c7003', '8011234a-1111-4234-9a51-f949434c7003', 'LOT_BIN', 'SELLABLE', 120, 0, 550, 0.003500, 1, NOW(), NOW()),
    ('b011234a-0005-4234-9a51-f949434c7005', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '3127394c-22a8-4235-9b52-f949434c7fb8', '9011234a-0003-4234-9a51-f949434c7003', 'a011234a-0003-4234-9a51-f949434c7003', '8011234a-2222-4234-9a51-f949434c7005', 'LOT_BIN', 'SELLABLE', 90, 0, 550, 0.003500, 1, NOW(), NOW()),
    ('b011234a-0006-4234-9a51-f949434c7006', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '9011234a-0004-4234-9a51-f949434c7004', 'a011234a-0004-4234-9a51-f949434c7004', '8011234a-1111-4234-9a51-f949434c7001', 'LOT_BIN', 'SELLABLE', 80, 0, 850, 0.007680, 1, NOW(), NOW()),
    ('b011234a-0007-4234-9a51-f949434c7007', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '9011234a-0005-4234-9a51-f949434c7005', 'a011234a-0005-4234-9a51-f949434c7005', '8011234a-1111-4234-9a51-f949434c7002', 'LOT_BIN', 'SELLABLE', 250, 0, 120, 0.000250, 1, NOW(), NOW()),
    ('b011234a-0008-4234-9a51-f949434c7008', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', '9011234a-0005-4234-9a51-f949434c7005', 'a011234a-0006-4234-9a51-f949434c7006', '8011234a-1111-4234-9a51-f949434c7003', 'LOT_BIN', 'SELLABLE', 40, 0, 120, 0.000250, 1, NOW(), NOW())
ON CONFLICT (id) DO UPDATE SET on_hand_qty = EXCLUDED.on_hand_qty, reserved_qty = EXCLUDED.reserved_qty;

-- 7. Notification Settings
INSERT INTO inventory_notification_settings (
    id, tenant_id, warehouse_id, scope_key,
    expiry_enabled, low_stock_enabled, warning_days,
    transit_days, buffer_days, email_recipient, channels,
    version, updated_at
) VALUES (
    'f011234a-0001-4234-9a51-f949434c7001', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', NULL, 'seller',
    true, true, 30,
    2, 3, 'owner@orca.test', ARRAY['EMAIL'],
    1, NOW()
) ON CONFLICT (tenant_id, scope_key) DO UPDATE SET low_stock_enabled = true, expiry_enabled = true;

-- 8. Inventory Transactions (Movement Ledger)
INSERT INTO inventory_transactions (
    id, tenant_id, product_id, warehouse_id, type,
    on_hand_delta, reserved_delta, on_hand_after, reserved_after,
    ref_type, ref_id, created_at, updated_at,
    stock_id, lot_id, bin_id, actor_scope, actor_user_id
) VALUES
    ('d011234a-0001-4234-9a51-f949434c7001', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0001-4234-9a51-f949434c7001', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 'RECEIVE', 350, 0, 350, 0, 'INBOUND_RECEIPT', 'e011234a-0001-4234-9a51-f949434c7001', NOW() - INTERVAL '5 days', NOW() - INTERVAL '5 days', 'b011234a-0001-4234-9a51-f949434c7001', 'a011234a-0001-4234-9a51-f949434c7001', '8011234a-1111-4234-9a51-f949434c7001', 'TENANT', '6081234b-01b7-4234-9a51-f949434c7fa5'),
    ('d011234a-0002-4234-9a51-f949434c7002', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0001-4234-9a51-f949434c7001', '3127394c-22a8-4235-9b52-f949434c7fb8', 'RECEIVE', 200, 0, 200, 0, 'INBOUND_RECEIPT', 'e011234a-0002-4234-9a51-f949434c7002', NOW() - INTERVAL '4 days', NOW() - INTERVAL '4 days', 'b011234a-0002-4234-9a51-f949434c7002', 'a011234a-0001-4234-9a51-f949434c7001', '8011234a-2222-4234-9a51-f949434c7004', 'TENANT', '6081234b-01b7-4234-9a51-f949434c7fa5'),
    ('d011234a-0003-4234-9a51-f949434c7003', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0002-4234-9a51-f949434c7002', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 'RECEIVE', 180, 0, 180, 0, 'INBOUND_RECEIPT', 'e011234a-0003-4234-9a51-f949434c7003', NOW() - INTERVAL '3 days', NOW() - INTERVAL '3 days', 'b011234a-0003-4234-9a51-f949434c7003', 'a011234a-0002-4234-9a51-f949434c7002', '8011234a-1111-4234-9a51-f949434c7002', 'TENANT', '6081234b-01b7-4234-9a51-f949434c7fa5'),
    ('d011234a-0004-4234-9a51-f949434c7004', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0003-4234-9a51-f949434c7003', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 'RECEIVE', 120, 0, 120, 0, 'INBOUND_RECEIPT', 'e011234a-0004-4234-9a51-f949434c7004', NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days', 'b011234a-0004-4234-9a51-f949434c7004', 'a011234a-0003-4234-9a51-f949434c7003', '8011234a-1111-4234-9a51-f949434c7003', 'TENANT', '6081234b-01b7-4234-9a51-f949434c7fa5'),
    ('d011234a-0005-4234-9a51-f949434c7005', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', '9011234a-0005-4234-9a51-f949434c7005', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 'RECEIVE', 250, 0, 250, 0, 'INBOUND_RECEIPT', 'e011234a-0005-4234-9a51-f949434c7005', NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day', 'b011234a-0007-4234-9a51-f949434c7007', 'a011234a-0005-4234-9a51-f949434c7005', '8011234a-1111-4234-9a51-f949434c7002', 'TENANT', '6081234b-01b7-4234-9a51-f949434c7fa5')
ON CONFLICT (id) DO NOTHING;

COMMIT;
