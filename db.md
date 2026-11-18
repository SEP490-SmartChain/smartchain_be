# Thiết kế database ORCA theo SRS tháng 10 năm 2026

**Trạng thái ngày 03/10/2026: đã hiện thực schema và migration trong repo; chưa apply lên DB của dự án.** Prisma hiện có 111 models/75 enums. Bốn migration ORCA, SQL integrity/RLS và kiểm thử PostgreSQL nằm trong `packages/db/prisma`. Business service/API/UI do nhóm hiện thực tiếp. Cơ chế DB đã có, lỗi tương thích code và invariant còn thuộc use case được tách rõ trong [bàn giao DB](docs/ORCA-DB-IMPLEMENTATION-HANDOFF.md).

Baseline làm việc: `Report3_Software Requirement Specification.docx`, đối chiếu Report 1 và Report 2. Chi tiết thay đổi và xung đột nguồn ở [ORCA-SRS-CHANGE-ANALYSIS.md](docs/ORCA-SRS-CHANGE-ANALYSIS.md). Snapshot đầy đủ từng field **trước ORCA** ở [DB-CURRENT-SCHEMA.md](docs/DB-CURRENT-SCHEMA.md); cấu trúc mới lấy từ [schema.prisma](packages/db/prisma/schema.prisma). Bản dictionary trước chỉnh sửa được giữ tại `docs/legacy/orca-DB-DICTIONARY.md` và chỉ dùng tra lịch sử.

## 1. Current và target

Snapshot trước ORCA có **65 models PostgreSQL, 28 enums và ba MongoDB schema nguồn**. Schema trong repo sau đợt sửa DB có **111 models, 75 enums**; MongoDB source không đổi. Chưa kiểm tra database đang chạy; không khẳng định deployment đã apply migration mới. Dictionary cũ ghi 62 bảng, vai trò cũ, tenant-owned warehouse và không payment nên không còn dùng làm thiết kế ORCA.

Thiết kế giữ `tenants` với nghĩa **Seller**. `tenant_id` tiếp tục là seller boundary trên dữ liệu hàng hóa và tài chính. Kho và tài khoản carrier thuộc ORCA; legacy ownership được giữ tường minh để cutover có đối chiếu. SRS có 56 entity logic; bảng vật lý nhiều hơn vì partial payment, provenance và immutable evidence. Đủ 46 bảng ở mục 8 đã có trong schema/migration; mô tả invariant là contract nghiệp vụ, không có nghĩa mọi use case đã chạy được.

| Khu vực                      | Snapshot trước ORCA                             | Thiết kế ORCA                                                                                                   |
| ---------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Seller                       | Tenant chỉ ACTIVE/SUSPENDED                     | Giữ ID; thêm service lifecycle riêng, debt/intake holds và liên kết hợp đồng.                                   |
| User                         | Seller `users` và ORCA `platform_users` đã tách | Giữ hai bảng; logical User trong SRS ánh xạ vào hai owner kinds.                                                |
| Role và warehouse assignment | ORCA grants đã có một phần                      | Giữ `platform_user_roles` và `platform_user_warehouses`; chỉ Seller Owner/Staff trong tenant.                   |
| Kho                          | Warehouse và blackout có tenant NOT NULL        | Kho platform dùng chung; code unique toàn mạng ORCA.                                                            |
| SKU và stock                 | Seller SKU; stock theo warehouse/product        | SKU bổ sung lot/expiry settings; stock theo seller/SKU/lot/bin.                                                 |
| Reservation                  | Product/warehouse/fulfillment, expiry bắt buộc  | Trỏ stock position + fulfillment item; PICK_ASSIGNED không auto-expire.                                         |
| Inbound/outbound             | Không có ASN, bin, lot, pick/pack/manifest      | Thêm dữ liệu thực thi vật lý và provenance; deduct ở pick, book sau pack.                                       |
| Carrier credential           | Seller BYOA + warehouse mapping                 | ORCA account theo warehouse/carrier/environment; giữ encrypted secret.                                          |
| Rule                         | Tenant routing rule                             | ORCA-owned ALLOCATION/CARRIER rules, exception theo seller/contract, version.                                   |
| Shipment                     | Một shipment duy nhất suốt đời child            | History nhiều booking, một active outbound waybill; return booking tách scope.                                  |
| Reconciliation               | Batch thuộc một tenant, uploader User           | Batch platform theo carrier, có thể chứa nhiều seller; row matched giữ seller cụ thể.                           |
| Billing                      | Quota/subscription metadata                     | Hợp đồng, tariff snapshots, billable events, invoice, deposit/debt ledger, verified payments và manual payouts. |
| Observability                | Ba Mongo schemas và tenant outbox               | Giữ masked evidence; thêm scan logs, optional inference logs; outbox hỗ trợ seller/platform events có scope rõ. |

## 2. Kiểu dữ liệu và quy tắc chung

- UUID cho entity ID; bảng nối dùng composite PK khi hợp lý. `id` không bắt buộc trên mọi bảng. `created_at` có trên event; append-only ledger không cần `updated_at` mang nghĩa được sửa.
- Số lượng là integer không âm, operation delta là integer có dấu. Khối lượng integer gram; kích thước `numeric(10,2)` cm; volume snapshot `numeric(20,6)` m³. Đơn vị nằm trong tên field/API contract.
- Tiền dùng `numeric(20,0)` VND trong target; TypeScript Decimal hoặc decimal string. Schema cũ đang dùng `numeric(14,2)` ở nhiều field: phải preflight phần lẻ và giá trị lớn, không cast/round âm thầm. Thuật toán chuyển đổi có đối chiếu tổng.
- Timestamp dùng `timestamptz`; expiry/manufacturing/business_date là `date`. Calendar nghiệp vụ Asia/Ho_Chi_Minh; kỳ `[effective_from, effective_to)` để tránh giao nhau ở boundary.
- `version int` cho record có optimistic concurrency; cập nhật có điều kiện version + current state. Tariff/rule phát hành giữ version immutable.
- Soft delete chỉ cho master data thích hợp. Ledger, invoice đã issued, signed manifest, picked provenance và financial posting không xóa mềm để sửa lịch sử.
- FK qua dữ liệu seller phải bao gồm scope: ví dụ `(tenant_id, product_id)` tham chiếu `(tenant_id, id)` unique của Product; `(tenant_id, lot_id, product_id)` xác nhận lot của cùng seller/SKU. Index hỗ trợ lookup và không làm mất referential integrity khi soft delete.
- Bản ghi do người thao tác có `actor_scope` và FK `user_id` hoặc `platform_user_id`; event SYSTEM tham chiếu job/correlation riêng. CHECK owner kind đúng và không trỏ ORCA staff vào bảng seller users. Dữ liệu lịch sử có actor chưa map phải giữ provenance, không gán giả cho admin.
- Evidence file ở object storage; DB giữ key, checksum, MIME/size đã validate và authorization reference. Không đưa file nhị phân lớn vào JSONB.

