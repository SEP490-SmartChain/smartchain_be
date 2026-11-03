# Google Sheets do ORCA quản lý

## Seller sử dụng

1. Vào Đơn hàng → Kết nối Google Sheets → Tạo bảng đơn hàng.
2. ORCA tạo bảng riêng, cấp quyền chỉnh sửa cho email đăng nhập của chủ shop và mở nút Mở bảng đơn hàng.
3. Điền mỗi dòng một sản phẩm; đơn nhiều sản phẩm dùng chung mã đơn. Chỉ điền người nhận/thanh toán và chọn Gửi đơn = Có ở dòng đầu.
4. Chờ khoảng một phút, xem Trạng thái ORCA/Thông báo trên bảng. Đã tiếp nhận chỉ xác nhận nhận đơn, chưa xác nhận giao hàng hay giao dịch ngân hàng.

Chủ shop cần dùng email có thể mở Google Sheets. Với tài khoản local `owner@orca.test`, giữ binding thử nghiệm hiện có; Google không thể cấp quyền cho địa chỉ giả này. Seller không cần tạo Google Cloud project, API key hay đăng nhập n8n. Bảng thuộc Google của ORCA; Google không giới hạn quyền writer theo từng tab. ORCA luôn tạo document riêng cho từng shop.

## Quản trị ORCA cấu hình một lần

Thực hiện bằng tài khoản quản trị ORCA, không giao các bước này cho seller.

1. Trong Google Cloud của ORCA, bật Google Drive API và Google Sheets API. Tạo OAuth client cho n8n; kết nối loại **Google Sheets OAuth2 API** bằng Google của ORCA. Cần scopes Drive file và Sheets để tạo/import/chia sẻ bảng. Credential mặc định n8n 2.38.7 còn yêu cầu Drive metadata. Dùng refresh token/offline access; OAuth app Testing có giới hạn thời hạn token, cần hoàn tất cấu hình xuất bản phù hợp trước production.
2. Import bản grouped seller workflow hiện tại `infrastructure/n8n/workflows/orca-wf02-seller-sheet.json` làm blueprint. Backend sao chép và gắn document, tab, credential riêng khi tạo từng shop. Giữ bản mẫu ổn định; không đổi node ID `map`/`ingest` hoặc cấu trúc cột mà chưa chạy kiểm thử tương thích.
3. Vào n8n → Settings → n8n API → Create an API key. Đặt tên `ORCA managed order sheets`. Nếu bản n8n cho chọn scopes, cần `workflow:list`, `workflow:read`, `workflow:create`, `workflow:update`, `workflow:activate`, `workflow:deactivate`, `credential:create`. Nếu bản Community không giới hạn scopes, coi đây là management secret có quyền cao: lưu ở backend/secret manager, không trả về frontend.
4. Dán key **trực tiếp** vào `ORCA_N8N_API_KEY` trong `.env` backend. Không gửi key vào chat, không commit `.env`.
5. Điền các biến dưới đây. Đây là ID tham chiếu, không phải secret. Lấy ID Google Sheets credential và workflow blueprint từ n8n của môi trường triển khai. Xác nhận tài khoản Google đó là tài khoản ORCA muốn dùng để sở hữu các bảng mới.

```dotenv
ORCA_MANAGED_SHEETS_ENABLED=false
ORCA_N8N_API_URL=http://127.0.0.1:5678/api/v1
ORCA_N8N_WEBHOOK_URL=http://127.0.0.1:5678/webhook
ORCA_N8N_API_KEY=
ORCA_N8N_GOOGLE_CREDENTIAL_ID=<google-credential-id>
ORCA_N8N_SELLER_WORKFLOW_ID=<grouped-workflow-id>
ORCA_SHEETS_INTAKE_URL=http://host.docker.internal:3000/api/v1/ingest/orders/entry
```

6. Kiểm tra `CREDENTIAL_ENCRYPTION_KEY` đang được quản lý/backup đúng. Key seller chỉ lưu mã hóa trong IntegrationConnection và credential store n8n; n8n dùng API công khai ORCA, không truy cập database.
7. Triển khai migration `20261015050000_managed_order_sheets` theo quy trình DBA của dự án **trước khi bật flag**. Migration thêm unique index và RLS vào bảng hiện có; không đổi Prisma schema. Agent chỉ chạy migration trên PostgreSQL dùng một lần, không apply vào DB dự án.
8. Sau khi migration và cấu hình đã sẵn sàng, đổi flag thành `true`, build/restart API. Dùng một shop có email Google hợp lệ chưa có binding để nghiệm thu việc tạo bảng, cấp quyền, gom hai sản phẩm, ghi trạng thái và thử gửi lại. Không dùng chính shop đã có binding để chứng minh auto-provision: route giữ nguyên bảng cũ cho shop đó.

Production dùng HTTPS/private network phù hợp; URL nội bộ ở trên chỉ dành local. Khóa n8n chỉ tồn tại phía server, không được đưa vào Vite env.

## Hành vi lỗi và vận hành

- Thiếu cấu hình hoặc flag tắt: giao diện thông báo ORCA chưa bật dịch vụ, không bắt seller cấu hình kỹ thuật.
- Bấm lặp: một connection cho mỗi shop; lease đang tạo chặn request thứ hai. Lease gián đoạn hết hạn sau 10 phút. Kết quả chưa rõ có khoảng chờ 3 phút trước retry, dài hơn giới hạn thực thi preparation workflow 110 giây.
- Retry: dùng lại mã kết nối/key, tìm bảng bằng appProperties và workflow bằng tên riêng chứa connection ID. Nếu tìm thấy nhiều bảng/workflow, dừng để quản trị kiểm tra; không tự chọn hay xóa dữ liệu.
- Bản mẫu setup tạm dùng webhook có Header Auth riêng, không lưu execution payload. Feed mới không lưu execution payload; chỉ ghi kết quả về bảng seller.
- Timeout khi tạo credential có thể để lại credential chưa được dùng trong n8n. Quản trị rà các credential `ORCA sheet setup/channel <connectionId>` sau sự cố; không xóa credential đang được workflow sử dụng. Không tự xóa file Google khi chưa biết kết quả.
- CONFIGURED không bảo đảm n8n/OAuth đang hoạt động liên tục. Khi nhận đơn bị dừng, quản trị kiểm tra execution/OAuth/API key và đường mạng; seller xem thời điểm đơn Google Sheets gần nhất đã vào ORCA.

## Kiểm chứng

Unit/HTTP tests bao phủ own-tenant/email, Owner-only, key scope, dữ liệu mã hóa, retry/cooldown, URL quản trị, workflow mapping và không trả credential. Disposable PostgreSQL kiểm tra replay cài mới/nâng cấp, RLS own seller/staff/thu hồi quyền và uniqueness. Kiểm thử Google Drive tạo bảng/cấp quyền thật cần management key do quản trị nhập và migration triển khai; không được suy từ mock tests thành đã nghiệm thu live.
