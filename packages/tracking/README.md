# @orca/tracking

Nx tags: `type:feature`, `scope:tracking`

Tiếp nhận webhook 3PL idempotent (HMAC), chuẩn hoá trạng thái giữa các hãng, tổng hợp trạng thái đơn cha, timeline hành trình, cảnh báo vi phạm SLA. Ánh xạ FE-37 → FE-40.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Sprint 6 reverse tracking

`TrackingModule.register({ imports: [UploadModule] })` is worker wiring for reverse
shipments when DISPATCH_ENABLED=true. It uses public dispatch account/adapter ports,
not raw carrier webhooks. A bounded DB discovery claim throttles each confirmed
reverse shipment; verified source observations append the timeline and signed
return.tracking_changed event. No physical arrival or stock effect follows a
carrier observation. Unknown/backwards/stale responses do not overwrite state;
three poll failures create an operational exception. See [P3 contract](../../docs/SPRINT6-P3-RETURNS-RECALL.md).
