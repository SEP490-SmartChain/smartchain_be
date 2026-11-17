# Hoàn thiện dự báo nhu cầu AI — kế hoạch review

Ngày: 16/11/2026. Trạng thái: **ĐỀ XUẤT, chờ người dùng review**.
Nhánh hai repo: `feat/ai-demand-forecast`. BE base `dfdb4fc`, FE base `d4363ef`.

## 0. Trạng thái hiện thực (16/11/2026)

Phần dưới là kế hoạch gốc; bảng này ghi khác biệt của bản hiện thực trên nhánh để review.

| Hạng mục         | Đã hiện thực                                                                                                   | Còn mở so với kế hoạch                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| API              | `POST /v1/inventory/demand-forecasts`, `GET` danh sách 100 run, `GET /:jobId`, `POST /:jobId/retry`            | Idempotency key, phân trang cursor                           |
| Trạng thái       | QUEUED, RUNNING, PREDICTED, DISABLED, INSUFFICIENT_DATA, PROVIDER_UNAVAILABLE, FAILED                          | Chưa đổi sang SUCCEEDED/FALLBACK + mã lý do                  |
| Quota            | 20 tổ hợp SKU/vùng mỗi seller/ngày; tối đa 3 lần gọi model mỗi tổ hợp (kể cả retry)                            | Quota toàn hệ thống                                          |
| Job treo         | RUNNING quá 10 phút được đọc là FAILED (không ghi); seller chủ động retry với job id mới                       | Sweeper định kỳ trong worker                                 |
| Enqueue bền vững | Ghi run rồi enqueue với `jobId` = run id; GET/POST sửa job Redis bị mất hoặc fail trước claim                  | Outbox                                                       |
| State machine    | Trigger `orca_demand_forecast_run_transition` chặn chuyển trạng thái sai cho mọi principal                     | —                                                            |
| Action/RLS       | Dùng action `inventory.read` + gate SELLER_OWNER trong RLS                                                     | Action riêng cho thao tác tạo run (cần IAM + products RLS)   |
| Truy vết / actor | UC-164 theo ORCA-SRS-TRACEABILITY; chưa lưu `requestedBy`                                                      | Đối chiếu UC-155 trong Report3, thêm `requestedBy`           |
| FE               | Trang `/inventory/forecast`, biểu đồ, polling, lịch sử, nút chạy lại                                           | Luồng chuyển sang form ASN                                   |
| Provider         | `DEMAND_FORECAST_PROVIDER=http` (hợp đồng ORCA) hoặc `gemini` (`generateContent`, JSON schema, cùng validator) | Gemini chỉ để demo; chưa có model chuỗi thời gian + backtest |

## 1. Kết quả cần bàn giao

Seller Owner chọn SKU và Bắc/Trung/Nam, yêu cầu dự báo, theo dõi xử lý,
xem lịch sử bán và dự báo 30 ngày trên biểu đồ, so với công thức hiện hành,
rồi chủ động chuyển sang form ASN để xem và xác nhận kế hoạch nhập hàng.
Refresh trang vẫn xem được kết quả. AI tắt/lỗi không chặn luồng nghiệp vụ hiện có.

Phạm vi này chỉ là demand forecast; không bao gồm OCR bao bì, chatbot hoặc dự đoán SLA.
Traceability hiện dùng UC-164; kế hoạch foundation ghi Report3 Table 3 là UC-155.
Trước implementation phải đối chiếu trực tiếp Report3 và decision log để chốt mã,
actor và acceptance theo tên use case, không tự sửa mapping theo slide.

## 2. Phần đã có và còn thiếu

| Phần        | Hiện trạng                                                                     | Công việc còn lại                                                        |
| ----------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Dữ liệu     | Service đọc lịch sử theo tenant/SKU/vùng, chuẩn hóa 90 ngày, lookback 180 ngày | Kiểm tra độ phủ, mapping tỉnh và chất lượng dữ liệu thực                 |
| Model       | Port và HTTP adapter validate 30 điểm, version, timeout và response size       | Chọn, kết nối và đánh giá model thật                                     |
| Queue       | Worker `q.ai.demand-forecast` đã được lắp vào ứng dụng                         | Producer từ API, lưu trạng thái bền vững, xử lý job trùng và job bị treo |
| Persistence | Bảng Forecast hiện theo warehouse                                              | Thiết kế lưu run/result theo vùng, migration/RLS và indexes phù hợp      |
| Baseline    | Có FORMULA_30D và UI gợi ý bổ sung hàng                                        | Tính cùng cutoff/phạm vi, trình bày nguồn và chênh lệch đúng nghĩa       |
| Frontend    | Có RunningLowCard và AsnAllocationSuggestion                                   | Trang forecast, biểu đồ, polling, lịch sử và luồng chuyển ASN            |

