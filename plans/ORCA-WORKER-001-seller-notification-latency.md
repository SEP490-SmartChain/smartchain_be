# ORCA-WORKER-001 — Giảm độ trễ worker thông báo seller

| Thuộc tính                   | Giá trị                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------- |
| Dự án và repo                | ORCA / `SEP490-SmartChain/smartchain_be`                                                            |
| Checkout                     | `/Users/vtafi/Project/University/smartchain_be`                                                     |
| Nhánh và commit lúc kiểm tra | `feat/realtime-noti`, `5cabcb6b70561ad2484e9cd77839103b241a9734`                                    |
| Working tree lúc kiểm tra    | Có thay đổi WF-05 đang chạy ở chat khác. Dispatcher và spec của nó có diff chưa commit.             |
| Trạng thái                   | Hoàn thành trong checkout                                                                           |
| Cập nhật                     | 26/11/2026, giờ Việt Nam                                                                            |
| Mốc đã xác minh              | 4/4                                                                                                 |
| Owner                        | Codex Master triển khai tuần tự và tích hợp. Codex Quality Reviewer review độc lập sau khi có diff. |

## Mục tiêu và bằng chứng

Giảm thời gian và tài nguyên của worker khi lượt quét có ít hoặc không có ticket. Phạm vi đã chốt là thông báo seller WF-11/WF-13 `BILLING` và `ORDERS`, dựa trên sự cố `/api/v1/seller-notification-edge/poll` vừa được điều tra trong workspace này. Các quan sát bên dưới ghi lại hành vi trước thay đổi.

| Quan sát                            | Bằng chứng                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kết quả ít vẫn tốn nhiều lượt DB    | Một trang gọi directory một lần, rồi xử lý tuần tự tối đa 10 seller. Mỗi seller hiện có 5 transaction trên hai source đang dùng: xác thực Owner cho refresh, truy vấn source, transaction ghi cho refresh, xác thực Owner cho pending và truy vấn pending. Trang đủ 10 seller mở 51 transaction ngay cả khi trả 0 ticket. Đây là số đếm từ code. |
| Mỗi lượt refresh trống vẫn lấy khóa | Refresh mở transaction ghi rồi lấy `pg_advisory_xact_lock` theo seller, kể cả khi không có candidate. BILLING và ORDERS dùng cùng khóa theo seller. Với candidate hợp lệ, service còn đọc dedup theo từng dòng.                                                                                                                                  |
| Edge lấy thừa dữ liệu pending       | `pending()` đọc và dựng view tối đa 100 bản ghi mỗi seller, sau đó edge lấy 2 ID đầu để ký ticket. Chỉ edge cần giới hạn 2.                                                                                                                                                                                                                      |
| Có thời gian chờ ngoài xử lý DB     | Worker chạy theo nhịp 30 giây, mỗi family quét một trang mỗi lượt. HTTP poll sang API và POST sang n8n có timeout 12 giây mỗi lần. Chưa có số đo tách các bước cho lượt chậm được hỏi.                                                                                                                                                           |
| Sự cố DB đã có bằng chứng riêng     | Log và thống kê VPS được gửi trong chat `Điều tra lỗi DATABASE.TRANSACTION_UNAVAILABLE` ghi nhận 34 lần `/poll` trả 503 trong cửa sổ quan sát. Một transaction pgAdmin giữ khóa hơn 2 ngày 7 giờ, chặn 16 kết nối API. Người dùng xác nhận đã kết thúc phiên giữ khóa. Bằng chứng này thuộc lần 503 đã điều tra.                                 |

Đường poll đi từ dispatcher qua edge service đến notification service. Cơ chế chọn Owner tuân theo directory RLS và hợp đồng SS-1035. [Dispatcher](../packages/fanout/src/lib/services/seller-notification-dispatcher.service.ts), [edge service](../packages/fanout/src/lib/services/seller-notification-edge.service.ts), [notification service](../packages/fanout/src/lib/services/seller-notification.service.ts), [directory RLS](../packages/db/prisma/migrations/20261118120000_seller_notification_edge_directory/migration.sql), [SS-1035](../docs/SS-1035-SELLER-NOTIFICATIONS.md), [BR-46 và NFR-15](../docs/ORCA-SRS-TRACEABILITY.md).

