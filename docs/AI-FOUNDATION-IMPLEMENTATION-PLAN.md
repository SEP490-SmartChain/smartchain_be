# Kế hoạch triển khai base AI cho ORCA

**Trạng thái:** Đã chốt trong chat ngày 11/11/2026. **Phạm vi đầu tiên:** forecast nội bộ cho một SKU và
một vùng. Đối chiếu use case _Forecast Demand with a Time-Series Model_ trong Table 3 của Report 3
(UC-155). Ma trận truy vết trong repo vẫn dùng UC-164 cho cùng tính năng.

## Mục tiêu và phạm vi

ORCA Worker nhận một job nội bộ, đọc lịch sử bán đã tổng hợp từ PostgreSQL, gọi API model bằng
TypeScript và trả kết quả có kiểu cho caller nội bộ. Dùng repo `smartchain_be`, NestJS, Prisma và
BullMQ hiện tại. Quy tắc chung nằm trong [AI-IMPLEMENTATION-RULES.md](AI-IMPLEMENTATION-RULES.md).

Bản này có đường chạy một lần qua job nội bộ và bài kiểm thử với PostgreSQL dùng một lần. Phạm vi
các bước sau gồm chọn nhà cung cấp nếu cần adapter riêng, đánh giá độ chính xác, lên lịch tự động,
lưu kết quả theo vùng, API/UI cho Seller Owner và dự đoán SLA. Triển khai các bước đó theo kế hoạch
riêng. `FORMULA_30D` tiếp tục là luồng nghiệp vụ hiện hành trong giai đoạn pilot.

## Hành vi hiện tại đã xác minh

- `SalesVelocityService` và `orca_replenishment_sales` dùng kiện SALES đã bàn giao, tổng theo tỉnh
  đích trong tối đa 30 ngày. Mapping tỉnh sang vùng lấy từ cấu hình replenishment.
  [Service](../packages/inventory/src/lib/services/sales-velocity.service.ts) ·
  [Read model](../packages/db/prisma/migrations/20261030090000_allocation_sales_velocity/migration.sql)
- `PackagingAi` và `InventoryModule.withReceivingAssistance` là mẫu dependency injection giữa
  `inventory`, `shared` và `platform`. Packaging có cấu hình và luồng Claude riêng.
  [Hợp đồng hiện tại](../packages/shared/src/lib/ports/packaging-ai.ts) ·
  [InventoryModule](../packages/inventory/src/lib/inventory.module.ts)
- `Forecast` hiện lưu theo `warehouseId`. Pilot trả kết quả theo vùng về caller, nên không dùng
  warehouse ID giả hoặc thay schema bảng `forecasts`.
  [Prisma schema](../packages/db/prisma/schema.prisma)

## Luồng và hợp đồng

1. Worker đăng ký queue nội bộ `q.ai.demand-forecast`, job `predict-demand`, mỗi job xử lý một cặp
   SKU và vùng. Payload tin cậy do caller nội bộ tạo gồm `tenantId`, `productId`, `region` và
   `forecastStartDate` (`YYYY-MM-DD`, ngày đầu kỳ dự báo). Worker xác thực payload, chỉ chấp nhận
   `NORTH`, `CENTRAL`, `SOUTH`, UUID hợp lệ và ngày không vượt quá ngày hiện tại tại Việt Nam. Chỉ có consumer nội bộ và cách chạy thử
   trên môi trường dùng một lần. Mỗi lần thực thi chỉ gọi model một lần. Cấu hình job không tự retry,
   giới hạn giữ job hoàn tất/lỗi và không dùng kết quả để thực hiện tác vụ nghiệp vụ.
2. `DemandForecastService` đọc PostgreSQL bằng Prisma dưới `withSystemJobContext('demand_forecast',
'inventory.read', …, { jobId, tenantId })`. Migration thêm một hàm đọc tổng lượng theo ngày
   và tỉnh đích cho một seller và SKU. Hàm giới hạn cửa sổ tối đa 180 ngày và trả đúng ba trường
   `date`, `provinceCode`, `units`. Hành vi chọn kiện theo baseline hiện có. Tính ngày theo
   `Asia/Ho_Chi_Minh`. Dùng khoảng nửa mở, loại ngày `forecastStartDate` và mọi dữ liệu về sau.
   Hàm xác minh worker principal `orca_worker_app`, job ID, action, context SYSTEM với actor user
   rỗng, seller đang hoạt động và SKU thuộc seller. Chỉ cấp EXECUTE cho worker role, không thêm
   quyền bảng rộng.
