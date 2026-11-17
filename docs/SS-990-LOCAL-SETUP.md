# Chạy SS-990 trên máy của thành viên trong team

Cả BE và FE dùng nhánh `SS-990-plans-contract-signnow`. Node.js 22, dependencies của từng repo và Git Bash cho hook BE phải có trên máy. Cấu hình mẫu không chứa token thật; người chạy cần lấy credential được cấp quyền qua kênh riêng của team.

## 1. Lấy code và tạo cấu hình local

Trong **từng repo**, giữ lại thay đổi đang làm rồi chạy:

```powershell
git fetch origin
git switch SS-990-plans-contract-signnow
git pull --ff-only origin SS-990-plans-contract-signnow
npm.cmd ci
Copy-Item .env.example .env
```

Chỉ copy khi chưa có `.env`; nếu đã có, bổ sung các biến cần thiết thay vì ghi đè cấu hình của thành viên đó.

BE mặc định `PORT=3000`, `AUTH_WEB_ORIGIN=http://localhost:2324`. FE mặc định `VITE_PORT=2324`, `VITE_API_TARGET=http://localhost:3000`, `VITE_API_URL=/api`. Dùng `localhost` nhất quán khi đăng nhập và ký để cookie giữ cùng host.

Các biến BE cần điền/đối chiếu:

| Biến                                                                                                                    | Cách điền                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                          | Database **local/test** của thành viên, role ứng dụng có RLS; không dùng superuser cho API                  |
| `WORKER_DATABASE_URL`                                                                                                   | Cùng database, role `orca_worker_app` có LOGIN và mật khẩu local; không BYPASSRLS                           |
| `DIRECT_DATABASE_URL`                                                                                                   | Role owner dùng cho bước thiết lập database local/test, không dùng trong request                            |
| `REDIS_URL`, `MONGO_URL`                                                                                                | Dịch vụ local/test đang chạy                                                                                |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `PASSWORD_RESET_SECRET`                                                      | Secret riêng theo hướng dẫn trong `.env.example`                                                            |
| `SIGNNOW_API_BASE_URL`                                                                                                  | `https://api.signnow.com` cho mẫu demo hiện tại; eval phải dùng endpoint và template thuộc eval             |
| `SIGNNOW_ACCESS_TOKEN`                                                                                                  | Token được phép truy cập template; điền **chỉ trong `.env` BE**                                             |
| `SIGNNOW_TEMPLATE_ID`                                                                                                   | ID mẫu SignNow đã review có hai vai trò ký                                                                  |
| `SIGNNOW_ADMIN_SIGNER_EMAIL`                                                                                            | Email tài khoản ORCA Admin được ủy quyền ký thay mặt ORCA                                                   |
| `SIGNNOW_TIMEOUT_MS`                                                                                                    | `15000`                                                                                                     |
| `SIGNNOW_WEBHOOK_SECRET`                                                                                                | Secret của event subscription nếu cấu hình callback; localhost vẫn có worker polling                        |
| `S3_ENDPOINT`, `S3_PRESIGN_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_FORCE_PATH_STYLE` | Cùng private storage cho API/worker; endpoint presign phải truy cập được từ trình duyệt, CORS cho origin FE |
| `BANK_MERCHANT_REF`                                                                                                     | Reference tài khoản nhận tiền của môi trường test, cần khi kiểm tra ghi nhận thanh toán                     |

API và worker dùng cùng provider origin, private storage và môi trường database. FE không có biến token signNow. Token/API key được gửi trong ví dụ C# không đưa vào Git.

## 2. Database và dữ liệu ban đầu

Pull code và copy env **không** tự tạo tài khoản hay gói đã công bố. Dùng database local/test có migration và bootstrap RLS đúng với nhánh; xem [hướng dẫn DB](../packages/db/README.md) và [bàn giao DB](ORCA-DB-IMPLEMENTATION-HANDOFF.md). Không chạy migration lên database dự án/production để thử chức năng này.

Sau khi database local/test đã được chuẩn bị:

```powershell
npm.cmd run db:generate
```

Khi chuyển từ nhánh khác sang SS-990, generate lại Prisma Client rồi khởi động lại API/worker. Client còn theo schema nhánh cũ có thể làm API báo lỗi thiếu model hoặc relation dù database test đã đúng; không chạy thêm migration để chữa lỗi client này.

Để Seller thấy gói chọn được, môi trường phải có:

1. Admin, Seller Owner đã xác minh email, cùng role/grant đúng scope. Seller Owner test cần chưa có hợp đồng hiện hành.
2. Plan version Basic và Standard, service tariff và freight tariff ở trạng thái PUBLISHED. Phiên bản Basic mới dùng 4 triệu/tháng, 1 kho, 500 đơn. Standard dùng 12 triệu/tháng, 3 kho, 1.500 đơn. Hợp đồng cũ giữ phí đã chốt.
3. Admin công bố agreement mới cho từng plan qua màn hình Plans hoặc Swagger `/docs`. Chọn hai tariff version, template ID có hai vai trò, tên vai trò Seller Owner trên SignNow, và mode tương ứng với các trường của mẫu. Deposit, credit limit và claim cap theo điều khoản đã chốt.

Khi lấy rev3 demo làm cơ sở, tạo bản mẫu mới rồi thêm trường chữ ký bắt buộc cho vai trò chính xác `ORCA Admin`. Giữ chữ ký Seller Owner và các trường text hiện có của vai trò Seller Owner. Quyền truy cập mẫu phải khớp token. Đổi template ID trong env dùng mẫu mới khi công bố agreement mới. Các yêu cầu ký đã tạo dùng mẫu đã lưu trong yêu cầu.

