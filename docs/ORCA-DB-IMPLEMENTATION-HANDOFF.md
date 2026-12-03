# Bàn giao DB ORCA cho nhóm phát triển

## Chuyển sang yêu cầu rút tiền của seller

Migration `20261203000300_seller_cash_withdrawals` thêm tài khoản ngân hàng do seller đăng ký và yêu cầu rút tiền. Kế toán xác minh tài khoản. Kế toán duyệt yêu cầu là người phụ trách chuyển khoản. Khi ghi chứng từ thành công, hệ thống ghi một bút toán chi và đánh dấu yêu cầu đã trả trong cùng giao dịch. Bảng kê tuần và ngoài kỳ tiếp tục dùng để đối soát.

Trước khi triển khai, kế toán tạm dừng duyệt chi theo luồng cũ và dùng truy vấn chỉ đọc sau để lập danh sách khoản đang giữ.

```sql
SELECT tenant_id, id, approved_amount_vnd, approved_at
FROM payout_statements
WHERE status = 'APPROVED'
ORDER BY approved_at, id;
```

Đối chiếu từng dòng với sao kê ngân hàng. Ghi mã giao dịch, người đối chiếu, ngày và kết luận trong hồ sơ bàn giao. Với khoản đã chuyển, hoàn tất ghi nhận trên bản cũ khi có chứng từ và tài khoản nhận khớp. Với khoản chưa chuyển, làm thủ tục hủy lệnh chi cũ có biên bản và ghi rõ số tiền được giải phóng. Hoãn chuyển phiên bản nếu còn dòng chưa rõ đã chuyển hay chưa hoặc chưa có cách giải phóng khoản giữ được kế toán phê duyệt. Truy vấn phải trả về rỗng trước khi đổi phiên bản. Migration giữ lịch sử `PAID` và tiếp tục giữ tiền của mọi bản ghi `APPROVED` còn sót để tránh chi hai lần.

Với yêu cầu rút mới, nếu kế toán đã duyệt mất quyền truy cập, khoản tiền vẫn được giữ. Đối chiếu sao kê và ghi kết quả vào hồ sơ xử lý trước khi bàn giao. Phiên bản này cần xử lý ngoại lệ đó qua quy trình đối soát của đội tài chính vì giao diện chưa có thao tác chuyển người phụ trách.

## Return auto-authorization — 25 November 2026

Migration `20261125090000_return_auto_authorization` adds nullable
`return_orders.auto_authorized_at`. A check binds it to POST_DELIVERY rows with a
`reverse_parcel` and no Ops authorizer. The lifecycle guard lets `returns.create` insert
either an open REQUESTED row or an AUTHORIZED row carrying both markers; the P3 outbox
guard lets that action emit `return.reverse_requested` only for its own system-authorized
return. Dispatch scope, reverse booking guard, freight source and reverse cancellation now
accept Ops or system authorization. Functions are patched from their live definitions and
the migration aborts if an expected predicate is missing. Return lines may be inserted into
the measured system-authorized header, and request-scoped packing reads retain the current
seller/warehouse boundary. Apply before the updated API and worker.

Keep the nullable column and authorization evidence if application rollback is needed.
An old dispatch worker does not understand system authorization; pause new return intake
and use a compatible worker to drain pending automatic returns before rolling back that
worker. Do not erase the system marker or invent an Ops authorizer for existing returns.

Verification: `npm exec nx -- run db:rls` passes on disposable PostgreSQL 15
(fresh and historical upgrades). `node scripts/run-service-billing-tests.mjs --returns
--completion` passes on disposable PostgreSQL 16/Redis/HTTP/SMTP: 45 inventory/privacy,
12 reverse-dispatch, 2 notification and 1 return-handling ledger tests. No project
database has been migrated by this verification.

## Verified COD and weekly payout — 22 November 2026

Apply additive migrations `20261122090000_recon_verified_weekly_payout` through
`20261122094000_recon_money_guards` before the updated API and worker. This change
does not apply migrations to any project database.

`reconciliation_batch_remittances` is immutable bank evidence: many receipts per
batch, globally unique namespace/reference, exact positive VND, authenticated
Accountant verifier. Manual evidence is an attestation referencing the retained bank
receipt; SePay evidence must be authenticated, unmatched PRODUCTION data. A SePay
notification cannot also fund an invoice. API roles have only gateway execution,
with grants restored by bootstrap for roles created after migration.

