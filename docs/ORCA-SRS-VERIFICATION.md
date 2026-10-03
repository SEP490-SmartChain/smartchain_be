# Kết quả xác minh ORCA — tài liệu và DB

**Lịch sử đợt 1 ngày 02/10/2026; các kết quả docs-only bên dưới không mô tả working tree sau đợt DB ngày 03/10.** Phạm vi lúc đó: tài liệu trong repo `smartchain_be` và `smartchain_fe`, theo lựa chọn sửa convention và thiết kế DB trước. Không tạo, sửa hoặc đưa file lên Drive. Không sửa source nghiệp vụ, Prisma schema, migration, seed hoặc dữ liệu.

## 1. Đợt tài liệu 02/10 — coverage và đối chiếu nguồn

| Kiểm tra                    | Kết quả | Bằng chứng và giới hạn                                                                                                                                                                                                                        |
| --------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use cases                   | PASS    | Đủ 165 ID duy nhất; title/actors khớp Table 3 SRS; 154 baseline và 11 optional AI.                                                                                                                                                            |
| Business rules              | PASS    | Đủ 61 ID duy nhất; nguyên văn rule khớp Table 8 SRS. BR-61 giữ rõ xung đột provider.                                                                                                                                                          |
| Non-functional requirements | PASS    | Đủ 20 ID; topic, target và verification khớp SRS. Chưa đo hiệu năng hoặc chứng minh đạt target.                                                                                                                                               |
| Logical entities            | PASS    | Đủ 56 ID/tên entity từ Table 7; mỗi entity có physical mapping đề xuất.                                                                                                                                                                       |
| Current Prisma models       | PASS    | Đủ 65 model; mọi field/type/attribute/relation và 28 enum khớp source.                                                                                                                                                                        |
| Phân loại ảnh hưởng model   | PASS    | 26 ảnh hưởng lớn, 22 mở rộng, 17 giữ nền tảng; đủ 65 model, không tính thành tỷ lệ code viết lại.                                                                                                                                             |
| Danh mục bảng đề xuất       | PASS    | 46 tên duy nhất và thứ tự liên tục: 43 baseline additions, một carrier credential replacement, hai optional AI. Không trùng tên bảng hiện có.                                                                                                 |
| Nguồn Word                  | PASS    | SHA-256 cả bảy tài liệu khớp snapshot ban đầu; đọc bao gồm paragraph và table.                                                                                                                                                                |
| Baseline đổi tên            | PASS    | `Report3_Software Requirement Specification.docx` có hash `6006fd846841139f27dbcd8cabe5e5c111f80af8d97e289e2642a67103355fae`, khớp file ban đầu tên `Report3_ORCA_Updated_For_Drive.docx`. Bản SmartChain cũ ở `Folder_Backup` có hash riêng. |
| Bản dictionary cũ           | PASS    | Nội dung `HEAD:db.md` được giữ nguyên sau header deprecated trong `legacy/SMARTCHAIN-DB-DICTIONARY.md`.                                                                                                                                       |

Coverage được đối chiếu bằng script đọc source/extract và tài liệu, không chỉ đếm số xuất hiện của UC/BR. Mỗi title/actor/rule/NFR được so với dữ liệu nguồn. Hash và số lượng nằm trong [SRS-SOURCE-MANIFEST.json](SRS-SOURCE-MANIFEST.json); mapping nằm trong [ORCA-SRS-TRACEABILITY.md](ORCA-SRS-TRACEABILITY.md).

## 2. Phạm vi và chất lượng file

| Kiểm tra                    | Kết quả | Cách kiểm tra                                                                                                                    |
| --------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Markdown và JSON formatting | PASS    | Prettier `--check` trên đúng các file sửa/thêm; dùng CLI Prettier đã có trong repo FE và cấu hình của từng repo.                 |
| Whitespace                  | PASS    | `git diff --check` ở cả BE và FE.                                                                                                |
| Local Markdown links        | PASS    | Các link file trong tài liệu thay đổi trỏ tới file tồn tại.                                                                      |
| Code fences                 | PASS    | Các code fences được đóng đủ trong mọi file Markdown thay đổi.                                                                   |
| Chỉ thay đổi tài liệu       | PASS    | `git diff --name-only HEAD` và untracked file list khớp danh mục Markdown/JSON; không có source/schema/migration/runtime config. |
| Prisma schema không đổi     | PASS    | SHA-256 vẫn là `96cec56c94bad937d88bd36fd1c6df9b9224b33b68b1b6eb31446303b625103b`.                                               |
| Git state                   | PASS    | Giữ nguyên HEAD/branch hiện có ở cả hai repo; không stage hoặc commit.                                                           |

BE HEAD: `6e9fe95d3a81ab0d2f3b00a8809fd9b00b685996`. FE HEAD: `aa46da57bb1e75d17b5005b05572302a65273ff5`. Branch cả hai repo: `feat/SS-764-upload-presign`.

