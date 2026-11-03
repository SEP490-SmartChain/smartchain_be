BEGIN;
SET LOCAL lock_timeout='5s';
-- BR-35 / SS-1300: source kind is part of an effect, not delivery metadata.
-- The original tenant/type/refType/refId/component unique index remains authoritative.
DROP INDEX service_billable_canonical_key;
CREATE INDEX service_billable_replay_lookup
 ON billable_events(tenant_id,fee_type,ref_type,ref_id,component_key)
 WHERE component_key IN ('service-included-v1','service-charge-v1');
COMMIT;