Áp migration `20261115000000_commercial_bilateral_signing` và
`20261115010000_commercial_signer_preflight` trong môi trường demo trước khi công bố
agreement mới. Khi công bố, IAM kiểm tra email cấu hình thuộc đúng một tài khoản
ORCA Admin đang hoạt động. Nếu đổi email cấu hình, cần công bố lại agreement.

Khi một yêu cầu ký bị lỗi, màn Hợp đồng chỉ cho chọn lại gói nếu worker có đủ
bằng chứng rằng yêu cầu cũ không còn khả năng hoàn tất. Admin có thể nhập ID
tài liệu từ SignNow để đối soát yêu cầu đã dừng hoặc thử lại phát hành hóa đơn
của hợp đồng đã ký. Một hợp đồng chỉ có một hóa đơn khởi tạo.

## 3. Chạy nhẹ RAM

Trong BE, build tuần tự một lần:

```powershell
$env:NX_DAEMON='false'
$env:NX_ISOLATE_PLUGINS='false'
$env:NX_TUI='false'
$env:CI='true'
$env:NODE_OPTIONS='--max-old-space-size=1536'
npm.cmd exec -- nx run api:build
npm.cmd exec -- nx run worker:build
```

Mở hai terminal BE, mỗi terminal chạy một tiến trình:

```powershell
node --max-old-space-size=512 --env-file=.env dist/apps/api/main.cjs
```

```powershell
node --max-old-space-size=512 --env-file=.env dist/apps/worker/main.cjs
```

Trong FE:

```powershell
$env:NODE_OPTIONS='--max-old-space-size=384'
npm.cmd run dev
```

FE mặc định [http://localhost:2324](http://localhost:2324), API mặc định [http://localhost:3000/api](http://localhost:3000/api). Build lại BE sau khi sửa source; các lệnh chạy bundle phía trên không bật watcher.

Instance trên máy đang demo dùng FE **2326**, API **3006** và database `ss990_test` trên **5435**. Các port này không bắt buộc cho máy khác. Nếu đổi port, đổi `AUTH_WEB_ORIGIN`, FE API target và storage CORS cùng nhau. Proxy PDF test ở 9002 trên máy demo không phải dịch vụ được pull từ Git; máy khác dùng endpoint storage của mình với CORS phù hợp.

## 4. Kiểm tra ký

Mẫu TEST ONLY có tiêu đề ORCA Admin in đậm là
`7ef029ad44744395acecfc40c7b74bb69b1e6c69`. Công bố một phiên bản điều khoản mới
với mẫu này để áp dụng cho yêu cầu ký tạo sau đó. Trước khi xác nhận, Owner xem
phí tháng đầu, cọc, các dòng phí dịch vụ và cước Seller từ hai phiên bản bảng giá
gắn với đúng điều khoản. Yêu cầu ký mới ghi thông tin đã xác nhận thành chữ tĩnh
và giữ lại các ô chữ ký. Worker đối chiếu chữ tĩnh với snapshot trước khi chấp nhận.
Khi chuẩn bị hợp đồng, tên doanh nghiệp phải khớp tên cửa hàng đang lưu. Số liên hệ
và mã số thuế phải khớp giá trị đăng ký nếu hồ sơ đã có các thông tin đó.

Đăng nhập Seller Owner → Cài đặt → Hợp đồng điện tử → chọn gói → điền thông tin bên ký → xem mẫu → xác nhận chuẩn bị → mở signNow và tự hoàn tất chữ ký.

Giữ API và worker chạy. ORCA xác minh kết quả provider, lưu evidence rồi tạo hóa đơn onboarding một lần. Refresh sau khi worker xử lý; polling dự phòng cho lời mời pending khoảng hai phút. Ký thành công chưa tự kích hoạt dịch vụ: cần ghi nhận đủ phí tháng đầu và cọc qua luồng Accountant với evidence test hợp lệ. Không chỉnh trực tiếp trạng thái SIGNED/PAID/ACTIVE để giả kết quả.

Trên HTTP/localhost/IP, dùng nút mở cửa sổ ký riêng rồi quay về ORCA. Browser có thể chặn signNow chuyển từ trang public về localhost trong iframe; không tắt bảo vệ trình duyệt để khắc phục. Worker vẫn là nguồn xác nhận kết quả, trang redirect không ghi acceptance hay tiền.

| Dấu hiệu                                        | Kiểm tra                                                                                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Không có gói chọn được                          | Plan/tariff/agreement đã publish chưa; tài khoản có hợp đồng hiện hành không                               |
| signNow chưa cấu hình / không truy cập được mẫu | Token BE, provider origin, quyền vào template, template ID và mode                                         |
| PDF không tải hoặc CORS                         | S3 endpoint presign, bucket private và origin FE được phép                                                 |
| Ký xong vẫn pending                             | Worker còn chạy, `WORKER_DATABASE_URL` đúng role/database, chờ lượt polling; không tạo intent mới tùy tiện |
| Hóa đơn chưa có                                 | Chờ acceptance/evidence được worker xác minh; xem error code an toàn                                       |

Giới hạn và bằng chứng hiện có ở [SS-990 implementation](SS-990-IMPLEMENTATION-STATUS.md) và [rev3 verification](ORCA-CONTRACT-REV2-VERIFICATION.md). File mẫu demo không thay thế hợp đồng được phê duyệt để dùng với khách hàng thật.
