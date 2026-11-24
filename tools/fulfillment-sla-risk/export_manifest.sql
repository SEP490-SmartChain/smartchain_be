-- UC-166 (H2) offline export lineage manifest for authorized analytics replica.
-- Emits JSON binding warehouseId, pseudonymized warehouseKey, warehouseTimeZone, and export window.
-- Run with identical variables as export.sql:
--   psql "$REPLICA_EXPORT_URL" -X -t -A -v ON_ERROR_STOP=1 \
--     -v warehouse_id=00000400-0000-0000-0000-000000000001 \
--     -v from_ts=2026-10-01T00:00:00Z \
--     -v to_ts=2026-11-20T00:00:00Z \
--     -v watermark_ts=2026-11-22T00:00:00Z \
--     -v lag_hours=24 \
--     -v hmac_key=replace-with-ephemeral-audit-hmac-secret \
--     -f tools/fulfillment-sla-risk/export_manifest.sql > /tmp/export.manifest.json
SELECT public.orca_sla_risk_export_manifest(
  :'warehouse_id'::uuid,
  :'from_ts'::timestamptz,
  :'to_ts'::timestamptz,
  :'watermark_ts'::timestamptz,
  :lag_hours::integer,
  :'hmac_key'::text
)::text;
