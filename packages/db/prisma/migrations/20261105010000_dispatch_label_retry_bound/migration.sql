BEGIN;
SET LOCAL lock_timeout='10s';

ALTER TABLE shipments ADD COLUMN label_retry_count integer NOT NULL DEFAULT 0;
ALTER TABLE shipments DROP CONSTRAINT shipment_recovery_bounds;
ALTER TABLE shipments ADD CONSTRAINT shipment_recovery_bounds CHECK(
 candidate_index>=0 AND retry_count BETWEEN 0 AND 3 AND verify_count>=0
 AND label_retry_count BETWEEN 0 AND 5 AND version>0
 AND (cod_amount_vnd IS NULL OR cod_amount_vnd>=0)
 AND ((lease_token IS NULL)=(lease_until IS NULL)));

GRANT UPDATE(label_retry_count) ON shipments TO orca_worker_app;

COMMIT;