## 3. Những quyết định để review

- Actor đầu tiên: TENANT SELLER_OWNER, chỉ dữ liệu seller của chính mình.
  Role khác deny; capability mới phải được chốt với API/action catalog.
- Chạy theo yêu cầu trước; không đưa lịch tự động vào bản đầu. Có thể bổ sung scheduler
  sau nghiệm thu, dùng lại producer và giới hạn chi phí.
- Dự báo 30 ngày theo ngày Việt Nam, cutoff do server xác định. API người dùng không nhận
  tùy ý ngày tương lai; backtest là công cụ nội bộ riêng.
- Provider thật là quyết định còn mở: khảo sát model time-series phù hợp contract,
  so sánh chi phí, license, quyền gửi dữ liệu, deployment và chất lượng rồi chốt adapter.
  Không dùng Claude OCR làm model forecast; không coi HTTP stub là nghiệm thu AI thật.
- Dùng bảng run/result theo vùng riêng là phương án đề xuất để không phá Forecast theo kho.
  Chốt sau khi đọc toàn schema, migration và các consumer hiện có.
- Không suy nhu cầu miền Bắc thành số lượng nhập kho Hà Nội. Phải có quy tắc vùng/kho,
  tồn khả dụng, hàng đang về và tránh cộng trùng mới đưa ra số lượng gợi ý nhập.
  Tái sử dụng quy tắc replenishment hiện hành; ghi rõ công thức và nguồn mỗi đầu vào.

## 4. Thiết kế backend đề xuất

### API và lưu trữ

Tên route dưới đây là dự thảo để review, chưa phải API đã tồn tại:

- `POST /v1/inventory/demand-forecasts`: SKU, region, idempotency key; tenant từ principal.
  Trả 202 cùng runId và trạng thái đã được ghi bền vững.
- `GET /v1/inventory/demand-forecasts`: danh sách phân trang theo SKU/vùng.
- `GET /v1/inventory/demand-forecasts/:id`: trạng thái, lịch sử, kết quả và baseline.
- Dùng options SKU/kho có scope hiện có; chỉ thêm endpoint khi contract hiện tại chưa đủ.

Run lưu seller, SKU, region, cutoff, requestedBy, timestamps, data/model version,
trạng thái và mã lý do; result lưu 30 điểm, baseline cùng phạm vi và metadata chất lượng.
Không lưu credential/raw provider response. Thiết kế retention và index phục vụ danh sách.
Trạng thái: QUEUED, RUNNING, SUCCEEDED, FALLBACK, FAILED; lý do fallback tách DISABLED,
INSUFFICIENT_DATA, PROVIDER_UNAVAILABLE. DB/programming errors phải là lỗi quan sát được.

RLS kiểm tenant ở mọi read/write; worker principal có grant hẹp và kiểm seller còn active.
Idempotency/unique constraint chống submit trùng; cùng key khác payload trả conflict.
Ghi run và enqueue bằng outbox hiện có hoặc cơ chế durable đã được repo chấp thuận.
Consumer idempotent, có cách phục hồi job treo sau restart; không tự retry provider gây phí
khi chưa biết outcome. Quota theo seller và toàn hệ thống, concurrency và timeout hữu hạn.

### Dữ liệu và model

Giữ dữ liệu gửi model tối thiểu: ngày và lượng bán tổng hợp, không có PII/credential DB.
Hoàn tất transaction đọc trước HTTP. Phân biệt ngày không bán với dữ liệu thiếu;
lịch sử kiện đã bàn giao chỉ đo doanh số quan sát, có thể bị ảnh hưởng bởi hết hàng.
Không quảng cáo seasonality năm chỉ từ 90 ngày dữ liệu. Không dựng confidence giả;
khoảng dự báo chỉ hiển thị khi provider trả và đã kiểm chứng.

Backtest chia theo thời gian, không rò dữ liệu tương lai; so MAE/WAPE với FORMULA_30D
trên cùng SKU/vùng/cutoff, xử lý mẫu toàn số 0. Báo cáo số mẫu, sai số và hạn chế.
Chốt tiêu chí chấp nhận sau khảo sát dữ liệu; nếu model không tốt hơn baseline,
giữ baseline làm nguồn khuyến nghị và hiển thị forecast dưới nhãn thử nghiệm.

## 5. Màn hình để người dùng kiểm tra

Đề xuất route `/inventory/forecast`, mục Dự báo nhu cầu trong khu vực tồn kho của Owner.
Logic đặt trong feature inventory, page chỉ lắp ghép. Dùng design system hiện có,
Archivo, token, Common components, apiClient và i18n vi/en.