## 3. Giới hạn runtime tại thời điểm đợt tài liệu

Không chạy Prisma validation/generate, migration, database query, API/UI tests, concurrency/RLS integration, load tests hoặc backup restore. Thiết kế target chưa là schema thực thi; các grant/API/screen chưa được thay đổi chỉ vì tài liệu cập nhật.

Đợt triển khai sau phải xử lý các quyết định C01–C08 trong [báo cáo phân tích](ORCA-SRS-CHANGE-ANALYSIS.md), đồng bộ schema/migration/RLS/service/DTO và chạy acceptance/NFR theo [thiết kế DB](../db.md). Việc baseline được phê duyệt vẫn chưa được xác minh độc lập.

## 4. Đợt DB 03/10/2026 — kết quả working tree

Theo yêu cầu sửa DB và để nhóm sửa code: đã sửa schema, bốn migration, SQL guards/RLS và kiểm thử DB. Chỉ thêm hai sửa đổi source tương thích nullable ở Warehouse read model và mapper reservation ACTIVE để build được; engine/service nghiệp vụ ORCA, API, worker, UI, migration cũ và Drive giữ nguyên. Migration chỉ chạy trong container dùng một lần, repo read-only, không mạng và không publish port.

| Kiểm tra                     | Kết quả | Phạm vi                                                                                                                                                                                                 |
| ---------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prisma                       | PASS    | Format, validate và generate Prisma Client 6.12.0; 111 models/75 enums, thêm 46 bảng.                                                                                                                   |
| Package DB                   | PASS    | Nx build/lint/test; một suite, bốn tests Mongo schema hiện có.                                                                                                                                          |
| PostgreSQL 16                | PASS    | Replay toàn bộ migration trên fresh DB và DB có legacy fixtures.                                                                                                                                        |
| PostgreSQL 15                | PASS    | Cùng bộ migration/regression/concurrency trên phiên bản infra.                                                                                                                                          |
| Legacy preservation          | PASS    | Ba stock rows: tổng on-hand 80, reserved 7; bốn reservations; không sinh lot/bin/actor giả.                                                                                                             |
| SQL role/invariant scenarios | PASS    | 62 assertions: bảy role, seller/kho/action isolation, grant revoke, guards stock/finance/booking/provenance/tariff/outbox. Dùng app_user không superuser/BYPASSRLS cho các thao tác theo role.          |
| Concurrency                  | PASS    | Hai seller tranh một bin chỉ một owner thắng; 100 transaction cập nhật có điều kiện chỉ reserve đơn vị cuối một lần. Chưa là test toàn reservation service.                                             |
| Legacy RLS bootstrap         | PASS    | Rerun bootstrap sau migration; permissive policy cũ không vượt restrictive ORCA guards.                                                                                                                 |
| Consumer build, không cache  | PASS    | Build catalog/inventory/api cùng 13 dependency tasks qua; đủ 12 consumer packages đã kiểm tra build được sau hai sửa đổi tương thích nullable.                                                          |
| Quality gate BE              | PASS    | `npm run check:local`: lint/test/build/runtime-check cho 19 projects, 57 tasks (45 cache hits). API: 26 suites/310 tests qua. Integration suites yêu cầu dedicated test URLs vẫn skip theo cấu hình cũ. |
| ShellCheck                   | PASS    | `--severity=error` trên scripts/infrastructure/vps theo CI và hai script DB mới.                                                                                                                        |
| Nghiệp vụ end-to-end/NFR     | NOT RUN | FEFO load, API/UI/privacy, payment sandbox, reconciliation million-row load và restore drill chưa chạy.                                                                                                 |

Prisma schema SHA-256 hiện tại: `c95c8457aede52eb9fd42f13cbd8e6b3a77dee83dac50b3ca39037fec54a619f`. Snapshot SHA-256 trước ORCA vẫn được lưu riêng trong manifest/dictionary lịch sử. Migration cũ và engine/service nghiệp vụ giữ nguyên. Hai file source tương thích và phạm vi bàn giao được ghi tại [ORCA-DB-IMPLEMENTATION-HANDOFF.md](ORCA-DB-IMPLEMENTATION-HANDOFF.md). Thay đổi BE nằm trên nhánh riêng `feat/orca-srs-db`; tài liệu FE trên `docs/orca-srs-conventions`.

Contract RLS mới chưa được PrismaService helpers hoặc worker áp dụng đầy đủ. SYSTEM hiện deny; chưa thể deploy cùng ứng dụng cũ rồi coi nghiệp vụ ORCA đã hoàn tất. Phân chia DB/use case, rollout và lỗi consumer ở [ORCA-DB-IMPLEMENTATION-HANDOFF.md](ORCA-DB-IMPLEMENTATION-HANDOFF.md).