The batch's `verified_remittance_used_vnd` counter backfills historical COD net
usage. A posting trigger locks batch/shipment, checks funding and increments usage
atomically. Direct counter rewrites are refused. Legacy credited batches are not
retroactively marked bank verified and need sufficient linked evidence before any
additional COD posting. `carrier_cod_resolutions` records agreed gross COD per row;
the original expected COD credit and immutable sourced adjustment sum to that amount.
Freight-only recoveries remain internal in `carrier_freight_recoveries`.

Weekly generation sends only after freezing lines, with an outbox notification.
`pending_recon_batch_count` is a frozen warning, not a generation blocker. Approval
and actual transfer are allowed Wednesday through the next Monday 06:00 cutoff;
actual transfer follows approval, and late transfers expose `is_late`.
`reconciliation_due_notices` deduplicates Sunday notification intents. These platform
events still require a notification delivery consumer; no email is sent by the scheduler.

Ngày 03/10/2026, Asia/Ho_Chi_Minh. Theo yêu cầu sửa DB trước và để các thành viên sửa code, đợt này sửa Prisma, migration, SQL integrity/RLS và kiểm thử DB trong repo BE. Có hai sửa đổi tương thích tối thiểu để quality gate qua: read model Warehouse cho phép owner/district null và mapper reservation ACTIVE kiểm tra expiry bắt buộc. Các engine/service nghiệp vụ ORCA, API, worker và UI vẫn để nhóm triển khai; không sửa dữ liệu trên Drive. Migration chỉ được chạy trong PostgreSQL dùng một lần; chưa apply lên DB của dự án.

## 1. Kết quả và thứ tự migration

Schema có **111 models và 75 enums**, từ snapshot trước ORCA là 65/28. Thêm đủ 46 bảng trong danh mục [db.md](../db.md): 43 bảng baseline, một bảng carrier account thay ownership BYOA và hai bảng optional AI. Giữ bảng cũ để bảo toàn lịch sử; việc có bảng AI không kích hoạt tính năng AI.

| Migration                              | Công việc                                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `20261002090000_orca_enum_expansion`   | Mở rộng enum cũ trong transaction riêng, trước khi dùng giá trị mới.                                                            |
| `20261002090100_orca_schema_expansion` | Thêm bảng, field, compound FK/index; chuyển nullable để hỗ trợ ownership mới; backfill các field có nguồn chứng minh.           |
| `20261002090200_orca_integrity`        | CHECK, partial unique index, khóa bin, provenance, booking, immutable evidence, payment/payout allocations và activation guard. |
| `20261002090300_orca_resource_rls`     | Policy theo resource/action, bảy role, seller và warehouse assignment; 69 bảng chịu policy ORCA.                                |

Các migration sau đợt DB: `20261005000000` (action IAM cho outbox), `20261005010000` (worker principal và scope `SYSTEM`), `20261006000000` (thay grant blanket của worker bằng grant bảng/cột tối thiểu) và `20261006000100` (action `warehouse.update`/`profile.update` cho outbox, cho phép đọc đơn cha từ `inventory.read`). Mọi migration cũ giữ nguyên. DDL có transaction và lock timeout; migration expansion có thể cần quét/khóa bảng lớn. Đây là thay đổi schema có ảnh hưởng tương thích ứng dụng, cần triển khai cùng phần code được bàn giao dưới đây.

## 2. Bảo toàn dữ liệu cũ và cutover

- Warehouse/rule/carrier reconciliation batch cũ giữ `tenant_id`, được đánh dấu `LEGACY_TENANT`. Record platform mới có `ownership_scope = PLATFORM`, `tenant_id = null`. Không tự gộp kho cùng tên, không tạo tenant ORCA giả.
- Stock cũ giữ nguyên số lượng, được đánh dấu `LEGACY_UNMAPPED`, `stock_state = RECEIVING`, chưa có lot/bin. Không sinh lot, hạn dùng hoặc tọa độ vật lý giả. Các row này chưa đủ điều kiện allocation ORCA.
- Reservation cũ giữ quantity và references cũ; không gán provenance giả. Muốn dùng luồng mới phải map parent order item, stock position và lot provenance sau đối chiếu.
- Shipment cũ giữ credential/tracking/history. Những row có `cancelled_at` hoặc `delivered_at` được đánh dấu inactive từ bằng chứng có sẵn. Booking mới bắt buộc ORCA carrier account; field credential BYOA chỉ giữ cho lịch sử.
- Tiền cũ `numeric(14,2)` không bị cast hoặc làm tròn. Tiền nghiệp vụ mới dùng `numeric(20,0)` VND. Việc chuyển tiền cũ cần thống kê phần lẻ và đối chiếu tổng riêng.

