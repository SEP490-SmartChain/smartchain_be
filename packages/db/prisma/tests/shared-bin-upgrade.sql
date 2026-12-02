-- Synthetic pre-migration data with an open hold and a partial confirmation.
\if :seed_shared_bin_upgrade
INSERT INTO tenants(id,name,slug,updated_at)
VALUES ('90000000-0000-0000-0000-000000000001','Shared bin upgrade seller','shared-bin-upgrade',now());

INSERT INTO warehouses(id,code,name,address,province_code,ward_code,daily_capacity,
  latitude,longitude,operating_start_minute,operating_end_minute,cutoff_minute,updated_at)
VALUES ('90000000-0000-0000-0000-000000000002','SHARED-UPGRADE','Shared bin upgrade',
  'Synthetic address','TEST','TEST',100,0,0,0,1440,1439,now());

INSERT INTO warehouse_zones(id,warehouse_id,code,zone_type,is_active,updated_at)
VALUES ('90000000-0000-0000-0000-000000000003','90000000-0000-0000-0000-000000000002','STORAGE','STORAGE',true,now());

INSERT INTO bin_locations(id,warehouse_id,zone_id,code,barcode,max_weight_g,max_volume_m3,is_active,updated_at)
VALUES
  ('90000000-0000-0000-0000-000000000004','90000000-0000-0000-0000-000000000002',
   '90000000-0000-0000-0000-000000000003','SOURCE','SHARED-UPGRADE-SOURCE',2500,1,true,now()),
  ('90000000-0000-0000-0000-000000000005','90000000-0000-0000-0000-000000000002',
   '90000000-0000-0000-0000-000000000003','TARGET','SHARED-UPGRADE-TARGET',1500,0.02,true,now());

INSERT INTO products(id,tenant_id,sku,name,weight_g,length_cm,width_cm,height_cm,declared_value,updated_at)
VALUES ('90000000-0000-0000-0000-000000000006','90000000-0000-0000-0000-000000000001',
  'UPGRADE-SKU','Upgrade product',100,10,10,10,100,now());

INSERT INTO product_lots(id,tenant_id,product_id,lot_code,first_received_at,status,updated_at)
VALUES ('90000000-0000-0000-0000-000000000007','90000000-0000-0000-0000-000000000001',
  '90000000-0000-0000-0000-000000000006','UPGRADE-LOT',now(),'SELLABLE',now());

INSERT INTO inventory_stocks(id,tenant_id,warehouse_id,product_id,lot_id,bin_id,on_hand_qty,
  reserved_qty,stock_state,unit_weight_g,unit_volume_m3,updated_at)
VALUES
  ('90000000-0000-0000-0000-000000000008','90000000-0000-0000-0000-000000000001',
   '90000000-0000-0000-0000-000000000002','90000000-0000-0000-0000-000000000006',
   '90000000-0000-0000-0000-000000000007','90000000-0000-0000-0000-000000000004',7,0,'SELLABLE',100,0.001,now()),
  ('90000000-0000-0000-0000-000000000009','90000000-0000-0000-0000-000000000001',
   '90000000-0000-0000-0000-000000000002','90000000-0000-0000-0000-000000000006',
   '90000000-0000-0000-0000-000000000007','90000000-0000-0000-0000-000000000005',8,0,'SELLABLE',100,0.001,now());

INSERT INTO putaway_tasks(id,tenant_id,warehouse_id,source_ref_type,source_ref_id,lot_id,
  from_bin_id,to_bin_id,qty,confirmed_qty,operation_key,source_stock_id,task_kind,status,updated_at)
SELECT id,'90000000-0000-0000-0000-000000000001','90000000-0000-0000-0000-000000000002','STOCK',
  '90000000-0000-0000-0000-000000000008','90000000-0000-0000-0000-000000000007',
  '90000000-0000-0000-0000-000000000004','90000000-0000-0000-0000-000000000005',
  qty,confirmed_qty,'shared-bin-upgrade:'||id,'90000000-0000-0000-0000-000000000008','RELOCATION',status,now()
FROM (VALUES
  ('90000000-0000-0000-0000-000000000010'::uuid,1,0,'OPEN'::"PutawayTaskStatus"),
  ('90000000-0000-0000-0000-000000000011'::uuid,3,1,'ASSIGNED'::"PutawayTaskStatus")
) task(id,qty,confirmed_qty,status);
\else
DO $$
DECLARE
  seller constant uuid := '90000000-0000-0000-0000-000000000001';
  warehouse constant uuid := '90000000-0000-0000-0000-000000000002';
  destination constant uuid := '90000000-0000-0000-0000-000000000005';
BEGIN
  IF (SELECT count(*) FROM bin_occupancies WHERE tenant_id=seller AND warehouse_id=warehouse)<>2
    OR (SELECT sum(on_hand_qty) FROM inventory_stocks WHERE tenant_id=seller AND warehouse_id=warehouse) IS DISTINCT FROM 15::bigint
    OR (SELECT count(*) FROM putaway_tasks WHERE tenant_id=seller AND warehouse_id=warehouse
      AND capacity_reserved AND ((status='OPEN' AND qty=1 AND confirmed_qty=0)
        OR (status='ASSIGNED' AND qty=3 AND confirmed_qty=1)))<>2
    OR NOT EXISTS (SELECT 1 FROM public.orca_bin_load(warehouse,destination)
      WHERE weight=1100 AND volume=0.011000) THEN
    RAISE EXCEPTION 'Shared bin upgrade changed existing stock, claims, or outstanding holds';
  END IF;
  RAISE NOTICE 'PASS: shared bin upgrade preserves occupied bins and the unconfirmed portion of existing holds';
END $$;
\endif
