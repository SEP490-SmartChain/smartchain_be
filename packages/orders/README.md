# @smartchain/orders

Nx tags: `type:feature`, `scope:orders`

Tiếp nhận đơn bất đồng bộ qua API, nhập hàng loạt bằng Excel, kiểm tra payload, chuẩn hoá địa chỉ, cưỡng chế idempotency. Ánh xạ FE-22 → FE-24.

Sprint 3 triển khai API key order intake, dedup bền, outbox → q.order.normalize và
địa chỉ PROVINCE/WARD. Manual/Excel/Google Sheets chưa triển khai trong sprint này.
Contract/schema và hướng dẫn kiểm thử: [bàn giao Sprint 3](../../docs/SPRINT-3-ORDERS-HANDOFF.md).

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
