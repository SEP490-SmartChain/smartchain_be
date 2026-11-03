-- orca standard 3PL carriers demo seed data (development/staging).
-- Run using the database owner:
--   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/12-demo-carriers.sql
--
-- This script is idempotent. Existing carriers, endpoints, and services are not overwritten.

BEGIN;

DO $seed$
DECLARE
  ghn_id uuid := '10000000-0000-4000-8000-000000000001';
  ghtk_id uuid := '10000000-0000-4000-8000-000000000002';
  vtp_id uuid := '10000000-0000-4000-8000-000000000003';
BEGIN
  -- 1. Carriers
  INSERT INTO public.carriers (id, code, name, logo_url, is_active, created_at, updated_at)
  VALUES
    (ghn_id, 'GHN', 'Giao Hàng Nhanh', 'https://orca.vn/assets/carriers/ghn.svg', true, now(), now()),
    (ghtk_id, 'GHTK', 'Giao Hàng Tiết Kiệm', 'https://orca.vn/assets/carriers/ghtk.svg', true, now(), now()),
    (vtp_id, 'VTP', 'Viettel Post', 'https://orca.vn/assets/carriers/vtp.svg', true, now(), now())
  ON CONFLICT (code) DO NOTHING;

  -- Re-read IDs in case they were generated previously
  SELECT id INTO ghn_id FROM public.carriers WHERE code = 'GHN';
  SELECT id INTO ghtk_id FROM public.carriers WHERE code = 'GHTK';
  SELECT id INTO vtp_id FROM public.carriers WHERE code = 'VTP';

  -- 2. Carrier Endpoints
  INSERT INTO public.carrier_endpoints (id, carrier_id, environment, base_url, api_version, is_active, created_at, updated_at)
  VALUES
    -- GHN
    (gen_random_uuid(), ghn_id, 'SANDBOX', 'https://dev-online-gateway.ghn.vn', 'v2', true, now(), now()),
    (gen_random_uuid(), ghn_id, 'PRODUCTION', 'https://online-gateway.ghn.vn', 'v2', true, now(), now()),
    -- GHTK
    (gen_random_uuid(), ghtk_id, 'SANDBOX', 'https://services-staging.ghtklab.com', 'v1', true, now(), now()),
    (gen_random_uuid(), ghtk_id, 'PRODUCTION', 'https://services.giaohangtietkiem.vn', 'v1', true, now(), now()),
    -- VTP
    (gen_random_uuid(), vtp_id, 'SANDBOX', 'https://partnerdev.viettelpost.vn', 'v2', true, now(), now()),
    (gen_random_uuid(), vtp_id, 'PRODUCTION', 'https://partner.viettelpost.vn', 'v2', true, now(), now())
  ON CONFLICT (carrier_id, environment, api_version) DO UPDATE
    SET base_url = EXCLUDED.base_url, is_active = true, deleted_at = NULL, updated_at = now()
    WHERE carrier_endpoints.carrier_id = vtp_id;

  -- 3. Carrier Services
  INSERT INTO public.carrier_services (
    id, carrier_id, code, name, transport_mode, volumetric_divisor,
    max_weight_g, max_length_cm, max_width_cm, max_height_cm, max_dimension_sum_cm, is_active, created_at, updated_at
  )
  VALUES
    -- GHN Services
    (gen_random_uuid(), ghn_id, 'STANDARD', 'Giao chuẩn', 'ROAD', 5000, 20000, 150.00, 100.00, 100.00, 300.00, true, now(), now()),
    (gen_random_uuid(), ghn_id, 'EXPRESS', 'Giao nhanh', 'AIR', 5000, 10000, 100.00, 80.00, 80.00, 200.00, true, now(), now()),
    -- GHTK Services
    (gen_random_uuid(), ghtk_id, 'STANDARD', 'Tiết kiệm', 'ROAD', 6000, 20000, 150.00, 100.00, 100.00, 300.00, true, now(), now()),
    (gen_random_uuid(), ghtk_id, 'FAST', 'Giao nhanh', 'ROAD', 6000, 10000, 100.00, 80.00, 80.00, 200.00, true, now(), now()),
    -- VTP Services
    (gen_random_uuid(), vtp_id, 'VCN', 'Chuyển phát nhanh', 'ROAD', 6000, 30000, 150.00, 120.00, 100.00, 320.00, true, now(), now()),
    (gen_random_uuid(), vtp_id, 'VTK', 'Tiết kiệm', 'ROAD', 6000, 50000, 200.00, 150.00, 120.00, 400.00, true, now(), now())
  ON CONFLICT (carrier_id, code) DO NOTHING;

END;
$seed$;

COMMIT;
