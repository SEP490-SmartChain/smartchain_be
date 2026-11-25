# UC-166 (đề xuất) / UC-156 (Report 3 hiện tại) · Predict Fulfillment SLA Breach Risk

**Trạng thái:** Phase 0–4 implementation baseline (code + schema + offline tooling + contract tests).  
**Đối chiếu nguồn sự thật:**

- Ảnh đề xuất AI `UC-166` và `Report3_Software Requirement Specification.docx` mục **UC-156** (hash Report 3 hiện tại bắt đầu bằng `f2aa4c92`, khác `6006fd84` trong `docs/SRS-SOURCE-MANIFEST.json`).
- Lưu ý xung đột mã UC: trong `docs/ORCA-SRS-TRACEABILITY.md`, mã `UC-156` đã dùng cho _Score COD return risk with a trained model_ và `UC-164` dùng cho _Demand Forecast_. Đặc tả này ghi nhận rõ **UC-166 (đề xuất) / UC-156 (Report 3 hiện tại), Predict Fulfillment SLA Breach Risk** và giữ nguyên mọi ID tính năng hiện hữu khác.
- Liên kết nghiệp vụ: `BR-21` (hạn bàn giao theo lịch kho), `UC-104` (`SLA.HANDOVER_OVERDUE` trong `20261022100000_sla_overdue_detection`), `UC-80`–`UC-90` (picking, packing, manifest handover).

---

## 1. Đơn vị dự báo, hạn bàn giao (BR-21) và phạm vi áp dụng

- **Đơn vị dự báo:** 1 dòng = 1 `FulfillmentOrder` (kiện con) tại 1 `Warehouse`, join về `Order` qua `(tenant_id, parent_order_id)`. Đơn tách nhiều kiện được chấm độc lập theo từng kiện và định danh bằng `fulfillment_order_id` (UUID). Giao diện hiển thị `orders.external_order_code` + `fulfillment_orders.sequence_no` (như luồng picking).
- **Hạn bàn giao (`deadline_at`):** Tính duy nhất bằng hàm PostgreSQL `public.orca_sla_handover_deadline(warehouse_id, f.created_at)` (`BR-21`). Không dùng cut-off người dùng nhập khi tạo wave, `orders.created_at`, giờ server hoặc hằng số 24h.
- **Điều kiện chụp (`as_of` do PostgreSQL cấp trong cùng MVCC snapshot):**
  - Chưa bàn giao vật lý: `f.handed_over_at IS NULL` và `f.status NOT IN ('CANCELLED', 'ALLOCATION_FAILED', 'RETURN_PENDING', 'HANDED_OVER')`.
  - Cửa sổ hoạt động 30 ngày tương thích `orca_sla_scan`: `f.created_at > as_of - interval '30 days'`. Các kiện active cũ hơn 30 ngày được đếm riêng trong `coverage.activeOver30Days`.
  - Chỉ chấm trước hạn: `f.created_at <= as_of < deadline_at`. Tại đúng giây `as_of >= deadline_at`, dừng khuyến nghị trước hạn (do `UC-104` đảm nhận từ `deadline_at < p_now`). Các kiện active đã quá hạn vẫn được tính vào **tải kho** (`workload`), không đưa vào danh sách gợi ý trước hạn.
  - Nếu `deadline_at IS NULL`: ghi mã loại trừ `MISSING_CALENDAR` (`coverage.missingCalendar`), không sinh tier `LOW`.

### Bảng phân loại toàn bộ `FulfillmentOrderStatus` & loại đơn (`OrderKind`)

