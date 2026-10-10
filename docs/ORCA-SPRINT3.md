# ORCA Sprint 3 inventory foundation

Phạm vi xác minh trên Jira ngày 06/10/2026, Chrome profile `fpt.edu.vn`: hai story giao cho
`taitvde180532` trong SS Sprint 3 (28/09–11/10), SS-1103 và SS-1109. Baseline nghiệp vụ là
Report3 hiện hành trong thư mục Document trên Drive, đặc biệt UC-45, BR-02–04, BR-08–09,
BR-46/NFR-15. Report4 còn mô tả SmartChain cũ, không thay baseline ORCA.

## Mapping subtasks

| Task    | Hiện thực / evidence                                                                                                                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SS-1104 | Schema/migrations ORCA đã có: platform Warehouse, WarehouseZone/BinLocation; `provinceCode` là vùng địa lý, `cutoffMinute`/`timeZone` biểu diễn cutoff. Không thêm lại `region`/`cutOffTime` trùng nghĩa.                                   |
| SS-1105 | ProductLot; InventoryStock seller × SKU × lot × bin; InventoryTransaction là ledger append-only. Stock state là trạng thái của position, không tạo nhiều số dư của cùng position. Reservation có ACTIVE/PICK_ASSIGNED/expiry/provenance.    |
| SS-1106 | Tái sử dụng chuỗi migration expansion → integrity → RLS đã tích hợp. Không squash/sửa lịch sử đã chạy thành một migration `orca_baseline`.                                                                                                  |
| SS-1107 | Stock list aggregate theo SKU/kho; nhả reservation bằng `stockId` có provenance. Fallback legacy chỉ chọn `LEGACY_UNMAPPED`, không suy đoán lot/bin. Ledger có stock/lot/bin/actor và durable operation key; outbox trong cùng transaction. |
| SS-1108 | PostgreSQL integration regression: aggregate/cursor/search/RLS, release đúng position, duplicate/concurrent, insufficient counter rollback, assigned hold, legacy fallback. Replay migration trên fresh/legacy DB.                          |
| SS-1110 | `scripts/sql/15-orca-demo.sql`: 3 kho HN/DN/HCM, 12 zone, 600 bin, 3 seller, 30 SKU, 60 lot, 180 stock positions/opening ledger rows; 7 role ORCA.                                                                                          |
| SS-1111 | Local Compose profile `demo`/`all`, image n8n pin theo stack có sẵn, workflow exports ở `infrastructure/n8n/workflows`.                                                                                                                     |
| SS-1112 | `npm run demo:reset`: tạo lại container demo có nhãn riêng, migrate, bootstrap, seed và kiểm tra.                                                                                                                                           |
| SS-1113 | Swagger inventory cập nhật semantics aggregate/physical/eligible KPI; contract và hướng dẫn ở tài liệu này và n8n README.                                                                                                                   |
| SS-1114 | Seed count/provenance/status/RLS SQL; seed retry và reset retry; import n8n JSON; inventory tests chạy độc lập với n8n.                                                                                                                     |

Nhánh này tiếp tục từ `33d0c9d` (`feat/refactor_code`) vì schema/RLS/auth ORCA cần thiết chưa có
trong `origin/main` hiện tại. Khi tích hợp, đưa các dependency ORCA vào trunk trước hoặc review
nhánh này với base đã tích hợp tương ứng. Không coi toàn bộ diff so với main là thay đổi của Sprint 3.

## Dựng lại dữ liệu demo

Từ root BE, sau khi có `node_modules` và Docker:

```bash
npm run demo:reset
```

Lệnh chỉ thay container `orca-sprint3-demo` có label `orca.sprint3.disposable=1`. Container trùng tên
nhưng không có nhãn này bị từ chối. Dữ liệu nằm trong tmpfs, không dùng volume DB dự án; dừng
container làm mất dữ liệu. Cổng mặc định `127.0.0.1:55432`, đổi bằng `ORCA_DEMO_PORT` khi cổng bận.
SQL seed chỉ chạy trên `orca_demo_test` có database comment `orca:sprint3:disposable`.
Không chạy file seed trực tiếp bằng URL DB dự án.

Lệnh dùng URL demo cố định cho Prisma; không đọc URL thật từ `.env`. Prisma CLI có thể báo đã
load `.env`, nhưng hai biến URL đã export vẫn là URL demo. Migration được Prisma ghi vào
`_prisma_migrations`, không chỉ replay SQL mà bỏ lịch sử deploy.

Kết nối API local với DB mới bằng biến môi trường trong terminal chạy API:

```bash
export DATABASE_URL=postgresql://app_user:app_password@127.0.0.1:55432/orca_demo_test
export WORKER_DATABASE_URL=postgresql://orca_worker_app:change_me_local_only@127.0.0.1:55432/orca_demo_test
npm exec nx -- serve api
```

Redis/Mongo/S3/email vẫn theo cấu hình local của repo. Đây là reset dữ liệu, không tự khởi động
các app hoặc ghi đè `.env`. Nếu chạy API trong Compose, phải trỏ API tới DB demo riêng theo network
local của bạn; Compose mặc định vẫn dùng DB dự án `postgres`.

Mật khẩu mẫu của mọi tài khoản: `Demo@123456`.

