# @orca/catalog

Nx tags: `type:feature`, `scope:catalog`

Master data theo baseline ORCA (Report 3, working baseline 02/10/2026): **kho do platform sở hữu**,
SKU của seller và danh mục hãng vận chuyển. Các mô tả cũ của orca — kho logic thuộc tenant,
credential 3PL kiểu BYOA, bảng giá hợp đồng theo tenant — **không còn là baseline**; phần code legacy
còn lại chỉ để bảo toàn lịch sử và fail closed (xem "Trạng thái legacy"). Đọc
`docs/ORCA-DB-IMPLEMENTATION-HANDOFF.md` trước khi sửa persistence/authorization.

## API kho platform

SS-1057 implements UC-18–25 following RP3. Admin creates/status-controls platform warehouses;
assigned Managers update operating metadata, zones/bins and downtime. Admin layout access is
read-only. Directory metadata remains visible to eligible seller/platform roles.

See [warehouse operations contract](../../docs/SS-1057-WAREHOUSE-OPERATIONS.md) for endpoints,
version/reason/idempotency rules, aggregate read-model authorization and disposable-DB evidence.

SS-1305 adds a versioned business calendar and evaluated cutoff/downtime/capacity
read model. See [calendar contract](../../docs/SS-1305-WAREHOUSE-CALENDAR.md) for
Manager ownership, ASN validation and the P4/P5 consumer boundary.

## Trạng thái legacy

- API `v1/carrier-credentials` và service ghi credential seller đã bị gỡ (404).
  Bảng `TenantCarrierCredential` giữ nguyên để tra lịch sử; không sao chép key sang account ORCA.
  Metric connected tenants dựa trên BYOA trả `null`, không suy diễn số seller dùng kho.
- Mã `FE-*`/`SS-*` trong README này là nhãn orca cũ, **không** phải số UC ORCA; ánh xạ UC xem
  `docs/ORCA-SRS-TRACEABILITY.md`.

## Tài khoản hãng theo kho (platform scope)

`/api/v1/platform/carrier-accounts` chỉ dành cho `ORCA_ADMIN`: GET list, GET warehouses,
POST create, PATCH `{id}`, POST `{id}/test`, POST `{id}/revoke`. List dùng cursor UUID,
giới hạn 1–50, filter warehouse/carrier/environment và HTTP envelope chung.

- Kho và tài khoản hãng thuộc ORCA. Create/update credential phải ping thành công trước khi
  mã hóa và lưu; ping thất bại trả 422, active account trùng trả 409.
- PATCH không đổi warehouse/carrier/environment; chỉ sửa pickup mapping không yêu cầu ping lại.
  Revoke giữ account để bảo toàn FK/lịch sử; sau revoke có thể tạo account mới.
- GHN: token 4–500, shopId 1–50 ký tự chữ/số/underscore/hyphen; pickupMapping.shop_id phải khớp.
  GHTK mới dùng pickupMapping.pick_address_id; kiểm tra ID trong danh sách điểm lấy hàng của token trước khi lưu.
  Mapping địa chỉ cũ vẫn được hỗ trợ. Booking dùng ID đã lưu, không bắt nhập lại địa chỉ.
- Viettel Post: token được ping/xác minh và lưu mã hóa; không cần pickup mapping riêng. Endpoint SANDBOX dùng
  `https://partnerdev.viettelpost.vn`, PRODUCTION dùng `https://partner.viettelpost.vn` theo tài liệu Open API.
  Luồng vận đơn live hỗ trợ tạo đơn, hủy đơn và lấy nhãn; kết quả tạo không xác định được giữ trạng thái unresolved
  vì tài liệu công khai chưa chỉ ra lookup theo mã tham chiếu ORCA.
- URL theo registry/resolver SANDBOX/PRODUCTION. Encryption key không có fallback;
  API production bắt buộc CREDENTIAL_ENCRYPTION_KEY và CREDENTIAL_ENCRYPTION_KEY_VERSION.
- Response chỉ trả projection an toàn/maskedPreview. Create/update/test/revoke ghi structured
  audit log; không ghi token, ciphertext hay pickup mapping. Không bổ sung MongoDB audit sink mới.

## Bậc giá mua theo sản lượng ORCA

`Carrier.monthlyPurchaseVolumeCount` là sản lượng tháng ORCA cam kết/thỏa thuận với từng hãng,
do ORCA Admin cấu hình ở danh mục hãng. Đây là dữ liệu cấp nền tảng, không gắn vào hợp đồng
riêng của shop và không lấy từ sản lượng đơn hiện tại. Khi worker báo giá đơn đã PACKED, Rating
dùng giá trị này để chọn bậc trong bảng giá mua của hãng; giá shop trả ORCA vẫn lấy từ bảng giá
bán gắn với `SellerContract.freightTariffVersionId`. Giá mua và giá bán vì vậy luôn tách biệt.

