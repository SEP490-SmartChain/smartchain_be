# Sprint 3 — kết quả triển khai local

Ngày kiểm tra: 2026-10-07. Assignee Jira: hunglcbde180535.

Branches đã tạo trước khi sửa code:

- BE: feat/SS-1159-order-intake, từ develop hiện có.
- FE: feat/SS-1165-seller-api-keys, từ feat/refactor_code hiện có.

## Phạm vi và trạng thái

| Task    | Kết quả local                                                                                          |
| ------- | ------------------------------------------------------------------------------------------------------ |
| SS-1155 | Đối chiếu model/enums/FK trong schema nền; bảng mapping tên lịch sử trong handoff                      |
| SS-1156 | Chuẩn bị handoff cho P3; chưa gửi thông điệp bên ngoài                                                 |
| SS-1157 | Public contract package.packed V1 trong shared, identity/units/envelope được mô tả                     |
| SS-1158 | Schema + migration mới kiểm tra trên DB tạm; gate BE pass; chưa merge develop                          |
| SS-1160 | Mockup SVG 4 màn đã kiểm tra trên Chrome, import được vào Figma; đang chờ file đích để xuất bản        |
| SS-1161 | Key mới orca*, legacy sck* vẫn xác thực; thêm orders:write; dùng create/revoke/audit hiện hành         |
| SS-1162 | API 202, transaction order/items/idempotency/outbox, retry/collision/validation                        |
| SS-1163 | Relay → q.order.normalize, restricted worker, PROVINCE/WARD và FAILED/VALIDATION_FAILED                |
| SS-1164 | BillingFacade stub true theo yêu cầu trước tuần 7; false → 402 + details.paymentPath=/billing, có test |
| SS-1165 | Settings API Keys, scope order mặc định, guide order + catalog, vi/en, secret reset khi đổi context    |
| SS-1166 | Swagger headers/request/accepted envelope/status 400/401/402/403/409/413, có contract test             |
| SS-1167 | HTTP + PostgreSQL: gọi cùng key hai lần chỉ lưu một order/outbox, ref trả về giống nhau                |

## Kiểm tra đã chạy

- BE npm run check:local: PASS, lint/test/build/runtime-check cho 19 projects,
  57 tasks (cache cho 45 tasks không đổi). Script cũng yêu cầu typecheck nhưng
  workspace hiện không có target này; build tsc và ts-jest kiểm types liên quan.
- PostgreSQL 16 Docker riêng smartchain_sprint3_test: toàn bộ 30 migrations + RLS
  bootstrap áp thành công. API tests dùng app_user; worker dùng orca_worker_app,
  không owner/superuser. Owner chỉ seed/cleanup.
- Orders + API targeted integration: 3 suites, 23 tests PASS (6 DB intake/worker,
  2 relay durability, 14 HTTP contract, 1 HTTP/DB E2E). Test hash/billing/header
  policy chạy trong gate Orders riêng.
- FE tsc --noEmit, npm run lint, format:check, test, build: PASS. 146 tests.
  Lint có 41 warnings và 0 errors; build có warning chunk >500 kB.
- Mockup SVG kiểm tra trực quan phần đầu/cuối trên Chrome hiện tại, không tràn
  text hoặc chồng nút. Đây là mockup, không phải kiểm thử phiên đăng nhập FE thật.
- git diff --check: PASS ở thời điểm bàn giao.

Windows: dùng Git Bash thay bash WSL bị access denied; NX_SKIP_NATIVE_FILE_CACHE=true,
NX_DAEMON=false. Chuẩn hóa CRLF → LF để formatter chạy; không thay đổi ngữ nghĩa
các file nền. FE src đã stage trong bước refresh index; chưa commit/push/merge.

HTTP E2E stub ApiKeyAuthService để tách IAM, nhưng transaction chạy qua DB/RLS thực
và kiểm key ACTIVE + orders:write ở database. IAM suite hiện hành kiểm hash/expiry/
revoke/permissions. Fixture seller active bỏ activation trigger trong transaction
seed riêng; request/job assertions vẫn bật triggers và FORCE RLS.

## Artifact / phần cần phối hợp

- [Handoff schema và contract](SPRINT-3-ORDERS-HANDOFF.md).
- Mockup: smartchain_fe/docs/design/sprint-3-api-keys.svg.
- Figma cần file đích; P3 cần người nhận cụ thể; merge develop cần review. Chưa
  thay đổi Jira status, gửi thông điệp, xuất bản Figma, push hoặc merge.
- Billing thật, thao tác packing, manual/Excel/Google Sheets intake thuộc giai đoạn
  khác; không ghi nhận đã triển khai các use case này bằng stub hay dữ liệu giả.
