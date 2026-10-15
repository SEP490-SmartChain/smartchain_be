# Tự review Google Sheets managed setup — 15/10/2026

## Kết quả triển khai

Excel import đã bỏ section Google Sheets trùng. Orders giữ một entry Google Sheets riêng. Khi nền tảng sẵn sàng, Owner chỉ bấm Tạo bảng đơn hàng: backend dùng email/tenant đã xác thực, tạo document riêng từ danh mục của shop, chia sẻ writer cho Owner và kích hoạt feed scoped. UI chặn bấm lặp, hủy request khi đổi session/shop, hiển thị chuẩn bị/thử lại và mở link Google đã validate.

## Các điểm đã rà và xử lý

- Request không quyết định tenant, email, Google URL, credential hay API key. HTTP test gửi các trường giả và chứng minh service vẫn nhận identity của session; sáu role còn lại bị chặn.
- Mỗi shop một connection qua unique partial index và advisory lock trong transaction. External HTTP nằm ngoài transaction; retry dùng lại ID/key và lookup file Google bằng appProperties.
- Lease chưa hoàn tất quá 10 phút trở thành trạng thái có thể thử lại. Sau kết quả chưa rõ, cooldown 3 phút tránh chạy đồng thời với preparation workflow giới hạn 110 giây.
- Key channel chỉ có orders:write, lưu mã hóa trong IntegrationConnection, không trả trong response hay đặt vào node JSON dưới dạng plaintext. Google/n8n management credential nằm phía ORCA.
- Workflow tạm yêu cầu Header Auth; Google sharing dùng type user/writer với email Owner, không public link. Request URL quản trị chỉ chấp nhận HTTPS hoặc hostname local allowlist; không theo redirect.
- Feed clone thay document/tab và seller credential, không giữ credential của shop mẫu. Cleanup workflow tạm không được làm một feed đã kích hoạt thành trạng thái thất bại.
- CONFIGURED biểu thị cấu hình đã lưu, không chứng minh kết nối luôn khỏe. UI giữ thời điểm đơn Google Sheets gần nhất thực sự vào own tenant; không diễn giải tiếp nhận thành giao hàng/thanh toán thành công.

## Bằng chứng kiểm thử

- BE `scripts/check-local.sh`: format qua; lint/build/runtime-check 20 projects qua; test 19 projects qua. Orders 74 test qua, 13 integration test sẵn có skip. API 1.404 test qua, 9 integration test sẵn có skip. Các suite skip không được coi là nghiệm thu integration.
- FE typecheck/lint/format/test/build qua; 889 test qua.
- `node --test infrastructure/n8n/*.test.mjs`: 18/18 qua, bao gồm grouped mapping và HTTP loopback.
- PostgreSQL 16 dùng một lần, `--network none`, repository read-only: migration replay fresh/upgrade và bộ invariant/RLS qua. Ca mới kiểm tra own seller, staff, tenant giả, thu hồi quyền, write action, cấm delete và uniqueness. Không apply migration vào DB dự án.
- Chrome profile hiện tại: Excel import không còn section Google Sheets trùng; entry riêng đọc đúng binding hiện có. API mới khởi động thành công và map cả GET/POST sheet-connection.
- `git diff --check` cả BE/FE không có lỗi whitespace. Thay đổi từ các bước trước vẫn được giữ; chưa commit/push trong bước này.
- Sau khi người dùng lưu management key vào `.env`, kiểm tra read-only n8n local trả HTTP 200 cho danh sách workflow và workflow mẫu; xác nhận node `map`/`ingest` cùng credential Google tham chiếu khớp cấu hình. Không in key, không xuất credential. Kiểm tra này chưa chứng minh quyền tạo credential/kích hoạt workflow hoặc quyền ghi Google Drive.

## Xác minh live bổ sung ngày 15/10/2026

Người dùng đã triển khai migration bằng profile lịch sử local tương thích (82 migration, status up to date), đăng ký/đăng nhập shop mới và tự bấm Tạo bảng đơn hàng. Feature flag local đã bật. Chrome xác nhận CONFIGURED và liên kết đến document mới; người dùng mở được tab Orders của bảng. Đây là lần tạo bảng thực, không phải binding shop mẫu.

