# ORCA-CI-INVENTORY-001 · Ổn định CI integration của Inventory

| Thuộc tính      | Giá trị                                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repo            | `SEP490-SmartChain/smartchain_be`                                                                                                                 |
| Checkout        | `/Users/vtafi/Project/University/smartchain_be`, `develop` tại `dd26f20d180725b08bcba0099aa5da385ff94423`, khớp `origin/develop` tại lúc kiểm tra |
| Trạng thái      | Đã triển khai và kiểm thử đích danh, chờ kiểm chứng trên GitHub Actions                                                                           |
| Cập nhật        | 28/11/2026, giờ Việt Nam                                                                                                                          |
| Mốc đã xác minh | 3/4. Đã đối chiếu log, triển khai cấu hình chung và kiểm thử chẩn đoán. Còn kiểm chứng cùng SHA trên runner từ xa                                 |
| Chủ trì         | Codex Master triển khai, Codex Quality Reviewer review độc lập                                                                                    |

## Bằng chứng

- Log mới ghi 339 ca qua, 2 lỗi và 109 skip. Hai suite `putaway-confirmation` và `receipt-review` vừa được cấu hình 20 giây đều qua. Hai lỗi mới cùng là Prisma transaction hết hạn với client 10 giây.
- UC-40 hết hạn ở 10.061 ms tại `receivingRecord.create` trong setup kiểm đếm. Ca tra tem ASN hết hạn ở 11.055 ms tại `inboundShipment.findMany` trong `PrismaAsnRepository.list`. Đây là thời gian của transaction tính từ lúc bắt đầu, chưa phải thời gian riêng của truy vấn được nêu trong stack.
- `inventory:integration` nhận 28 spec có khởi tạo PrismaService. Hai spec `putaway-confirmation` và `receipt-review` đang đặt 20 giây riêng. `p3-integrity.integration.spec.ts` có phép đo gắn với ngân sách thật 10 giây. Jest đang giới hạn 30 giây mỗi ca và CI chạy tuần tự cho target này.
- Workflow chạy PostgreSQL 15 dùng một lần trên runner `self-hosted`. Log hiện có chưa phân biệt được độ trễ của DB, chờ khóa, độ trễ lịch CPU hoặc I/O của máy runner. Chỉ cân nhắc sửa truy vấn hoặc thay đổi cách bố trí runner dựa trên số liệu của lượt chạy.

## Phạm vi đã duyệt

1. Tạo factory chỉ dùng cho test tại `packages/inventory/src/lib/repositories/integration-prisma.fixture.ts`. Đặt ngân sách transaction cho client ứng dụng và worker của các spec kiểm hành vi inventory ở một nơi, bắt đầu từ 20 giây theo lượt CI vừa qua. Giữ cơ chế xác nhận DB dùng một lần, role hạn chế, RLS, `maxWait`, giới hạn chờ khóa SQL và cấu hình tường minh của những ca có yêu cầu riêng. Giữ ngân sách runtime 10 giây, ca kiểm timeout của Prisma và phép đo `p3-integrity`. Không đổi client owner native Prisma.
2. Chuyển các constructor của client kiểm hành vi trong `packages/inventory/src/lib/**` có tên `*.integration.spec.ts` sang factory theo inventory đã xác minh. Thu hai cấu hình 20 giây hiện có về factory. Giữ nguyên assertion, dữ liệu test, các lần khởi tạo riêng cho race và các lệnh kiểm thử đang chạy trong CI. Không thêm retry tự động, không bỏ qua ca lỗi và không đổi API, schema hoặc migration.
3. Thêm chẩn đoán ở bước integration trong `.github/workflows/reusable-node-ci.yml` và một script giới hạn trong `scripts/` nếu cần. Thu trên PostgreSQL tạm trạng thái phiên, kiểu chờ, lượng phiên bị chặn và thời gian transaction. Thu số liệu CPU, bộ nhớ và I/O của runner dưới dạng tổng hợp. Giữ giới hạn thời gian và số liệu lưu lại. Không ghi câu SQL nguyên văn, bind parameters, chuỗi kết nối, biến môi trường hoặc dữ liệu test. Chẩn đoán phải giữ nguyên exit code của bước test.
4. Dựa trên số liệu từ GitHub Actions để chọn phần tiếp theo. Nếu nghẽn tài nguyên, kiểm chứng một lượt trên runner dành riêng cho integration ở cùng commit. Nếu DB chậm có thể tái hiện, đo truy vấn và fixture hoặc lịch khóa cụ thể trước khi tối ưu. Thay đổi runner hoặc hạ tầng bên ngoài checkout cần phê duyệt riêng.

## Nghiệm thu và hoàn tác

