-- UC-166 (Report 3 UC-156) offline pseudonymized export for authorized analytics replica.
-- Provision a dedicated non-privileged LOGIN role granted membership in orca_sla_risk_exporter:
--   CREATE ROLE analytics_sla_exporter LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '...';
--   GRANT CONNECT ON DATABASE orca TO analytics_sla_exporter;
--   GRANT orca_sla_risk_exporter TO analytics_sla_exporter;
-- Run with standard psql variable interpolation (SQL COPY ... TO STDOUT streams via wire protocol):
--   psql "$REPLICA_EXPORT_URL" -X -v ON_ERROR_STOP=1 \
--     -v warehouse_id=00000400-0000-0000-0000-000000000001 \
--     -v from_ts=2026-10-01T00:00:00Z \
--     -v to_ts=2026-11-20T00:00:00Z \
--     -v watermark_ts=2026-11-22T00:00:00Z \
--     -v lag_hours=24 \
--     -v hmac_key=replace-with-ephemeral-audit-hmac-secret \
--     -f tools/fulfillment-sla-risk/export.sql > /tmp/export.csv
-- Pair every export with export_manifest.sql and bind SHA-256 datasetDigest before running evaluate.py!
COPY (
  SELECT
    warehouse_key,
    warehouse_time_zone,
    run_key,
    run_state,
    coalesce(to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '') AS published_at,
    record_type,
    parent_group_key,
    parcel_key,
    to_char(as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS as_of,
    coalesce(to_char(deadline_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '') AS deadline_at,
    stage,
    order_kind,
    feature_version,
    features::text AS features_json,
    missing_mask::text AS missing_mask_json,
    coalesce(exclusion_code, '') AS exclusion_code,
    label_status,
    coalesce(label::text, '') AS label,
    label_reason,
    coalesce(to_char(outcome_available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '') AS outcome_available_at,
    coalesce(to_char(handed_over_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '') AS handed_over_at,
    coalesce(to_char(cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '') AS cancelled_at
  FROM public.orca_sla_risk_export(
    :'warehouse_id'::uuid,
    :'from_ts'::timestamptz,
    :'to_ts'::timestamptz,
    :'watermark_ts'::timestamptz,
    :lag_hours::integer,
    :'hmac_key'::text
  )
) TO STDOUT WITH (FORMAT csv, HEADER true);
