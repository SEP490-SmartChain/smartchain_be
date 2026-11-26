-- Prisma masks the message of a raised 23505, so the API cannot map these business refusals and
-- answers 500. Raise them as business exceptions (P0001) like orca_recon_complete_batch (083000).
-- Only the two manual-match refusals change; every other check in both functions is preserved.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $$
DECLARE fn regprocedure; definition text; target text;
BEGIN
 FOREACH fn IN ARRAY ARRAY[
  'public.orca_recon_manual_candidate(uuid,integer,text)'::regprocedure,
  'public.orca_recon_apply_manual_match(uuid,integer,uuid,jsonb,text)'::regprocedure] LOOP
  definition:=pg_get_functiondef(fn);
  FOREACH target IN ARRAY ARRAY['BATCH_ALREADY_COMPLETED','SHIPMENT_ALREADY_IN_BATCH'] LOOP
   definition:=replace(definition,
    format('RAISE EXCEPTION %L USING ERRCODE=''23505''',target),
    format('RAISE EXCEPTION %L USING ERRCODE=''P0001''',target));
  END LOOP;
  IF position('USING ERRCODE=''23505''' IN definition)>0
   OR position('''BATCH_ALREADY_COMPLETED'' USING ERRCODE=''P0001''' IN definition)=0 THEN
   RAISE EXCEPTION 'Expected manual-match refusal was not found in %',fn;
  END IF;
  EXECUTE definition;
 END LOOP;
END $$;
COMMIT;
