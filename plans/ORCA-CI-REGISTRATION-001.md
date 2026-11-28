# ORCA-CI-REGISTRATION-001 · Ổn định test HTTP đăng ký trên GitHub Actions

- **Dự án và repo** ORCA University · `SEP490-SmartChain/smartchain_be`.
- **Checkout** `/Users/vtafi/Project/University/smartchain_be`, `develop` tại `b954ad4c`, khớp `origin/develop`. Baseline trước khi sửa là `68d7fa1f`.
- **Trạng thái** Đã push lên `develop`, CI chưa xác minh · cập nhật ngày 27/11/2026, giờ Việt Nam · 2/4 mốc đã xác minh.
- **Chủ trì** Codex Master triển khai. Codex Quality Reviewer đã đọc diff và kiểm tra hợp đồng `403` độc lập.
- **Quyết định đã chốt** Ngày 27/11/2026, người dùng duyệt sửa suite và xác minh trên GitHub Actions của PR, với giới hạn không chạy CI local. Sau khi PR nháp được mở, người dùng yêu cầu hủy workflow đang chạy và đưa bản sửa thẳng lên `develop`.
- **Bước tiếp theo** Hai mốc hồi quy và quality gate còn chờ bằng chứng từ GitHub Actions.

## Kết quả điều tra