| Trạng thái kiện / điều kiện                                                                                                     | Nhóm stage nội bộ                         | Hành vi chấm & gợi ý                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `CREATED`, `STOCK_RESERVED`                                                                                                     | `WAITING_PICK`                            | Chấm rủi ro; gợi ý kiểm tra backlog picking hoặc reservation nếu hết hạn.                                                                 |
| `PICK_ASSIGNED`, `PICKING`                                                                                                      | `PICKING`                                 | Chấm rủi ro; ưu tiên kiểm tra `PICK_SHORT` mở trước khi xem tải pick.                                                                     |
| `PICKED`                                                                                                                        | `WAITING_PACK`                            | Chấm rủi ro; gợi ý rà hàng đợi đóng gói (`/warehouse/packing?warehouse=...&fulfillment=...`).                                             |
| `PACKED`, `PACKED_AWAITING_LABEL`, `LABEL_VERIFYING`                                                                            | `WAITING_LABEL`                           | Chấm rủi ro; nếu `LABEL_VERIFYING`, gắn cờ blocker và gợi ý kiểm tra xác minh nhãn.                                                       |
| `DISPATCH_FAILED`                                                                                                               | `WAITING_LABEL`                           | Chỉ chấm khi `handed_over_at IS NULL` và parent chưa hủy/hold; gắn cờ `isDispatchFailed` và gợi ý kiểm tra lỗi tạo vận đơn.               |
| `LABEL_CREATED`                                                                                                                 | `WAITING_HANDOVER`                        | Chấm rủi ro; gợi ý kiểm tra queue bàn giao (`/warehouse/handover`).                                                                       |
| `RATED`                                                                                                                         | `WAITING_LABEL` hoặc `UNSUPPORTED_STATUS` | Chỉ gán `WAITING_LABEL` nếu có `packed_at IS NOT NULL` và bản ghi `packing_records` tương thích; ngược lại loại trừ `UNSUPPORTED_STATUS`. |
| `DISPATCHED` (hoặc trạng thái lạ)                                                                                               | `UNSUPPORTED_STATUS`                      | Loại trừ (`coverage.unsupported`), không suy diễn công đoạn từ `updated_at`.                                                              |
| `CANCELLED`, `ALLOCATION_FAILED`, `RETURN_PENDING`, `HANDED_OVER` hoặc `handed_over_at IS NOT NULL`                             | —                                         | Loại hoàn toàn khỏi tập active.                                                                                                           |
| Parent `orders.status NOT IN ('ALLOCATED', 'DISPATCHED')`, hoặc `orders.hold_reason IS NOT NULL`, hoặc có `order_cancellations` | —                                         | Loại trừ `PARENT_BLOCKED` (`coverage.blocked`), ngừng mọi gợi ý xử lý.                                                                    |

- **OrderKind:** Hỗ trợ đồng bộ `SALES` và `WITHDRAWAL` có luồng bàn giao vật lý qua manifest; đánh giá coverage và sai số tách riêng theo `order_kind`. Không trộn luồng reverse/return (`ReturnOrder`).

---

## 2. Từ điển đặc trưng (`featureVersion = 'v1'`) & danh sách loại trừ

### Allowlist đầu vào mô hình (`features` + `missing_mask`)