Trước cutover thực tế, nhóm cần map warehouse, kiểm kê seller/SKU/lot/bin, đối chiếu reservations/vận đơn mở và kiểm tra dữ liệu vi phạm compound FK/CHECK. Migration sẽ dừng nếu dữ liệu cũ không nhất quán; không tự sửa, bỏ row hoặc gán admin thay actor chưa rõ. Chưa thực hiện kiểm kê hoặc backup/restore trên DB thật.

## 3. Các thay đổi Prisma mà code phải theo

| Thay đổi                                                                                                                              | Cách nhóm sửa code                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Warehouse.tenantId`, các owner platform và địa chỉ district nullable                                                                 | Tách ownership platform/legacy khỏi seller filter. Không dùng non-null assertion hoặc gán seller giả.                                                                                            |
| Stock unique theo `tenantId_productId_lotId_binId`                                                                                    | Chọn đúng position. Query warehouse/SKU có thể trả nhiều row; không giữ giả định một stock cho một SKU/kho. Index legacy nằm trong SQL.                                                          |
| Stock `unitWeightG`, `unitVolumeM3`                                                                                                   | Bắt buộc với LOT_BIN; lưu snapshot đơn vị của hàng đang có. Không đổi snapshot khi stock còn dương để vượt capacity hoặc đổi storage basis.                                                      |
| `InventoryReservation.expiresAt: Date \| null`                                                                                        | ACTIVE còn expiry; PICK_ASSIGNED có assigned evidence và không auto-expire. Lọc job expiry theo ACTIVE và chưa assign.                                                                           |
| Fulfillment item có `parentOrderItemId`, `warehouseId`; allocation có `FulfillmentItemLot`                                            | Ghi đúng parent order/SKU và nguồn stock/lot/bin. Một item có nhiều allocations/confirmations; không overwrite nguồn pick cuối.                                                                  |
| `FulfillmentOrder.shipments[]`, `dispatchDecisions[]`                                                                                 | Đọc booking history; chọn active booking theo direction. Unique quyết định theo kind/version.                                                                                                    |
| Shipment tracking và credential nullable; thêm `carrierAccountId`, `warehouseId`, `bookingRef`, `bookingState`, `direction`, `active` | Ghi intent trước gọi carrier, giữ slot khi UNKNOWN/CANCEL_UNKNOWN. Tracking nullable trong intent; không coi null là không tồn tại booking.                                                      |
| Platform actors và batch nhiều seller                                                                                                 | ORCA actor trỏ `platform_users`; seller actor trỏ `users`. Chưa match seller thì record reconciliation có thể null tenant; không lấy seller của uploader áp cho toàn batch.                      |
| `Tenant.currentContractId`, `serviceStatus`                                                                                           | Chọn contract cùng seller. Guard ACTIVE kiểm accepted/confirmed current contract và phân bổ tiền đã verified đủ plan fee/deposit; email/debt/renewal logic vẫn thuộc use case.                   |
| Ledger, billable event, payment allocation, inventory transaction, pick confirmation, recon posting, daily snapshot append-only       | Sửa bằng correction/reversal có source/effect mới. Không cập nhật/xóa row chứng cứ để làm tổng khớp.                                                                                             |
| Plan/tariff version                                                                                                                   | Tạo lines ở DRAFT trước publish. Giá/quota/content đã phát hành giữ nguyên; đổi content bằng version mới. Có thể đóng `effective_to` hoặc retire theo guard, nhưng vẫn phải kiểm kỳ không chồng. |
| Decimal và BigInt                                                                                                                     | Dùng Prisma Decimal/decimal string cho tiền; BigInt capacity phải serialize có chủ đích. Không chuyển qua JS Number rồi mất chính xác.                                                           |
| Outbox nullable tenant và `ownerScope`                                                                                                | Ghi seller hoặc platform/system scope rõ. Producer có thể insert event trong transaction action được phép; consumer IAM dùng `orca_worker_app` (mục 4).                                          |

Các relation `Orca...` bổ sung giữ tên tường minh trong Prisma. FK được truy vết trong schema; không hardcode lại relation name từ bản dictionary lịch sử.

### Tương thích build đã sửa

Lần build đầu có bốn lỗi nullable tại `catalog` và `inventory`. Để commit/push với hook bắt buộc, chỉ sửa hai file:

| File                                                                                 | Sửa đổi tối thiểu                                                                                                                                                                       |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/catalog/src/lib/domain/warehouse.types.ts`                                 | Read model cho phép `tenantId` và `districtCode` là `string \| null`, khớp Prisma. Command tạo/sửa kho vẫn theo luồng hiện tại.                                                         |
| `packages/inventory/src/lib/repositories/prisma-inventory-reservation.repository.ts` | Mapper ACTIVE yêu cầu expiry khác null trước tính TTL; dừng bằng lỗi nội bộ nếu dữ liệu vi phạm invariant. Không tạo ngày hết hạn giả và không đưa PICK_ASSIGNED vào read model ACTIVE. |

