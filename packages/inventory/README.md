# @orca/inventory

SS-1099 supplies an isolated 200-bag rice DRAFT for Screen 1. Run
`node scripts/run-rice-demo.mjs` for seed guard/repeatability and restricted
PostgreSQL acceptance. `--keep` retains a newly created local fixture for
interactive rehearsal. No preloaded stock or QC is fabricated.
See [rice demo data and runbook](../../docs/SS-1099-RICE-DEMO.md).

Nx tags: `type:feature`, `scope:inventory`

## Sprint 6 P3 returns and recall

SS-1134/SS-1307 add original-lot return requests, failed-delivery ingest, physical
arrival, evidenced Staff QC, independent Manager review and scanned stock posting.
SS-1139 adds provenance trace, masked audited export and atomic lot recall with
same-warehouse replacement/recovery exceptions. Run
`node scripts/run-service-billing-tests.mjs --returns` for disposable PostgreSQL
acceptance including the actual RETURN_HANDLING billing consumer. Reverse carrier booking/tracking now uses the existing dispatch queue; seller
notifications use signed fanout and the origin warehouse receives an SMTP notice.
Run the same command with `--completion` for the full disposable integration story.
See [contracts, role matrix and limits](../../docs/SPRINT6-P3-RETURNS-RECALL.md).

Tồn kho theo baseline ORCA: vị trí tồn đích là seller × SKU × lot × bin, trong kho do platform sở hữu.
Sprint 4 bổ sung `InventoryFacade` nhận actual receipt/QC, putaway/move và count evidence, giữ FEFO/FIFO,
consume khi xác nhận pick, nhả phần chưa pick và job TTL `q.reservation.sweep`. API lot/bin và ledger
đã nối với FE SS-1118. Facade không sở hữu ASN/QC/putaway/pick workflow hoặc routing/cancel của P2/P4;
consumer phải cung cấp evidence và authorization hợp lệ. Các mô tả cũ của
orca về đồng bộ tồn từ ERP, giữ chỗ pessimistic lock và cập nhật sổ cái khi giao thành công
**không còn là baseline** (ORCA trừ tồn khi pick được xác nhận, không đợi giao hàng — BR-19/32). Đọc
`docs/ORCA-DB-IMPLEMENTATION-HANDOFF.md` §4–§5 trước khi sửa persistence/authorization.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

SS-1321 current acceptance: `node scripts/run-p2-acceptance.mjs` creates fresh
loopback PostgreSQL16 and Redis on Docker-assigned ports, measures all inventory
and rules `src/lib/**/*.ts` (except specs), and merges unit/integration Istanbul
coverage with a 70% line threshold. The TTL test keeps its real BullMQ scheduler,
restricted worker and ledger assertions; its disposable Redis port need not be 16379. Explicit disposable marker, loopback worker `*_test` URL and valid Redis
port are required. This runner never reuses a project database or Redis. Separate
rice seed/connected-rehearsal suites retain their own dedicated runner and evidence.
See [current acceptance](../../docs/SS-1321-CURRENT-ACCEPTANCE.md).

## Seller ASN (SS-1063)

`AsnService` owns seller draft/create/edit/submit/cancel and the read projection of
actual receiving results. See [ASN contract and dependencies](../../docs/SS-1063-ASN.md).
These commands never post stock or invoke receiving/QC/putaway effects.

Under `ORCA-SELLER-WH-001`, `GET /api/v1/asns/warehouse-options` returns the seller's active ORCA destination warehouses (`{ id, code, name }[]`) scoped via `public.orca_asn_warehouse_scope()` (selected warehouses from the effective contract or latest `APPLIED` plan change, or all active ORCA warehouses when `asn_warehouse_selection IS NULL` for legacy/Enterprise). The same scope guard is enforced across `POST /v1/asns`, `GET /v1/asns/:id/submit-check`, `POST /v1/asns/:id/submit`, `GET /v1/asns/warehouses/:warehouseId/storage-capacity`, and `GET /v1/asns/allocation-suggestion` (rejecting non-selected destinations with `409 INBOUND.ASN_WAREHOUSE_NOT_SELECTED`).