3. Inventory dùng mapping tỉnh/vùng hiện hành để chuẩn hóa 90 ngày lịch sử trước kỳ dự báo. Tìm
   dấu vết bán theo SKU và vùng từ ngày đầu cửa sổ 90 ngày trở về trước trong khoảng tối đa 180 ngày.
   Chỉ điền `0` cho ngày không có kiện bàn giao trong cửa sổ đủ điều kiện, ghi nhận đây là lượng
   bán đã bàn giao quan sát được. Thiếu dấu vết đủ xa, thiếu giao dịch trong cửa sổ hoặc tỉnh có
   giao dịch chưa map thì trả `INSUFFICIENT_DATA`. Hoàn tất giao dịch đọc trước khi gọi HTTP.
4. Port `DemandForecastModel` nhận `history: { date: string; units: number }[]` và `horizonDays: 30`.
   Adapter gửi `POST` tới endpoint do server cấu hình. JSON chỉ gồm `history` và `horizonDays`.
   Response `{ modelVersion, forecast: [{ date, units }] }` phải có đúng 30 ngày liên tiếp, bắt
   đầu ngay sau ngày cuối của `history`, số lượng hữu hạn không âm và version khớp cấu hình.
   Adapter dùng HTTPS, Bearer token, tắt redirect, timeout mặc định 10 giây, giới hạn response
   32 KiB và không tự retry. Chỉ bật với endpoint đã được duyệt để nhận dữ liệu bán tổng hợp.
5. Job trả `PREDICTED` kèm `modelVersion` và 30 điểm dự báo, hoặc `DISABLED`, `INSUFFICIENT_DATA`,
   `PROVIDER_UNAVAILABLE` với `fallback: 'FORMULA_30D'`. Fallback là tín hiệu để consumer tiếp tục
   dùng baseline hiện hành. Pilot không dựng số baseline giả. Lỗi DB hoặc lỗi ngoài contract
   provider đi theo luồng lỗi của worker. Log chỉ gồm metadata vận hành an toàn.

Worker đọc `DEMAND_FORECAST_ENABLED` mặc định `false`. Khi bật cần `DEMAND_FORECAST_ENDPOINT`,
`DEMAND_FORECAST_API_KEY`, `DEMAND_FORECAST_MODEL_ID` và có thể đặt `DEMAND_FORECAST_TIMEOUT_MS`
trong khoảng 1–30 giây. Khi tắt, job trả `DISABLED` trước khi đọc dữ liệu hoặc gọi provider.
Endpoint phải thực hiện hợp đồng HTTP ở trên. Chưa chọn SaaS cụ thể hay có bằng chứng về độ chính
xác của một model thật. Test tích hợp dùng provider giả lập và không phụ thuộc credential thật.

## Owner và danh sách file dự kiến

Codex Master sở hữu hợp đồng, wiring, migration và tích hợp. DeepSeek nhận từng work order code
hoặc test với đúng file đích. Codex Quality Reviewer xem diff thực tế trước bàn giao.

| Phạm vi                  | File dự kiến                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared port              | `packages/shared/src/lib/ports/demand-forecast.port.ts`, `packages/shared/src/index.ts`                                                                                                                                                                                                                                                                                                                                                       |
| Adapter HTTP và module   | `packages/platform/src/lib/ai/forecast/demand-forecast.provider.ts`, `packages/platform/src/lib/ai/forecast/demand-forecast-provider.module.ts`, `packages/platform/src/index.ts`                                                                                                                                                                                                                                                             |
| Đọc dữ liệu và xử lý job | `packages/inventory/src/lib/services/demand-forecast.service.ts`, `packages/inventory/src/lib/domain/replenishment-province-regions.ts`, `packages/inventory/src/lib/services/sales-velocity.service.ts`, `packages/inventory/src/lib/demand-forecast-worker.module.ts`, `packages/inventory/src/index.ts`                                                                                                                                    |
| Migration chỉ đọc        | `packages/db/prisma/migrations/20261111090000_demand_forecast_history/migration.sql`                                                                                                                                                                                                                                                                                                                                                          |
| Worker và cấu hình mẫu   | `apps/worker/src/app/worker.module.ts`, `apps/worker/src/app/environment.schema.ts`, `.env.example`, `apps/worker/README.md`                                                                                                                                                                                                                                                                                                                  |
| Tests và runner          | `packages/platform/src/lib/ai/forecast/demand-forecast.provider.spec.ts`, `packages/inventory/src/lib/services/demand-forecast.service.spec.ts`, `packages/inventory/src/lib/demand-forecast-worker.module.spec.ts`, `packages/inventory/src/lib/services/demand-forecast.integration.spec.ts`, `apps/worker/src/app/demand-forecast-wiring.spec.ts`, `apps/worker/src/app/environment.schema.spec.ts`, `scripts/run-replenishment-tests.mjs` |