Build lại `catalog`, `inventory`, `api` cùng 13 dependency tasks, tắt Nx cache, đã qua. Đủ 12 package consumer từng kiểm tra đều build được: `iam`, `platform`, `fanout`, `allocation`, `orders`, `rules`, `dispatch`, `tracking`, `rating`, `reconciliation`, `catalog`, `inventory`.

`npm run check:local` đã qua lint, test, build và runtime-check cho 19 projects (57 tasks; 45 cache hits). Riêng API: 26 suites, 310 tests qua. ShellCheck mức error cho scripts của CI và hai script DB mới cũng qua. Các integration suites cần dedicated test URLs vẫn skip theo cấu hình hiện có; bộ SQL disposable ở mục 6 được chạy riêng.

Build và test hiện có qua chưa chứng minh endpoint hoặc state machine đã hỗ trợ ORCA. Stock aggregate, RLS helpers, worker principal, assigned reservations và các use case ở mục 5 vẫn cần nhóm sửa.

## 4. Contract transaction cho RLS

`PrismaService.withOrcaContext/withOrcaActor` hiện đặt transaction-local context ORCA và kiểm metadata trước khi mở transaction. Helper legacy `withTenant/withPlatformAdmin/withPlatformUser` không đáp ứng contract này. **Không apply migration rồi chạy ứng dụng cũ như một bản tương thích hoàn chỉnh:** truy vấn các bảng ORCA thiếu context sẽ bị từ chối hoặc không thấy row. SS-985 giữ migration-owned policies khi rerun bootstrap và kiểm thử scope/transaction reuse trong CI; xem [bàn giao SS-985](SS-985-TWO-SCOPE-RLS.md).

| Setting              | TENANT                               | PLATFORM                                                     |
| -------------------- | ------------------------------------ | ------------------------------------------------------------ |
| `app.actor_scope`    | `TENANT`                             | `PLATFORM`                                                   |
| `app.seller_user`    | UUID user đang xác thực              | Rỗng                                                         |
| `app.platform_user`  | Rỗng                                 | UUID platform user đang xác thực                             |
| `app.current_tenant` | Seller của user                      | Seller của operation khi cần; không cấp quyền bằng field này |
| `app.warehouse`      | Kho operation khi cần                | Kho operation, được đối chiếu assignment hiện hành           |
| `app.orca_action`    | Resource/action được server cho phép | Resource/action được server cho phép                         |

Hai actor IDs không cùng xuất hiện. Settings chỉ có hiệu lực trong cùng transaction; dùng parameterized `set_config(..., true)`, không dùng session-level SET cho pool. Không lấy actor/seller/warehouse/action từ body làm quyền; kiểm endpoint permission trước đặt action. Legacy `app.is_platform_admin = true` không vượt restrictive guards.

Resource/action hiện dùng `<resource>.read|create|update|delete`. Ví dụ: `inventory.update`, `asn.create`, `execution.create`, `shipment.create`, `finance.create`, `statement_review.update`. Danh sách table/resource đầy đủ ở migration RLS; không suy từ tên model thành permission.

