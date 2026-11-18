BEGIN;

-- 1. Adjust inventory stock on hand for GIAY-SNEAKER-TRANG-42 and AO-THUN-POLO-DEN-M so they become Running Low
UPDATE inventory_stocks
SET on_hand_qty = 12, updated_at = NOW()
WHERE id = 'b011234a-0006-4234-9a51-f949434c7006'; -- GIAY-SNEAKER-TRANG-42 in DEMO-RSV-HN

UPDATE inventory_stocks
SET on_hand_qty = 8, updated_at = NOW()
WHERE id = 'b011234a-0003-4234-9a51-f949434c7003'; -- AO-THUN-POLO-DEN-M in DEMO-RSV-HN

-- 2. Create 10 sales orders delivered across North ('01') and South ('79')
-- 6 orders in Hanoi (North)
INSERT INTO orders (
    id, tenant_id, external_order_code, source_channel,
    recipient_name, recipient_phone, recipient_address,
    to_province_code, to_district_code, to_ward_code,
    declared_value, cod_amount, total_amount,
    shipping_fee_payer, customer_shipping_fee,
    status, kind, created_at, updated_at
) VALUES
    ('e111234a-0001-4234-9a51-f949434c7001', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HN-001', 'SHOPEE', 'Nguyen Van A', '0901234561', '12 Hoan Kiem, Ha Noi', '01', '001', '00001', 1500000, 0, 1500000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '20 days', NOW() - INTERVAL '18 days'),
    ('e111234a-0002-4234-9a51-f949434c7002', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HN-002', 'TIKTOK', 'Tran Thi B', '0901234562', '45 Ba Dinh, Ha Noi', '01', '001', '00001', 2250000, 0, 2250000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '18 days', NOW() - INTERVAL '16 days'),
    ('e111234a-0003-4234-9a51-f949434c7003', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HN-003', 'LAZADA', 'Le Van C', '0901234563', '78 Cau Giay, Ha Noi', '01', '001', '00001', 1800000, 0, 1800000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '15 days', NOW() - INTERVAL '13 days'),
    ('e111234a-0004-4234-9a51-f949434c7004', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HN-004', 'SHOPEE', 'Pham Van D', '0901234564', '99 Dong Da, Ha Noi', '01', '001', '00001', 3000000, 0, 3000000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '12 days', NOW() - INTERVAL '10 days'),
    ('e111234a-0005-4234-9a51-f949434c7005', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HN-005', 'TIKTOK', 'Hoang Thi E', '0901234565', '101 Hai Ba Trung, Ha Noi', '01', '001', '00001', 2500000, 0, 2500000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '8 days', NOW() - INTERVAL '6 days'),
    ('e111234a-0006-4234-9a51-f949434c7006', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HN-006', 'MANUAL', 'Vu Van F', '0901234566', '55 Tay Ho, Ha Noi', '01', '001', '00001', 1200000, 0, 1200000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '4 days', NOW() - INTERVAL '2 days'),

-- 4 orders in Ho Chi Minh City (South)
    ('e111234a-0007-4234-9a51-f949434c7007', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HCM-001', 'SHOPEE', 'Dang Van G', '0901234567', '15 Le Loi, Quan 1, TP.HCM', '79', '760', '26734', 3500000, 0, 3500000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '21 days', NOW() - INTERVAL '19 days'),
    ('e111234a-0008-4234-9a51-f949434c7008', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HCM-002', 'TIKTOK', 'Bui Thi H', '0901234568', '200 Nguyen Thi Minh Khai, Quan 3, TP.HCM', '79', '760', '26734', 2800000, 0, 2800000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '16 days', NOW() - INTERVAL '14 days'),
    ('e111234a-0009-4234-9a51-f949434c7009', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HCM-003', 'LAZADA', 'Doan Van I', '0901234569', '350 Cong Hoa, Tan Binh, TP.HCM', '79', '766', '26887', 4200000, 0, 4200000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '10 days', NOW() - INTERVAL '8 days'),
    ('e111234a-0010-4234-9a51-f949434c7010', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'ORD-202610-HCM-004', 'SHOPEE', 'Ngo Thi K', '0901234570', '88 Quang Trung, Go Vap, TP.HCM', '79', '766', '26887', 3100000, 0, 3100000, 'SENDER', 0, 'DELIVERED', 'SALES', NOW() - INTERVAL '5 days', NOW() - INTERVAL '3 days')
ON CONFLICT (tenant_id, external_order_code) DO NOTHING;

-- 3. Fulfillment orders
INSERT INTO fulfillment_orders (
    id, tenant_id, parent_order_id, warehouse_id, sequence_no,
    cod_amount, chargeable_weight_g, status, handed_over_at,
    created_at, updated_at
) VALUES
    ('f111234a-0001-4234-9a51-f949434c7001', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0001-4234-9a51-f949434c7001', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '19 days', NOW() - INTERVAL '20 days', NOW() - INTERVAL '19 days'),
    ('f111234a-0002-4234-9a51-f949434c7002', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0002-4234-9a51-f949434c7002', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '17 days', NOW() - INTERVAL '18 days', NOW() - INTERVAL '17 days'),
    ('f111234a-0003-4234-9a51-f949434c7003', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0003-4234-9a51-f949434c7003', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '14 days', NOW() - INTERVAL '15 days', NOW() - INTERVAL '14 days'),
    ('f111234a-0004-4234-9a51-f949434c7004', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0004-4234-9a51-f949434c7004', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '11 days', NOW() - INTERVAL '12 days', NOW() - INTERVAL '11 days'),
    ('f111234a-0005-4234-9a51-f949434c7005', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0005-4234-9a51-f949434c7005', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '7 days', NOW() - INTERVAL '8 days', NOW() - INTERVAL '7 days'),
    ('f111234a-0006-4234-9a51-f949434c7006', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0006-4234-9a51-f949434c7006', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '3 days', NOW() - INTERVAL '4 days', NOW() - INTERVAL '3 days'),

    ('f111234a-0007-4234-9a51-f949434c7007', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0007-4234-9a51-f949434c7007', '3127394c-22a8-4235-9b52-f949434c7fb8', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '20 days', NOW() - INTERVAL '21 days', NOW() - INTERVAL '20 days'),
    ('f111234a-0008-4234-9a51-f949434c7008', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0008-4234-9a51-f949434c7008', '3127394c-22a8-4235-9b52-f949434c7fb8', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '15 days', NOW() - INTERVAL '16 days', NOW() - INTERVAL '15 days'),
    ('f111234a-0009-4234-9a51-f949434c7009', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0009-4234-9a51-f949434c7009', '3127394c-22a8-4235-9b52-f949434c7fb8', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '9 days', NOW() - INTERVAL '10 days', NOW() - INTERVAL '9 days'),
    ('f111234a-0010-4234-9a51-f949434c7010', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0010-4234-9a51-f949434c7010', '3127394c-22a8-4235-9b52-f949434c7fb8', 1, 0, 1000, 'HANDED_OVER', NOW() - INTERVAL '4 days', NOW() - INTERVAL '5 days', NOW() - INTERVAL '4 days')
ON CONFLICT (id) DO NOTHING;

-- 4. Order items
INSERT INTO order_items (id, tenant_id, order_id, product_id, qty, unit_price, sku_snapshot, product_name_snapshot, created_at, updated_at) VALUES
    ('c111234a-0001-4234-9a51-f949434c7001', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0001-4234-9a51-f949434c7001', '9011234a-0004-4234-9a51-f949434c7004', 25, 750000, 'GIAY-SNEAKER-TRANG-42', 'Giày Sneaker Da Minimalist Trắng - Size 42', NOW() - INTERVAL '20 days', NOW() - INTERVAL '18 days'),
    ('c111234a-0002-4234-9a51-f949434c7002', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0001-4234-9a51-f949434c7001', '9011234a-0002-4234-9a51-f949434c7002', 30, 290000, 'AO-THUN-POLO-DEN-M', 'Áo Thun Polo Regular Fit Đen - Size M', NOW() - INTERVAL '20 days', NOW() - INTERVAL '18 days'),

    ('c111234a-0003-4234-9a51-f949434c7003', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0002-4234-9a51-f949434c7002', '9011234a-0004-4234-9a51-f949434c7004', 25, 750000, 'GIAY-SNEAKER-TRANG-42', 'Giày Sneaker Da Minimalist Trắng - Size 42', NOW() - INTERVAL '18 days', NOW() - INTERVAL '16 days'),
    ('c111234a-0004-4234-9a51-f949434c7004', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0002-4234-9a51-f949434c7002', '9011234a-0002-4234-9a51-f949434c7002', 30, 290000, 'AO-THUN-POLO-DEN-M', 'Áo Thun Polo Regular Fit Đen - Size M', NOW() - INTERVAL '18 days', NOW() - INTERVAL '16 days'),

    ('c111234a-0005-4234-9a51-f949434c7005', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0003-4234-9a51-f949434c7003', '9011234a-0004-4234-9a51-f949434c7004', 25, 750000, 'GIAY-SNEAKER-TRANG-42', 'Giày Sneaker Da Minimalist Trắng - Size 42', NOW() - INTERVAL '15 days', NOW() - INTERVAL '13 days'),
    ('c111234a-0006-4234-9a51-f949434c7006', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0003-4234-9a51-f949434c7003', '9011234a-0002-4234-9a51-f949434c7002', 30, 290000, 'AO-THUN-POLO-DEN-M', 'Áo Thun Polo Regular Fit Đen - Size M', NOW() - INTERVAL '15 days', NOW() - INTERVAL '13 days'),

    ('c111234a-0007-4234-9a51-f949434c7007', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0004-4234-9a51-f949434c7004', '9011234a-0004-4234-9a51-f949434c7004', 25, 750000, 'GIAY-SNEAKER-TRANG-42', 'Giày Sneaker Da Minimalist Trắng - Size 42', NOW() - INTERVAL '12 days', NOW() - INTERVAL '10 days'),
    ('c111234a-0008-4234-9a51-f949434c7008', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0004-4234-9a51-f949434c7004', '9011234a-0002-4234-9a51-f949434c7002', 30, 290000, 'AO-THUN-POLO-DEN-M', 'Áo Thun Polo Regular Fit Đen - Size M', NOW() - INTERVAL '12 days', NOW() - INTERVAL '10 days'),

    ('c111234a-0009-4234-9a51-f949434c7009', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0005-4234-9a51-f949434c7005', '9011234a-0004-4234-9a51-f949434c7004', 25, 750000, 'GIAY-SNEAKER-TRANG-42', 'Giày Sneaker Da Minimalist Trắng - Size 42', NOW() - INTERVAL '8 days', NOW() - INTERVAL '6 days'),
    ('c111234a-0010-4234-9a51-f949434c7010', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0005-4234-9a51-f949434c7005', '9011234a-0002-4234-9a51-f949434c7002', 30, 290000, 'AO-THUN-POLO-DEN-M', 'Áo Thun Polo Regular Fit Đen - Size M', NOW() - INTERVAL '8 days', NOW() - INTERVAL '6 days'),
    ('c111234a-0011-4234-9a51-f949434c7011', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0005-4234-9a51-f949434c7005', '9011234a-0001-4234-9a51-f949434c7001', 50, 290000, 'AO-THUN-POLO-TRANG-L', 'Áo Thun Polo Regular Fit Trắng - Size L', NOW() - INTERVAL '8 days', NOW() - INTERVAL '6 days'),

    ('c111234a-0012-4234-9a51-f949434c7012', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0006-4234-9a51-f949434c7006', '9011234a-0004-4234-9a51-f949434c7004', 25, 750000, 'GIAY-SNEAKER-TRANG-42', 'Giày Sneaker Da Minimalist Trắng - Size 42', NOW() - INTERVAL '4 days', NOW() - INTERVAL '2 days'),
    ('c111234a-0013-4234-9a51-f949434c7013', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0006-4234-9a51-f949434c7006', '9011234a-0002-4234-9a51-f949434c7002', 30, 290000, 'AO-THUN-POLO-DEN-M', 'Áo Thun Polo Regular Fit Đen - Size M', NOW() - INTERVAL '4 days', NOW() - INTERVAL '2 days'),
    ('c111234a-0014-4234-9a51-f949434c7014', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0006-4234-9a51-f949434c7006', '9011234a-0001-4234-9a51-f949434c7001', 50, 290000, 'AO-THUN-POLO-TRANG-L', 'Áo Thun Polo Regular Fit Trắng - Size L', NOW() - INTERVAL '4 days', NOW() - INTERVAL '2 days'),

    ('c111234a-0015-4234-9a51-f949434c7015', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0007-4234-9a51-f949434c7007', '9011234a-0001-4234-9a51-f949434c7001', 80, 290000, 'AO-THUN-POLO-TRANG-L', 'Áo Thun Polo Regular Fit Trắng - Size L', NOW() - INTERVAL '21 days', NOW() - INTERVAL '19 days'),
    ('c111234a-0016-4234-9a51-f949434c7016', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0008-4234-9a51-f949434c7008', '9011234a-0001-4234-9a51-f949434c7001', 80, 290000, 'AO-THUN-POLO-TRANG-L', 'Áo Thun Polo Regular Fit Trắng - Size L', NOW() - INTERVAL '16 days', NOW() - INTERVAL '14 days'),
    ('c111234a-0017-4234-9a51-f949434c7017', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0009-4234-9a51-f949434c7009', '9011234a-0001-4234-9a51-f949434c7001', 80, 290000, 'AO-THUN-POLO-TRANG-L', 'Áo Thun Polo Regular Fit Trắng - Size L', NOW() - INTERVAL '10 days', NOW() - INTERVAL '8 days'),
    ('c111234a-0018-4234-9a51-f949434c7018', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'e111234a-0010-4234-9a51-f949434c7010', '9011234a-0001-4234-9a51-f949434c7001', 80, 290000, 'AO-THUN-POLO-TRANG-L', 'Áo Thun Polo Regular Fit Trắng - Size L', NOW() - INTERVAL '5 days', NOW() - INTERVAL '3 days')
ON CONFLICT (id) DO NOTHING;

-- 5. Fulfillment order items
INSERT INTO fulfillment_order_items (id, tenant_id, fulfillment_order_id, product_id, qty, parent_order_item_id, warehouse_id, created_at, updated_at) VALUES
    ('d111234a-0001-4234-9a51-f949434c7001', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0001-4234-9a51-f949434c7001', '9011234a-0004-4234-9a51-f949434c7004', 25, 'c111234a-0001-4234-9a51-f949434c7001', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '20 days', NOW() - INTERVAL '19 days'),
    ('d111234a-0002-4234-9a51-f949434c7002', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0001-4234-9a51-f949434c7001', '9011234a-0002-4234-9a51-f949434c7002', 30, 'c111234a-0002-4234-9a51-f949434c7002', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '20 days', NOW() - INTERVAL '19 days'),
    ('d111234a-0003-4234-9a51-f949434c7003', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0002-4234-9a51-f949434c7002', '9011234a-0004-4234-9a51-f949434c7004', 25, 'c111234a-0003-4234-9a51-f949434c7003', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '18 days', NOW() - INTERVAL '17 days'),
    ('d111234a-0004-4234-9a51-f949434c7004', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0002-4234-9a51-f949434c7002', '9011234a-0002-4234-9a51-f949434c7002', 30, 'c111234a-0004-4234-9a51-f949434c7004', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '18 days', NOW() - INTERVAL '17 days'),
    ('d111234a-0005-4234-9a51-f949434c7005', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0003-4234-9a51-f949434c7003', '9011234a-0004-4234-9a51-f949434c7004', 25, 'c111234a-0005-4234-9a51-f949434c7005', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '15 days', NOW() - INTERVAL '14 days'),
    ('d111234a-0006-4234-9a51-f949434c7006', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0003-4234-9a51-f949434c7003', '9011234a-0002-4234-9a51-f949434c7002', 30, 'c111234a-0006-4234-9a51-f949434c7006', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '15 days', NOW() - INTERVAL '14 days'),
    ('d111234a-0007-4234-9a51-f949434c7007', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0004-4234-9a51-f949434c7004', '9011234a-0004-4234-9a51-f949434c7004', 25, 'c111234a-0007-4234-9a51-f949434c7007', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '12 days', NOW() - INTERVAL '11 days'),
    ('d111234a-0008-4234-9a51-f949434c7008', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0004-4234-9a51-f949434c7004', '9011234a-0002-4234-9a51-f949434c7002', 30, 'c111234a-0008-4234-9a51-f949434c7008', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '12 days', NOW() - INTERVAL '11 days'),
    ('d111234a-0009-4234-9a51-f949434c7009', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0005-4234-9a51-f949434c7005', '9011234a-0004-4234-9a51-f949434c7004', 25, 'c111234a-0009-4234-9a51-f949434c7009', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '10 days', NOW() - INTERVAL '9 days'),
    ('d111234a-0010-4234-9a51-f949434c7010', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0005-4234-9a51-f949434c7005', '9011234a-0002-4234-9a51-f949434c7002', 30, 'c111234a-0010-4234-9a51-f949434c7010', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '10 days', NOW() - INTERVAL '9 days'),
    ('d111234a-0011-4234-9a51-f949434c7011', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0005-4234-9a51-f949434c7005', '9011234a-0001-4234-9a51-f949434c7001', 50, 'c111234a-0011-4234-9a51-f949434c7011', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '10 days', NOW() - INTERVAL '9 days'),
    ('d111234a-0012-4234-9a51-f949434c7012', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0006-4234-9a51-f949434c7006', '9011234a-0004-4234-9a51-f949434c7004', 25, 'c111234a-0012-4234-9a51-f949434c7012', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '8 days', NOW() - INTERVAL '7 days'),
    ('d111234a-0013-4234-9a51-f949434c7013', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0006-4234-9a51-f949434c7006', '9011234a-0002-4234-9a51-f949434c7002', 30, 'c111234a-0013-4234-9a51-f949434c7013', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '8 days', NOW() - INTERVAL '7 days'),
    ('d111234a-0014-4234-9a51-f949434c7014', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0006-4234-9a51-f949434c7006', '9011234a-0001-4234-9a51-f949434c7001', 50, 'c111234a-0014-4234-9a51-f949434c7014', '244eb21f-4c97-431e-9ad4-b8c404a08fdc', NOW() - INTERVAL '8 days', NOW() - INTERVAL '7 days'),
    ('d111234a-0015-4234-9a51-f949434c7015', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0007-4234-9a51-f949434c7007', '9011234a-0001-4234-9a51-f949434c7001', 80, 'c111234a-0015-4234-9a51-f949434c7015', '3127394c-22a8-4235-9b52-f949434c7fb8', NOW() - INTERVAL '21 days', NOW() - INTERVAL '20 days'),
    ('d111234a-0016-4234-9a51-f949434c7016', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0008-4234-9a51-f949434c7008', '9011234a-0001-4234-9a51-f949434c7001', 80, 'c111234a-0016-4234-9a51-f949434c7016', '3127394c-22a8-4235-9b52-f949434c7fb8', NOW() - INTERVAL '15 days', NOW() - INTERVAL '14 days'),
    ('d111234a-0017-4234-9a51-f949434c7017', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0009-4234-9a51-f949434c7009', '9011234a-0001-4234-9a51-f949434c7001', 80, 'c111234a-0017-4234-9a51-f949434c7017', '3127394c-22a8-4235-9b52-f949434c7fb8', NOW() - INTERVAL '9 days', NOW() - INTERVAL '8 days'),
    ('d111234a-0018-4234-9a51-f949434c7018', 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa', 'f111234a-0010-4234-9a51-f949434c7010', '9011234a-0001-4234-9a51-f949434c7001', 80, 'c111234a-0018-4234-9a51-f949434c7018', '3127394c-22a8-4235-9b52-f949434c7fb8', NOW() - INTERVAL '4 days', NOW() - INTERVAL '3 days')
ON CONFLICT (id) DO NOTHING;

COMMIT;