## Phương án triển khai

1. Trong `refresh`, giữ xác thực Owner và gọi source theo đúng phạm vi hiện tại. Kiểm tra payload trước, lọc theo `notBefore` và `expiresAt` với cùng ảnh chụp `now`. Nếu không có candidate đến hạn, trả `captured: 0` cùng `hasMore` tính từ số candidate gốc và bỏ transaction ghi cùng advisory lock. Với candidate đến hạn, giữ khóa theo seller và gom tra dedup vào một `findMany` giới hạn theo tenant và danh sách key. Đối chiếu payload như hiện tại, kể cả trùng key trong cùng batch. Dùng hai `createMany` để lưu batch notice rồi batch outbox trong một transaction với cùng ID ghép cặp.
2. Cho `pending()` nhận giới hạn nội bộ do caller chỉ định, mặc định 100. Trong một transaction TENANT với hành động `seller_notification.read`, kiểm tra quyền Seller Owner hiện hành và lấy các bản ghi `PENDING` theo `createdAt, id`, lọc theo tenant và family. Edge yêu cầu hai bản ghi để phát ticket. Giữ kiểm tra payload và cấu hình portal cho các bản ghi được đọc. API Seller Owner tiếp tục trả view hiện có với giới hạn 100.
3. Trong dispatcher WF-11/WF-13, bổ sung số đo có cấu trúc cho poll API và POST n8n. Ghi family, giai đoạn, thời lượng và HTTP status khi có cho lỗi hoặc lượt chậm từ 2 giây. Giữ giới hạn song song hiện tại, nhịp 30 giây và quy tắc tiến cursor hiện hành. Dùng số đo để phân biệt thời gian chờ API và n8n khi triệu chứng lặp lại.

### Hợp đồng và bất biến

- Giữ request/response, HTTP semantics và lỗi của `/api/v1/seller-notification-edge/poll`, gồm `{items, deferredSellers, nextCursor}`, tối đa 10 seller, 2 ticket mỗi seller, cursor UUID và tenant canary. Khi từ chối Owner vừa bị thu hồi thì tăng `deferredSellers`; lỗi DB tiếp tục đi qua cơ chế lỗi sẵn có.
- Giữ ticket HMAC, TTL, webhook payload, claim/outcome và quyền đọc tài liệu. Khi API hoặc n8n lỗi thì giữ cursor để thử lại. Empty page vẫn trả `nextCursor` theo directory để quét được seller ở trang sau.
- Source Billing/Orders tiếp tục xác định eligibility. Danh sách `PENDING` được đọc cả khi không có candidate mới. Giữ RLS, thứ tự, khóa ghi theo seller, dedup key, conflict payload và association outbox. Giữ các hàng cũ và semantics `DELIVERED`, `UNKNOWN`, `SUPPRESSED`.
- Tận dụng chỉ mục hiện có `(tenant_id, family, status, created_at, id)` và unique `(tenant_id, dedup_key)`. Phạm vi này gồm ứng dụng và test, không cần migration hay thay đổi cấu hình, credential hoặc hạ tầng.

### File thuộc phạm vi

