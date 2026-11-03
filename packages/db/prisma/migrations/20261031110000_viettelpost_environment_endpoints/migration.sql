-- Align persisted Viettel Post endpoint registry rows with the official Partner environments.
BEGIN;
UPDATE public.carrier_endpoints AS endpoint
SET base_url = CASE endpoint.environment::text
      WHEN 'SANDBOX' THEN 'https://partnerdev.viettelpost.vn'
      WHEN 'PRODUCTION' THEN 'https://partner.viettelpost.vn'
      ELSE endpoint.base_url
    END,
    is_active = true,
    deleted_at = NULL,
    updated_at = now()
FROM public.carriers AS carrier
WHERE endpoint.carrier_id = carrier.id
  AND carrier.code = 'VIETTEL_POST'
  AND endpoint.environment::text IN ('SANDBOX', 'PRODUCTION');
COMMIT;
