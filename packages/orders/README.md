# @smartchain/orders

Nx tags: `type:feature`, `scope:orders`

Tiếp nhận đơn bất đồng bộ qua API, nhập hàng loạt bằng Excel, kiểm tra payload, chuẩn hoá địa chỉ, cưỡng chế idempotency. Ánh xạ FE-22 → FE-24.

Sprint 3 triển khai API key order intake, dedup bền, outbox → q.order.normalize và
địa chỉ PROVINCE/WARD. Manual/Excel/Google Sheets chưa triển khai trong sprint này.
Contract/schema và hướng dẫn kiểm thử: [bàn giao Sprint 3](../../docs/SPRINT-3-ORDERS-HANDOFF.md).

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Sprint 4: seller intake và payment breakdown

Manual/Excel/Google Sheets/storefront dùng chung pipeline và RLS. Snapshot giảm giá, tiền hàng đã trả và phí ship đã trả được tách riêng; xem [bàn giao thanh toán](../../docs/SPRINT4_PAYMENT_BREAKDOWN_REVIEW.md). Payload cũ được hỗ trợ với breakdown chưa biết, không backfill tiền cọc giả.

Đơn mới lưu snapshot tên/SKU bất biến; Excel hiển thị mức tiền cần sửa và nhận diện đơn đã tồn tại ở preview/confirm. Migration, kiểm thử và giới hạn đơn cũ: [bàn giao snapshot và Excel](../../docs/SPRINT4_IDENTITY_IMPORT_REVIEW.md).

Mẫu Excel hiện sẵn 12 cột A–L, dùng nhãn “Mã đơn của shop”. Ba cột nâng cao M/O/P được thu gọn bằng outline; N (chính sách phí ship tự suy ra) và Q (tham chiếu chống trùng) luôn ẩn khi mở nhóm. Không xóa các cột này khỏi file. Giá theo SKU được shop khai báo trong sheet San pham, không ghi vào danh mục. Tiêu đề của các phiên bản mẫu cũ vẫn được hỗ trợ.

Ba cột kết quả R–T tự tính tổng khách phải thanh toán, đã trả (gồm phí ship đã trả) và còn thu khi giao. Chỉ dòng đầu mỗi mã đơn hiện kết quả; mã trống là đơn một sản phẩm độc lập. Công thức hỗ trợ giá theo SKU và báo kiểm tra khi thiếu giá hoặc thanh toán không hợp lệ. U–W là helper ẩn. Importer chỉ chấp nhận đúng tiêu đề phần kết quả/helper, bỏ qua toàn bộ giá trị/công thức của chúng và tính lại bằng dữ liệu đầu vào; mẫu 17 cột cũ vẫn được hỗ trợ.
