BEGIN;
SET LOCAL lock_timeout = '5s';
-- Add the independent balanced delivery choice; preserve all existing order values and hashes.
ALTER TABLE "orders" DROP CONSTRAINT "orders_delivery_tier_check";
ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_tier_check"
  CHECK ("delivery_tier" IN ('ECONOMY', 'BALANCED', 'EXPRESS'));

LOCK TABLE routing_rules IN SHARE ROW EXCLUSIVE MODE;

-- Re-scope active generated BALANCED approvals by appending a policy version. Do not alter signed
-- proposal evidence, past dispatch decisions, immutable versions, or outstanding operator drafts.
DO $$
DECLARE candidate record; next_condition jsonb; next_snapshot jsonb;
BEGIN
 FOR candidate IN
  SELECT DISTINCT r.id, r.current_version, r.condition, v.snapshot, v.created_by_platform_user_id
  FROM routing_rules r
  JOIN routing_rule_versions v ON v.rule_id=r.id AND v.version=r.published_version
  JOIN rate_rule_proposals p ON p.published_rule_ids ? r.id::text
  WHERE p.objective='BALANCED' AND p.status='APPROVED'
   AND r.ownership_scope='PLATFORM' AND r.kind='CARRIER' AND r.tenant_id IS NULL
   AND r.is_active AND r.deleted_at IS NULL AND r.current_version=r.published_version
   AND r.condition #>> '{conditions,0,field}'='deliveryTier'
   AND r.condition #>> '{conditions,0,value}'='ECONOMY'
   AND v.snapshot #> '{definition,condition}'=r.condition
 LOOP
  next_condition=jsonb_set(candidate.condition,'{conditions,0,value}','"BALANCED"'::jsonb);
  next_snapshot=jsonb_set(candidate.snapshot,'{definition,condition}',next_condition)
   || jsonb_build_object('operation','PUBLISH','reason','Product decision 2026-11-18: independent BALANCED delivery tier',
      'publishedVersion',candidate.current_version+1);
  INSERT INTO routing_rule_versions(id,tenant_id,rule_id,version,snapshot,created_by,created_at,updated_at,ownership_scope,created_by_platform_user_id)
   VALUES(gen_random_uuid(),NULL,candidate.id,candidate.current_version+1,next_snapshot,NULL,now(),now(),'PLATFORM',candidate.created_by_platform_user_id);
  UPDATE routing_rules SET condition=next_condition,current_version=candidate.current_version+1,
   published_version=candidate.current_version+1,updated_at=now() WHERE id=candidate.id;
 END LOOP;
END $$;
COMMIT;