| Tên đặc trưng                                                                                      | Kiểu / Đơn vị           | Nguồn & quy tắc                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timeRemainingMinutes`                                                                             | `number` (phút)         | `(deadline_at - as_of) / 60`. Luôn hữu hạn và `> 0` cho các dòng scorable.                                                                                                                        |
| `parcelAgeMinutes`                                                                                 | `number` (phút)         | `max(0, (as_of - f.created_at) / 60)`.                                                                                                                                                            |
| `stageAgeMinutes`                                                                                  | `number \| null` (phút) | Mốc công đoạn thật `<= as_of` (`created_at`, `pick_assigned_at`, `picked_at`, `packed_at`, `shipment.created_at`). Mốc nhãn thiếu dùng `packed_at` kèm `missing_mask.labelMilestoneExact = true`. |
| `distinctSkuCount`                                                                                 | `integer`               | Số `product_id` phân biệt trong `fulfillment_order_items` (nhiều lot cùng SKU tính 1).                                                                                                            |
| `totalItemQty`                                                                                     | `integer`               | Tổng `qty` trên `fulfillment_order_items`.                                                                                                                                                        |
| `totalAllocatedQty`                                                                                | `integer \| null`       | Tổng `allocated_qty` từ `fulfillment_item_lots` khớp `(tenant_id, warehouse_id, product_id)`. `NULL` + mask nếu thiếu lot / dữ liệu lệch.                                                         |
| `totalPickedQty`                                                                                   | `integer \| null`       | Tổng `picked_qty` hợp lệ (`<= allocated_qty`).                                                                                                                                                    |
| `remainingPickQty`                                                                                 | `integer \| null`       | `max(0, totalAllocatedQty - totalPickedQty)` theo quy tắc không double-count dòng expired đã thay thế.                                                                                            |
| `stageOtherParcelsCount`                                                                           | `integer`               | Số kiện phân biệt khác ở cùng kho & cùng stage tại `as_of` (tính cả kiện quá hạn chiếm tải).                                                                                                      |
| `warehouseTotalActiveCount`                                                                        | `integer`               | Tổng số kiện active khác tại kho ở `as_of`.                                                                                                                                                       |
| `warehouseBlockedCount`                                                                            | `integer`               | Số kiện bị chặn (`PARENT_BLOCKED`, `DISPATCH_FAILED`, `PICK_SHORT`) tại kho.                                                                                                                      |
| `handoversLast60mCount`                                                                            | `integer`               | Số kiện bàn giao trong 60 phút trước `as_of`; kèm `missing_mask.handoverThroughputWindow` nếu kho mới hoạt động `< 60` phút.                                                                      |
| `hasOpenPickShort`, `hasReservationIssue`, `isLabelVerifying`, `isDispatchFailed`, `isSplitParcel` | `boolean`               | Cờ trạng thái chướng ngại vật lý / tách kiện.                                                                                                                                                     |
| `stage`, `orderKind`                                                                               | enum                    | `WAITING_PICK \| PICKING \| WAITING_PACK \| WAITING_LABEL \| WAITING_HANDOVER`; `SALES \| WITHDRAWAL`.                                                                                            |

### Dữ liệu bị cấm tuyệt đối khỏi feature vector, model, log và API wire

- Mã đơn (`external_order_code`), `tenant_id`, `user_id` / `platform_user_id`, SKU định danh, tên sản phẩm.
- PII người nhận (tên, SĐT, địa chỉ), tracking number, COD/giá trị đơn/tiền cước, key ảnh/video, URL bằng chứng, nội dung ghi chú tự do (`delivery_note`, `internal_note`, `hold_reason`).
- Chỉ `GET /v1/warehouse-ops/fulfillment-sla-risks` trả `orderCode` + `parcelNo` sau khi kiểm tra quyền live `WAREHOUSE_MANAGER` tại kho và chỉ cho các dòng top-K đã vượt filter.

---

## 3. Quy tắc chốt nhãn offline, đánh giá & ngưỡng phát hành pilot

- **Watermark & lag (`W`, `L`):** Chỉ chốt nhãn khi `deadline_at + L <= W`, với `W` là watermark đối soát đủ cả bàn giao (`handed_over_at`) và hủy (`order_status_history` chuyển `CANCELLED`). Sàn pilot `L >= 24 giờ` (hoặc p99 độ trễ ghi nhận thực tế đo ở Phase 0 nếu lớn hơn).
- **Quy tắc nhãn:**
  - `handed_over_at` hợp lệ và không có hủy mâu thuẫn: `0` nếu `handed_over_at <= deadline_at`, `1` nếu `handed_over_at > deadline_at`.
  - Hủy có hiệu lực `<= deadline_at` trước khi bàn giao: `COMPETING_OUTCOME` (loại khỏi mẫu nhị phân, báo tỷ lệ riêng). Yêu cầu hủy `PENDING` chưa phải kết quả hủy.
  - Qua `deadline_at + L <= W` mà không có bàn giao đúng hạn trên nguồn đầy đủ (hoặc hủy sau hạn): `1` cho _missed recorded handover by deadline_ (không dùng cho mẫu thời lượng `EMPIRICAL_DURATION` nếu thiếu `handed_over_at`).
  - Thiếu bằng chứng / chưa qua watermark / timestamp đảo ngược: `CENSORED` / `INVALID` kèm reason riêng.
- **Ngân sách can thiệp & chống đếm trùng:** Mặc định `K = 10` kiện phân biệt / kho / ca làm việc (tới khi Phase 0 đo thực tế trên bản sao phân tích); đánh giá tuần tự theo ca và rà soát theo slot lịch của Manager (không dồn toàn bộ ngân sách cho tick đầu).
- **Khảo sát dữ liệu Phase 0:** Môi trường hiện tại không kết nối tới database production. Trước khi bật `serve` cho bất kỳ kho nào, cần chạy `tools/fulfillment-sla-risk/export.sql` trên bản sao phân tích được phép (hoặc thu thập shadow runs từ Phase 1–2 bằng `FULFILLMENT_SLA_RISK_MODE=shadow`), lập bảng thống kê theo `warehouse × stage × tuần` và nghiệm thu các gate trong `tools/fulfillment-sla-risk/evaluate.py`:
  - Tối thiểu `>= 100` kiện trễ và `>= 100` kiện đúng hạn trong tập test từng kho.
  - Cận dưới CI 95% của chênh lệch `precision@10` theo ca so với EDF `> 0`, `recall` không thấp hơn baseline, `median lead time >= 15 phút`.
  - Chỉ hiển thị `probability` (%) từ `CALIBRATED_LOGISTIC` khi Brier score tốt hơn prevalence và sai lệch tuyệt đối từng bin đã đăng ký (với `>= 30` kiện) `<= 0.10`. Khi chưa đạt, giữ `EMPIRICAL_DURATION` (`probability = null`) hoặc `shadow`.

---

## 4. Hợp đồng cấu hình & vận hành

- `FULFILLMENT_SLA_RISK_MODE`: `off` (mặc định) | `shadow` (chụp + chấm nội bộ, API công khai trả `DISABLED`) | `serve` (công khai cho `WAREHOUSE_MANAGER` đúng phân công trong phạm vi pilot).
- `FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES`: danh sách UUID kho phân tách dấu phẩy; **rỗng = không quét và không phục vụ kho nào** (fail-closed, kể cả khi DB còn snapshot cũ từ lần cấu hình trước).
- `FULFILLMENT_SLA_RISK_ALL_WAREHOUSES`: mặc định `false`; chỉ đặt `true` khi muốn mở tường minh toàn bộ kho platform đang active mà không liệt kê từng UUID.
- `FULFILLMENT_SLA_RISK_INTERVAL_MS`: chu kỳ tick worker (mặc định `300000` ms = 5 phút); mỗi tick xử lý toàn bộ kho trong phạm vi pilot và dọn/khôi phục các run `CAPTURED` quá lease qua ranh giới bucket.
- `FULFILLMENT_SLA_RISK_TTL_SECONDS`: TTL công bố trước khi chuyển `STALE` (mặc định `600` s = 10 phút).
- `FULFILLMENT_SLA_RISK_MAX_ACTIVE_PER_WAREHOUSE`: ngưỡng trần chụp mỗi kho (mặc định `5000`); vượt ngưỡng đánh dấu run `FAILED` (`COVERAGE_CAP_EXCEEDED`).
- `FULFILLMENT_SLA_RISK_RETENTION_DAYS`: thời gian giữ observation (mặc định `90` ngày).
- `FULFILLMENT_SLA_RISK_ARTIFACT_PATH` / `FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST`, `FULFILLMENT_SLA_RISK_BASELINE_PATH` / `FULFILLMENT_SLA_RISK_BASELINE_DIGEST`, cùng quyết định phát hành bắt buộc trong chế độ `serve` (`FULFILLMENT_SLA_RISK_RELEASE_DECISION_PATH` / `FULFILLMENT_SLA_RISK_RELEASE_DECISION_DIGEST` cho primary và `FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_PATH` / `FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_DIGEST` cho baseline): hỗ trợ phê duyệt theo 1 kho (`warehouseId`), danh sách nhiều kho (`warehouseIds`) hoặc toàn bộ kho trong phạm vi cấu hình (`"*"`, ví dụ bộ model đóng gói sẵn `infrastructure/models/uc166-logistic-v1.*`). Thiếu/lỗi cấu hình artifact hoặc thiếu release decision hợp lệ được cô lập hoàn toàn trong UC-166 (fallback sang baseline đã duyệt hoặc báo `MODEL_UNAVAILABLE`, không bao giờ phục vụ artifact chưa duyệt và không chặn worker nghiệp vụ / UC-104 khởi động).
- **Diễn giải từng kiện với Gemini (`POST /v1/warehouse-ops/fulfillment-sla-risks/:fulfillmentOrderId/explanation?warehouseId=…`):**
  - Tắt mặc định (`FULFILLMENT_SLA_RISK_EXPLANATION_ENABLED=false`). Các biến cấu hình tùy chọn: `DEMAND_FORECAST_API_KEY`, `FULFILLMENT_SLA_RISK_GEMINI_MODEL`, `FULFILLMENT_SLA_RISK_EXPLANATION_TIMEOUT_MS` (mặc định `8500` ms), `FULFILLMENT_SLA_RISK_EXPLANATION_DAILY_LIMIT` (mặc định `500`/ngày UTC, tách key quota Redis riêng `orca:ai:sla-risk-explanation:utc`).
  - Dùng cùng guard `WAREHOUSE_MANAGER`, `execution.read`, `WarehouseQueryScope`, RLS, `Cache-Control: private, no-store` và phạm vi top-50 như GET. Nhận `{ asOf, locale, regenerate? }`, không gửi PII/mã đơn/UUID sang Gemini, tắt toàn bộ search/grounding tools, xác thực output cấu trúc `{ candidateId, factIds, explanationTemplateId, recommendationCode, advicePattern? }`, short-circuit khi tắt tính năng hoặc không có dữ liệu sự kiện xác thực, gộp request đồng thời, cache tối đa tới `min(deadlineAt, validUntil)` và kiểm lại quyền/trạng thái kiện cả trước cache lẫn sau network I/O. Mọi lỗi cấu hình/quota/timeout/schema đều tự động fallback về mẫu định danh có sẵn.
- **Offline export (`tools/fulfillment-sla-risk/export.sql`):** cấp quyền cho login phân tích không đặc quyền bằng `GRANT orca_sla_risk_exporter TO <analytics_login>;`, chạy `psql "$REPLICA_EXPORT_URL" -X -v ON_ERROR_STOP=1 -v warehouse_id=<uuid> -v from_ts=... -v to_ts=... -v watermark_ts=... -v lag_hours=24 -v hmac_key=... -f tools/fulfillment-sla-risk/export.sql > export.csv`.
- **Kiểm thử tích hợp PostgreSQL thật:** chạy `ALLOCATION_TEST_SLA_RISK=1 node scripts/run-allocation-tests.mjs` (hoặc `node scripts/run-allocation-tests.mjs`).