## Physical receiving (SS-1071)

`AsnArrivalService` opens the UC-37 receipt. `ReceiptCountService` implements
UC-38 actual quantities and physical lot dates, including explicit zero counts,
durable replay, live warehouse Staff scope and BR-05/06 quarantine eligibility.
The scoped receipt read exposes seller-declared units and carton count to Staff
and Manager for comparison; actual quantities still require an independent saved count.
It does not approve QC or post stock. See [arrival](../../docs/SS-1071-ASN-ARRIVAL.md)
and [physical count contract](../../docs/SS-1071-RECEIVING-COUNTS.md).

`ReceiptEvidenceService` adds private UC-39 receipt photos on counted lot records.
Storage and rate limiting use shared ports wired at the application composition
root; inventory does not depend on uploads. See
[receipt photo contract](../../docs/SS-1071-RECEIPT-PHOTOS.md).

## API đọc tồn kho (SS-442, SRS §3.10.1)

- `GET /api/v1/inventory/stocks` — `SELLER_OWNER`/`SELLER_STAFF`, action RLS `inventory.read`: tồn
  của seller theo SKU × kho (`onHandQty`, `reservedQty`, `availableQty`, `lastSyncedAt = MAX(updated_at)`),
  cộng mọi position lot/bin và legacy trong group; `availableQty` là tồn vật lý chưa giữ, gồm cả blocked/unmapped. Lọc `search`/`warehouseId`, cursor theo stock `id` nhỏ nhất của group. Seller xem tồn của mình ở mọi kho, không thấy tồn seller khác.
- `GET /api/v1/inventory/stocks/summary` — `totalSkus` (SKU active) và `availableUnits`
  (chỉ LOT_BIN SELLABLE, lot SELLABLE/NEAR_EXPIRY, SKU/kho/bin/zone STORAGE active và hạn dùng đủ `minOutboundDays` theo timezone kho). Allocation phải recheck downtime/capacity ở luồng nghiệp vụ; bảng chi tiết vẫn hiển thị cả SKU ngừng bán và kho tạm ngừng.
- `lastSyncedAt` tạm lấy `MAX(updated_at)` (đổi ở mọi biến động tồn, kể cả giữ chỗ) vì schema chưa có
  mốc đồng bộ riêng; chưa có luồng đồng bộ tồn từ hệ thống ngoài.
