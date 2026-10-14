# Sprint 4 — tạo đơn thủ công và nhập Excel

Nhánh BE: `feat/SS-1168-manual-order-import`; PR #120 vào `develop`.
Phạm vi chính: UC-66/67, tạo đơn thủ công, Excel preview/xác nhận, danh sách/chi tiết,
thanh toán khai báo và snapshot sản phẩm. Mã UC theo baseline ORCA trong traceability;
bản report tại máy chưa được xác nhận độc lập là bản đã duyệt.

## API và quyền

Các đường dẫn có tiền tố `/api/v1/orders`:

- `GET /`, `GET /:id`: Seller Owner/Staff, chỉ shop hiện tại; Staff không nhận tiền hoặc thông tin người nhận.
- `POST /`: Seller Owner, `X-Idempotency-Key` bắt buộc; HTTP 202/RECEIVED là tiếp nhận, chưa phải phân bổ/giao hàng.
- `GET /import-template`, `GET /locations`: Seller Owner; mẫu có sản phẩm của shop và danh mục địa chỉ từ API ngoài.
- `POST /import-preview`: kiểm tra và nhận diện đơn đã tồn tại, không ghi đơn.
- `POST /import`: xác nhận, nhận hoặc từ chối nguyên một đơn; tối đa 100 dòng sản phẩm, XLSX 1 MiB.

API tiếp nhận công khai và `/entry`, `/entry-options`, `/sheet-template` giữ trong pipeline
chung để PR tích hợp dùng lại. Chúng không yêu cầu n8n chạy khi seller tạo đơn hoặc nhập Excel.

## Quy tắc seller

- Excel: mỗi dòng một sản phẩm; lặp cùng mã đơn của shop để gộp nhiều dòng. Nhập người nhận,
  địa chỉ, giảm giá và các khoản đã trả ở dòng đầu; dòng tiếp theo để trống thông tin chung.
- Giá bán giữ nguyên khi khách đặt cọc. Tổng thanh toán = tiền hàng − giảm giá + phí giao hàng
  thu khách; còn thu khi giao = tổng thanh toán − tiền hàng/ship đã trả.
- Backend tính lại từ các input, không tin công thức hoặc tổng trong workbook. Tiền VND nguyên,
  không âm; giảm giá/trả trước không vượt khoản tương ứng.
- Retry cùng tham chiếu và nội dung trả ID cũ/Đơn đã tồn tại; đổi nội dung cùng tham chiếu là conflict.
- Snapshot tên/SKU được đọc từ catalog đúng shop và ghi cùng transaction tạo đơn. Đơn cũ không có
  snapshot dùng catalog hiện tại với chú thích, không backfill lịch sử giả.
- Form/Excel không yêu cầu seller nhập UUID, JSON, mã phường hoặc chọn kho/hãng.

## Nguồn địa chỉ ngoài

Backend gọi [Province Open API v2](https://provinces.open-api.vn/api/v2/redoc), kiểm tra
cấu trúc/mã/quan hệ, chuẩn hóa mã tỉnh/phường thành chuỗi 2/5 chữ số. Cache RAM 24 giờ;
nguồn lỗi chỉ dùng bản thành công gần nhất tối đa 7 ngày, hết hạn/chưa có cache trả lỗi retry.
Sau restart lần gọi đầu cần Internet. Không gửi thông tin người nhận hay credential ra API này.

Form, Excel, channel và worker chuẩn hóa dùng cùng nguồn. Worker gọi ngoài transaction,
retry lỗi mạng thay vì đánh dấu đơn sai địa chỉ. Chi tiết đơn vẫn mở được khi nguồn lỗi,
có thể dùng tên từ bảng legacy. Giữ bảng `admin_divisions` cho lịch sử, không xóa dữ liệu DB.
File JSON toàn quốc và script seed cũ đã gỡ; không cần seed địa chỉ cho luồng mới.
Mã riêng hãng vận chuyển vẫn cần mapping, không dùng mã hành chính làm mã hãng một cách ngầm định.

## Migration và tương thích develop

Giữ nguyên các migration đã có trên develop, gồm `20261014110000_restore_order_intake_resource_scopes`.
Prototype `20261008010000` không còn trong lịch triển khai; bản gốc giữ nguyên byte ở
[prisma/retired](../packages/db/prisma/retired/README.md) để kiểm thử nâng cấp và tra lịch sử.
Bridge `20261014105900` chỉ xử lý bản prototype có bằng chứng trong Prisma history trước khi
migration develop khôi phục scope; DB mới/develop hiện tại là no-op. Không sửa lịch sử migration tự động.

Các migration còn lại của PR: `20261008011000` (outbox evidence helper, không mở quyền đọc bảng kho cho worker),
`20261009010000` (payment breakdown), `20261011010000` (snapshot tên/SKU), và bridge trên.
Triển khai theo quy trình migration hiện có, generate client và build/restart API/worker.
Không reset DB hoặc backfill các khoản thanh toán/identity không có bằng chứng.

## Tách PR tích hợp

n8n WF-01/WF-02, Google Sheets mapping và website mẫu nằm trên nhánh
[`feat/SS-1173-order-channel-integrations`](https://github.com/SEP490-SmartChain/smartchain_be/tree/feat/SS-1173-order-channel-integrations).
PR tích hợp phụ thuộc #120; merge #120 trước rồi đổi base PR tích hợp về develop.
Tài liệu cấu hình nằm ở `infrastructure/n8n/README.md` và `infrastructure/mockchannel/README.md`
trên nhánh tích hợp; OAuth/writeback live chưa nghiệm thu.

## Kiểm tra và giới hạn

Ngày 14/10/2026: API thật nhận 34 tỉnh/thành, 3.321 phường/xã; Hà Nội `01`, Ngọc Hà `00008` thuộc `01`.
Sinh/đọc lại mẫu Excel có đủ bốn sheet. Các test cache/nguồn ngoài và worker kiểm tra mất mạng/retry.
Bộ PostgreSQL dùng một lần replay migration mới/legacy, nâng cấp develop và prototype, kiểm tra
policy thương mại/CHANNEL/worker không bị mất, rồi chạy invariant/RLS/concurrency.
Đợt này không chạy migration, query hoặc sửa metadata trên database dự án.

Các khoản đã trả do seller khai báo, không phải ngân hàng xác minh hoặc posting ledger.
Allocation/booking/đối soát thuộc các luồng khác; RECEIVED không chứng minh đã giao hàng.
Các integration cần env riêng vẫn có thể skip trong quality gate, không mô tả chúng là đã nghiệm thu.