Phần dùng chung mapping tỉnh chỉ tách logic cần tái sử dụng và giữ hành vi hiện có của baseline.
`apps/worker` lắp module inventory với provider platform qua port `shared`. Inventory và tracking
không thêm dependency trực tiếp vào platform.

## Tiêu chí nghiệm thu và kiểm thử

| Tiêu chí                                                           | Bằng chứng dự kiến                                                                                                                                                                     |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Đọc được lịch sử thực từ PostgreSQL dùng một lần qua worker role.  | Fixture hai seller với SKU và vùng khác nhau, kiện SALES và kiện bị loại, ngày sát nửa đêm Việt Nam. Kiểm tra cách ly seller, từ chối role/job sai và không đọc dữ liệu sau ngày chốt. |
| Job đủ dữ liệu gọi model với payload tối thiểu và nhận đủ 30 ngày. | Test module worker gọi processor theo tên job. Test adapter xác nhận request và từ chối response sai version, sai ngày, âm, quá lớn, redirect, timeout và lỗi provider.                |
| Tắt hoặc thiếu dữ liệu không gọi provider.                         | Unit/integration test kiểm tra số lần gọi, status rõ ràng và không sinh dự đoán. DB lỗi không bị đổi thành fallback im lặng.                                                           |
| Tích hợp không làm thay đổi nghiệp vụ hiện tại.                    | Chạy lại integration replenishment, unit packaging, build và kiểm tra Nx boundaries. Kết quả job không ghi tồn kho, ASN, ledger hoặc `forecasts`.                                      |

```sh
npm exec nx -- run-many -t test -p platform inventory worker --runInBand
node scripts/run-replenishment-tests.mjs
npm run db:validate
npm run check:local
git diff --check
```

Runner replenishment sẽ chạy cả suite forecast mới và suite baseline cũ trên PostgreSQL tạm.
Kiểm tra Redis delivery và provider thật cần bằng chứng riêng nếu được đưa vào phạm vi triển khai.

## Tương thích, rủi ro và rollback

- Migration chỉ thêm hàm đọc với grant hẹp, dùng transaction và `lock_timeout`. Kiểm tra tên
  migration chưa xung đột trước khi áp dụng patch. Chạy trên DB tạm, không đụng DB dự án.
- Lịch sử cũ hoặc mapping tỉnh chưa đủ có thể làm nhiều SKU rơi vào baseline. Fixture tổng hợp chỉ
  kiểm chứng tích hợp. Muốn đưa forecast vào quyết định nhập hàng cần backtest theo thời gian.
- Tắt `DEMAND_FORECAST_ENABLED` để chặn truy vấn và egress của pilot. Sau khi loại consumer, có thể
  thu hồi grant hoặc bỏ hàm đọc bằng migration bổ sung nếu cần. Không sửa hoặc rollback migration cũ.
- `DEMAND_FORECAST_API_KEY` chỉ đi qua cấu hình server và header của endpoint được duyệt. Không
  ghi request, raw response, URL chứa thông tin xác thực hoặc payload đầu vào vào log.

## Bằng chứng triển khai ngày 11/11/2026

- `node scripts/run-replenishment-tests.mjs` qua 2 suite và 4 test trên PostgreSQL Docker dùng một
  lần. Xác nhận ngày Việt Nam, scope seller, từ chối sai role/job hoặc seller bị đình chỉ và
  không ghi bản ghi forecast. Runner tạo role test trước khi chạy chuỗi migration hiện có.
- `NX_DAEMON=false NX_ISOLATE_PLUGINS=false CHECK_LOCAL_PARALLEL=3 npm run check:local` qua
  lint/build/runtime-check cho 20 project và test cho 19 project. Lượt đầu trong sandbox gặp
  `listen EPERM` ở suite HTTP. Lượt chạy lại với quyền loopback qua 65 suite và 2.142 test API.
  Nx tái sử dụng cache cho 17 trong 19 test target ở lượt chạy lại.
- `npm run db:validate` với URL cấu hình giả và `git diff --check` đều qua. Nest smoke test xác nhận
  provider thật của ứng dụng được inject qua port và module gọi có thể inject queue đã export.
- Codex reviewer độc lập đã kiểm tra diff. Hai vấn đề được sửa là ngày dự báo trong tương lai và
  seller bị đình chỉ. Model dùng giả lập trong kiểm thử. Giao nhận qua Redis thật và độ chính xác
  của model thật chưa được xác minh.
