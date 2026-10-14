# Snapshot sản phẩm và phản hồi Excel — 11/10/2026

## Hành vi đã triển khai

- Pipeline tiếp nhận chung (manual, Excel, API và channel) đọc tên/SKU trong catalog thuộc seller và ghi `product_name_snapshot`/`sku_snapshot` cùng transaction tạo đơn. Không nhận snapshot do client tự khai báo.
- Chi tiết đơn và sản phẩm ở đơn giao ưu tiên snapshot của dòng đơn gốc. Đổi tên, SKU hoặc trạng thái catalog không sửa snapshot. DB CHECK yêu cầu snapshot đủ cặp; trigger chặn đổi snapshot và đổi product ID của dòng đã có snapshot.
- Đơn trước migration giữ NULL, dùng catalog hiện tại và hiển thị chú thích rõ. Không thể khôi phục tên/SKU lịch sử từ danh mục hiện tại nên không backfill giả.
- Lỗi Excel chỉ rõ cột và điều kiện nhập. Giảm giá vượt tiền hàng, tiền hàng trả trước vượt tiền sau giảm, phí ship trả trước vượt phí ship đều trả số đã nhập và số tối đa nguyên VND. UI phân nhóm hàng nghìn, kèm các dòng Excel của đơn.
- Preview tra idempotency bằng actor/RLS hiện tại và so hash payload, không ghi DB. Đơn trùng giữ order ID cũ, `existing: true`, trạng thái hiển thị “Đơn đã tồn tại” và nút “Xem đơn”. Xác nhận cũng trả metadata này nếu bị replay hoặc có request đồng thời. Cùng tham chiếu nhưng khác nội dung vẫn là conflict.
- API `accepted` giữ nghĩa số đơn được tiếp nhận kể cả replay để tương thích; UI tính số tạo mới từ các dòng ACCEPTED không có `existing`, đồng thời báo riêng số đơn đã tồn tại. Không hiện nút xác nhận khi không còn đơn READY.
- Phản hồi tạo đơn có `replayed?: boolean`; frontend hỗ trợ strict schema với metadata này để retry do mất kết nối không bị báo lỗi parse.

## Migration và kiểm thử

Migration `20261011010000_order_item_identity_snapshot` đã áp dụng vào **DB local localhost/smartchain** bằng Prisma migrate deploy. Chưa áp dụng vào production. Khi triển khai môi trường khác: migrate trước, generate Prisma client và build/restart API/worker sau. Cột nullable cho phép chuyển phiên bản từng bước; chỉ các đơn do phiên bản mới tạo mới được bảo đảm có snapshot.

Kiểm thử PostgreSQL riêng `orca_snapshot_test` (port local 15439), migrations và bootstrap RLS đầy đủ, application/worker role không phải owner:

- Orders: 56/56 tests đạt, gồm đổi tên/SKU, chặn sửa snapshot, retry/concurrency, preview không ghi, nhập 50 đơn rồi nhập lại vẫn chỉ có 50 đơn, quyền owner/staff/cross-tenant.
- API: 421/421 tests đạt, bao gồm HTTP retry chỉ có một đơn và một outbox event.
- Bộ gate BE tương đương `scripts/check-local.sh`: Prettier + Nx lint/test/build/runtime-check đạt cho 19 projects. Dùng PowerShell gọi trực tiếp vì `bash` mặc định trỏ WSL bị lỗi Access denied. Các integration ngoài phạm vi cần env riêng vẫn được skip như cấu hình repository; không khẳng định đã kiểm thử mọi tích hợp bên ngoài.
- FE: TypeScript, lint (0 errors, 41 warnings), format, 172/172 tests, production build đạt. Build có cảnh báo chunk lớn hơn 500 kB.

Chrome profile hiện tại, ứng dụng local thật, file `outputs/excel-chrome-20261011/kiem-thu-excel-chrome.xlsx`:

- Nhập lại 3 đơn đã tạo: “0 đơn sẵn sàng · 2 đơn cần sửa · 3 đơn đã tồn tại”; không có nút xác nhận tạo thêm.
- Dòng 6: số lượng phải là số nguyên 1–1.000.000.
- Dòng 7: tiền hàng đã trả 200.001 VND, tối đa 200.000 VND.
- “Xem đơn” mở đúng đơn MULTI cũ, số thu vẫn 370.000 ₫; hiển thị chú thích chưa có snapshot cho đơn tạo trước migration.
- Bằng chứng: `E:/FinalFPT_Project/outputs/excel-chrome-20261011/snapshot-import-replay.png`.

## Tự review

Không đổi đơn giá khi nhận cọc; không tính replay vào số tạo mới; không biến dữ liệu catalog hiện tại thành bằng chứng lịch sử; không bỏ kiểm tra hash/RLS để nhận diện trùng. Tests thay đổi kỳ vọng metadata replay nhưng vẫn kiểm tra cùng order ID, số bản ghi và outbox. Chưa commit/push/deploy.