Fixture PACKED và cách chạy integration: [hướng dẫn fixture](../../scripts/README-packed-order-fixture.md).

## SKU

- `GET /api/v1/catalog/products`: `SELLER_OWNER` (priced catalog read). `PATCH /api/v1/catalog/products/{id}`:
  chỉ `SELLER_OWNER` (UC-27).
- Seller chỉ thấy SKU của tenant mình; tenant lấy từ identity, không từ body/query.

## Integration test

`nx run catalog:integration` cần `AUTH_TEST_OWNER_URL` / `AUTH_TEST_APP_URL` (database `*_test`, app
role không phải superuser, đã chạy `scripts/sql/00-rls-bootstrap.sql`). Test tạo principal thật
(user + role, platform user + role + assignment) qua owner connection rồi gọi repository bằng app
role; không điền context bằng UUID ngẫu nhiên.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Sync SKU Catalog từ hệ thống ngoài bằng API key (nhãn cũ FE-23, SS-473)

`POST /api/v1/ingest/products` cho Sales Channel System upsert danh mục SKU theo mã. Xác thực bằng
header `X-Api-Key` có scope `catalog:write` (xem `packages/iam/README.md`); tenant lấy từ API key.

- **Request**: `{ "items": [...] }`, 1–100 SKU, mã SKU không trùng trong lô. Bắt buộc: `sku`
  (≤100 ký tự, không khoảng trắng, phân biệt hoa thường), `name`, `weightG`, `lengthCm`,
  `widthCm`, `heightCm`, `declaredValue` — cùng giới hạn với Edit SKU (≤100 kg, ≤200 cm).
  Tuỳ chọn: `isActive`, `isFragile`, `containsLiquid`, `containsBattery`, `isMagnetic`,
  `isDangerousGoods`, `dangerousGoodsCode` (`null` để xoá).
- **All-or-nothing**: một SKU sai → 400, không ghi SKU nào; lỗi chỉ rõ vị trí, ví dụ
  `items.3.weightG: Giá trị phải lớn hơn 0.` Toàn bộ lô ghi trong một transaction.
- **Kích thước**: lô 100 SKU hợp lệ tối đa khoảng 72 KB, dưới giới hạn body JSON 100 KB; body vượt
  giới hạn trả 413 `VALIDATION.PAYLOAD_TOO_LARGE` (kèm `details.limitBytes`), không phải 500.
- **Hạn mức**: mỗi tenant tối đa `CATALOG_SYNC_RATE_LIMIT_MAX` lượt gọi trong
  `CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS` giây (mặc định 120/60 giây ≈ 12.000 SKU/phút), dùng chung
  cho mọi API key của tenant. Vượt hạn mức trả 429 `CATALOG.SYNC_RATE_LIMITED` kèm header
  `Retry-After` và `details.retryAfter`, trước khi mở transaction. Bộ đếm nằm ở Redis key
  `ratelimit:{tenantId}:catalog-sync`; Redis lỗi thì trả 503 `CATALOG.SYNC_RATE_LIMITER_UNAVAILABLE`
  (fail closed, ERP thử lại được).
- **Ghi đè**: ERP là nguồn gốc, ghi sau thắng (không dùng `expectedUpdatedAt`). Trường tuỳ chọn
  không gửi thì giữ nguyên (SKU mới dùng mặc định của DB). Dữ liệu y hệt → `UNCHANGED`, không đổi
  `updatedAt` để màn Edit SKU không báo 409 oan.
- **Response 200**: `{ created, updated, unchanged, items: [{ sku, id, status }] }` theo thứ tự
  request. SKU đã xoá mềm được tạo dòng mới (unique index một phần).
- **Idempotent**: gửi lại cùng lô không tạo dòng thứ hai; hai lô đồng thời cùng SKU mới vẫn chỉ có
  một dòng (`INSERT ... ON CONFLICT DO NOTHING` rồi cập nhật).

## Receiving date policy

SKU configuration includes `manufactureRequired` (default false). Manufacture
requirements and expiry tracking require lot tracking. The existing versioned
configuration API owns this field. See [web receiving contract](../../docs/RECEIVING-WEB-MEDIA.md).

## Sandbox simulator quotes

With `DISPATCH_CARRIER_TRANSPORT=MOCK3PL`, carrier quotes use the configured external
Mock3PL HTTP service and the existing `DISPATCH_MOCK3PL_URL/TOKEN/SCENARIO` settings.
The account must be connected and SANDBOX; production accounts fail before HTTP.
This path resolves authorized ORCA wards/services but does not decrypt or transmit live
carrier credentials and does not call carrier endpoints. Real-carrier behavior stays selected
by the default `CARRIER` transport. See `apps/mock3pl/README.md` for tariff and demo inputs.
