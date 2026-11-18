-- Product decision 2026-11-18: sellers pay the carrier's negotiated API price for each parcel.
-- Contracts keep referencing one seller freight tariff version (signed agreements and the freight
-- ledger require it); this system version carries no price lines, it only names the pricing mode.
INSERT INTO "seller_freight_tariff_versions"
  ("id", "code", "version_no", "effective_from", "effective_to", "status", "reference_basis", "revision", "created_at", "updated_at")
VALUES (
  '7c4f1d2e-5a3b-4c6d-9e8f-0a1b2c3d4e5f',
  'CARRIER_API',
  1,
  '2026-11-18T00:00:00Z',
  NULL,
  'PUBLISHED',
  '{"pricingMode":"CARRIER_API_PASSTHROUGH","source":"Giá cước theo API hãng vận chuyển tại thời điểm tạo vận đơn"}'::jsonb,
  1,
  now(),
  now()
)
ON CONFLICT ("code", "version_no") DO NOTHING;