- Ô tìm kiếm escape `\`, `%`, `_` trước khi đưa vào `ILIKE` để tìm đúng chuỗi người dùng nhập.
- `PrismaInventoryStockRepository` là read model: chỉ đọc `sku/name` của `products` và
  `code/name` của `warehouses` theo SRS ("inventory JOIN warehouses và skus"); không ghi bảng
  của `catalog`.
- Integration test: `nx run inventory:integration` với `INVENTORY_TEST_OWNER_URL` /
  `INVENTORY_TEST_APP_URL` trỏ tới database `*_test` (app role không phải superuser, đã chạy
  `scripts/sql/00-rls-bootstrap.sql`). Principal thật (seller user + role, platform user + role +
  assignment kho) được tạo bởi `integration-principals.fixture.ts` qua owner connection; test gọi
  repository bằng app role. Đừng điền `app.seller_user`/`app.platform_user` bằng UUID ngẫu nhiên: RLS
  tra user, role và assignment trong DB nên context giả không tạo ra quyền.

## Reservation đang giữ và nhả (đường legacy SRS §3.10.2 — đang đóng)

`InventoryReservationsController` **không khai báo role/action**, nên `AuthGuard` từ chối mọi principal:
D8 v3 chưa có action được phê duyệt cho xem/nhả reservation, và nhả hàng là thay đổi tồn kho vật lý mà
RLS không cho seller ghi. Giữ route ở trạng thái fail closed; không mở role chỉ để route chạy, và mô tả
PR/UI không được coi đây là chức năng đã hoàn tất. UC-50 (huỷ đơn: kiểm trạng thái, đơn con,
carrier uncertainty, putback vật lý) thuộc P4. UC-49 được thực hiện qua facade và worker Sprint 4,
không đồng nghĩa với endpoint nhả tự do này.

Hành vi của repository (đã kiểm thử với PostgreSQL thật):

- **Đọc** (`list`, `summarize`): `PrismaInventoryReservationRepository` nhận `OrcaRlsContext` của
  principal đã xác thực (`inventory.read`). Seller đọc reservation tenant mình và mã đơn cha (policy
  `orders` quyết định; role kho không có quyền đọc đơn). Đọc `orders.external_order_code` và
  `fulfillment_orders.sequence_no` chỉ SELECT. `ttlRemainingSeconds` tính bằng `InventoryClock`.
- **Nhả** (`releaseActiveForFulfillmentOrder(command, context)`): context `inventory.update` do **caller**
  cung cấp, repository không tự dựng. RLS chỉ cho role kho (Warehouse Manager/Staff) có assignment
  active ghi `inventory`. Trong một transaction: claim có điều kiện `ACTIVE → RELEASED`, trừ
  `reserved_qty` bằng update nguyên tử có điều kiện `reserved_qty >= qty` (không ghi `available_qty`),
  ghi ledger `RELEASE (0, −qty)` với `ref_type = 'inventory_reservation'` và một outbox event
  `inventory.reservations_released` (`ownerScope = TENANT`, `tenantId` seller, `warehouseId` kho của đơn
  con; payload V1 gồm người thao tác). Gọi lại hoặc chạy song song không trừ hàng hai lần.
- Kết quả: `RELEASED`; `NOT_FOUND` khi principal không thấy reservation nào của đơn con (không tồn tại,
  tenant khác hoặc kho chưa được assign); `NOT_ACTIVE` khi không còn reservation giữ hàng. Principal
  thấy reservation nhưng không có quyền ghi (Seller, Ops Dispatcher) nhận `AUTH.FORBIDDEN`, không đổi
  gì.
- **Thứ tự khoá:** reservation theo `id`, sau đó dòng tồn theo `id`. Luồng giữ chỗ và job TTL phải khoá
  dòng tồn theo cùng thứ tự để tránh deadlock.
- Reservation quá hạn không được nhả; job TTL (chưa làm) sẽ đánh dấu `EXPIRED`.
- Event chưa có consumer.
- Mapped reservation nhả đúng `stockId`; source legacy chỉ chọn `LEGACY_UNMAPPED`. Ledger lưu stock/lot/bin, actor và operation key. ACTIVE đã assign hoặc consume không đi qua primitive này.
- Demo Sprint 3: `npm run demo:reset`; xem [handoff](../../docs/ORCA-SPRINT3.md). Seed legacy 13 chỉ phục vụ regression, không là dữ liệu ORCA mới.

UC-40 discrepancy reporting is documented in [RECEIPT-DISCREPANCY.md](RECEIPT-DISCREPANCY.md).

UC-41 receipt disposition is documented in [RECEIPT-REVIEW.md](RECEIPT-REVIEW.md).
Assigned Staff can finalize the current round at `POST receiving/reviews/finalize` with
verified video, current count and inspection evidence, and all required discrepancy reports.
If no units will enter receiving or quarantine stock, finalization completes the receipt and ASN.
Otherwise Staff posts the recorded disposition to stock before putaway. The existing Manager
decision API remains available for compatibility. The immutable evidence and seller notification
intent commit with either decision route. Putaway accepts an unambiguous barcode of the task
product as well as its SKU.

In mobile receiving, a matched receipt can proceed directly to putaway preparation if each
lot-tracked line has one eligible physical lot with the declared packaging code. The mobile
API records QC, the decision and receiving stock under the assigned Staff actor. A tracked
receipt with quantity or lot differences, required dates or ineligible stock uses warehouse
review. Putaway confirmation still requires verified labels for the actual destination bin.

SS-1072 reviewed actual-stock recognition through the P3 facade is documented in
[RECEIPT-STOCK.md](RECEIPT-STOCK.md). Received positions remain non-sellable until putaway.

SS-1073 reviewed-receipt `asn.received`, immutable Owner delivery claims and WF-05 are
documented in [receiving notification](../../docs/SS-1073-RECEIVING-NOTIFICATION.md).
SS-999/SS-1300 now support [actual carton receiving billing](../../docs/SS-1073-RECEIVING-BILLING.md).
Manager physical carton confirmation is separate from seller declarations, QC and stock recognition.

SS-1077 queued inbound task planning and its scoped worker privileges are documented
in [PUTAWAY-PLANNING.md](PUTAWAY-PLANNING.md). Planning reserves eligible bin capacity;
Staff confirmation remains a separate physical command.

The putaway recovery integration suite creates its own loopback PostgreSQL 15 container
when `ORCA_DISPOSABLE_DB=1`, replays migrations and RLS, and removes it afterwards.
Recovery discovery therefore cannot consume fixtures from other CI suites. It still
uses the explicit disposable Redis port and verifies real BullMQ redelivery, restricted
roles, one task and one event; the job completion deadline remains 20 seconds.

Assigned inbound task confirmation and its RLS/scan/ledger contract are documented
in [PUTAWAY-CONFIRMATION.md](PUTAWAY-CONFIRMATION.md) (SS-1078 / FU-22 / UC-42/43).

Same-warehouse scanned relocation of unreserved SELLABLE or QUARANTINE stock is
documented in [BIN-RELOCATION.md](BIN-RELOCATION.md) (SS-1078 / FU-22 / UC-44).

## SS-1004 replenishment baseline

`GET /v1/asns/allocation-suggestion` and `GET /v1/inventory/stocks/running-low`
are read-only seller projections under `inventory.read`. Destination-region sales
use SALES fulfillments handed over in `[now - 30 days, now)`, excluding withdrawals.
No order customer or financial fields or notification recipients cross the read model.
Regional units are shared equally among active platform warehouses in that region.
`REPLENISHMENT_MIN_SAMPLES` defaults to 5 fulfilled parcels; insufficient or unmapped
history uses disclosed `REPLENISHMENT_REGIONAL_SHARES_JSON` weights. Configure the
full `REPLENISHMENT_PROVINCE_REGIONS_JSON` destination catalog before rollout; the
three default codes only cover the demo hubs. Baseline storage uses the existing
Prisma `Forecast` / `forecasts` table with `modelVersion=FORMULA_30D` (the task list
calls this `demand_forecasts`; the schema/public contract is preserved).

Shelf-life capacity subtracts transit days, SKU outbound buffer and eligible stock.
Expired/today lots have zero capacity, including when history is missing. Capacity
is a hard limit: `sum(suggestedQty) + unallocatedQuantity = totalQuantity`. Unknown
future demand discloses fallback weights rather than inventing a shelf-life cap.
Stock excludes legacy positions, blocked lots, inactive storage and expiry-ineligible
units. Low-stock comparisons use full precision; rounding belongs only in the UI.
Warehouse settings override seller defaults, including low-stock enablement.

The existing `q.expiry.scan` daily scheduler runs expiry then low-stock scanning.
Seller discovery exposes only active seller ids to the restricted worker login;
`replenishment_scan` writes only seller-scoped FORMULA_30D baselines and stock.low
source evidence. One advisory lock and unique daily key consolidate all low-stock
SKU/warehouse items into one seller/day alert and source-backed pending digest.
The V1 fanout event retains its primary-item contract; the digest source contains
all items. Writing an outbox event is not proof of external delivery.

Run `node scripts/run-replenishment-tests.mjs` for fresh PostgreSQL 16 integration
coverage, including app/worker RLS, concurrent retries and source-backed digests.
The script never reads project database URLs and removes its container on exit.

## UC-158 packaging assistance (SS-1095)

`ReceiptPackagingAiService` scopes an optional image suggestion to the assigned Staff,
current receipt/line/round and own verified session photo. Explicit review only fills an
unsaved form row; counting, shelf-life quarantine, QC and stock remain separate commands.
The API supplies shared storage/AI ports through `InventoryModule.withReceivingAssistance`.
See [the contract and verification notes](../../docs/SS-1095-RECEIVING-PACKAGING-AI.md).
