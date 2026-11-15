# Quy tắc triển khai AI trong ORCA

Áp dụng cho agent và người đóng góp khi sửa phần chuẩn bị dữ liệu, tích hợp model, job, API hoặc
màn hình sử dụng kết quả AI. Đọc cùng [AGENTS.md](../AGENTS.md) và
[CODE-CONVENTIONS.md](CODE-CONVENTIONS.md). Dùng use case trong Report 3 để xác định actor, dữ liệu
và hành vi được phép. Nếu các bản tài liệu dùng mã khác nhau, ghi rõ tên use case và nguồn đối chiếu.

## Vị trí code và trách nhiệm

| Vị trí                                        | Trách nhiệm                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `packages/shared`                             | Hợp đồng TypeScript giữa nghiệp vụ và provider, gồm kiểu input, output và trạng thái cần thiết.              |
| `packages/inventory` hoặc `packages/tracking` | Kiểm tra phạm vi dữ liệu, chuẩn bị đầu vào, chọn fallback và xử lý kết quả theo use case.                    |
| `packages/platform/src/lib/ai`                | Adapter gọi model. Chuyển đổi request, giới hạn thời gian và kích thước response, xác thực output.           |
| `apps/worker` hoặc `apps/api`                 | Cấu hình runtime và lắp ghép module NestJS. API của ORCA áp dụng auth, phạm vi và DTO trước khi trả dữ liệu. |

- Dùng port có kiểu cụ thể cho từng hành vi. Lắp provider từ composition root theo mẫu
  [`PackagingAi`](../packages/shared/src/lib/ports/packaging-ai.ts) và
  [`InventoryModule.withReceivingAssistance`](../packages/inventory/src/lib/inventory.module.ts).
  Giữ nguyên ranh giới Nx và dùng public exports của package.
- Ưu tiên chạy client trong backend hiện tại. Khi một model cần runtime riêng, giữ hợp đồng giữa
  ORCA và model rõ ràng để thay adapter mà không đổi truy vấn hoặc luồng nghiệp vụ.

## Đọc dữ liệu và gọi model

- Chỉ backend ORCA giữ thông tin kết nối PostgreSQL. Dùng truy vấn Prisma có tham số hoặc read model
  đã review. Ràng buộc seller, SKU, quyền và kho lấy từ principal hoặc job nội bộ đáng tin cậy.
  Dùng context giao dịch ORCA và quyền tối thiểu cho từng job. Model không được chọn scope, nhận
  credential DB hoặc sinh SQL để backend thực thi. Nếu model cần chọn thao tác đọc, cung cấp hàm đọc
  theo danh sách cho phép và kiểm tra lại quyền trên từng lần gọi.
- Chỉ gửi các trường mà use case cần. Dự báo nhu cầu gửi ngày và lượng bán tổng hợp. Chấm SLA gửi
  đặc trưng vận hành đã chọn như tiến độ, thời gian còn lại và tải kho. Loại thông tin người nhận,
  địa chỉ, tài chính, định danh nội bộ và dữ liệu nhạy cảm khỏi request nếu hợp đồng không cần chúng.
- Hoàn tất giao dịch đọc trước khi gọi HTTP. Chọn endpoint và model từ cấu hình server, xác thực
  HTTPS, chặn redirect, giới hạn timeout và kích thước response. Mọi response là dữ liệu ngoài
  hệ thống và phải được validate trước khi trả hoặc lưu. Chỉ log metadata an toàn như phiên bản
  model, thời gian xử lý và mã kết quả. Giữ giới hạn tần suất và retry phù hợp với use case.

## Dự đoán, fallback và kiểm chứng

- Mỗi tính năng có công tắc bật riêng, mặc định tắt. Phân biệt thiếu dữ liệu, model tắt và provider
  lỗi với kết quả hợp lệ. Lỗi DB hoặc lỗi lập trình phải được quan sát và báo theo quy ước của repo.
- Với forecast, giữ `FORMULA_30D` là baseline. So sai số trên cùng tập dữ liệu kiểm tra theo thời gian
  trước khi chọn model làm nguồn chính. Với SLA, kiểm chứng bằng hạn áp dụng tại thời điểm xử lý và
  giờ bàn giao thực tế trước khi diễn giải score thành xác suất.
- Kết quả AI là tư vấn. Quyết định tạo ASN, thay đổi tồn kho, duyệt nghiệp vụ hoặc ưu tiên xử lý
  đi qua người có quyền và luồng nghiệp vụ hiện hành. Cảnh báo SLA quá hạn tiếp tục chạy độc lập.
- Test phải bao phủ contract HTTP, dữ liệu lỗi, fallback và cách ly seller/kho. Dùng dữ liệu giả và
  DB dùng một lần. Ghi rõ kết quả nào đến từ model giả lập, model thật hoặc chưa được xác minh.