Policy đọc grant và warehouse assignment còn hiệu lực trong DB. Admin/Accountant có phạm vi warehouse toàn mạng nhưng vẫn qua action/role. Warehouse roles và Ops qua assignment. Seller Owner/Staff đọc stock own seller qua nhiều kho; Staff không đọc financial ledger.

Các parent locks trong một operation được cho phép tường minh: warehouse/bin khi đổi stock, fulfillment/packing khi book và receipt/ledger/invoice khi tạo allocation/line. Trigger vẫn chặn sửa metadata warehouse của staff và chặn Ops đổi COD hoặc packing evidence; Ops chỉ cập nhật nhánh label state có tăng version. Outbox insert kế thừa quyền của action gốc và scope của event: producer PLATFORM (ví dụ `warehouse.update` của Admin) ghi `owner_scope = PLATFORM`, `tenant_id = null`, `warehouse_id`; `profile.update` chỉ ghi event `user.profile_updated` của chính actor (trigger `orca_outbox_profile_scope_guard`). Policy outbox cho phép producer ghi nhưng không đọc lại, nên producer dùng `createMany` (INSERT không RETURNING) và tự sinh id.

`SYSTEM` **không còn deny hoàn toàn** (migration `20261005010000_orca_worker_principal_system_scope`, thiết kế ở `ORCA-WORKER-PRINCIPAL.md`). Policy chỉ chấp nhận scope này khi đồng thời: (1) `current_user = 'orca_worker_app'` (kết nối qua `WORKER_DATABASE_URL`, `app_user` không mạo danh được), (2) `app.seller_user` và `app.platform_user` đều rỗng, (3) `app.orca_action` khớp `<resource>.<operation>`, (4) `app.system_job` nằm trong allowlist `orca_system_job_allowed`. Hiện allowlist mới có `iam_outbox_audit` (chỉ `outbox` read/update). Allowlist job chỉ bảo vệ các bảng có policy ORCA; worker còn bị giới hạn bằng GRANT bảng/cột (migration `20261006000000`) nên không ghi được `platform_users`, `users`, grant/role...; thao tác ghi sai scope bị chặn bằng SQLSTATE `42501`. Các job còn lại (expiry, fee posting, tracking, scheduler) **vẫn deny** cho tới khi nhóm thêm từng job vào allowlist, kèm scope của job và idempotency. Không giải quyết bằng superuser, BYPASSRLS, blanket admin flag hoặc giữ transaction của API trong lúc gọi carrier.

RLS bảo vệ dòng, không che field trong row được đọc. DTO/select/export/label phải có allowlist: Warehouse Staff không nhận COD/cost/secret; kiểm kê tồn kho mù không nhận expected quantity; receipt receiving cho Staff/Manager đối chiếu `declaredQty` và `cartonCount`; Seller Staff không nhận trường tài chính. Auth/login/grant tables còn dùng chính sách hiện có; đợt này không thay toàn bộ auth catalog hoặc `role_permissions`.

## 5. Phân chia việc DB và use case

| DB đã thực thi                                                                                               | Nhóm cần hiện thực trong code và acceptance test                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Compound FK seller/SKU/warehouse, source stock/lot/bin; original parent/parcel/lot guards                    | FEFO/FIFO, shelf-life thresholds, capacity của plan và lựa chọn tối đa ba automatic parcels.                                                                       |
| Nonnegative stock và reserved không vượt on-hand; bin owner/capacity có parent lock                          | Transaction allocate/pick/putaway/return phải đồng bộ counters, movement, billable event và outbox; tránh partial commit.                                          |
| Append-only confirmations và source provenance không được rewrite                                            | Deduct đúng confirmed pick; partial pick, cancel/putback vật lý; tổng return không vượt actual shipped units qua mọi loại return.                                  |
| PACKED measurement check, book sau packing, active booking uniqueness, UNKNOWN không được bỏ slot            | Query carrier bằng stable reference, xác minh cancellation/fallback, trạng thái carrier terminal, outbound/return lifecycle và provider-specific retry.            |
| Verified receipt/evidence, khóa receipt/obligation, giới hạn allocation, guard service activation            | Email verification, pending payment query, callback auth/schema/merchant/reference/amount; SePay contract C02 còn phải chốt.                                       |
| Financial dedup keys, immutable posted evidence, payout nguồn OPERATING và tổng allocation không vượt source | Pricing theo event-time/version, kỳ/tier không chồng, COD remittance reconciliation, ageing/debt holds, disputes, weekly cut-off, transfer + ledger + PAID atomic. |
| Signed manifest và issued invoice/lines được freeze; approved destruction cần consent/exception và evidence  | Nội dung manifest đúng account/direction/parcel, approved count adjustment, disposal thực tế, claim investigation và unique compensation effect.                   |
| RLS role/seller/warehouse/action và immutable/metadata guards                                                | Endpoint action policy, field privacy, projection, error sanitization và worker principal; API/UI integration.                                                     |

