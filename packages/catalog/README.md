# @smartchain/catalog

Nx tags: `type:feature`, `scope:catalog`

Master data theo baseline ORCA (Report 3, working baseline 02/10/2026): **kho do platform sở hữu**,
SKU của seller và danh mục hãng vận chuyển. Các mô tả cũ của SmartChain — kho logic thuộc tenant,
credential 3PL kiểu BYOA, bảng giá hợp đồng theo tenant — **không còn là baseline**; phần code legacy
còn lại chỉ để bảo toàn lịch sử và fail closed (xem "Trạng thái legacy"). Đọc
`docs/ORCA-DB-IMPLEMENTATION-HANDOFF.md` trước khi sửa persistence/authorization.

## Kho (platform scope)

Kho/bin dùng chung thuộc ORCA: bản ghi mới có `ownershipScope = PLATFORM` và `tenantId = null`; không
tạo seller giả. Kho cũ giữ `LEGACY_TENANT` để bảo toàn lịch sử.

| Endpoint                               | Role                           | Action RLS         |
| -------------------------------------- | ------------------------------ | ------------------ |
| `POST /api/v1/warehouses`              | `ORCA_ADMIN`                   | `warehouse.create` |
| `PATCH /api/v1/warehouses/{id}`        | `ORCA_ADMIN`                   | `warehouse.update` |
| `PATCH /api/v1/warehouses/{id}/status` | `ORCA_ADMIN`                   | `warehouse.update` |
| `GET /api/v1/warehouses`               | `SELLER_OWNER`, `SELLER_STAFF` | `warehouse.read`   |

- Mọi truy vấn đi qua `PrismaService.withOrcaContext` với principal đã xác thực; RLS kiểm role, seller
  và assignment kho trong DB. Kho/bin metadata chỉ `ORCA_ADMIN` được ghi.
- Đổi trạng thái kho ghi outbox `warehouse.status_changed` **cùng transaction** với `UPDATE`: kho
  PLATFORM ghi `ownerScope = PLATFORM`, `tenantId = null`, `warehouseId` = kho (kho `LEGACY_TENANT` ghi
  `ownerScope = TENANT` kèm tenant). Event dùng `createMany` (INSERT không RETURNING) vì policy outbox
  cho phép producer ghi nhưng không đọc lại. Lỗi ghi event rollback cả thay đổi trạng thái.
- Trạng thái không đổi thì không phát event.

## Trạng thái legacy

- `v1/carrier-credentials` vẫn khai báo role SmartChain cũ (`TENANT_ADMIN`, `DISPATCHER`,
  `ACCOUNTANT`) mà không principal ORCA nào giữ, nên `AuthGuard` từ chối mọi request. Credential BYOA
  không được mở lại cho booking mới; tài khoản hãng của ORCA và quản trị danh mục hãng (UC-91) chưa
  được triển khai ở đây.
- Mã `FE-*`/`SS-*` trong README này là nhãn SmartChain cũ, **không** phải số UC ORCA; ánh xạ UC xem
  `docs/ORCA-SRS-TRACEABILITY.md`.

## SKU

- `GET /api/v1/catalog/products`: `SELLER_OWNER`, `SELLER_STAFF` (đọc). `PATCH /api/v1/catalog/products/{id}`:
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