| File                                                                              | Việc dự kiến                                                                                                  |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/fanout/src/lib/services/seller-notification.service.ts`                 | Bỏ transaction ghi trống, tra dedup theo lô, giới hạn truy vấn pending tại nguồn.                             |
| `packages/fanout/src/lib/services/seller-notification-edge.service.ts`            | Giới hạn truy vấn pending ở hai bản ghi mỗi seller để giữ hợp đồng poll.                                      |
| `packages/fanout/src/lib/services/seller-notification-dispatcher.service.ts`      | Đo thời gian và trạng thái WF-11/WF-13. Chỉ sửa các đoạn của hai family này vì WF-05 có thay đổi chưa commit. |
| `packages/fanout/src/lib/services/seller-notification.service.spec.ts`            | Regression đường trống, batch dedup, Owner và pending.                                                        |
| `packages/fanout/src/lib/services/seller-notification-dispatcher.service.spec.ts` | Kiểm tra chỉ số poll/POST và hồi phục với cursor hiện hành. Bảo toàn phần spec WF-05 đang làm.                |
| `apps/api/src/app/webhooks/seller-notifications.integration.spec.ts`              | Kiểm tra throughput bằng số transaction và điều kiện tương thích trên PostgreSQL tạm.                         |
| `docs/SS-1035-SELLER-NOTIFICATIONS.md`                                            | Ghi hành vi poll và cách đọc số đo của dispatcher.                                                            |
| Plan này                                                                          | Cập nhật mốc, kết quả kiểm thử và review.                                                                     |

### Mốc nghiệm thu

1. **Đã xác minh.** Xác định các vòng DB, advisory lock, giới hạn trang, hai hop HTTP và chạy được unit cùng integration nền.
2. **Đã xác minh.** Trang 10 seller với 0 candidate mới mở 31 transaction, từ 51 trước thay đổi. Unit test xác nhận nhánh trống không lấy advisory lock ghi. Trang có dữ liệu `PENDING` cũ vẫn trả đúng hai ticket đầu. Query dedup thực hiện một lần cho cả batch. Conflict và replay giữ kết quả cũ.
3. **Đã xác minh.** PostgreSQL tạm kiểm tra RLS, Owner bị thu hồi, tenant canary, cursor, thứ tự hai ticket, claim đúng một lần và rollback cả notice lẫn outbox khi thiếu một cặp. Unit test dispatcher kiểm tra retry đúng cursor, log theo giai đoạn và bỏ qua n8n cho trang trống. Số đo p50/p95 và transaction nằm bên dưới.
4. **Đã xác minh.** Review độc lập trên diff cuối không phát hiện blocker. Quality gate, typecheck theo phạm vi và kiểm tra diff đều qua.

## Kiểm thử và rủi ro

Các lệnh chạy từ root backend.

```bash
NX_DAEMON=false npm exec --offline nx -- run fanout:test --runInBand --runTestsByPath "$PWD/packages/fanout/src/lib/services/seller-notification.service.spec.ts" "$PWD/packages/fanout/src/lib/services/seller-notification-dispatcher.service.spec.ts" --skipNxCache
env -u DOCKER_HOST DOCKER_CONTEXT=desktop-linux node scripts/run-service-billing-tests.mjs --notifications
npm exec --offline tsc -- --noEmit -p packages/fanout/tsconfig.lib.json
npm exec --offline tsc -- --noEmit -p apps/api/tsconfig.app.json
npm exec --offline tsc -- --noEmit -p apps/worker/tsconfig.app.json
node --test infrastructure/n8n/seller-notification-workflows.test.mjs
env -u DOCKER_HOST DOCKER_CONTEXT=desktop-linux docker run --pull=never --rm --network none --mount "type=bind,source=$PWD/infrastructure/n8n,target=/fixture,readonly" --entrypoint node docker.n8n.io/n8nio/n8n:2.38.7 --test /fixture/tests/seller-notifications.runtime.spec.mjs
NX_DAEMON=false CHECK_LOCAL_PARALLEL=2 npm run check:local
NX_DAEMON=false npm exec --offline nx -- run mock3pl:test --testPathPatterns=mock3pl.controller.spec --runInBand --skipNxCache
env -i PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" NX_LOAD_DOT_ENV_FILES=false NX_DAEMON=false CHECK_LOCAL_PARALLEL=2 npm run check:local
git diff --check
```

- Lần chạy unit đầu dùng đường dẫn tương đối root và gặp `ENOENT` vì Nx chạy Jest trong package. Chạy lại với đường dẫn tuyệt đối, kết quả **2 suite, 20 test pass**. `nx show project worker` xác nhận có `runtime-check`.
- Docker Desktop bị chặn qua socket ở lần đọc trong sandbox mặc định. Lệnh integration bên trên chạy với Docker Desktop cục bộ sau khi được cấp quyền và trả exit 0. **1 suite, 12 test pass** trên PostgreSQL tạm với các role hạn chế quyền. Đây là test chức năng trước thay đổi.
- Lượt đo đầu tiên gặp lỗi fixture TypeScript do suy luận kiểu trả về của `randomUUID`. Sửa định nghĩa kiểu tenant ID rồi chạy lại. Có 12 test chức năng pass. Regression mới fail đúng ở ngưỡng 31, vì mỗi trang cũ mở 51 transaction.
- Sau thay đổi, hai unit suite WF-11/WF-13 pass **26 test** và bộ integration PostgreSQL tạm pass **13 test** ở cả hai lần. Fixture mapping/export n8n pass **6 test**. Fixture chạy n8n 2.38.7 với API và SMTP giả lập pass **16 test** theo Node test runner. Typecheck `fanout`, `api` và `worker` đều trả exit 0.
- Quality gate đầu tiên chạy được format, lint, build và runtime-check, sau đó Mock3PL gặp `listen EPERM` vì sandbox chặn cổng localhost. Lệnh cô lập xác nhận cùng lỗi, sau đó dừng lượt gate đầu. Lượt gate có quyền mở cổng local trả **exit 0**, qua format, lint, build, API/worker runtime-check và toàn bộ **19 target test** với 16 cache hit. Mock3PL pass **51 test** và API pass **2.312 test** trong gate. Seller notification integration được chạy riêng trên PostgreSQL tạm để xác minh 13 test cần DB.
- Review độc lập kết luận `PASS_WITH_RISKS` trên diff cuối và kiểm tra test rollback, Owner bị thu hồi, thứ tự hai ticket. Reviewer ghi nhận biến động p95 khi có nhiều candidate và phần chờ nhịp quét.
- Rủi ro từ gộp query là thay đổi thứ tự so sánh hoặc bỏ sót duplicate trong batch. Giữ thứ tự duyệt, cập nhật tập dedup sau mỗi notice được chuẩn bị ghi và xác minh bằng regression. Poll chỉ đọc và kiểm tra hai bản ghi có thể trở thành ticket. Validation và permission trong claim vẫn áp dụng cho từng ticket.
- Worker và API có thể rollback bằng revert phần thay đổi này do cùng contract và schema. Khi thực hiện cần đối chiếu lại diff WF-05 để bảo toàn phần code đang làm ở checkout này. Triển khai lên môi trường thật nằm ngoài plan.

### Số đo trên PostgreSQL tạm

Mỗi ô thời gian là p50/p95 sau 2 lượt làm nóng và 20 mẫu mỗi tình huống. Đo thời gian xử lý edge poll, gồm truy cập PostgreSQL và ký ticket, trong cùng fixture trang 10 seller. Bài đo không tính nhịp lịch worker, hai hop HTTP, workflow n8n hoặc SMTP.

| Trang `ORDERS`                 | Transaction trước → sau |            Trước |      Sau, lượt 1 |      Sau, lượt 2 |
| ------------------------------ | ----------------------: | ---------------: | ---------------: | ---------------: |
| 0 ticket                       |                 51 → 31 |  88,42/117,16 ms |   54,83/72,81 ms |   61,07/91,18 ms |
| 1 ticket pending               |                 51 → 31 |  84,92/123,03 ms |   55,31/96,95 ms |   61,89/84,23 ms |
| 20 candidate mới, trả 2 ticket |                 51 → 32 | 347,07/487,53 ms | 332,11/780,68 ms | 289,85/417,77 ms |

Hai lượt đo cùng cho thấy trang 0–1 ticket cải thiện p50 và p95. Với 20 candidate mới, p50 cải thiện ở cả hai lượt còn p95 dao động. Nhịp quét 30 giây và phân trang vẫn chi phối thời gian thông báo tới người nhận. Latency trên VPS chưa được xác minh.

## Quyết định và bước tiếp theo

- **26/11/2026 — Đã chốt.** Sau khi nhận plan, người dùng yêu cầu tối ưu luồng worker nhanh nhất có thể. Codex tiếp tục trong phạm vi WF-11/WF-13 đã gửi và ưu tiên giảm lượt DB có thể đo được.
- **26/11/2026 — Hoàn thành trong checkout.** Đã qua 4 mốc nghiệm thu. Số liệu dùng để đối chiếu trên VPS sau khi triển khai theo quy trình của dự án. Bản này chưa được triển khai lên VPS.
