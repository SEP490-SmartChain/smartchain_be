BEGIN;

ALTER TABLE manifests ADD COLUMN carrier_signer_name varchar(150);

-- Historical confirmations already recorded the representative in immutable
-- handover events. Restore only an unambiguous value from matching evidence.
-- The exclusive table lock and transaction keep the signed-document guard
-- disabled only for this migration; application writes cannot enter this window.
LOCK TABLE manifests IN ACCESS EXCLUSIVE MODE;
ALTER TABLE manifests DISABLE TRIGGER orca_manifest_frozen;
UPDATE manifests AS m
SET carrier_signer_name = history.signer
FROM (
  SELECT m2.id, min(btrim(e.payload->>'carrierSignerName')) AS signer
  FROM manifests m2
  JOIN outbox_events e
    ON e.warehouse_id = m2.warehouse_id
    AND e.type = 'parcel.handed_over'
    AND e.payload->>'manifestId' = m2.id::text
    AND e.payload->>'evidenceKey' = m2.evidence_key
  WHERE m2.status = 'SIGNED'
  GROUP BY m2.id
  HAVING count(*) = count(nullif(btrim(e.payload->>'carrierSignerName'), ''))
    AND count(DISTINCT btrim(e.payload->>'carrierSignerName')) = 1
    AND max(length(btrim(e.payload->>'carrierSignerName'))) <= 150
) AS history
WHERE m.id = history.id AND m.carrier_signer_name IS NULL;
ALTER TABLE manifests ENABLE TRIGGER orca_manifest_frozen;

COMMIT;
