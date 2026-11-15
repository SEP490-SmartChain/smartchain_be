# pgAdmin 4 cho ORCA production

## Mục tiêu và hiện trạng

Dựng giao diện web pgAdmin 4 chính thức tại `https://pgadmin.orcaaxis.tech`. Dùng trực tiếp `POSTGRES_USER` và `POSTGRES_PASSWORD` từ `/srv/orca/.env` để khởi tạo thông tin đăng nhập web.

Repo cấu hình Traefik dùng file provider và Let’s Encrypt. PostgreSQL chạy ở `orcaaxis-postgres:5432` trên `orca-data`. Traefik chạy trên `orca-edge`. Repo ghi nhận `api.orcaaxis.tech` và `n8n.orcaaxis.tech`. Bản ghi DNS cho hostname pgAdmin và trạng thái trên VPS cần được kiểm tra trước khi triển khai.

## Phạm vi và cấu hình

- Tạo Compose project `orca-pgadmin` độc lập, dùng phiên bản cụ thể của image `dpage/pgadmin4`. Dùng volume riêng cho cấu hình pgAdmin, kết nối `orca-edge` và `orca-data`, và truy cập HTTP nội bộ qua Traefik. Container pgAdmin không publish port trên VPS.
- Thêm `PGADMIN_HOST` vào cấu hình VPS. CD đã gọi `switch-domain.sh` sau khi đồng bộ cấu hình. Khi có giá trị, script kiểm tra hostname hợp lệ và không trùng API hoặc n8n, chạy `docker compose up -d --wait` cho pgAdmin, rồi ghi nguyên tử file route hiện có. Khi biến bỏ trống, CD bỏ qua stack pgAdmin và render cấu hình Traefik cho API/n8n. Dùng TLS của Traefik và cấu hình cookie pgAdmin chỉ gửi qua HTTPS.
- Chạy Compose pgAdmin với `--env-file /srv/orca/.env` và chỉ truyền các biến pgAdmin cần dùng. Image chính thức dùng email làm tên đăng nhập cho xác thực nội bộ, nên đặt `PGADMIN_DEFAULT_EMAIL` theo mẫu `<POSTGRES_USER>@orcaaxis.tech` và `PGADMIN_DEFAULT_PASSWORD` bằng `POSTGRES_PASSWORD`. Với `POSTGRES_USER=orcaaxis`, tên đăng nhập web là `orcaaxis@orcaaxis.tech`.
- Trong UI, đăng ký `ORCA Production` một lần với host `orcaaxis-postgres`, port `5432`, tên database từ `POSTGRES_DB` và username gốc từ `POSTGRES_USER`. Nhập `POSTGRES_PASSWORD` ở hộp thoại kết nối. Giữ cấu hình cấm lưu mật khẩu kết nối PostgreSQL. Việc đổi `POSTGRES_PASSWORD` về sau cần cập nhật mật khẩu tài khoản pgAdmin qua giao diện vì image chỉ đọc mật khẩu khởi tạo khi tạo tài khoản lần đầu.
- Phạm vi dữ liệu chỉ gồm volume cấu hình pgAdmin. Không cần endpoint ứng dụng, event, schema hay migration mới. Chủ sở hữu thay đổi là Codex Master.

## File dự kiến

- `infrastructure/docker/docker-compose.pgadmin.yml`
- `infrastructure/traefik/routes.yml.template`
- `infrastructure/vps/.env.production.example`
- `scripts/switch-domain.sh`
- `scripts/switch-domain.test.mjs`
- `.github/workflows/ci.yml`
- `docs/SETUP-PRODUCTION-VPS.md`

## Kiểm thử và bàn giao

1. Chạy `bash -n`, ShellCheck, kiểm tra Compose với env giả bằng `config --quiet` và `git diff --check`. Kiểm tra render route cho hostname hợp lệ, biến bỏ trống, hostname sai và hostname trùng. Xác nhận CD dùng đúng `.env` sẵn có, cấu hình lỗi không ghi đè route đang dùng và Compose chỉ yêu cầu thông tin PostgreSQL khi bật pgAdmin.
2. Dùng Docker thử pgAdmin qua Traefik với PostgreSQL dùng một lần. Xác nhận đăng nhập web bằng email sinh ra từ username fixture và cùng mật khẩu PostgreSQL fixture, kết nối DB bằng username gốc, và cấu hình pgAdmin còn sau khi container được tạo lại.
3. Trước khi đưa lên VPS, xác nhận bản ghi DNS trỏ đúng origin và cổng HTTPS có chứng chỉ hợp lệ. Sau triển khai, kiểm tra trang đăng nhập HTTPS và các route API/n8n bằng HTTP. Bằng chứng kết nối PostgreSQL dùng DB thử vì quy định repo cấm agent chạy query vào production. Người dùng nhập mật khẩu production trong pgAdmin khi sử dụng.
4. Codex kiểm tra và áp dụng patch sau khi kế hoạch được duyệt. Codex Quality Reviewer độc lập kiểm tra diff và bằng chứng trước bàn giao.

## Rủi ro và khôi phục

Mật khẩu PostgreSQL đồng thời là mật khẩu đăng nhập web trong phương án điều chỉnh. Nếu lộ mật khẩu, cần đổi ở cả PostgreSQL và pgAdmin. Giữ bí mật production trong cấu hình VPS. Để thu hồi truy cập, bỏ `PGADMIN_HOST`, render lại route, dừng riêng Compose project `orca-pgadmin` và gỡ bản ghi DNS. Giữ volume pgAdmin để có thể bật lại mà không mất cấu hình. Triển khai production sau khi có phê duyệt rõ cho bước này.
