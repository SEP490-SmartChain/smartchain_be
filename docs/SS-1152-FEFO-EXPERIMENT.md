# SS-1152 — FEFO vs FIFO expired-stock experiment

Mục tiêu: đo lượng tồn bị ghi giảm do hết hạn trên **cùng** một dataset, chỉ khác thứ tự chọn lot.
Đây là **mô phỏng có giả định công bố**, không phải báo cáo tồn thật và không đổi policy production.

## Ranh giới

- FEFO arm dùng selector thật của inventory: `isAllocatable` + `planFefo`
  (`packages/inventory/src/lib/domain/fefo-plan.ts`).
- FIFO arm là comparator trong experiment (`planFifo` trong `fefo-experiment.ts`), **không** thay policy
  cho SKU có hạn dùng.
- Không thêm endpoint public, không thêm dependency, không gọi workflow disposal thật.
- Không dùng dữ liệu khách; dataset sinh tổng hợp từ seed.

## Timeline semantics (sửa theo review — “Should improve”)

`receivedDay` là **ngày lot vật lý có thể bán**. Trước `receivedDay` lot nằm trong kho nhưng **không**
allocatable: `runArm` chỉ đưa lot vào candidate khi `isReceivedBy(lot, day)` (oracle test
`never allocates an opening lot before its receipt day`). Vì vậy:

- opening lots phải có `receivedDay ≥ 0`; lot “tương lai” trở thành candidate đúng ngày nhận,
- demand rơi trước ngày nhận bị ghi vào `unfulfilledUnits`, không bị lấp bằng tồn chưa về,
- conservation `opening + received = fulfilled + expired + endingEligible + endingExpired` vẫn giữ
  vì “received” đếm theo `receivedDay`, không theo ngày mô phỏng bắt đầu.

## Quy trình một bước thời gian (cố định)

1. **Expiry sweep**: lot có `expiryDay < day` bị ghi giảm (ngày hết hạn vẫn bán được).
2. **Arrivals**: nhận lot mới trong ngày.
3. **Demand**: chỉ lấy từ lot qua `isAllocatable` (SELLABLE, storage, min shelf-life).
4. **Invariant**: không âm kho; conservation mỗi SKU và toàn run.

Conservation: `opening + received = fulfilled + expired + endingEligible + endingExpired`.
Shortage ghi riêng `unfulfilledUnits` — không bị loại khỏi mẫu số fill rate.

## Dataset và seed

`seededRandom` (xorshift32) sinh 3 SKU/nhãn: 2 SKU có hạn dùng, 1 SKU non-expiry làm control; 4 lot/SKU
với `receivedDay` và `expiryDay` **cố tình không tương quan**; 1 arrival ở ngày 5; demand ngẫu nhiên
0–12 đơn vị/ngày. Ma trận seed **chốt trước khi chạy**: `7, 11, 23, 42, 1301, 20261103`.

## Kết quả (raw: `fefo-experiment-results.json`/`.csv`)

| Seed     | FEFO expired | FIFO expired | Δ (FEFO−FIFO) | Fill rate FEFO | Fill rate FIFO |
| -------- | ------------ | ------------ | ------------- | -------------- | -------------- |
| 7        | 108          | 127          | −19           | 0.7780         | 0.7437         |
| 11       | 298          | 298          | 0             | 0.7234         | 0.7234         |
| 23       | 139          | 161          | −22           | 0.7365         | 0.6942         |
| 42       | 147          | 155          | −8            | 0.8012         | 0.7848         |
| 1301     | 205          | 211          | −6            | 0.6526         | 0.6406         |
| 20261103 | 218          | 218          | 0             | 0.7320         | 0.7320         |

Số liệu trên là lần chạy **sau khi sửa timeline** (xem dưới): lot chỉ bán được từ `receivedDay`
của chính nó, nên demand sớm không thể lấy hàng chưa về và một phần demand bị shortage.

Trung vị Δ = −7 (range −22…0). Với 6 seed **không** đủ để gọi ý nghĩa thống kê: chỉ nêu chiều hướng.

## Kết luận

- FEFO **không bao giờ tệ hơn** FIFO trong ma trận này và tốt hơn ở 4/6 seed; 2 seed hoà vì cả hai arm
  cùng tiêu hết tồn trước mốc hết hạn.
- Lợi ích xuất hiện khi **thứ tự nhận hàng lệch thứ tự hết hạn** — đúng điều kiện thí nghiệm của ticket.
  Khi hai thứ tự trùng nhau (seed 11, 20261103) hai arm tương đương → FEFO có lợi thế bằng 0.
- Giới hạn mô hình: 1 kho/1 bin mỗi lot, không mô phỏng quarantine/recall, không có chi phí vốn
  (unit cost chưa được cấp), demand là phân phối giả định, không có backorder.
- Correctness 10.000 order (NFR-08) là **test riêng**, không thay thế experiment này và ngược lại.

## Tái lập

```sh
cd smartchain_be
node scripts/run-fefo-experiment.mjs --out=<dir>
```

Runner chạy `inventory:test --testPathPatterns=fefo-experiment`, ghi JSON/CSV vào `<dir>` và in
hash SHA-256 của hai artifact. Cùng seed/config cho **cùng bytes** (đã kiểm 2 lần liên tiếp:
CSV `874578e1…`, JSON `3fde767c…`); thời gian chạy nằm trong `run.json`, không nằm trong artifact.