1. Job CD của merge `420d6e1` trên `main` dùng self-hosted Linux x64, Node `22.23.5` và npm `10.9.9`. Bước Unit tests chạy `npx nx run-many -t test --parallel=1`. `api:test` có 1 test fail, 2.399 pass và 195 skip. Case cuối trong suite đăng ký dừng ở `await post(...)` với `TypeError: fetch failed`, cause `read ECONNRESET`, trước khi có response HTTP để kiểm tra `403`. Lint, typecheck, build và runtime check đã đạt. Job deploy production không chạy trong lần này. [Log Unit tests](https://github.com/SEP490-SmartChain/smartchain_be/actions/runs/45927036185/job/140270745074#step:18:1122) · [Log setup-node](https://github.com/SEP490-SmartChain/smartchain_be/actions/runs/45927036185/job/140270745074#step:4:35) · [Tổng quan CD](https://github.com/SEP490-SmartChain/smartchain_be/actions/runs/45927036185).
2. PR #218 đã chạy và pass `registration.controller.spec.ts` trên cùng Node `22.23.5`. Git xác nhận PR head `68d7fa1f` và merge `420d6e1` có cùng tree `942b05b7dc1145a18917b91fa2de5baab6d4134e`. Hai kết quả cho thấy lỗi xảy ra không ổn định giữa các lượt chạy với cùng mã nguồn. [Log PR tại dòng PASS](https://github.com/SEP490-SmartChain/smartchain_be/actions/runs/45922972792/job/140257771505?pr=218#step:18:1194).
3. Suite dùng một Nest app trên cổng động ở `127.0.0.1`. Năm test gọi cùng helper `fetch` với HTTP/1.1 keep-alive mặc định. Domain của case lỗi là header `Origin`. `IamService` và `RegistrationService` được mock trong suite. Controller kiểm tra origin trước khi gọi service. Origin sai tạo `AUTH.FORBIDDEN`, được exception filter map thành `403`. [HTTP spec](../apps/api/src/app/auth/registration.controller.spec.ts#L35) · [Controller](../apps/api/src/app/auth/registration.controller.ts#L43) · [Kiểm tra origin](../apps/api/src/app/auth/verify-auth-origin.ts#L5) · [HTTP mapping](../apps/api/src/app/common/http/http-exception.filter.ts#L32).
4. Điểm có thể loại bỏ trong test là tái sử dụng socket giữa các request. Một socket bị đóng ngay trước hoặc trong lúc tái sử dụng có thể tạo đúng dấu hiệu `ECONNRESET`. Đây là giả thuyết cho run này. Log thiếu sự kiện socket và thời điểm đóng. Bản Undici `6.29.1` trong Node của runner đã có bước kiểm tra socket idle trước khi tái sử dụng, nên báo cáo upstream cũ chỉ minh họa cơ chế và chưa xác nhận cùng lỗi. Mã nguồn ở phiên bản runner xác nhận `Connection: close` đánh dấu socket để đóng sau response HTTP/1.1. [Báo cáo Undici #3492](https://github.com/nodejs/undici/issues/3492) · [Phiên bản Undici đi kèm](https://github.com/nodejs/node/blob/v22.23.5/deps/undici/src/package.json) · [Kiểm tra socket idle](https://github.com/nodejs/node/blob/v22.23.5/deps/undici/undici.js#L6623) · [Xử lý `Connection: close`](https://github.com/nodejs/node/blob/v22.23.5/deps/undici/undici.js#L2375) · [Đóng socket sau response](https://github.com/nodejs/node/blob/v22.23.5/deps/undici/undici.js#L6461).

## Phạm vi đã duyệt

- File triển khai duy nhất là `apps/api/src/app/auth/registration.controller.spec.ts`. Đặt `Connection: close` cho mọi request từ helper `post`, giữ HTTP thật qua Nest, `ValidationPipe`, `AuthGuard`, `HttpExceptionFilter` và `TransformInterceptor`.
- Bổ sung assertion response có `Connection: close` ở case thành công và case `403`. Đây là kiểm tra hồi quy cho việc đóng socket sau mỗi request, độc lập với thời điểm runner cắt kết nối. Đọc JSON ở case `403` và kiểm tra `success: false`, `error.code: 'AUTH.FORBIDDEN'`, `error.statusCode: 403`, cùng assertion service chưa được gọi. Giữ các kiểm tra `200`, `400` và hai case `409` hiện có.
- Hợp đồng giữ nguyên cho `POST /api/v1/auth/register`, gồm body JSON, cấu hình `AUTH_WEB_ORIGIN`, status, envelope và side effects. Dữ liệu dùng fixture và mock hiện có. Phạm vi file loại trừ controller, helper kiểm tra origin, database, dependencies và workflow. Lỗi kết nối phải tiếp tục hiện rõ trong Jest nếu còn xảy ra.

## Mốc nghiệm thu và xác minh từ xa

| Mốc              | Tiêu chí                                                                                                                                                             | Trạng thái             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1. Đối chiếu lỗi | Xác nhận stack trace, runtime, hợp đồng `403` và kết quả trái nhau trên cùng cây mã.                                                                                 | Đã xác minh 27/11/2026 |
| 2. Sửa và review | Diff chỉ thay đổi HTTP spec và plan. Codex Quality Reviewer kiểm tra vòng đời socket, `403 AUTH.FORBIDDEN` và các assertion hiện có.                                 | Đã xác minh 27/11/2026 |
| 3. Hồi quy       | Trên runner từ xa, assertion `Connection: close` fail với helper cũ và pass với helper mới. Toàn bộ suite đăng ký và suite `verify-auth-origin` pass ở bản sửa.      | Chưa xác minh          |
| 4. Quality gate  | GitHub Actions của PR chạy `api:test` thật trên SHA đã sửa, với suite đăng ký PASS và các cổng bắt buộc của PR đạt. Ghi lại SHA, URL run, phiên bản Node và kết quả. | Chưa xác minh          |

- Lệnh cho hai suite trên runner từ xa là `npm exec nx -- run api:test --skip-nx-cache --runInBand --runTestsByPath src/app/auth/registration.controller.spec.ts src/app/auth/verify-auth-origin.spec.ts`. Nếu cần xác minh riêng toàn bộ target ngoài cache, chạy `npm exec nx -- run api:test --skip-nx-cache` trên runner từ xa. Bằng chứng cuối dùng workflow `CI` trên pull request và xác nhận log `api:test` thực thi thay vì phục hồi kết quả cache. [Workflow PR](../.github/workflows/ci.yml#L1) · [Lệnh Unit tests](../.github/workflows/reusable-node-ci.yml#L244).

## Bằng chứng triển khai ngày 27/11/2026

- Commit trực tiếp trên GitHub lúc 11:12 giờ Việt Nam có parent `68d7fa1f` và đúng một file thay đổi. Nội dung spec trên checkout và trong commit có cùng Git blob `b80b21a66cebb8547e4e3541335f350fe6bf8d14`. [Commit `b954ad4c` trên `develop`](https://github.com/SEP490-SmartChain/smartchain_be/commit/b954ad4cddeee70fdba6bd0a6f05143220e5844f).
- Prettier check cho spec và plan đạt. `git diff --check` đạt. Codex Quality Reviewer đọc diff và mã liên quan, không có phát hiện cần sửa. Khâu hồi quy và quality gate vẫn chưa có kết quả kiểm thử.
- Bản đối chứng `f0b7eae8` nằm ở PR nháp #222. GitHub xác nhận workflow `45938258227` đã `Cancelled` khi quality gate còn chờ runner. Lượt này không có kết quả Jest đối chứng. Workflow `CI` được cấu hình theo sự kiện `pull_request` và commit trực tiếp lên `develop` chưa có bằng chứng test. Không chạy CI local. [PR nháp #222](https://github.com/SEP490-SmartChain/smartchain_be/pull/222) · [Workflow đã hủy](https://github.com/SEP490-SmartChain/smartchain_be/actions/runs/45938258227).

## Rủi ro và hoàn tác

- `Connection: close` loại bỏ socket tái sử dụng trong suite, còn reset trên kết nối mới vẫn có thể xảy ra. Nếu run sau vá còn reset, thu thời điểm tương đối và sự kiện vòng đời socket ở cả hai phía trong lượt chẩn đoán riêng trên runner. Ghi Node/Undici, event và định danh kết nối. Chỉ ghi metadata kết nối. Dùng dấu vết đó để xác định reset xảy ra trước khi gửi request, trước response hay trong lúc đóng socket.
- Hoàn tác bằng revert thay đổi trong file test. Phần vá chỉ ảnh hưởng transport của suite, nên không có bước khôi phục dữ liệu hoặc migration.
