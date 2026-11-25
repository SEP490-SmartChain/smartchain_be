-- Exercise the deployed CHECK constraint without inserting any business records.
BEGIN;
CREATE TEMP TABLE payout_operation_kind_probe
 (LIKE public.payout_operations INCLUDING ALL) ON COMMIT DROP;

DO $$
DECLARE operation_kind text;
BEGIN
 FOREACH operation_kind IN ARRAY ARRAY['SEND','CONFIRM','DISPUTE','RESOLVE','APPROVE','PAY','OFFSET','REFUND','ON_DEMAND_CREATE'] LOOP
  INSERT INTO payout_operation_kind_probe(id,tenant_id,reference,kind,request_hash,result)
   VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),operation_kind,'synthetic-hash','{}');
 END LOOP;
 BEGIN
  INSERT INTO payout_operation_kind_probe(id,tenant_id,reference,kind,request_hash,result)
   VALUES(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'UNKNOWN_OPERATION','synthetic-hash','{}');
  RAISE EXCEPTION 'Unknown payout operation was accepted';
 EXCEPTION WHEN check_violation THEN
  NULL;
 END;
 RAISE NOTICE 'PASS: on-demand and legacy payout operations accepted; unknown operation rejected';
END $$;
ROLLBACK;