| Mốc               | Tiêu chí                                                                                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Chẩn đoán      | Đã đối chiếu hai lỗi mới với các transaction và giới hạn 10 giây hiện tại                                                                                                                       |
| 2. Cấu hình chung | Hai ca mới và một nhóm đại diện về ghi tồn, RLS và cạnh tranh đạt. Xác minh với độ trễ mô phỏng tương đương log. Ca kiểm timeout runtime và guard chờ khóa giữ kết quả hiện hành                |
| 3. Chẩn đoán CI   | Review diff và kiểm định dạng/cú pháp giới hạn theo file. Kiểm đúng các ca được chọn, không chạy CI local. Log chẩn đoán chỉ có số liệu kỹ thuật đã nêu, giữ nguyên mã thoát và trạng thái gate |
| 4. Runner         | Xác minh ít nhất ba lượt GitHub Actions từ xa cho cùng SHA khi được phép, gồm đủ các gate hiện có. Nếu lặp lỗi, đối chiếu số liệu runner với kiểu chờ của DB trước khi sửa tiếp                 |

Nếu cần hoàn tác, revert commit cấu hình và chẩn đoán. Các thay đổi chỉ nằm trong test và workflow, không cần hoàn tác schema hoặc dữ liệu production. Ba lượt CI đạt giúp kiểm chứng mức ổn định quan sát được, không tạo bảo đảm mọi lượt CI sau đều xanh.

## Triển khai và bằng chứng 28/11/2026

- Chuyển 38 client ứng dụng và worker trong 27 spec hành vi sang `createInventoryIntegrationPrisma`. Giữ `p3-integrity`, client owner của ca downtime và Prisma runtime ở cấu hình trước đó. Không đổi assertion, ca test, fixture nghiệp vụ hoặc URL.
- `scripts/collect-inventory-ci-diagnostics.mjs` lấy mẫu mỗi 5 giây khi lượt integration có project `inventory`. PostgreSQL dùng một lần cung cấp nhóm trạng thái phiên, sự kiện chờ, số phiên bị chặn và tuổi transaction lớn nhất. Runner cung cấp CPU, bộ nhớ và áp lực I/O nếu hệ điều hành có số liệu. Mỗi mẫu tối đa 20 nhóm PostgreSQL. Mỗi lệnh đọc có timeout và collector giới hạn 540 mẫu. Workflow dừng collector khi lệnh integration kết thúc và giữ nguyên mã thoát.
- Trên PostgreSQL 15 tạm với hai role ứng dụng hạn chế, UC-40 và tra tem ASN qua với độ trễ đo được lần lượt khoảng 10,35 và 11,10 giây. Ca ghi tồn thực nhận, hai phiếu tranh sức chứa và ca Staff/Manager đọc sức chứa kèm worker lập tác vụ đạt 3/3 khi bỏ độ trễ. Hai ca trong `transaction-budget.integration.spec.ts` cũng qua, gồm thực thi transaction 6 giây và dùng ngân sách ngắn tường minh với đúng một lần gọi callback.
- Harness trích đúng bước Bash của workflow và thay lệnh Nx bằng lệnh giả. Kiểm bốn tình huống gồm project inventory trả lỗi, project inventory thành công, project không có inventory và service ID không hợp lệ. Mã thoát lệnh giả được giữ ở cả bốn tình huống. PostgreSQL thật với một phiên chờ khóa trả một phiên bị chặn cùng tuổi transaction. Log không chứa câu truy vấn, chuỗi kết nối hoặc dấu thử trong dữ liệu truy vấn.
- Prettier trên file thay đổi, TypeScript theo 27 spec và fixture, `node --check` script, parse YAML, `bash -n` bước workflow và `git diff --check` đạt. Review độc lập xác minh bản cuối và không còn lỗi chặn. Không chạy CI local. Bằng chứng trên được thu trước commit theo yêu cầu push lên `develop`. Chờ xác minh trên GitHub Actions.

```sh
spec_dir=packages/inventory/src/lib
node_modules/.bin/jest --config packages/inventory/jest.integration.config.cts \
  --runInBand --runTestsByPath \
  "$spec_dir/services/receipt-discrepancy.service.integration.spec.ts" \
  "$spec_dir/repositories/prisma-asn.repository.integration.spec.ts" \
  -t 'rejects the wrong quantity direction and foreign line/record$|only resolves the complete, issued carton label in the assigned warehouse$'
node_modules/.bin/jest --config packages/inventory/jest.integration.config.cts \
  --runInBand --runTestsByPath \
  "$spec_dir/services/receipt-stock.service.integration.spec.ts" \
  "$spec_dir/services/putaway-confirmation.service.integration.spec.ts" \
  -t 'posts the reviewed actual quantity through P3, preserves physical provenance and stays non-sellable$|serializes two different receipts competing for the same remaining bin capacity$|shows current waiting capacity to Staff and Manager, then removes the receipt after planning$'
node_modules/.bin/jest --config packages/db/jest.config.cts \
  --runInBand --runTestsByPath packages/db/src/lib/prisma/transaction-budget.integration.spec.ts \
  -t 'finishes an atomic database-only operation|still enforces an explicitly shorter budget'
```
