# @smartchain/inventory

Nx tags: `type:feature`, `scope:inventory`

Tồn kho đa điểm thời gian thực, đồng bộ tồn từ ERP/WMS, giữ chỗ nguyên tử bằng pessimistic locking, cập nhật sổ cái khi giao thành công hoặc huỷ. Ánh xạ FE-12 → FE-15.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## API đọc tồn kho (SS-442, SRS §3.10.1)

- `GET /api/v1/inventory/stocks` — tồn theo SKU × kho (`onHandQty`, `reservedQty`,
  `availableQty`, `lastSyncedAt = updated_at`), lọc `search`/`warehouseId`, cursor theo `id`.
- `GET /api/v1/inventory/stocks/summary` — `totalSkus` (SKU active) và `availableUnits`
  (tổng `available_qty` của SKU active ở kho `ACTIVE` — tồn "sẵn sàng phân bổ" theo SRS; bảng
  chi tiết vẫn hiển thị cả SKU ngừng bán và kho tạm ngừng).
- `lastSyncedAt` tạm lấy `updated_at` (đổi ở mọi biến động tồn, kể cả giữ chỗ) vì schema chưa có
  mốc đồng bộ ERP; FE-24 (Sync Inbound Inventory) cần bổ sung cột `last_synced_at` do job đồng bộ ghi.
- Ô tìm kiếm escape `\`, `%`, `_` trước khi đưa vào `ILIKE` để tìm đúng chuỗi người dùng nhập.
- `PrismaInventoryStockRepository` là read model: chỉ đọc `sku/name` của `products` và
  `code/name` của `warehouses` theo SRS ("inventory JOIN warehouses và skus"); không ghi bảng
  của `catalog`.
- Integration test: `nx run inventory:integration` với `INVENTORY_TEST_OWNER_URL` /
  `INVENTORY_TEST_APP_URL` trỏ tới database `*_test`.
