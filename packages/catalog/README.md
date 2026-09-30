# @smartchain/catalog

Nx tags: `type:feature`, `scope:catalog`

Master data của tenant: kho logic, SKU (kích thước, trọng lượng quy đổi), hãng vận chuyển, bảng giá hợp đồng, credential 3PL theo mô hình BYOA (AES-256 at rest) và ping-test kết nối. Ánh xạ FE-08 → FE-11.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Sync SKU Catalog từ ERP (FE-23, SS-473)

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