1. Bộ lọc SKU và vùng, nút Chạy dự báo; hiện thời điểm dữ liệu cập nhật.
2. Tóm tắt tổng dự báo 30 ngày, baseline 30 ngày và chênh lệch, có nhãn nguồn.
3. Biểu đồ lịch sử 90 ngày + 30 ngày dự báo; ranh giới ngày dự báo rõ ràng.
   Có bảng ngày/số lượng để đọc trên mobile và bằng bàn phím.
4. Lịch sử lần chạy, trạng thái và chi tiết kết quả; polling dừng khi terminal,
   đổi bộ lọc hoặc unmount, không để response cũ ghi đè SKU mới.
5. Khối gợi ý bổ sung hàng giải thích tồn/đang về/công thức; nút Lập ASN mở form
   chưa lưu. Owner chọn kho hợp lệ và xác nhận theo luồng ASN hiện hành.

Thiết kế đủ loading, empty, queued/running, AI tắt, thiếu lịch sử, provider lỗi,
quota hết, result cũ và 403. Phân biệt chưa có dữ liệu với nhu cầu bằng 0.
Đổi session/scope phải xóa cache cũ. Menu, direct route và action dùng cùng policy.

## 6. Thứ tự triển khai và điểm nghiệm thu

| Bước             | Bàn giao                                                            | Điều kiện qua                                                          |
| ---------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1. Chốt contract | Đối chiếu SRS, provider, schema, DTO, quyền, công thức và wireframe | Người dùng review được các quyết định, không còn ambiguity vùng/kho    |
| 2. BE hoàn chỉnh | Migration/RLS, API, producer, worker persistence, quota và recovery | API thật tạo run, job chạy qua Redis, refresh đọc được kết quả         |
| 3. Model thật    | Adapter cấu hình được và báo cáo backtest                           | Request/response thật có version, phân biệt rõ fixture và dữ liệu thực |
| 4. FE            | Trang, biểu đồ, trạng thái, lịch sử, liên kết ASN                   | Owner dùng được end-to-end trên desktop/mobile                         |
| 5. Nghiệm thu    | Test, bằng chứng UI/API và hướng dẫn chạy                           | Các scenario dưới đây đạt; mọi giới hạn còn lại được ghi rõ            |

## 7. Checklist người dùng tự nghiệm thu

- [ ] Owner chọn SKU/vùng đủ lịch sử, nhấn chạy, nhận kết quả từ model thật và biểu đồ đủ 30 ngày.
- [ ] Reload vẫn thấy cùng run/result; hai lần click không tạo hai lần tính phí ngoài ý muốn.
- [ ] Đổi SKU/vùng hiển thị đúng dữ liệu; seller khác không đọc được run bằng URL/ID.
- [ ] Baseline và AI cùng cutoff/phạm vi; UI không gọi chênh lệch hai dự báo là độ chính xác.
- [ ] Thiếu lịch sử, tắt AI, timeout, quota hết đều có giải thích và baseline khi đủ điều kiện.
- [ ] Restart worker/Redis gián đoạn có trạng thái phục hồi, không treo vô hạn hoặc giả thành công.
- [ ] Seller Staff và platform roles không được quyền mới ngoài contract.
- [ ] Bấm Lập ASN chỉ mở draft; chưa xác nhận không có ASN/stock/ledger side effect.
- [ ] Mobile, bàn phím, vi/en, 401/403 và dữ liệu cũ đều xử lý đúng.

Kiểm thử DB dùng một lần cho RLS, unique/concurrency, migration và worker;
contract tests cho provider; E2E API/UI thật qua Redis. Fixture chỉ nằm trong môi trường test.
Chạy BE `npm run check:local`, DB validate/generate khi schema đổi; FE typecheck,
lint, format, test và build theo AGENTS. Ghi rõ kiểm thử nào dùng model thật.

## 8. Phát hành

Mặc định flag tắt; cấu hình endpoint/key/model ở server. Triển khai migration tương thích,
BE/worker trước FE, rồi bật pilot cho seller được chọn. Theo dõi latency, failure, quota,
chi phí và sai số. Tắt flag để ngừng suy luận mới khi cần; giữ kết quả lịch sử có nhãn
và baseline hoạt động. Không apply migration vào DB thật trong bước lập kế hoạch này.

Kế hoạch chưa chọn nhà cung cấp hoặc cam kết model chính xác hơn baseline.
Các điểm cần người dùng review chính: Owner-only, chạy theo yêu cầu, UI đề xuất,
luồng ASN có xác nhận, và bước chọn/đánh giá provider trước nghiệm thu cuối.