| Scope    | Email                                 | Role / assignment                            |
| -------- | ------------------------------------- | -------------------------------------------- |
| TENANT   | `owner1@orca.test`–`owner3@orca.test` | SELLER_OWNER của `orca-demo-1`–`orca-demo-3` |
| TENANT   | `staff1@orca.test`–`staff3@orca.test` | SELLER_STAFF cùng seller                     |
| PLATFORM | `admin@orca.test`                     | ORCA_ADMIN                                   |
| PLATFORM | `ops@orca.test`                       | OPS_DISPATCHER, cả 3 kho                     |
| PLATFORM | `manager@orca.test`                   | WAREHOUSE_MANAGER, cả 3 kho                  |
| PLATFORM | `whstaff@orca.test`                   | WAREHOUSE_STAFF, cả 3 kho                    |
| PLATFORM | `accountant@orca.test`                | ORCA_ACCOUNTANT                              |

Opening stock là fixture tổng hợp phục vụ demo đọc tồn; ledger ghi `demo_opening_balance` và
`synthetic-demo-seed`. Đây không phải bằng chứng ASN/QC/putaway đã chạy. Seller service activation
vẫn theo onboarding/contract/payment của P1; seed không dựng bằng chứng thanh toán giả để bật dịch vụ.

## Contract đọc tồn và nhả hold

`GET /api/v1/inventory/stocks`: Seller Owner/Staff, tenant từ JWT, action `inventory.read`.
Một dòng mỗi SKU/kho, tổng quantity của tất cả lot/bin và row legacy cùng SKU/kho.
`id`/cursor là stock id nhỏ nhất trong group, `lastSyncedAt` là `MAX(updated_at)`.
`availableQty = onHandQty − reservedQty` là quantity vật lý chưa giữ; gồm cả blocked/unmapped stock.
`GET /api/v1/inventory/stocks/summary`: `availableUnits` chỉ cộng LOT_BIN SELLABLE,
lot SELLABLE/NEAR_EXPIRY, SKU/kho/bin/zone active và hạn dùng đủ `minOutboundDays` theo timezone kho.
Đây là inventory KPI; allocation còn phải recheck downtime/capacity/holds ở Sprint 4.

Không thay endpoint hoặc thêm seller inventory mutation. Route release legacy vẫn fail closed theo
ma trận quyền hiện hành. Repository là primitive nội bộ cho caller đã kiểm quyền; nó không hoàn thành
UC-49 TTL hay toàn bộ UC-50 cancel (mọi kiện, carrier uncertainty, physical putback).
ACTIVE đã assign/consume một phần không đi qua đường nhả này; PICK_ASSIGNED không auto-expire.
Ledger/outbox cùng transaction; thiếu đúng source hoặc thiếu counter rollback cả claim.

## Kiểm thử có thể chạy lại

Sau `demo:reset`, chạy repository integration bằng restricted app role:

```bash
INVENTORY_TEST_OWNER_URL=postgresql://postgres:orca_demo_local_only@127.0.0.1:55432/orca_demo_test \
INVENTORY_TEST_APP_URL=postgresql://app_user:app_password@127.0.0.1:55432/orca_demo_test \
npm exec nx -- run inventory:integration
```

Test tạo và dọn chỉ tenant/warehouse fixture của từng suite. Owner chỉ seed/teardown;
behavior thực tế đi qua `app_user` với role/assignment thật. n8n không có trong dependency test.
Không mô tả integration pass nếu suite skip vì thiếu hai URL.

Bộ replay migration và integrity/concurrency độc lập:

```bash
docker run --rm --network none -e ORCA_DISPOSABLE_DB=1 \
  -v "$PWD:/repo:ro" --entrypoint sh postgres:16-alpine \
  /repo/packages/db/prisma/tests/run-postgres.sh
npm run check:local
```

n8n workflow/import/setup xem [README](../infrastructure/n8n/README.md).
UC-69 Sheets intake, UC-70 channel stock sync, UC-146 weekly report vẫn là phần tích hợp nghiệp vụ
của các story sau; hai smoke exports Sprint 3 không tuyên bố các use case đó đã hoàn tất.

## Kết quả kiểm tra ngày 06/10/2026

- `inventory:integration`: 3 suites, 45 tests PASS qua app role trên PostgreSQL 16 dùng một lần; gồm biên shelf life 29/30 ngày theo timezone kho, non-expiry và bin inactive.
- Replay migration fresh/legacy: PASS, giữ dữ liệu legacy; integrity, RLS, ledger append-only và concurrency tests PASS.
- `demo:reset`: migrate deploy cả 29 migration, seed/count/provenance/RLS PASS; reset lại và chạy lại seed PASS, không nhân đôi position/ledger.
- Password fixture `Demo@123456` đã verify bằng Argon2, không phải credential thật.
- Hai workflow import PASS trên n8n `2.38.7` trong container không có mạng và đã lưu trong instance `n8n.orcaaxis.tech`. URL đã đổi sang `https://api.orcaaxis.tech`; health workflow execute PASS, trả `success: true`, `data.status: ok`. Inventory còn chờ seller JWT credential, chưa xác minh authenticated HTTP execution; bước bind credential ở n8n README.
- `npm run check:local`: lint/test/build/runtime-check toàn bộ 19 project PASS; integration không có URL trong gate được skip theo cấu hình, đã chạy riêng 45 tests ở trên.
- ShellCheck severity error, Compose config, Prettier và `git diff --check`: PASS.

Các kiểm tra cần mở socket localhost chạy ngoài sandbox sau approval. Lần chạy trong sandbox bị
`listen EPERM`, không thay hoặc nới test để xử lý lỗi môi trường này.