Composite FK bảo vệ ownership; RLS không thay thế FK. RLS là kiểm soát dòng, không tự che COD/cost/secret trong một dòng được đọc: repository và DTO phải select field allowlist, kết hợp view/column grant khi phù hợp. [PostgreSQL constraints](https://www.postgresql.org/docs/18/ddl-constraints.html), [PostgreSQL RLS 15](https://www.postgresql.org/docs/15/ddl-rowsecurity.html).

## 3. Identity và RLS đích

| Principal       | Identity                        | Role                                               | Phạm vi                                                                 |
| --------------- | ------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------- |
| Seller          | `users.tenant_id NOT NULL`      | SELLER_OWNER, SELLER_STAFF                         | Một seller; chỉ action được cấp và service state cho phép.              |
| ORCA office     | `platform_users`, tenantId null | ORCA_ADMIN, ORCA_ACCOUNTANT                        | Theo policy hiện có: phạm vi mọi kho, vẫn qua permission/RLS.           |
| ORCA operations | `platform_users`, tenantId null | OPS_DISPATCHER, WAREHOUSE_MANAGER, WAREHOUSE_STAFF | Assignment active theo `platform_user_warehouses` và action permission. |
| Internal worker | Service principal               | Worker action cụ thể                               | Scoped job seller/kho/aggregate; không lấy quyền từ body của người gọi. |

Migration RLS dùng transaction-local `app.actor_scope`, `app.seller_user` hoặc `app.platform_user`, `app.current_tenant`, `app.warehouse`, `app.orca_action`. Settings lấy từ principal và action được server xác thực; grant/warehouse assignment được đối chiếu hiện hành trong DB. Helper hiện tại mới có `withTenant`, `withPlatformAdmin`, `withPlatformUser`, chưa đặt đủ contract mới. SYSTEM hiện deny và cần principal riêng khi nhóm sửa worker. Không lấy `warehouseIds` hoặc `tenantId` người dùng gửi làm quyền có hiệu lực. Xem contract và giới hạn chi tiết trong [bàn giao](docs/ORCA-DB-IMPLEMENTATION-HANDOFF.md).

| Loại bảng                        | Seller branch                                                 | Platform branch                                                            | Worker branch                                      |
| -------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------- |
| Seller master/catalog            | Cùng tenant và được action cho phép                           | Chỉ những role/action có nhu cầu business; không mở mọi bảng cho mọi staff | Theo event seller đã được xác định.                |
| Warehouse execution/stock        | Read kết quả của seller; không mutate warehouse execution     | Assignment current + permission + warehouse của resource                   | Scope warehouse/seller trong job và current state. |
| Financial tables                 | Owner đọc own; Staff denied                                   | Admin scoped read, Accountant nghiệp vụ; warehouse roles denied            | Posting action riêng, durable idempotency.         |
| Platform warehouses/zones/bins   | Chỉ metadata dịch vụ phù hợp, không inventory của seller khác | Admin manage; warehouse roles operational read phù hợp                     | Maintenance operation cụ thể.                      |
| Credentials/rules/purchase costs | Không đọc secret, không quản lý                               | Admin credential; rule action cho Admin/Ops; cost action riêng             | Adapter/job cần credential qua đường kiểm soát.    |
| Carrier batch nhiều seller       | Seller không đọc raw batch                                    | Accountant xử lý; Admin permitted read                                     | Stream processor với carrier/batch context.        |

Mỗi policy phải tách `USING` và `WITH CHECK`; không để SELECT-owner policy thành FOR ALL cho bảng cấp role/kho. Policy permissive có thể kết hợp bằng OR: giữ blanket `tenant_isolation` cũ cùng policy mới có thể mở rộng quyền ngoài ý định. Migration phải kiểm kê toàn bộ policy áp dụng cho từng bảng trước cutover. Runtime không dùng superuser/BYPASSRLS hoặc migration connection. FORCE RLS không chặn superuser/BYPASSRLS, và FK/unique checks có thể bỏ qua RLS, nên cần error sanitization chống lộ dữ liệu. [PostgreSQL RLS](https://www.postgresql.org/docs/15/ddl-rowsecurity.html).

## 4. Tồn kho và thực thi vật lý

### 4.1 Physical position và lot eligibility

`inventory_stocks` ORCA: `tenant_id, product_id, lot_id, bin_id, warehouse_id, on_hand_qty, reserved_qty, position_kind, stock_state, unit_weight_g, unit_volume_m3, version`. LOT_BIN bắt buộc lot/bin và physical unit snapshots để capacity không thay theo Product master. Legacy chưa map ở RECEIVING và không sellable. Unique `(tenant_id, product_id, lot_id, bin_id)`. `available_qty = on_hand_qty - reserved_qty` là physical available; **allocatable quantity** còn phụ thuộc stock_state, lot state, expiry, SKU thresholds và warehouse eligibility. Không lấy tổng available thay cho sellable.

ProductLot bắt buộc là identity vật lý kể cả SKU không expiry; loại non-expiry dùng FIFO receipt provenance. Không có expiry giả để giả vờ FEFO. Lot code unique trong seller/SKU theo quy tắc đã chốt; không trộn hai lot code có ngày sản xuất/hạn dùng khác nhau.

Lot state toàn cục dùng SELLABLE/NEAR_EXPIRY/QUARANTINE/NEAR_EXPIRY_LOCKED/EXPIRED/RECALLED theo quyết định nghiệp vụ; stock_state theo vị trí dùng RECEIVING/SELLABLE/QUARANTINE. QUARANTINE cấp lot chỉ dùng khi toàn lô bị cách ly. Một lot có nhiều bin với QC khác nhau. Block cấp lot thắng stock SELLABLE; quarantine của một phần không tự đổi lot tốt thành unusable toàn bộ. Các phần khác stock_state phải ở vị trí riêng phù hợp zone, vì unique position không gồm stock_state.

### 4.2 Một bin một seller và concurrency

`bin_occupancies` giữ owner hiện hành; `bin_id` unique. Mọi putaway/relocation/return/dispose phải khóa hàng BinLocation trước khi kiểm tra ownership/capacity. Transaction claim occupancy, kiểm tra volume/weight, mutate stock và movement cùng lúc. Không dùng unique `(bin_id, tenant_id)` vì cách đó vẫn cho hai seller trên cùng bin.

Khi tổng lượng vật lý/reserved và inbound task đang claim bằng 0 mới release occupancy. Stock rows số dư 0 và movement lịch sử vẫn giữ seller cũ. Vì occupancy có thể đổi owner, không đặt FK lịch sử vào cặp owner hiện hành rồi khiến seller mới không thể vào bin; consistency stock dương và occupancy được kiểm tra bằng transaction/constraint trigger có parent-bin lock. Trigger/check nhiều bảng cần triển khai và integration test, không thể viết CHECK SQL tham chiếu bảng khác.

### 4.3 Bốn transaction quan trọng

1. **Receive/QC:** dùng actual received qty, lot và QC evidence. ASN declared qty không tăng tồn. Hàng nhận vật lý có thể vào RECEIVING/QUARANTINE position không allocatable; chỉ confirmed putaway vào storage hợp lệ mới SELLABLE. Không ghi IN lần hai cho cùng lượng khi chuyển receiving → storage.
2. **Allocate/reserve:** validate order/debt/COD hold; chọn plan khả thi; khóa stock theo thứ tự `(product_id, expiry/FIFO, receipt_time, stock_id)` ổn định; insert children/provenance/reservations; tăng reserved + movements + outbox. Thiếu một phần rollback toàn plan rồi ghi BACKORDER ở transaction riêng thích hợp.
3. **Confirm pick:** dedup operation; xác nhận bin/SKU/lot/task/actor; khóa reservation/stock; giảm cả reserved và on-hand theo lượng pick; append pick confirmation/provenance/movement/outbox. Một child item có thể pick nhiều lần, phải giữ từng confirmation chứ không overwrite picker cuối.
4. **Return/putback:** khóa original provenance và counters; current eligibility + reviewed QC; post đúng stock position/lot, movement, fee event và outbox. Cancel label hoặc return tracking không tự tăng tồn. Không giữ DB transaction khi gọi carrier.

CHECK: `on_hand_qty >= 0`, `reserved_qty >= 0`, `reserved_qty <= on_hand_qty`; qty reservation/pick > 0; `picked_qty <= allocated_qty`; cumulative returned không vượt lượng thực đã gửi đi từ original provenance. POST_DELIVERY chỉ lấy phần đã delivered; FAILED_DELIVERY chỉ lấy phần giao thất bại/chưa delivered. Không dùng delivered_qty làm cap chung vì hàng giao thất bại vẫn có thể hoàn về; không hoàn cùng đơn vị hai lần qua hai loại return. Hàng pick nhưng chưa gửi đi dùng putback riêng. Điều kiện tổng giữa nhiều row được thực thi bằng lock/use case và constraint trigger phù hợp. Ledger movement append-only, không sửa số dư bằng UI.

## 5. Order, booking và reverse lifecycle

Các status dưới đây mô tả contract nghiệp vụ; enum và nullable/legacy mapping thực thi lấy từ Prisma. Các enum ORCA đã được thêm/mở rộng, nhưng state transitions và API mapping vẫn cần consumer hiện thực đúng.

| Aggregate      | Trạng thái và nhánh cần biểu diễn                                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Seller service | PENDING_ACTIVATION, ACTIVE, SUSPENDED, CLOSED; email/contract/payment/debt hold riêng.                                                    |
| Contract       | DRAFT, accepted standard hoặc confirmed custom, TERMINATING, TERMINATED; giữ version/evidence.                                            |
| ASN            | DRAFT, SUBMITTED, ARRIVED, RECEIVING, DISCREPANCY, READY_FOR_PUTAWAY, COMPLETED, CANCELLED; state không replace QC từng line.             |
| Lot            | SELLABLE/NEAR_EXPIRY; QUARANTINE, NEAR_EXPIRY_LOCKED, EXPIRED, RECALLED chặn allocation; partial quarantine theo stock position riêng.    |
| Sales order    | RECEIVED, VALIDATING, VALIDATED, ON_HOLD, BACKORDER, MANUAL_REVIEW; operational/terminal state aggregate từ children.                     |
| Reservation    | ACTIVE → PICK_ASSIGNED → CONSUMED; RELEASED/EXPIRED cho phần chưa pick; quantity counters cho partial pick.                               |
| Fulfillment    | STOCK_RESERVED → PICK_ASSIGNED → PICKING → PICKED → PACKED → LABEL_VERIFYING hoặc LABEL_CREATED → HANDED_OVER; exception/cancel branches. |
| Booking        | INTENT/REQUESTED, UNKNOWN, CONFIRMED, CANCEL_REQUESTED, CANCEL_UNKNOWN, CANCELLED, FAILED; unknown vẫn khóa active booking slot.          |
| Return         | REQUESTED, AUTHORIZED, IN_TRANSIT, ARRIVED, INSPECTING, REVIEW_PENDING, RESTOCKED/QUARANTINED/COMPLETED.                                  |
| Invoice        | DRAFT → ISSUED; issued document immutable, payment status derived separately.                                                             |
| Payment        | PENDING, VERIFYING, VERIFIED, FAILED, EXPIRED; uncertain pending query trước expire; VOID/refund chỉ nếu provider contract có.            |
| Statement      | DRAFT → SENT → CONFIRMED/AUTO_CONFIRMED → APPROVED → PAID; disputed lines có state riêng.                                                 |

Parent order item quantities = tổng child assignments trong successful allocation; no partial holds khi BACKORDER. WITHDRAWAL reuse fulfillment nhưng có requested warehouse/lot, buyer COD = 0 và không sales quota. ASN và withdrawal warehouse choice của seller không bị chặn bởi rule cấm chọn warehouse của sales order.

SRS giới hạn ba automatic child parcels và ba warehouse demo. Không dùng `ALLOW_SPLIT_ORDER` theo tenant như thiết kế cũ. PACKED requires content verification + actual weight/dimensions; không book dựa solely on SKU estimate.

Booking history chuyển Shipment relation thành một-nhiều. `UNIQUE(carrier_id, tracking_number)` vẫn giữ khi tracking đã biết; pending intent tracking nullable. OUTBOUND có unique active slot trên `fulfillment_order_id` với predicate `direction = 'OUTBOUND' AND active = true`, bao gồm UNKNOWN/CANCEL_UNKNOWN. RETURN có unique active slot riêng trên `return_order_id`; không áp guard outbound cho các return case khác nhau của cùng child. Carrier lookup/cancel must confirm old slot trước cấp slot mới; không dùng predicate `cancelled_at IS NULL` đơn giản vì completed booking không còn active nhưng vẫn không cancelled. Unique partial index chỉ bảo vệ concurrency slot, không tự đảm bảo carrier bên ngoài chưa tạo vận đơn. Lifecycle đã handover/delivered không được book outbound mới chỉ vì active slot trống.

Signed manifest immutable; manifest shipment unique, cùng warehouse/account/direction và confirmed waybill. Return phải trỏ original fulfillment item-lot; không tạo lot mới để che mất dấu gốc. Disposal cần consent hoặc explicit expired/recalled policy, evidence và authority. Cycle count blind + snapshot/cut-off, không overwrite stock theo một expected snapshot đã lỗi thời.

## 6. Hợp đồng và sổ tiền

### 6.1 Onboarding nhiều chiều

Tách email verification, standard acceptance/custom confirmation, initial obligations và service state. Contract ghi `agreement_version_id` hoặc signed-file reference, `accepted_by/at`, `confirmed_by/at`, tariff versions, deposit, credit limit và hiệu lực. Standard branch không có điều kiện Admin approval; custom branch không được activate chỉ do seller bấm accept.

Initial plan fee và deposit là hai obligation có purpose khác nhau. `payment_allocations` hỗ trợ payment chia obligation và nhiều receipts trả một obligation. Chỉ total **verified allocated money** đạt đủ required initial obligations mới activate. Deposit đi DEPOSIT account, không service revenue. Partial/overpayment có evidence; khoản dư không biến thành wallet nạp/rút tùy ý.

### 6.2 Giá và fee events

Carrier rate card = **purchase cost**; seller freight tariff = **sell price**; service tariff = receiving/storage/pick/pack/material/return/overage. Mỗi event giữ event-time, tariff version, quantity/unit, unit price, computed amount và source key. Effective windows không chồng nhau cho cùng dimensions; signed invoice line giữ snapshot ngay cả master thay đổi.

Billable event unique `(tenant_id, fee_type, ref_type, ref_id, component_key)`; `component_key` chỉ dùng khi một source có nhiều line/time slice hợp lệ. Ví dụ storage reference là snapshot seller/date hoặc dimension bucket, không dùng ngày chạy job; quota event reference parent SALES order, không child. Thêm component không được tạo lối bỏ dedup BR-35.

Invoice issuance unique contract + obligation/document type + period; acceptance replay trả existing invoice. Plan change kỳ sau, downgrade kiểm tra stocked warehouses. Quarantine và receiving stock có thể vẫn accountable storage theo contract; snapshot phải tính nguồn physical quantity duy nhất, không đếm cả receipt pending và stock đã putaway cho cùng lượng. Snapshot lưu SKU dimension basis và formula để audit, không recompute invoice cũ khi Product dimensions đổi.

### 6.3 Financial ledger và payout

Seller ledger có `account_kind = OPERATING | DEPOSIT`, `signed_amount_vnd`, `entry_type`, source reference, posting time và immutable evidence. Số dư là tổng postings; cache balance chỉ là projection có reconciliation, không cho sửa trực tiếp. Entry DEPOSIT không được cộng vào available payout/credit-limit calculation như tiền tự do.

COD_CREDIT chỉ sau verified carrier remittance; shipment delivered chỉ tạo expected COD. `reconciliation_postings` giữ unique completed effect theo shipment/effect kind, không chỉ `(batch_id,row_number)`. Adjustment sau dispute là effect mới có explicit parent posting, không post COD gốc lần hai ở batch khác.

Gross/net remittance ghi tách amount collected, amount remitted, withheld purchase freight và basis. Nếu carrier đã giữ phí mua, normalize gross COD hoặc ghi carrier-withheld component rõ ràng trước khi charge sell tariff, tránh giảm cùng khoản hai lần. Payout eligibility chỉ lấy verified, unspent, undisputed positive operating amount; debt ageing dựa obligation due date/history, không chỉ net balance âm tại hôm nay.

Payout statement lines tham chiếu ledger và khoản included có cùng dấu với source; ledger entry có thể được chia allocation nên không áp unique một line suốt đời vào mỗi ledger row. Lock source ledger/allocations và enforce tổng trị tuyệt đối đã consumed + reserved + held <= trị tuyệt đối source, cho cả credit và fee debit. Debit đã bù trừ trong một payout phải được đánh dấu consumed cùng credit, tránh charge lại ở kỳ sau. Eligible net bằng tổng signed lines sau khi giữ phần disputed; chỉ net dương mới có transfer. Resolved dispute carry forward linked line/adjustment; original statement đã review không bị overwrite. `payout_transfers` giữ external bank reference unique theo bank/source namespace, amount, approved statement và evidence; chỉ confirmed transfer mới post PAYOUT + PAID atomically.

Monday/Tuesday deadline/Wednesday schedule lưu timezone/cut-off snapshot. Đến hạn chỉ auto-confirm eligible undisputed lines. Deposit closeout offset có approved reference riêng; không refund/close khi stock, debt, final charges hoặc dispute còn mở.

### 6.4 Payment adapter và replay

Payment records dùng `provider`, `environment`, `internal_reference`, `provider_order_id`, `provider_transaction_id`, amount/currency, obligation allocation và verification evidence. `txn_ref` là tên field provider nếu contract xác nhận, không phải assumption toàn hệ thống. Unique reference namespace gồm provider/environment/merchant để sandbox và production không trùng.

BR-61 có xung đột kỹ thuật: SePay Payment Gateway checkout dùng HMAC-SHA256; IPN tài liệu hiện tại có `X-Secret-Key` theo auth config, khác bank webhook. Không hardcode HMAC-SHA512 từ SRS vào adapter. Chốt đúng sản phẩm/schema/auth sandbox trước code. Callback authenticated còn phải kiểm merchant, reference, amount, currency và current state; browser ReturnUrl không post tiền. Late callback sau local timeout phải query/review bằng verified evidence, không bỏ một payment thực đã thành công hoặc post hai lần. [SePay checkout](https://developer.sepay.vn/en/cong-thanh-toan/API/don-hang/form-thanh-toan), [SePay IPN](https://developer.sepay.vn/vi/cong-thanh-toan/IPN).

## 7. ERD rút gọn của mô hình đích

Đây là sơ đồ đề xuất để đọc quan hệ chính; không thay diagram đã chốt của nhóm hoặc migration thực thi.

```mermaid
erDiagram
  Seller ||--o{ Product : owns
  Product ||--o{ Lot : identifies
  Warehouse ||--o{ WarehouseZone : contains
  WarehouseZone ||--o{ BinLocation : contains
  Lot ||--o{ InventoryStock : positioned
  BinLocation ||--o{ InventoryStock : holds
  Seller ||--o{ Order : submits
  Order ||--|{ OrderItem : contains
  Order ||--o{ FulfillmentOrder : splits
  OrderItem ||--o{ FulfillmentItem : allocated
  FulfillmentOrder ||--|{ FulfillmentItem : contains
  FulfillmentItem ||--o{ FulfillmentItemLot : traces
  InventoryStock ||--o{ FulfillmentItemLot : source
  FulfillmentItemLot ||--o{ PickConfirmation : picked
  FulfillmentOrder ||--o{ Shipment : booking_history
  FulfillmentOrder ||--o{ ReturnOrder : returned
  ReturnOrder ||--|{ ReturnLine : contains
  FulfillmentItemLot ||--o{ ReturnLine : original_lot
```

```mermaid
erDiagram
  Seller ||--o{ Contract : signs
  Contract ||--o{ PaymentObligation : requires
  Contract ||--o{ Invoice : billed
  Invoice ||--|{ InvoiceLine : contains
  BillableEvent ||--o| InvoiceLine : invoiced
  PaymentTransaction ||--o{ PaymentAllocation : applies
  PaymentObligation ||--o{ PaymentAllocation : satisfied
  Seller ||--o{ SellerLedgerEntry : posted
  ReconciliationPosting ||--o{ SellerLedgerEntry : credits
  PayoutStatement ||--|{ PayoutLine : includes
  SellerLedgerEntry ||--o{ PayoutLine : allocates
  PayoutStatement ||--o{ PayoutTransfer : evidenced
```

## 8. Danh mục bảng bổ sung và thay thế ORCA

Tất cả 46 bảng bên dưới **đã có trong Prisma và migration ORCA trong repo**. `carrier_accounts` thay ownership của credential cũ; hai bảng AI là optional. Field liệt kê mô tả ý nghĩa thiết kế; source chính xác gồm field bổ sung, composite FK, nullable/legacy mapping và indexes nằm trong Prisma/SQL. Trừ bảng nối có PK riêng, dùng `id UUID PK`, `created_at timestamptz`; record mutable có `updated_at` và version khi cần. Không tự động `ON DELETE CASCADE` vào tài chính hoặc provenance.

Các FK và unique/cross-row invariant mô tả riêng sau mỗi bảng. Field JSONB dùng cho validated snapshot/evidence, không thay quantity, owner, status hoặc accounting amount cần constraint.

Có **46 bảng bổ sung/thay thế** trong danh mục này: 43 baseline, một `carrier_accounts` thay ownership credential, hai optional AI. Cộng 65 models cũ được giữ thành 111 models. Invariant cross-row bên dưới cần đọc cùng bảng phân chia DB/use case trong tài liệu bàn giao; các CHECK không tự thực hiện toàn bộ lifecycle.

### 8.1 seller_contracts

**Scope:** SELLER. **Trace:** UC-08–UC-13, UC-122, UC-136.

| Field tối thiểu                 | Kiểu và ý nghĩa                                  |
| ------------------------------- | ------------------------------------------------ |
| `tenant_id`                     | uuid FK — Seller                                 |
| `contract_kind`                 | enum — STANDARD hoặc CUSTOM                      |
| `agreement_version_ref`         | text — version agreement đã chấp nhận            |
| `plan_version_id`               | uuid FK — service_plan_versions                  |
| `service_tariff_version_id`     | uuid FK — đơn giá dịch vụ                        |
| `freight_tariff_version_id`     | uuid FK — bảng giá bán seller                    |
| `status`                        | enum — contract lifecycle độc lập service        |
| `accepted_by_user_id`           | uuid nullable FK — standard acceptance           |
| `accepted_at`                   | timestamptz nullable — thời điểm chấp nhận       |
| `confirmed_by_platform_user_id` | uuid nullable FK — custom confirmation           |
| `confirmed_at`                  | timestamptz nullable — thời điểm xác nhận        |
| `signed_evidence_key`           | text nullable — bản ký offline                   |
| `effective_from`                | date — kỳ bắt đầu                                |
| `effective_to`                  | date nullable — kỳ kết thúc                      |
| `deposit_required_vnd`          | numeric(20,0) — obligation riêng                 |
| `credit_limit_vnd`              | numeric(20,0) — giới hạn nợ                      |
| `claim_cap_vnd`                 | numeric(20,0) — trần claim                       |
| `closure_requested_at`          | timestamptz nullable — đóng hợp đồng có kiểm tra |

**FK và invariant:** FK seller và ba version phải có hiệu lực; STANDARD phải có accepted evidence, CUSTOM có Admin confirmation/signed evidence. Chống hai contract active chồng kỳ theo policy đã chốt; invoice/deposit reference không được xóa khi terminate. Contract chưa đủ payment không làm service ACTIVE.

### 8.2 service_plan_versions

**Scope:** PLATFORM. **Trace:** UC-12, UC-117, UC-120, UC-122.

| Field tối thiểu                 | Kiểu và ý nghĩa                          |
| ------------------------------- | ---------------------------------------- |
| `plan_id`                       | uuid FK — subscription_plans hiện có     |
| `version_no`                    | int — phiên bản immutable                |
| `monthly_fee_vnd`               | numeric(20,0) — phí kỳ                   |
| `sales_order_allowance`         | int — quota parent sales order           |
| `storage_allowance_m3`          | numeric(20,6) — volume trong gói         |
| `warehouse_allowance`           | int — số kho cho phép có stock           |
| `included_services`             | jsonb — schema quota receiving/pick/pack |
| `effective_from`                | timestamptz — bắt đầu                    |
| `effective_to`                  | timestamptz nullable — kết thúc          |
| `published_by_platform_user_id` | uuid FK — người phát hành                |

**FK và invariant:** UNIQUE(plan_id,version_no); nonnegative price/quota, warehouse_allowance > 0. Contract giữ version. Downgrade chỉ kỳ sau và kiểm stocked warehouses. Quota JSON có schema version, không nhận arbitrary fee code.

### 8.3 service_tariff_versions

**Scope:** PLATFORM. **Trace:** UC-09, UC-117, UC-120–UC-121.

| Field tối thiểu                 | Kiểu và ý nghĩa                 |
| ------------------------------- | ------------------------------- |
| `code`                          | text — định danh bảng dịch vụ   |
| `version_no`                    | int — version                   |
| `effective_from`                | timestamptz — hiệu lực          |
| `effective_to`                  | timestamptz nullable — kết thúc |
| `status`                        | enum — DRAFT/PUBLISHED/RETIRED  |
| `published_by_platform_user_id` | uuid FK — người phát hành       |

**FK và invariant:** UNIQUE(code,version_no); published immutable. Contract references version; không hardcode giá minh họa trong code.

### 8.4 service_tariff_lines

**Scope:** PLATFORM. **Trace:** UC-117, UC-120–UC-121.

| Field tối thiểu     | Kiểu và ý nghĩa                                    |
| ------------------- | -------------------------------------------------- |
| `tariff_version_id` | uuid FK — service_tariff_versions                  |
| `fee_type`          | text — receiving/storage/pick/pack/material/return |
| `unit`              | text — unit tính phí rõ ràng                       |
| `lower_bound`       | numeric — đầu tier                                 |
| `upper_bound`       | numeric nullable — cuối tier                       |
| `unit_price_vnd`    | numeric(20,0) — đơn giá                            |
| `rounding_policy`   | jsonb — rule lượng làm tròn có schema              |

**FK và invariant:** UNIQUE(version,fee_type,unit,lower_bound); tiers cùng fee/unit không overlap; CHECK upper > lower, price >= 0. Phải phân biệt included quota và overage. Effective dates theo version.

### 8.5 seller_freight_tariff_versions

**Scope:** PLATFORM. **Trace:** UC-09, UC-118–UC-119.

| Field tối thiểu   | Kiểu và ý nghĩa                                              |
| ----------------- | ------------------------------------------------------------ |
| `code`            | text — bảng giá bán                                          |
| `version_no`      | int — version                                                |
| `effective_from`  | timestamptz — hiệu lực                                       |
| `effective_to`    | timestamptz nullable — kết thúc                              |
| `status`          | enum — phát hành                                             |
| `reference_basis` | jsonb — nguồn reference list price/lane dùng kiểm constraint |

**FK và invariant:** UNIQUE(code,version_no); bảng bán tách carrier purchase. Contract link version; snapshot tại waybill không đổi theo fallback.

### 8.6 seller_freight_tariff_lines

**Scope:** PLATFORM. **Trace:** UC-118–UC-119.

| Field tối thiểu     | Kiểu và ý nghĩa                            |
| ------------------- | ------------------------------------------ |
| `tariff_version_id` | uuid FK — version bán                      |
| `direction`         | enum — OUTBOUND/RETURN                     |
| `lane_code`         | text — ví dụ Z1/Z2/Z3 theo definition chốt |
| `min_weight_g`      | int — đầu band                             |
| `max_weight_g`      | int nullable — cuối band                   |
| `base_price_vnd`    | numeric(20,0) — giá cơ bản                 |
| `step_weight_g`     | int — step                                 |
| `step_price_vnd`    | numeric(20,0) — giá mỗi step               |
| `rounding_policy`   | jsonb — rule bậc cân                       |

**FK và invariant:** FK version; unique lane/direction/lower band; non-overlap, complete coverage với service được hỗ trợ, positive step. Không dùng purchase rate card tính giá seller.

### 8.7 warehouse_zones

**Scope:** PLATFORM WAREHOUSE. **Trace:** UC-21–UC-24.

| Field tối thiểu | Kiểu và ý nghĩa                             |
| --------------- | ------------------------------------------- |
| `warehouse_id`  | uuid FK — ORCA warehouse                    |
| `code`          | text — mã khu                               |
| `zone_type`     | enum — RECEIVING/STORAGE/PACKING/QUARANTINE |
| `is_active`     | boolean — trạng thái                        |

**FK và invariant:** UNIQUE(warehouse_id,code); no seller owner. Bin operation phải tương thích zone; deactivation không làm mất stock/tasks.

### 8.8 bin_locations

**Scope:** PLATFORM WAREHOUSE. **Trace:** UC-22–UC-24, UC-42–UC-44.

| Field tối thiểu | Kiểu và ý nghĩa                   |
| --------------- | --------------------------------- |
| `warehouse_id`  | uuid FK — scope query             |
| `zone_id`       | uuid FK — zone cùng warehouse     |
| `code`          | text — mã bin unique warehouse    |
| `barcode`       | text — mã label resolve được bin  |
| `max_weight_g`  | bigint — sức chứa trọng lượng     |
| `max_volume_m3` | numeric(20,6) — sức chứa thể tích |
| `is_active`     | boolean — bin còn sử dụng         |
| `version`       | int — khóa concurrency            |

**FK và invariant:** UNIQUE(warehouse_id,code), UNIQUE(barcode) trong barcode namespace; composite FK warehouse/zone. Chỉ deactivate khi physically empty và không pending task. Capacity được kiểm dưới bin lock.

### 8.9 bin_occupancies

**Scope:** PLATFORM WAREHOUSE và SELLER OWNER REF. **Trace:** BR-03, UC-42–UC-44.

| Field tối thiểu | Kiểu và ý nghĩa                        |
| --------------- | -------------------------------------- |
| `bin_id`        | uuid PK FK — một current owner mỗi bin |
| `tenant_id`     | uuid FK — seller đang chiếm            |
| `claimed_at`    | timestamptz — nhận quyền chiếm bin     |
| `version`       | int — concurrency                      |

**FK và invariant:** PK bin_id, không unique pair cho hai owner. Lock BinLocation để claim/release; positive stock và pending tasks phải cùng owner. Hàng số dư 0/history không FK vào current owner thay đổi; invariant cross-row cần transaction/trigger test.

### 8.10 product_lots

**Scope:** SELLER. **Trace:** UC-29, UC-38, UC-48, UC-51–UC-63.

| Field tối thiểu     | Kiểu và ý nghĩa                      |
| ------------------- | ------------------------------------ |
| `tenant_id`         | uuid FK — seller                     |
| `product_id`        | uuid FK — SKU cùng seller            |
| `lot_code`          | text — mã lô                         |
| `manufactured_on`   | date nullable — ngày sản xuất        |
| `expires_on`        | date nullable — ngày hết hạn         |
| `first_received_at` | timestamptz — FIFO/tie breaker basis |
| `status`            | enum — lot block/expiry/recall state |
| `recall_reason`     | text nullable — lý do                |
| `recalled_at`       | timestamptz nullable — thời điểm     |
| `version`           | int — concurrency                    |

**FK và invariant:** UNIQUE(tenant_id,product_id,lot_code) theo lot-identity policy chốt. Expiry-enabled SKU bắt buộc expires_on; CHECK ngày hợp lệ. Index(tenant_id,product_id,status,expires_on,first_received_at). Không regenerate lot khi return.

### 8.11 inbound_shipments

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-31–UC-37.

| Field tối thiểu       | Kiểu và ý nghĩa                         |
| --------------------- | --------------------------------------- |
| `tenant_id`           | uuid FK — seller                        |
| `warehouse_id`        | uuid FK — seller chọn kho đủ điều kiện  |
| `asn_code`            | text — số ASN                           |
| `external_reference`  | text nullable — stable intake reference |
| `status`              | enum — lifecycle ASN                    |
| `expected_arrival_at` | timestamptz nullable — lịch đến         |
| `arrived_at`          | timestamptz nullable — check-in         |
| `submitted_at`        | timestamptz nullable — submit           |
| `carton_label_refs`   | jsonb — label identifiers               |
| `created_by_user_id`  | uuid FK — Owner hoặc Staff              |
| `version`             | int — edit draft                        |

**FK và invariant:** UNIQUE(tenant_id,asn_code), external ref dedup có namespace. FK warehouse platform; seller service/plan checks lúc submit. Draft không tăng stock. Không cancel phần đã nhận vật lý bằng thao tác xóa.

### 8.12 inbound_lines

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-31–UC-43.

| Field tối thiểu       | Kiểu và ý nghĩa           |
| --------------------- | ------------------------- |
| `tenant_id`           | uuid FK — seller          |
| `inbound_shipment_id` | uuid FK — ASN cùng seller |
| `product_id`          | uuid FK — SKU             |
| `declared_qty`        | int — dự kiến             |
| `declared_lot_code`   | text nullable — khai báo  |
| `declared_expiry_on`  | date nullable — khai báo  |
| `line_no`             | int — dòng ASN            |

**FK và invariant:** UNIQUE(asn,line_no); qty > 0. Không overwrite declared_qty bằng actual_qty: discrepancy cần cả hai. SKU ownership và dimensions bắt buộc khi submit.

### 8.13 receiving_records

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-37–UC-41.

| Field tối thiểu                | Kiểu và ý nghĩa                         |
| ------------------------------ | --------------------------------------- |
| `tenant_id`                    | uuid FK — seller                        |
| `warehouse_id`                 | uuid FK — receiving scope               |
| `inbound_line_id`              | uuid FK — dòng khai báo                 |
| `lot_id`                       | uuid FK — actual lot                    |
| `received_qty`                 | int — actual counted                    |
| `accepted_qty`                 | int — approved good qty                 |
| `quarantined_qty`              | int — pending/blocked qty               |
| `rejected_qty`                 | int — rejected disposition              |
| `qc_state`                     | enum — PENDING/REVIEW_REQUIRED/APPROVED |
| `approved_by_platform_user_id` | uuid nullable FK — Warehouse Manager    |
| `received_by_platform_user_id` | uuid FK — receiver                      |
| `received_at`                  | timestamptz — physical event            |
| `operation_key`                | text — scan/receipt dedup               |
| `evidence_key`                 | text nullable — file evidence           |

**FK và invariant:** UNIQUE(tenant_id,operation_key); all qty >= 0; classifications conserve received qty theo state. Lot/Product/ASN cùng seller. Short shelf-life quarantine. Approval không sửa quantity đã chuyển thành immutable stock movement; correction có explicit reference.

### 8.14 qc_results

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-39–UC-41.

| Field tối thiểu                 | Kiểu và ý nghĩa                   |
| ------------------------------- | --------------------------------- |
| `receiving_record_id`           | uuid FK — receipt subject         |
| `tenant_id`                     | uuid FK — seller                  |
| `inspection_version`            | int — history version             |
| `condition_code`                | text — loại kiểm tra              |
| `qty`                           | int — lượng thuộc classification  |
| `reason`                        | text — giải thích                 |
| `evidence_key`                  | text nullable — hình/tài liệu     |
| `inspected_by_platform_user_id` | uuid FK — inspector               |
| `reviewed_by_platform_user_id`  | uuid nullable FK — Manager        |
| `status`                        | enum — PROPOSED/APPROVED/REJECTED |

**FK và invariant:** UNIQUE(receipt,inspection_version,condition_code) theo classification schema; reject conflicting classifications. Entity QCResult giữ history riêng; không overwrite evidence đã được duyệt.

### 8.15 putaway_tasks

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-42–UC-44, UC-50, UC-109.

| Field tối thiểu                | Kiểu và ý nghĩa                          |
| ------------------------------ | ---------------------------------------- |
| `tenant_id`                    | uuid FK — seller                         |
| `warehouse_id`                 | uuid FK — origin/destination cùng kho    |
| `task_kind`                    | enum — INBOUND/PUTBACK/RETURN/RELOCATION |
| `source_ref_type`              | text — receipt/pick/return               |
| `source_ref_id`                | uuid — provenance                        |
| `lot_id`                       | uuid FK — original lot                   |
| `from_bin_id`                  | uuid nullable FK — physical source       |
| `to_bin_id`                    | uuid FK — compatible target              |
| `qty`                          | int — quantity                           |
| `confirmed_qty`                | int — partial progress                   |
| `status`                       | enum — OPEN/ASSIGNED/COMPLETED/CANCELLED |
| `assigned_to_platform_user_id` | uuid nullable FK — worker                |
| `operation_key`                | text — idempotency                       |

**FK và invariant:** Unique source line/component cho active task và operation confirmation. Same seller/warehouse, capacity/zone/lot checked dưới lock. Confirm stock+paired movement+outbox atomically; zero double receive.

### 8.16 fulfillment_item_lots

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-48, UC-60–UC-62, UC-82, UC-109.

| Field tối thiểu       | Kiểu và ý nghĩa                    |
| --------------------- | ---------------------------------- |
| `tenant_id`           | uuid FK — seller                   |
| `fulfillment_item_id` | uuid FK — child demand line        |
| `stock_id`            | uuid FK — vị trí gốc               |
| `lot_id`              | uuid FK — provenance               |
| `bin_id`              | uuid FK — provenance               |
| `pick_wave_id`        | uuid nullable FK — work assignment |
| `allocated_qty`       | int — lượng giữ                    |
| `picked_qty`          | int — confirmed pick total         |
| `returned_qty`        | int — received return total        |
| `version`             | int — counter lock                 |

**FK và invariant:** FK tenant/item/stock/lot/SKU/warehouse consistent; quantities bounded. Index(lot_id,fulfillment_item_id) cho trace 10k orders. Pick history ở pick_confirmations; return original provenance. Không xóa sau pick.

### 8.17 pick_waves

**Scope:** PLATFORM WAREHOUSE. **Trace:** UC-80–UC-84.

| Field tối thiểu                | Kiểu và ý nghĩa                                         |
| ------------------------------ | ------------------------------------------------------- |
| `warehouse_id`                 | uuid FK — wave thuộc một kho                            |
| `wave_code`                    | text — định danh                                        |
| `cutoff_at`                    | timestamptz — SLA basis                                 |
| `status`                       | enum — PLANNED/ASSIGNED/IN_PROGRESS/COMPLETED/EXCEPTION |
| `assigned_to_platform_user_id` | uuid nullable FK — picker                               |
| `created_by_platform_user_id`  | uuid FK — Manager                                       |
| `version`                      | int — concurrent assignment                             |

**FK và invariant:** UNIQUE(warehouse_id,wave_code); wave có thể chứa nhiều seller nhưng line ownership vẫn riêng. Assignment current; PICK_ASSIGNED không reservation sweep. Inventory/financial DTO projections khác nhau.

### 8.18 pick_confirmations

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-82–UC-84, BR-32.

| Field tối thiểu              | Kiểu và ý nghĩa                  |
| ---------------------------- | -------------------------------- |
| `tenant_id`                  | uuid FK — seller                 |
| `fulfillment_item_lot_id`    | uuid FK — exact source           |
| `qty`                        | int — lượng pick lần này         |
| `picked_by_platform_user_id` | uuid FK — actor                  |
| `picked_at`                  | timestamptz — evidence           |
| `operation_key`              | text — scan dedup                |
| `substitution_approval_ref`  | uuid nullable — manager evidence |

**FK và invariant:** UNIQUE(tenant_id,operation_key); append-only, qty > 0. Transaction guard cumulative pick <= approved allocation. Store repeated confirmations, không chỉ picker/timestamp cuối cùng.

### 8.19 packing_records

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-85–UC-86.

| Field tối thiểu              | Kiểu và ý nghĩa                       |
| ---------------------------- | ------------------------------------- |
| `tenant_id`                  | uuid FK — seller                      |
| `fulfillment_order_id`       | uuid FK — parcel                      |
| `content_verified_at`        | timestamptz nullable — check contents |
| `actual_weight_g`            | int — physical mass                   |
| `actual_length_cm`           | numeric(10,2) — L                     |
| `actual_width_cm`            | numeric(10,2) — W                     |
| `actual_height_cm`           | numeric(10,2) — H                     |
| `packed_by_platform_user_id` | uuid FK — actor                       |
| `packed_at`                  | timestamptz nullable — PACKED event   |
| `evidence_key`               | text nullable — packing evidence      |
| `version`                    | int — edits trước freeze              |

**FK và invariant:** UNIQUE(fulfillment_order_id) cho active packing record; all measurements > 0. Finalized snapshot immutable hoặc versioned amendment trước label mới được phép; PACKED chỉ khi contents verified. Field money không có trong warehouse DTO.

### 8.20 packing_material_usages

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-87, UC-120.

| Field tối thiểu     | Kiểu và ý nghĩa                        |
| ------------------- | -------------------------------------- |
| `tenant_id`         | uuid FK — seller                       |
| `packing_record_id` | uuid FK — parcel                       |
| `material_code`     | text — loại vật tư                     |
| `qty`               | numeric(12,3) — lượng và unit xác định |
| `unit`              | text — unit                            |
| `operation_key`     | text — event reference                 |

**FK và invariant:** UNIQUE(tenant_id,operation_key); qty > 0. Billable event cùng source, replay không thu lại. Không biến thành procurement subsystem ngoài phạm vi.

### 8.21 manifests

**Scope:** PLATFORM WAREHOUSE. **Trace:** UC-88–UC-90.

| Field tối thiểu              | Kiểu và ý nghĩa                      |
| ---------------------------- | ------------------------------------ |
| `warehouse_id`               | uuid FK — kho bàn giao               |
| `carrier_account_id`         | uuid FK — account cùng kho           |
| `manifest_code`              | text — mã                            |
| `status`                     | enum — DRAFT/SIGNED                  |
| `parcel_count`               | int — tổng verified                  |
| `signed_at`                  | timestamptz nullable — handover time |
| `signed_by_platform_user_id` | uuid nullable FK — staff             |
| `carrier_ack_ref`            | text nullable — evidence             |
| `evidence_key`               | text nullable — chữ ký/biên bản      |

**FK và invariant:** UNIQUE(warehouse_id,manifest_code); SIGNED immutable, number equals membership count; lock membership while signing. Tracking courier pickup không thay physical acknowledgement.

### 8.22 manifest_shipments

**Scope:** PLATFORM WAREHOUSE và SELLER REF. **Trace:** UC-88–UC-89.

| Field tối thiểu | Kiểu và ý nghĩa                            |
| --------------- | ------------------------------------------ |
| `manifest_id`   | uuid PK FK — manifest                      |
| `shipment_id`   | uuid PK FK — waybill                       |
| `tenant_id`     | uuid FK — seller của parcel                |
| `confirmed_at`  | timestamptz nullable — verified membership |

**FK và invariant:** Composite PK(manifest_id,shipment_id), UNIQUE(shipment_id); same warehouse/carrier account and eligible booked state. Signed membership no UPDATE/DELETE.

### 8.23 carrier_accounts

**Scope:** PLATFORM WAREHOUSE. **Trace:** UC-92–UC-95, UC-99–UC-101.

| Field tối thiểu         | Kiểu và ý nghĩa                            |
| ----------------------- | ------------------------------------------ |
| `warehouse_id`          | uuid FK — account pickup scope             |
| `carrier_id`            | uuid FK — hãng                             |
| `environment`           | enum — SANDBOX/PRODUCTION                  |
| `auth_type`             | enum — adapter auth type                   |
| `encrypted_credentials` | jsonb — encrypted envelope                 |
| `masked_preview`        | text — public metadata                     |
| `pickup_mapping`        | jsonb — account-specific mapping           |
| `status`                | enum — UNVERIFIED/CONNECTED/FAILED/REVOKED |
| `last_health_at`        | timestamptz nullable — health evidence     |
| `key_version`           | text — encryption rotation version         |

**FK và invariant:** Thay TenantCarrierCredential + WarehouseCarrierCredential ownership. Active default unique warehouse/carrier/environment theo policy; giữ old account references cho history. Không di chuyển credential seller thành ORCA credential chỉ bằng đổi tenant_id.

### 8.24 return_orders

**Scope:** SELLER và ORIGIN WAREHOUSE. **Trace:** UC-105–UC-111.

| Field tối thiểu                  | Kiểu và ý nghĩa                                                                |
| -------------------------------- | ------------------------------------------------------------------------------ |
| `tenant_id`                      | uuid FK — seller                                                               |
| `fulfillment_order_id`           | uuid FK — original child                                                       |
| `origin_warehouse_id`            | uuid FK — kho gốc                                                              |
| `return_kind`                    | enum — FAILED_DELIVERY/POST_DELIVERY                                           |
| `status`                         | enum — lifecycle return                                                        |
| `requested_at`                   | timestamptz — request                                                          |
| `authorized_by_platform_user_id` | uuid nullable FK — review                                                      |
| `arrived_at`                     | timestamptz nullable — starts 48h deadline                                     |
| `inspection_due_at`              | timestamptz nullable — deadline snapshot                                       |
| `external_return_ref`            | text nullable — event dedup                                                    |
| `version`                        | int — optimistic lifecycle revision                                            |
| `reason`                         | text nullable — bounded request reason                                         |
| `reverse_parcel`                 | jsonb nullable — declared measured reverse parcel, frozen at Ops authorization |
| `pickup_address`                 | jsonb nullable — private request snapshot                                      |

**FK và invariant:** Unique external ref namespace; POST_DELIVERY within RETURN_WINDOW_DAYS và delivered child. Không giả tạo warehouse chuyển kho; return freight seller paid. Reverse shipment references return case, không overwrite outbound shipment.

Sprint 6 P3 uses `post:<operationId>` / `failed:<shipmentId>` namespaces, locked
source caps and live action-specific RLS. Separate restricted-worker
`return_event_receipts` and `return_event_failures` retain consumer dedup and
bounded retry without changing shipment fanout state. See
[implementation and integration limits](docs/SPRINT6-P3-RETURNS-RECALL.md).

### 8.25 return_lines

**Scope:** SELLER và ORIGIN WAREHOUSE. **Trace:** UC-107–UC-111.

| Field tối thiểu                 | Kiểu và ý nghĩa                                |
| ------------------------------- | ---------------------------------------------- |
| `tenant_id`                     | uuid FK — seller                               |
| `return_order_id`               | uuid FK — case                                 |
| `fulfillment_item_lot_id`       | uuid FK — original lot/bin provenance          |
| `requested_qty`                 | int — claim return qty                         |
| `received_qty`                  | int — physical return qty                      |
| `restocked_qty`                 | int — accepted quantity                        |
| `quarantined_qty`               | int — held quantity                            |
| `disposed_qty`                  | int — authorized quantity                      |
| `classification`                | enum — PENDING/ACCEPTED/DAMAGED/UNKNOWN        |
| `inspected_by_platform_user_id` | uuid nullable FK — Warehouse Staff inspector   |
| `inspected_at`                  | timestamptz nullable — physical QC event       |
| `reviewed_by_platform_user_id`  | uuid nullable FK — Manager                     |
| `reviewed_at`                   | timestamptz nullable — approved classification |
| `operation_key`                 | text — physical return confirmation dedup      |
| `evidence_key`                  | text nullable — inspection evidence            |
| `evidence_metadata`             | jsonb nullable — verified checksum/type/size   |
| `review_reason`                 | text nullable — Manager approval/correction    |

**FK và invariant:** Lock original provenance for cumulative returns across cases; tổng <= actual shipped quantity, POST_DELIVERY <= delivered portion, FAILED_DELIVERY <= undelivered failed portion; hai loại không dùng lại cùng units. UNIQUE(tenant_id,operation_key); receiving classifications conserve actual qty theo state, restocked/quarantined/disposed không đếm trùng. Reviewed classification before restock; lot current eligibility checked again. Disposal authority separate from QC approval; return confirmation idempotent.

### 8.26 stock_disposition_requests

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-55–UC-56, UC-111, BR-30.

| Field tối thiểu                | Kiểu và ý nghĩa                            |
| ------------------------------ | ------------------------------------------ |
| `tenant_id`                    | uuid FK — seller                           |
| `lot_id`                       | uuid FK — lot subject                      |
| `stock_id`                     | uuid nullable FK — scoped position         |
| `requested_qty`                | int — disposition qty                      |
| `action`                       | enum — WITHDRAW/DESTROY/RETURN_TO_SELLER   |
| `consented_by_user_id`         | uuid nullable FK — Seller Owner            |
| `consented_at`                 | timestamptz nullable — authority evidence  |
| `policy_exception_code`        | text nullable — EXPIRED/RECALLED exception |
| `approved_by_platform_user_id` | uuid nullable FK — Manager                 |
| `executed_qty`                 | int — quantity with movement               |
| `evidence_key`                 | text nullable — disposition evidence       |

**FK và invariant:** Consent hoặc authorized policy exception bắt buộc trước DISPOSE; no auto-dispose do timeout/no reply. WITHDRAW tạo order reference UC-79, request không tự thay stock. Quantity/effect dedup theo source.

### 8.27 cycle_counts

**Scope:** PLATFORM WAREHOUSE. **Trace:** UC-57–UC-59.

| Field tối thiểu                | Kiểu và ý nghĩa                                |
| ------------------------------ | ---------------------------------------------- |
| `warehouse_id`                 | uuid FK — scope                                |
| `status`                       | enum — PLANNED/COUNTING/REVIEW/APPROVED/POSTED |
| `snapshot_at`                  | timestamptz — reference cut-off                |
| `movement_cutoff_ref`          | text — snapshot basis                          |
| `assigned_to_platform_user_id` | uuid FK — blind counter                        |
| `approved_by_platform_user_id` | uuid nullable FK — Manager                     |
| `posted_at`                    | timestamptz nullable — adjustments complete    |
| `version`                      | int — workflow concurrency                     |

**FK và invariant:** Do not expose expected quantities to staff; freeze/serialize affected physical work hoặc reconcile movement after snapshot. Approved count only posts through explicit COUNT_ADJUST operation.

### 8.28 cycle_count_lines

**Scope:** SELLER và WAREHOUSE. **Trace:** UC-58–UC-59.

| Field tối thiểu  | Kiểu và ý nghĩa                    |
| ---------------- | ---------------------------------- |
| `cycle_count_id` | uuid FK — count                    |
| `tenant_id`      | uuid FK — owner of stock           |
| `stock_id`       | uuid FK — exact position           |
| `expected_qty`   | int — internal snapshot            |
| `observed_qty`   | int nullable — blind result        |
| `variance_qty`   | int nullable — delta               |
| `evidence_key`   | text nullable — count proof        |
| `review_status`  | enum — pending/approved/rejected   |
| `adjustment_ref` | uuid nullable — movement reference |

**FK và invariant:** UNIQUE(cycle_count_id,stock_id); all actual qty >= 0. Threshold 2% hoặc 5 units cần chốt operator; all corrections append COUNT_ADJUST. Zero base special case; no stale overwrite current stock.

### 8.29 claims

**Scope:** SELLER. **Trace:** UC-115–UC-116, BR-48–BR-49.

| Field tối thiểu                    | Kiểu và ý nghĩa                                      |
| ---------------------------------- | ---------------------------------------------------- |
| `tenant_id`                        | uuid FK — seller                                     |
| `fulfillment_order_id`             | uuid FK — subject                                    |
| `return_order_id`                  | uuid nullable FK — return evidence                   |
| `responsibility`                   | enum — ORCA_WAREHOUSE/CARRIER/SELLER                 |
| `status`                           | enum — OPEN/INVESTIGATING/APPROVED/REJECTED/CREDITED |
| `affected_qty`                     | int — units                                          |
| `declared_cost_snapshot_vnd`       | numeric(20,0) — unit cost snapshot                   |
| `contract_cap_snapshot_vnd`        | numeric(20,0) — cap                                  |
| `approved_amount_vnd`              | numeric(20,0) nullable — min(cost\*qty,cap)          |
| `investigated_by_platform_user_id` | uuid nullable FK — Ops                               |
| `approved_by_platform_user_id`     | uuid nullable FK — Accountant                        |
| `carrier_dispute_id`               | uuid nullable FK — recovery                          |
| `evidence_key`                     | text — evidence                                      |

**FK và invariant:** SELLER responsibility không compensation; approved effect unique claim. Post CLAIM_CREDIT một lần, carrier dispute recovery không chặn seller credit đã approved. Không lấy bán lẻ unitPrice làm declared cost tùy tiện.

### 8.30 billable_events

**Scope:** SELLER. **Trace:** UC-119–UC-121, UC-123, UC-116.

| Field tối thiểu        | Kiểu và ý nghĩa                           |
| ---------------------- | ----------------------------------------- |
| `tenant_id`            | uuid FK — seller                          |
| `fee_type`             | text — fee catalog                        |
| `ref_type`             | text — source aggregate                   |
| `ref_id`               | uuid — source                             |
| `component_key`        | text — valid line/date component          |
| `event_at`             | timestamptz — pricing time                |
| `tariff_version_ref`   | uuid — correct tariff namespace           |
| `quantity`             | numeric(20,6) — basis                     |
| `unit`                 | text — measurement unit                   |
| `unit_price_vnd`       | numeric(20,0) — price snapshot            |
| `amount_vnd`           | numeric(20,0) — immutable computed amount |
| `calculation_snapshot` | jsonb — explainable formula               |

**FK và invariant:** Unique tenant/fee/source/component; state mutation and intent fee/outbox atomic. FK tariff can be typed service/freight refs with XOR CHECK hoặc unified tariff identity, không polymorphic UUID không validated. CLAIM_CREDIT financial sign handled by ledger; no repeated billing.

### 8.31 invoices

**Scope:** SELLER. **Trace:** UC-122–UC-124.

| Field tối thiểu  | Kiểu và ý nghĩa                           |
| ---------------- | ----------------------------------------- |
| `tenant_id`      | uuid FK — seller                          |
| `contract_id`    | uuid FK — contract                        |
| `invoice_no`     | text — document id                        |
| `document_type`  | enum — ONBOARDING/PLAN/SERVICE/ADJUSTMENT |
| `period_key`     | text — cycle                              |
| `status`         | enum — DRAFT/ISSUED                       |
| `issued_at`      | timestamptz nullable — lock               |
| `due_on`         | date — obligation due                     |
| `total_vnd`      | numeric(20,0) — total snapshot            |
| `pdf_object_key` | text nullable — derived document          |
| `version`        | int — draft concurrency                   |

**FK và invariant:** Unique invoice_no namespace; UNIQUE(contract_id,document_type,period_key) với onboarding obligation namespace phù hợp. ISSUED protected from UPDATE/DELETE; totals conserve lines. Payment state derived allocation, no invoice amount edit for late correction.

### 8.32 invoice_lines

**Scope:** SELLER. **Trace:** UC-122–UC-124.

| Field tối thiểu        | Kiểu và ý nghĩa                          |
| ---------------------- | ---------------------------------------- |
| `tenant_id`            | uuid FK — seller                         |
| `invoice_id`           | uuid FK — document                       |
| `line_no`              | int — ordering                           |
| `billable_event_id`    | uuid nullable FK — event                 |
| `description_snapshot` | text — meaning                           |
| `quantity`             | numeric(20,6) — qty                      |
| `unit`                 | text — unit                              |
| `unit_price_vnd`       | numeric(20,0) — snapshot                 |
| `amount_vnd`           | numeric(20,0) — amount                   |
| `obligation_purpose`   | text nullable — PLAN/DEPOSIT distinction |

**FK và invariant:** UNIQUE(invoice_id,line_no); UNIQUE(billable_event_id) khi present. Deposit line classified separately from revenue, obligation link typed. Issued parent makes lines immutable.

### 8.33 seller_ledger_entries

**Scope:** SELLER. **Trace:** UC-116, UC-120, UC-125–UC-136.

| Field tối thiểu     | Kiểu và ý nghĩa                                                                        |
| ------------------- | -------------------------------------------------------------------------------------- |
| `tenant_id`         | uuid FK — seller                                                                       |
| `account_kind`      | enum — OPERATING/DEPOSIT                                                               |
| `entry_type`        | enum — FEE/COD_CREDIT/PAYMENT/CLAIM_CREDIT/ADJUST/PAYOUT/DEPOSIT_OFFSET/DEPOSIT_REFUND |
| `signed_amount_vnd` | numeric(20,0) — debit negative/credit positive                                         |
| `source_type`       | text — posting provenance                                                              |
| `source_id`         | uuid — durable source                                                                  |
| `component_key`     | text — split basis                                                                     |
| `effective_at`      | timestamptz — accounting basis                                                         |
| `posted_at`         | timestamptz — recorded time                                                            |
| `reverses_entry_id` | uuid nullable FK — explicit reversal                                                   |
| `evidence_ref`      | text — receipt/reconciliation/approval                                                 |

**FK và invariant:** UNIQUE(tenant_id,account_kind,source_type,source_id,component_key); append-only SQL grant/trigger. Typed source existence enforced through use case/typed FK where feasible. No manual balance editing; deposit offset has linked DEPOSIT debit and OPERATING credit, atomically balanced/evidenced.

### 8.34 payment_obligations

**Scope:** SELLER. **Trace:** UC-08, UC-122, UC-127–UC-129, UC-135–UC-136.

| Field tối thiểu    | Kiểu và ý nghĩa                                 |
| ------------------ | ----------------------------------------------- |
| `tenant_id`        | uuid FK — seller                                |
| `contract_id`      | uuid nullable FK — commercial source            |
| `invoice_id`       | uuid nullable FK — issued invoice               |
| `purpose`          | enum — PLAN_FEE/DEPOSIT/DEBT/CLOSEOUT           |
| `period_key`       | text — unique obligation cycle                  |
| `amount_due_vnd`   | numeric(20,0) — required amount                 |
| `due_on`           | date — debt age                                 |
| `status`           | enum — OPEN/PARTIAL/SATISFIED/EXPIRED/CANCELLED |
| `source_reference` | text — stable generation identity               |

**FK và invariant:** UNIQUE(tenant_id,source_reference); purpose/contract/period unique, especially first-plan/deposit. Cannot pay orphan obligation; settled allocations determine amount. Expired onboarding không reset signed contract; late payment requires validated re-evaluation.

### 8.35 payment_transactions

**Scope:** SELLER. **Trace:** UC-127–UC-129.

| Field tối thiểu                | Kiểu và ý nghĩa                               |
| ------------------------------ | --------------------------------------------- |
| `tenant_id`                    | uuid FK — seller                              |
| `provider`                     | text — BANK/SEPAY selected adapter            |
| `environment`                  | enum — sandbox/production                     |
| `merchant_ref`                 | text — configured namespace                   |
| `internal_reference`           | text — stable payment reference               |
| `provider_order_id`            | text nullable — upstream order                |
| `provider_transaction_id`      | text nullable — verified upstream transaction |
| `amount_vnd`                   | numeric(20,0) — amount                        |
| `currency`                     | text — VND                                    |
| `status`                       | enum — pending/verified/expired/failed        |
| `verified_at`                  | timestamptz nullable — source verification    |
| `verified_by_platform_user_id` | uuid nullable FK — bank accountant            |
| `bank_reference`               | text nullable — bank/source namespace         |
| `evidence_key`                 | text nullable — evidence                      |

**FK và invariant:** UNIQUE(provider,environment,merchant_ref,internal_reference), unique verified provider txn namespace và bank/source ref. Query pending before expiry; amount/currency/merchant/reference checked. One verified receipt generates one financial posting; browser redirect no posting.

### 8.36 payment_allocations

**Scope:** SELLER. **Trace:** UC-127–UC-129.

| Field tối thiểu          | Kiểu và ý nghĩa            |
| ------------------------ | -------------------------- |
| `tenant_id`              | uuid FK — seller           |
| `payment_transaction_id` | uuid FK — verified receipt |
| `payment_obligation_id`  | uuid FK — purpose          |
| `amount_vnd`             | numeric(20,0) — allocated  |
| `allocation_reference`   | text — stable key          |

**FK và invariant:** UNIQUE(tenant_id,allocation_reference); locked receipt/obligation rows; sums cannot exceed verified receipt or due amount without explicit overpayment treatment. Deposit and operating allocations post separate account kind.

### 8.37 payment_notifications

**Scope:** PLATFORM PAYMENT với resolved SELLER REF. **Trace:** UC-129, BR-61.

| Field tối thiểu             | Kiểu và ý nghĩa                             |
| --------------------------- | ------------------------------------------- |
| `provider`                  | text — interface name                       |
| `environment`               | enum — namespace                            |
| `merchant_ref`              | text — merchant                             |
| `external_notification_ref` | text — upstream id hoặc canonical digest    |
| `payment_transaction_id`    | uuid nullable FK — resolved payment         |
| `authenticated`             | boolean — verification result               |
| `payload_hash`              | text — audit/dedup                          |
| `masked_payload`            | jsonb — allowed evidence                    |
| `received_at`               | timestamptz — arrival                       |
| `processing_state`          | enum — received/verified/rejected/processed |

**FK và invariant:** UNIQUE(provider,environment,merchant_ref,external_notification_ref); unknown/mismatched payment never post. Same id khác payload conflict. Payload retention/PII mask; no secret headers saved. External ack contract opt-out ordinary API envelope as needed.

### 8.38 payout_statements

**Scope:** SELLER. **Trace:** UC-130–UC-134.

| Field tối thiểu                | Kiểu và ý nghĩa                                                     |
| ------------------------------ | ------------------------------------------------------------------- |
| `tenant_id`                    | uuid FK — seller                                                    |
| `period_start`                 | date — weekly window                                                |
| `period_end`                   | date — end                                                          |
| `revision`                     | int — draft/review snapshot                                         |
| `status`                       | enum — DRAFT/SENT/CONFIRMED/AUTO_CONFIRMED/APPROVED/PAID            |
| `review_deadline_at`           | timestamptz — Tuesday 23:59 snapshot                                |
| `eligible_amount_vnd`          | numeric(20,0) — signed eligible net sau credit, fee và dispute hold |
| `confirmed_by_user_id`         | uuid nullable FK — Seller Owner                                     |
| `confirmed_at`                 | timestamptz nullable — review                                       |
| `approved_by_platform_user_id` | uuid nullable FK — Accountant                                       |
| `approved_at`                  | timestamptz nullable — authorization                                |

**FK và invariant:** UNIQUE(tenant_id,period_start,period_end,revision); one issued active period statement by policy. Frozen reviewed lines; dispute carry-forward new reference. Zero/negative amount is debt, no payout.

### 8.39 payout_lines

**Scope:** SELLER. **Trace:** UC-130–UC-134.

| Field tối thiểu              | Kiểu và ý nghĩa                                               |
| ---------------------------- | ------------------------------------------------------------- |
| `tenant_id`                  | uuid FK — seller                                              |
| `statement_id`               | uuid FK — review document                                     |
| `ledger_entry_id`            | uuid FK — source amount                                       |
| `included_amount_vnd`        | numeric(20,0) — signed allocation, cùng dấu với ledger source |
| `line_status`                | enum — ELIGIBLE/DISPUTED/CONFIRMED/PAID/DEFERRED              |
| `carry_forward_from_line_id` | uuid nullable FK — prior dispute                              |
| `allocation_key`             | text — no duplicate included portion                          |

**FK và invariant:** UNIQUE(tenant_id,allocation_key); lock ledger source và allocations; cùng dấu source, tổng absolute consumed/reserved/held không vượt absolute source. Partial inclusion allowed; no naive unique ledger_entry_id. Negative fee lines and positive credits conserve eligible net; confirm transfer consumes cả hai loại atomically, không thu fee lại kỳ sau. PAYOUT balancing entry không được tái đưa vào eligible source.

### 8.40 payout_disputes

**Scope:** SELLER. **Trace:** UC-132.

| Field tối thiểu                | Kiểu và ý nghĩa                               |
| ------------------------------ | --------------------------------------------- |
| `tenant_id`                    | uuid FK — seller                              |
| `payout_line_id`               | uuid FK — contested line                      |
| `disputed_amount_vnd`          | numeric(20,0) — amount held                   |
| `reason`                       | text — seller evidence                        |
| `status`                       | enum — OPEN/RESOLVED/REJECTED                 |
| `resolved_by_platform_user_id` | uuid nullable FK — Accountant                 |
| `adjustment_entry_id`          | uuid nullable FK — explicit ledger correction |
| `resolved_at`                  | timestamptz nullable — effect date            |

**FK và invariant:** One active dispute per relevant line/portion; lock amount, keep other lines payable. Resolution cannot silently mutate original invoice/ledger/paid line; later statement references adjustment.

### 8.41 payout_transfers

**Scope:** SELLER. **Trace:** UC-133–UC-134, UC-136.

| Field tối thiểu                 | Kiểu và ý nghĩa                                        |
| ------------------------------- | ------------------------------------------------------ |
| `tenant_id`                     | uuid FK — seller                                       |
| `statement_id`                  | uuid nullable FK — weekly payout or closeout reference |
| `transfer_kind`                 | enum — WEEKLY/DEPOSIT_REFUND                           |
| `bank_source_namespace`         | text — bank/account                                    |
| `bank_reference`                | text — actual transfer reference                       |
| `amount_vnd`                    | numeric(20,0) — confirmed amount                       |
| `status`                        | enum — PREPARED/CONFIRMED/FAILED                       |
| `confirmed_by_platform_user_id` | uuid nullable FK — Accountant                          |
| `confirmed_at`                  | timestamptz nullable — actual transfer                 |
| `evidence_key`                  | text nullable — bank proof                             |

**FK và invariant:** UNIQUE(bank_source_namespace,bank_reference); amount > 0 and matches approved obligation. PREPARED không PAID; bank confirmation + PAYOUT/REFUND ledger + statement state atomic/idempotent. Evidence object không public seller-other.

### 8.42 inventory_daily_snapshots

**Scope:** SELLER. **Trace:** UC-121.

| Field tối thiểu         | Kiểu và ý nghĩa                             |
| ----------------------- | ------------------------------------------- |
| `tenant_id`             | uuid FK — seller                            |
| `business_date`         | date — Asia/Ho_Chi_Minh day                 |
| `warehouse_id`          | uuid FK — basis                             |
| `product_id`            | uuid FK — dimensions basis                  |
| `accountable_qty`       | int — physical amount charged               |
| `sku_volume_m3`         | numeric(20,6) — frozen dimension conversion |
| `accountable_volume_m3` | numeric(20,6) — qty \* SKU volume           |
| `cutoff_at`             | timestamptz — snapshot boundary             |
| `source_basis`          | jsonb — stock/receiving evidence refs       |

**FK và invariant:** UNIQUE(tenant_id,business_date,warehouse_id,product_id); deterministic re-run returns same snapshot. Seller/date aggregation applies allowance once across network, not once per warehouse. Receiving/quarantine inclusion theo contract without double count.

### 8.43 reconciliation_postings

**Scope:** SELLER với PLATFORM approval. **Trace:** UC-125, UC-139–UC-143.

| Field tối thiểu            | Kiểu và ý nghĩa                        |
| -------------------------- | -------------------------------------- |
| `tenant_id`                | uuid FK — matched seller               |
| `shipment_id`              | uuid FK — carrier shipment             |
| `reconciliation_record_id` | uuid FK — verified evidence            |
| `effect_kind`              | text — COD_CREDIT/purchase adjustment  |
| `effect_version`           | int — base or correction               |
| `amount_vnd`               | numeric(20,0) — normalized amount      |
| `remittance_basis`         | enum — GROSS/NET_OF_FREIGHT            |
| `withheld_freight_vnd`     | numeric(20,0) — normalization basis    |
| `reverses_posting_id`      | uuid nullable FK — explicit correction |

**FK và invariant:** UNIQUE(shipment_id,effect_kind,effect_version); version 1 base posting once, corrections authorized linked original. Batch row identity alone không đủ chống credit lại ở batch khác. No posting for NOT_FOUND, wrong carrier or unverified remittance.

### 8.44 operational_exceptions

**Scope:** SELLER và WAREHOUSE khi có resource. **Trace:** UC-83, UC-100, UC-104, UC-112–UC-114.

| Field tối thiểu                | Kiểu và ý nghĩa                      |
| ------------------------------ | ------------------------------------ |
| `tenant_id`                    | uuid nullable FK — resolved seller   |
| `warehouse_id`                 | uuid nullable FK — assignment scope  |
| `aggregate_type`               | text — order/pick/parcel/return      |
| `aggregate_id`                 | uuid — originating business resource |
| `reason_code`                  | text — stable domain error           |
| `status`                       | enum — OPEN/ASSIGNED/RESOLVED        |
| `assigned_to_platform_user_id` | uuid nullable FK — Ops               |
| `resolution_ref`               | text nullable — validated action     |
| `correlation_id`               | text — technical linkage             |
| `evidence_refs`                | jsonb — masked evidence              |

**FK và invariant:** Unique originating business exception/version theo policy; distinguish integration log with real task shortage. Clearing a technical error cannot mark parcel resolved. Cross-table scope must resolve resource, never arbitrary tenant supplied.

### 8.45 ai_suggestions

**Scope:** OPTIONAL SELLER/WAREHOUSE SCOPE. **Trace:** UC-155–UC-165.

| Field tối thiểu                  | Kiểu và ý nghĩa                                   |
| -------------------------------- | ------------------------------------------------- |
| `tenant_id`                      | uuid nullable FK — seller context when applicable |
| `warehouse_id`                   | uuid nullable FK — warehouse context              |
| `source_ref_type`                | text — subject                                    |
| `source_ref_id`                  | uuid — validated subject                          |
| `model_version`                  | text — model evidence                             |
| `confidence`                     | numeric — labeled confidence                      |
| `status`                         | enum — PENDING/ACCEPTED/REJECTED/EXPIRED          |
| `proposal`                       | jsonb — validated suggestion schema               |
| `reviewed_by_owner_ref`          | text nullable — typed actor evidence              |
| `reviewed_at`                    | timestamptz nullable — human acceptance           |
| `applied_business_operation_ref` | text nullable — standard operation                |

**FK và invariant:** Optional; accepted suggestion does not bypass permission/state/invariant. No arbitrary SQL/free-text action execution. Scope rechecked at query, model input and acceptance; QC OCR remains reviewed warehouse action.

### 8.46 forecasts

**Scope:** OPTIONAL SELLER và WAREHOUSE. **Trace:** UC-164.

| Field tối thiểu    | Kiểu và ý nghĩa              |
| ------------------ | ---------------------------- |
| `tenant_id`        | uuid FK — seller             |
| `product_id`       | uuid FK — SKU                |
| `warehouse_id`     | uuid FK — prediction region  |
| `window_start`     | date — history               |
| `window_end`       | date — history end           |
| `horizon_days`     | int — future                 |
| `model_version`    | text — predictive model      |
| `sample_size`      | int — basis                  |
| `forecast_values`  | jsonb — structured output    |
| `evaluation_basis` | jsonb — reproducible metrics |

**FK và invariant:** Baseline UC-144/145 formula computed without this table/AI. Forecast never submit ASN or mutate stock; inadequate history uses disclosed deterministic regional baseline.

## 9. Thay đổi tối thiểu ở các bảng hiện có

Danh sách đủ 65 model trước ORCA và mức ảnh hưởng ở `docs/DB-CURRENT-SCHEMA.md`; mục này nêu contract cần đồng bộ với 111 models hiện tại trong Prisma.

| Bảng                              | Thay đổi thiết kế trọng yếu                                                                                                                                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tenants                           | service_status, status reason/history; contract/initial obligation references; debt hold độc lập. Giữ identity và không reset signed contract khi invoice expiry.                                                                                                                                                               |
| warehouses                        | ownership platform, global code, time-zone/cut-off/calendar; preflight mapping, không đơn giản DROP tenant_id ngay.                                                                                                                                                                                                             |
| warehouse_blackouts               | warehouse scope, interval CHECK và index phục vụ candidate query.                                                                                                                                                                                                                                                               |
| products                          | track_lot/track_expiry, shelf_life_days, min_inbound_shelf_life_pct, min_outbound_days, declared_cost_vnd, version; nullable draft physical data theo contract.                                                                                                                                                                 |
| inventory_stocks                  | lot_id/bin_id/stock_state/warehouse consistent; key mới seller/SKU/lot/bin; aggregate cũ chuyển read model.                                                                                                                                                                                                                     |
| inventory_reservations            | stock_id, fulfillment_item_lot_id, remaining_qty/consumed_qty, PICK_ASSIGNED, assigned_at; expires_at nullable khi assigned hoặc rule sweep bỏ qua.                                                                                                                                                                             |
| inventory_transactions            | stock/lot/bin, operation_key, actor owner, receiving/pick/return/count/disposal/relocation types và immutable source evidence.                                                                                                                                                                                                  |
| orders/order_items                | order_kind, requested withdrawal scope, hold/backorder validation states; row versions, item value snapshots, COD basis.                                                                                                                                                                                                        |
| fulfillment_orders/items          | item parent ID, quantity provenance, physical statuses, packing reference, SLA timestamps; max three automatic parcels.                                                                                                                                                                                                         |
| routing_rules/versions/simulation | kind ALLOCATION/CARRIER, ORCA owner, optional seller exception target; typed creator PlatformUser; validate schema/version; sellers no edit.                                                                                                                                                                                    |
| carrier_rate_cards                | purchase effective version, bands/rounding/volume tiers; stop tenant BYOA override; historical quote version FK.                                                                                                                                                                                                                |
| dispatch_decisions                | decision_kind ALLOCATION/CARRIER, multiple versioned decision evidence; selected warehouse/account/rate/rule snapshots nullable phù hợp giai đoạn.                                                                                                                                                                              |
| dispatch_attempts                 | stable booking_ref, requested_at, request hash, UNKNOWN/cancel lookup evidence; no second live external booking.                                                                                                                                                                                                                |
| shipments                         | carrier_account_id, direction/return_order_id, nullable tracking pre-confirm, booking state/active slot; purchase_expected_fee_vnd, seller_freight_snapshot_vnd (giá báo trước khi đặt), carrier_charged_fee_vnd (phí hãng trả khi tạo vận đơn, ghi một lần, là số thu người bán với vận đơn giá API), reconciled cost tách rõ. |
| reconciliation_batches            | platform uploader, carrier/account/file checksum/period/progress checkpoint; bỏ requirement một seller cho whole file.                                                                                                                                                                                                          |
| reconciliation_records/overrides  | matched seller per row hoặc unresolved null, purchase/COD/gross/net semantics, locked results, platform matching actor, posting reference.                                                                                                                                                                                      |
| dispute_tickets/items             | platform creator, linked batch/claim typed source, seller evidence isolation; không buộc mọi claim có record row trước khi tạo carrier dispute.                                                                                                                                                                                 |
| outbox_events                     | owner_scope + tenant_id optional có CHECK rõ cho PLATFORM/SELLER; warehouse/action context, event schema version. Không nullable tenant rồi bỏ mọi scope guard.                                                                                                                                                                 |
| idempotency_keys                  | payload hash, PROCESSING/COMPLETED/FAILED semantics và permanent business-effect key ngoài response-cache TTL.                                                                                                                                                                                                                  |
| user_tokens/roles                 | giữ dual-owner security; owner-specific role grants; fixed Seller Staff, no custom permission escalation. Legacy migration không ngầm cấp platform.                                                                                                                                                                             |

SS-1084 thêm `routing_rules.published_version` nullable, trỏ composite `(rule_id, version)`
của lịch sử PLATFORM bất biến. Draft head độc lập với phiên bản có hiệu lực; publish/rollback
append version mới và cập nhật pointer, disable/delete bỏ pointer. Legacy chưa được duyệt giữ
pointer null, không tự kích hoạt. Version/audit outbox cùng transaction và lịch sử kế thừa
warehouse scope của parent; chi tiết ở [SS-1084](docs/SS-1084-RULE-CONFIGURATION.md).

## 10. MongoDB Redis và object storage

PostgreSQL là nguồn stock, finance, provenance và idempotency effects. MongoDB chỉ giữ masked append-only audit/API/tracking/scan/inference evidence; không giữ số dư tiền hoặc stock authoritative. Target có thể mở từ ba lên năm collections (scan_events và ai_inference_logs); inference optional. AISuggestion approval state vẫn relational nếu gắn human approval/business operation; log inference không thay approval record.

HTTP interceptor đơn thuần không bảo đảm audit cho worker, partial failure hoặc background stock/payment effects. Critical mutation ghi durable audit intent trong transaction/outbox; Mongo projector idempotent. Không log toàn bộ carrier headers/request body chứa secret như dictionary cũ. Retention có exception cho recall/claim/evidence; không auto TTL 90 ngày mọi proof nếu business cần lâu hơn.

Redis dùng BullMQ, rate limits, safe cache/circuit breaker; cache không là nguồn độc quyền cho stock/money/reference idempotency. Worker nạp current state, role/assignment khi cần và chạy action theo scoped aggregate. n8n không query database trực tiếp hoặc làm activation/financial posting; AI không có write credential. Object download và label có authorization giống API.

## 11. Index và constraint ưu tiên

| Hot path                   | Index hoặc constraint đích                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Seller SKU/lot eligibility | Product tenant/SKU unique theo soft-delete policy; lot tenant/product/status/expiry/receipt; stock tenant/product/warehouse/state.         |
| Bin operations             | Bin warehouse/code unique, current occupancy bin PK; inventory stock unique position; quantity CHECK và serialized bin occupancy/capacity. |
| FEFO and provenance        | Stock lookup join lot; FulfillmentItemLot lot/item và parent child indexes; do not claim a cross-table expiry index exists on stock.       |
| Reservation sweep          | status/expires_at partial candidates chưa assigned; timestamp index predicate không chứa now() động.                                       |
| Active booking             | Shipment active partial uniqueness; carrier/tracking unique; stable reference namespace và nullable pre-book tracking.                     |
| Trace/returns              | Provenance lot/item, PickConfirmation provenance/time, ReturnLine original provenance; cumulative counters under lock.                     |
| Fee replay                 | Unique seller/fee/source/component; issued invoice contract/type/period; immutable lines.                                                  |
| Receipt replay             | Unique provider/env/merchant/txn và bank namespace/ref; payment allocation key; verified source check.                                     |
| COD repost                 | ReconciliationPosting shipment/effect/version unique; corrections linked original.                                                         |
| Payout allocations         | Eligible ledger/line indexes seller/state/period, unique allocation keys; locked sums and transfer namespace/ref.                          |
| Queue polling              | Outbox owner/status/available_at plus warehouse/seller query patterns; no unbounded queue scan.                                            |

Ràng buộc cross-row như total COD, allocated qty, bin capacity hoặc paid allocations không thể biểu diễn bằng row CHECK đơn thuần. SQL CHECK/partial index/exclusion/constraint trigger cần migration riêng, Prisma client regenerate và disposable DB tests. Non-overlap interval có thể dùng exclusion constraints hoặc khóa version parent khi publish; phải ghi cơ chế được chọn trước implementation. Unique partial index không làm FK target thay cho non-partial unique key. [PostgreSQL partial indexes](https://www.postgresql.org/docs/16/indexes-partial.html), [Constraints](https://www.postgresql.org/docs/18/ddl-constraints.html).

## 12. Migration expand backfill switch contract

1. **Inventory và preflight:** thống kê policy/index/constraint hiện chạy, active label/reservation/payout, duplicated email/SKU/warehouse và FK cross-seller. Không suy từ migration source rằng production đúng schema. Tạo backup/restore evidence cho môi trường chuyển đổi được phép.
2. **Expand:** thêm bảng/field nullable, new keys và policy có version; giữ old references. Không sửa migration đã apply. Backfill FK typed actor và warehouse mapping trước enforce NOT NULL.
3. **Backfill có nguồn:** seller identity giữ ID; shared warehouse map do chủ dự án xác nhận; lot/bin cần receiving/count evidence; missing provenance không tự tạo hạn dùng hợp lệ. Credential seller cũ giữ history, ORCA account được provision riêng.
4. **Reconcile:** tổng on_hand/reserved từng seller/SKU và active waybill phải khớp; new stock aggregate đối chiếu old. Opening ledger/deposit/debt dùng approved evidence, không có số dư thì không tự suy từ delivered COD.
5. **Switch:** code đọc/ghi target theo feature/contract version; action policy/RLS/DTO cùng phiên bản. Dual-read chỉ hỗ trợ transition dữ liệu, không union legacy grants. Freeze ngắn physical stock writes khi final count/cutover cần thiết.
6. **Contract:** chỉ bỏ old warehouse tenant ownership/credential links/index sau khi không còn consumer và reconciliation pass. Preserve archival history; không delete bảng cũ ngay khi thêm target.

Rollback trước target writes cần xét cả schema/RLS, không chỉ switch old reader: code cũ chưa đặt đủ context mới. Sau khi có pick/stock/payment mới, rollback phải giữ hoặc reconcile mọi effect; không DROP bảng và hy vọng dữ liệu cũ đầy đủ. Restore point, mapping table, job version và outbox replay cần kế hoạch. Đợt sửa DB chỉ kiểm thử container dùng một lần, không apply lên database thật.

## 13. Acceptance checklist cho đợt implementation

- [ ] Review current-to-target đủ 65 model và entity mapping đủ 56 entity logic.
- [ ] Chốt baseline version, core-auth action gaps, SePay interface/auth contract, email uniqueness và threshold edge cases.
- [ ] Composite FKs và current warehouse/actor checks chống cross-seller và cross-warehouse.
- [ ] Bin single seller dưới concurrent receiving/return/relocation; safe occupancy release.
- [ ] 100 last-unit reservations; 10.000 FEFO/FIFO orders, recalled/expired/quarantine never allocate.
- [ ] Stock deduct confirmed pick, return/putback physical confirmation, no duplicate scan/movement.
- [ ] No partial BACKORDER reservations; held orders no reservation; COD/quantities conserved.
- [ ] PACKED-only booking, one active waybill, UNKNOWN lookup before retry/fallback, signed manifest immutable.
- [ ] Original-lot returns and cumulative quantity caps; consent/policy disposal; approved count/claim.
- [ ] Fee/payment/COD/payout replay and partial payment/allocation tests; deposit not operating wallet.
- [ ] RLS row + DTO field privacy on API/export/label/AI; revoked assignment effective next request.
- [ ] Stream one million reconciliation rows; invoice/ledger immutability; restore drill and measured NFR evidence.
- [ ] Migration tested on disposable DB with old data fixtures, reconciliation and rollback plan; schema/client/Swagger/source docs synchronized.

Đã kiểm thử migration fresh/upgrade, dữ liệu legacy, RLS bằng role thật, booking/provenance, financial guards và hai tình huống concurrency trên PostgreSQL 15/16. Checklist end-to-end phía trên vẫn chưa nghiệm thu trọn vẹn; FEFO load, API/UI privacy, provider sandbox và restore drill chưa chạy. Kết quả có phạm vi rõ ở [ORCA-SRS-VERIFICATION.md](docs/ORCA-SRS-VERIFICATION.md).

Sprint 6 completion (01/11/2026): shipments adds tracking_polled_at/tracking_failures.
Internal warehouse_return_notices tracks SMTP claim/ACK/UNKNOWN separately from
seller webhook deliveries; return_event_receipts/failures and warehouse notices
have forced RLS with function-only access. Request DTOs receive only scoped notice
status. See [P3 integration](docs/SPRINT6-P3-RETURNS-RECALL.md).

## Rate intelligence snapshots (SS-1268)

`rate_collection_jobs` records each platform collection/import event, including carrier, source, environment, result, trigger, actor, sample marker and content digest. `rate_snapshots` stores append-only purchase-rate observations keyed by carrier/service, route, receiving area, weight range, effective date and version. The pair `(carrier_id, service_id)` is constrained to an actual carrier service. These observations are separate from operational `carrier_rate_cards`; only the existing rating tariff lifecycle makes a purchase rate active for `@orca/rating`.

Both tables are PLATFORM scoped by RLS through the existing `carrier_purchase` resource. Imports are immutable and idempotent per platform actor/key. Sample/public reference tariffs must carry `is_sample=true` and appear as sample data in the UI. Migration: `20261103090000_rate_intelligence_imports`.

### Commercial agreement signing

`commercial_agreements.requires_admin_signature` is an immutable Boolean set when a two-role template is published. Existing agreements default to false. New standard signing requests require a published agreement with this flag and freeze the ORCA signer email in the existing signing snapshot.

`commercial_agreements.admin_signer_email` records the configured representative
validated by IAM at publication. New requests require that the configured email
matches the agreement. Existing signing snapshots remain valid after migration.
