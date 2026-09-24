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

## Reservation đang giữ và nhả thủ công (SS-507, SRS §3.10.2)

- `GET /api/v1/inventory/reservations` — reservation `ACTIVE` còn hạn, sắp hết hạn lên trước
  (`expiresAt asc, id asc`), cursor theo `id`, lọc `fulfillmentOrderId`; mỗi dòng có
  `ttlRemainingSeconds` tính bằng `InventoryClock` tại thời điểm response.
- `GET /api/v1/inventory/reservations/summary` — `activeReservations` cho badge của màn hình.
- `POST /api/v1/inventory/fulfillment-orders/{id}/reservations/release` — nhả **toàn bộ**
  reservation `ACTIVE` còn hạn của đơn con (Tenant Admin, Dispatcher). `404
INVENTORY.RESERVATION_NOT_FOUND` khi đơn con không có reservation trong tenant; `409
INVENTORY.RESERVATION_NOT_ACTIVE` khi không còn reservation nào giữ hàng.
- Lõi nhả hàng (`PrismaInventoryReservationRepository.releaseActiveForFulfillmentOrder`) chạy trong
  một `withTenant`: claim có điều kiện `ACTIVE → RELEASED`, trừ `reserved_qty` bằng update nguyên
  tử có điều kiện `reserved_qty >= qty` (không ghi `available_qty`), ghi ledger `RELEASE (0, −qty)`
  với `ref_type = 'inventory_reservation'`, và một outbox event
  `inventory.reservations_released` (`aggregate_type = 'inventory'`, payload V1 gồm người thao tác).
  Gọi lại hoặc chạy song song không trừ hàng hai lần.
- **Thứ tự khoá:** reservation theo `id`, sau đó dòng tồn theo `id`. Luồng giữ chỗ và job TTL phải
  khoá dòng tồn theo cùng thứ tự để tránh deadlock.
- Reservation quá hạn không được nhả thủ công; job TTL (chưa làm) sẽ đánh dấu `EXPIRED`.
- Event chưa có consumer; orders/allocation sẽ dùng nó để cập nhật trạng thái đơn con.
- Read model đọc `orders.external_order_code` và `fulfillment_orders.sequence_no` (cột "Parent
  Order #" của SRS) — chỉ SELECT.
- Dữ liệu demo: `scripts/sql/13-demo-inventory-reservations.sql` (sau `10-demo-account.sql`).
