# @orca/dispatch

Nx tags: `type:feature`, `scope:dispatch`

Gọi API 3PL tạo vận đơn và lấy URL nhãn; retry with backoff, circuit breaker, fallback sang hãng dự phòng; đồng bộ huỷ vận đơn; console điều phối thủ công. Ánh xạ FE-32 → FE-36.

GHN/GHTK có `CarrierBookingClient` gọi API thật tạo/tra cứu/hủy và contract tests. Giữ adapter và luồng dispatch ứng dụng theo yêu cầu; runner sandbox thủ công đã bỏ khỏi phạm vi. Trạng thái kiểm chứng orchestration được ghi trong [handoff Sprint 5](../../docs/SS-1253-SS-1259-SPRINT5-HANDOFF.md); không coi adapter hoặc test thành phần là bằng chứng worker đã chạy đầu-cuối sau PACKED.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Sprint 6 cancellation replenishment

Cancellation keeps booking uncertainty pending and requires physical putback for picked stock. The additive `20261024092000` migration includes committed release/putback events in durable BACKORDER wakeups. The existing seller/SKU/stock matching and SELLABLE/available checks still apply; duplicate event delivery cannot create duplicate allocations. A cancellation request alone does not replenish picked goods.