Đọc API quản trị n8n xác nhận preparation workflow `<preparation-workflow-id>` đã tắt sau khi hoàn tất; seller feed `<seller-feed-id>` đang active, trỏ document mới `<private-spreadsheet-id>`, chạy mỗi phút và có tham chiếu credential Google/header riêng. Không đọc hoặc xuất giá trị credential. Không lưu execution payload thành công/lỗi.

Shop mới chưa có SKU (Chrome Danh mục sản phẩm hiển thị Không có dữ liệu). Chưa tạo đơn mới qua feed này; chưa nghiệm thu polling đọc/ghi và tiếp nhận một đơn hợp lệ của shop mới. Quyền writer cho một tài khoản Google khác cũng chưa kiểm thử độc lập, vì tài khoản Google đang mở có thể đồng thời là tài khoản quản lý bảng. Các giới hạn này không được suy ra là đã qua chỉ từ trạng thái CONFIGURED/active.

### Kiểm thử bổ sung trên shop mới

Sau khi người dùng cho phép, đã tạo hai SKU `GS-CUP-350` và `GS-BAG-CANVAS` qua UI, điền Orders!A2:O3 thành một nhóm mã `GS-NEW-SHOP-VERIFY`. Luồng tự chạy đã đọc bảng và ghi trả kết quả lên cả hai dòng. Shop chưa kích hoạt nên API từ chối; chưa có tham chiếu đơn được tạo. Không đổi hợp đồng, thanh toán hoặc service_status.

Thông báo từ chối chung đã được thay bằng thông báo theo allowlist mã lỗi (không hiển thị raw upstream message). Kết quả live sau khi triển khai bản sửa: Orders!O2:R3 có Gửi đơn=Không, trạng thái “Chưa đủ điều kiện gửi đơn”, hướng dẫn kiểm tra kích hoạt/quyền kết nối và giữ nguyên mã đơn. Replay hợp lệ hiển thị “Đơn đã tồn tại”; hành vi này đã kiểm tra bằng test, chưa có replay live trên shop mới. 19/19 test mapping/HTTP loopback qua ngoài sandbox; lần chạy sandbox bị chặn kết nối loopback (`fetch failed`) không phải lỗi ứng dụng. Format và diff whitespace qua.

Danh mục trong XLSX được chụp khi tạo bảng; tự cập nhật tab San pham sau khi thêm/sửa SKU chưa có. Vì shop tạo bảng trước khi có SKU, danh mục trong bảng vẫn cần cơ chế refresh. Đây là hạn chế còn lại, không coi việc nhập trực tiếp mã SKU kiểm thử là giải pháp UX hoàn chỉnh.

Chrome trang Hợp đồng điện tử xác nhận dịch vụ “Chờ kích hoạt”, banner “Ký điện tử chưa sẵn sàng” do chưa cấu hình signNow; gói local chưa công bố điều khoản, nút chuẩn bị hợp đồng bị disabled. Seller không thể tự hoàn tất kích hoạt trong cấu hình local hiện tại. Không gọi API/SQL để vượt điều kiện này. Lỗi tải SettingsPage trước đó do Vite optimized dependency pdfjs-dist trả 504 đã hết sau khi restart đúng tiến trình frontend với `--force`; không sửa code hợp đồng để né lỗi.

Timeout khi tạo credential có thể để lại credential chưa được sử dụng ở n8n; quản trị rà theo connection ID sau sự cố, không xóa credential đang dùng. Chưa có thao tác seller tự chuyển chủ sở hữu/ngắt kết nối/xoay key trong scope này. Quản trị xử lý thu hồi/rotation bằng hệ thống credential hiện có.

Hướng dẫn bật dịch vụ: [MANAGED_GOOGLE_SHEETS_SETUP.md](MANAGED_GOOGLE_SHEETS_SETUP.md).

## Phạm vi bằng chứng và môi trường hiện tại

Các kết quả live ở trên thuộc môi trường local trước khi chuyển sang database ORCA riêng. Hai feed của môi trường cũ đã được tạm dừng khi chuyển môi trường; trạng thái active được mô tả ở trên là trạng thái tại thời điểm kiểm thử, không phải trạng thái vận hành hiện tại. signNow sau đó đã được cấu hình; việc kích hoạt shop vẫn phụ thuộc bảng giá đã công bố, hợp đồng hợp lệ và thanh toán được xác minh. Không coi việc đổi database hoặc có credential là bằng chứng gửi đơn thành công.