Putaway task có typed source FK và original-lot guard; tạo task chưa tự claim occupancy hoặc tăng tồn. Workflow phải khóa bin, claim occupancy cho task còn mở và chỉ release khi cả stock/reservations/task đều hết. Migration không tự tạo tồn từ ASN hoặc tự cập nhật số dư khi tạo pick/return record.

Không coi SQL concurrency test là chứng minh toàn bộ reservation use case: test dùng cập nhật có điều kiện và kiểm final quantity trên stock bằng role thật. Service mới phải giữ thao tác có điều kiện/lock tương đương cùng provenance và outbox.

## 6. Chạy lại kiểm thử

Từ root BE, dùng image PostgreSQL Alpine. Container mount repo read-only, không publish port, không có mạng, tạo hai DB mới rồi tự xóa:

```sh
docker run --rm --network none -e ORCA_DISPOSABLE_DB=1 \
  -v "$PWD:/repo:ro" --entrypoint sh postgres:16-alpine \
  /repo/packages/db/prisma/tests/run-postgres.sh
```

Đổi image thành `postgres:15-alpine` để kiểm phiên bản của infra hiện tại. Script từ chối chạy ngoài môi trường test đã khai báo. Không dùng DATABASE_URL/DIRECT_DATABASE_URL trong `.env` cho các kiểm tra này.

Kiểm tra Prisma không kết nối DB:

```sh
env DATABASE_URL=postgresql://orca_test:orca_test@localhost:5432/orca_disposable \
  DIRECT_DATABASE_URL=postgresql://orca_test:orca_test@localhost:5432/orca_disposable \
  npm run db:validate
env DATABASE_URL=postgresql://orca_test:orca_test@localhost:5432/orca_disposable \
  DIRECT_DATABASE_URL=postgresql://orca_test:orca_test@localhost:5432/orca_disposable \
  npm run db:generate
npm exec nx -- run-many -t build lint test --projects=db --skipNxCache
```

Kết quả chi tiết và giới hạn ở [ORCA-SRS-VERIFICATION.md](ORCA-SRS-VERIFICATION.md). Đã chạy các test API hiện có trong quality gate; chưa chạy acceptance API/UI cho nghiệp vụ ORCA mới, payment sandbox, load NFR hoặc backup/restore. Bảng auth/grant ngoài 69 resource tables phải được audit khi nhóm hoàn tất code; quyền theo dòng không thay field allowlist.

## SS-1268 Rate Intelligence additions

Migration `20261103090000_rate_intelligence_imports` adds PLATFORM-only, append-only `rate_collection_jobs` and `rate_snapshots`. RLS authorizes reads/inserts with the existing `carrier_purchase` resource; there are no update/delete policies. DB triggers bind manual contract import evidence to the authenticated platform actor and require every snapshot to match its completed job. Compound uniqueness versions a route/area/weight/effective-date observation; an advisory lock serializes version assignment per carrier. These snapshots are evidence for the intelligence workflow and do not alter/publish `carrier_rate_cards` or affect historical quotes. Apply and test only in a disposable database according to this handoff; never apply to a live database from an agent task.

## Shipping callback details — 21/11/2026

`20261121100000_delivery_event_details` adds normalized carrier receipt JSON, masked
`carrier_couriers` and event metadata, with shipment-scoped SELECT RLS and no direct API writes
to couriers. It replaces the tracking apply gateway without changing its worker identity,
receipt-bound job context, parent locking, state transition, dedupe or stock/ledger boundaries.
Only disposable PostgreSQL 16 testing has been performed. Apply this migration before running
updated API/worker against a target environment; source generation does not migrate its database.
