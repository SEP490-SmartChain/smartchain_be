-- Run after orca-invariants.sql in the disposable harness only.
BEGIN;
INSERT INTO carriers(id,code,name,updated_at) VALUES('00004000-0000-4000-8000-000000000001','S4-TEST','S4 synthetic carrier',now());
INSERT INTO carrier_services(id,carrier_id,code,name,volumetric_divisor,updated_at,transport_mode)
VALUES('00004010-0000-4000-8000-000000000001','00004000-0000-4000-8000-000000000001','S4-SVC','Synthetic service',5000,now(),'ROAD');
INSERT INTO carrier_rate_cards(id,group_id,carrier_id,service_id,zone,min_weight_g,base_weight_g,base_price,step_weight_g,step_price,effective_at,effective_to,status,rounding_policy,updated_at)
VALUES('00004020-0000-4000-8000-000000000001','00004030-0000-4000-8000-000000000001','00004000-0000-4000-8000-000000000001','00004010-0000-4000-8000-000000000001','Z1',0,1000,19000,500,5000,'2026-01-01','2027-01-01','PUBLISHED','{"version":1,"divisor":5000,"roundingGram":500,"returnFeeVnd":"10000","declaredValuePpm":0}',now());
DO $$ BEGIN
  BEGIN
    INSERT INTO carrier_rate_cards(id,group_id,carrier_id,service_id,zone,min_weight_g,base_weight_g,base_price,step_weight_g,step_price,effective_at,status,rounding_policy,updated_at)
    VALUES(gen_random_uuid(),gen_random_uuid(),'00004000-0000-4000-8000-000000000001','00004010-0000-4000-8000-000000000001','Z1',0,1000,18000,500,5000,'2026-06-01','PUBLISHED','{"version":1}',now());
    RAISE EXCEPTION 'Overlapping published purchase cards were allowed';
  EXCEPTION WHEN exclusion_violation THEN NULL; END;
  BEGIN
    UPDATE carrier_rate_cards SET base_price=1 WHERE id='00004020-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'Published purchase amount was mutable';
  EXCEPTION WHEN check_violation THEN NULL; END;
  RAISE NOTICE 'PASS: S4 purchase overlap and immutability';
END $$;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true),set_config('app.current_tenant','',true),set_config('app.orca_action','carrier_purchase.read',true);
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM carrier_rate_cards WHERE id='00004020-0000-4000-8000-000000000001') THEN RAISE EXCEPTION 'Accountant cannot read purchase cards'; END IF;
  RAISE NOTICE 'PASS: S4 Accountant purchase read';
END $$;
SELECT set_config('app.actor_scope','TENANT',true),set_config('app.platform_user','',true),set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true),set_config('app.seller_user','00000200-0000-0000-0000-000000000001',true);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM carrier_rate_cards WHERE id='00004020-0000-4000-8000-000000000001') THEN RAISE EXCEPTION 'Seller can read ORCA purchase prices'; END IF;
  RAISE NOTICE 'PASS: S4 purchase price privacy';
END $$;
RESET ROLE;
ROLLBACK;
