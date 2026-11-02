# @orca/dispatch

Nx tags: `type:feature`, `scope:dispatch`

Gọi API 3PL tạo vận đơn và lấy URL nhãn; retry with backoff, circuit breaker, fallback sang hãng dự phòng; đồng bộ huỷ vận đơn; console điều phối thủ công. Ánh xạ FE-32 → FE-36.

GHN/GHTK có `CarrierBookingClient` gọi API thật tạo/tra cứu/hủy và contract tests. Giữ adapter và luồng dispatch ứng dụng theo yêu cầu; runner sandbox thủ công đã bỏ khỏi phạm vi. Trạng thái kiểm chứng orchestration được ghi trong [handoff Sprint 5](../../docs/SS-1253-SS-1259-SPRINT5-HANDOFF.md); không coi adapter hoặc test thành phần là bằng chứng worker đã chạy đầu-cuối sau PACKED.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Sprint 6 post-delivery reverse booking

`return.reverse_requested` uses the existing durable dispatch queue with a return
ID job scope and `orca-r-<returnId>` reference. Ops must supply declared reverse
measurements. RETURN pricing and buyer pickup → original warehouse parties are
frozen before HTTP; zero COD, no invented PACKED/physical-return evidence. Unknown
outcomes retain the slot and use account/reference lookup before create/fallback.
The outbound child is never reset by this workflow. Tracking reads expose only
normalized identity/status/time. See [P3 integration](../../docs/SPRINT6-P3-RETURNS-RECALL.md).

## Sprint 6 cancellation replenishment

Cancellation keeps booking uncertainty pending and requires physical putback for picked stock. The additive `20261024092000` migration includes committed release/putback events in durable BACKORDER wakeups. The existing seller/SKU/stock matching and SELLABLE/available checks still apply; duplicate event delivery cannot create duplicate allocations. A cancellation request alone does not replenish picked goods.
