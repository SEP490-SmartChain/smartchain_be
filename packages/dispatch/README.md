# @orca/dispatch

Nx tags: `type:feature`, `scope:dispatch`

Gọi API 3PL tạo vận đơn và lấy URL nhãn; retry with backoff, circuit breaker, fallback sang hãng dự phòng; đồng bộ huỷ vận đơn; console điều phối thủ công. Ánh xạ FE-32 → FE-36.

GHN/GHTK có `CarrierBookingClient` gọi API thật tạo/tra cứu/hủy và contract tests. Giữ adapter và luồng dispatch ứng dụng theo yêu cầu; runner sandbox thủ công đã bỏ khỏi phạm vi. Trạng thái kiểm chứng orchestration được ghi trong [handoff Sprint 5](../../docs/SS-1253-SS-1259-SPRINT5-HANDOFF.md); không coi adapter hoặc test thành phần là bằng chứng worker đã chạy đầu-cuối sau PACKED.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Contract eligibility after packing

BR-59 permits the current `STANDARD` contract in `ACCEPTED` status to dispatch
without individual Admin confirmation. `CONFIRMED` and `TERMINATING` contracts
remain eligible; `CUSTOM/ACCEPTED` is rejected. Seller ownership and contract
effective-date checks still apply. This changes no contract or payment evidence.

Regression: `node scripts/run-allocation-tests.mjs` creates disposable PostgreSQL
and Redis, creates a new order, allocates and picks stock, confirms packing, then
runs dispatch with real restricted database roles and pricing. The carrier port
and private label storage are synthetic; it checks one booking across replay,
label persistence and handover readiness, not a live carrier or physical handover.

Deploy the rebuilt worker for this fix. Existing pending `package.packed` events
are retried by the dispatch relay with backoff (up to five minutes), provided
`DISPATCH_ENABLED=true` and all other carrier/pricing requirements are satisfied.
Do not repack, repay or rewrite the standard contract as a custom contract.

## Sprint 6 post-delivery reverse booking

`return.reverse_requested` uses the existing durable dispatch queue with a return
ID job scope and `orca-r-<returnId>` reference. Ops must supply declared reverse
measurements. RETURN pricing and buyer pickup → original warehouse parties are
frozen before HTTP; zero COD, no invented PACKED/physical-return evidence. Unknown
outcomes retain the slot and use account/reference lookup before create/fallback.
The outbound child is never reset by this workflow. Tracking reads expose only
normalized identity/status/time. See [P3 integration](../../docs/SPRINT6-P3-RETURNS-RECALL.md).

## Sprint 6 cancellation replenishment

Cancellation keeps booking uncertainty pending and requires physical putback for picked stock. The additive `20261024092000` migration includes committed release/putback events in durable BACKORDER wakeups. The existing seller/SKU/stock matching and SELLABLE/available checks still apply; duplicate event delivery cannot create duplicate allocations. A cancellation request alone does not replenish picked goods.

The pre-carrier cancellation recheck retains the original job identity: packing
record ID for outbound shipments, return order ID for reverse shipments. A
shipment ID cannot replace that source-bound RLS identity. Rebuild the worker
after this fix; existing pending cancellation leases remain recoverable normally.

## Outbound workflow capacity and provider measurements

Picking waves remain bounded to 50 parcels and 500 reservation-lot lines per
wave. A large queue is worked through successive waves; do not assign all queued
orders into one unbounded picker session. Multi-order tote/cart picking needs a
server-owned tote identity, parcel-to-tote assignment and scan validation before
it can be enabled safely; the current schema does not provide those controls.

Carrier measurements preserve fractional centimetres for GHTK, whose product
dimension fields accept decimal centimetres. GHN and Viettel Post requests retain
integer-centimetre validation until their provider contracts support fractional
values. Measured dimensions are provider inputs, not inferred from product data.

## Local simulator and label recovery

A packed parcel does not create its own label in the API process. Run the worker
with `DISPATCH_ENABLED=true`. For an explicitly selected local rehearsal, use
`CARRIER_ENVIRONMENT=SANDBOX`, `DISPATCH_CARRIER_TRANSPORT=MOCK3PL`, the loopback
simulator URL, matching simulator/control tokens and a stable scenario ID. The
simulator must use a separate Redis database. Keep automatic simulator tracking
disabled while manually rehearsing handover. These settings never authorize a
PRODUCTION account to use the simulator.

Both processes must receive the intended local environment. The worker also needs
the existing credential key/version, effective rating region mapping and a
configured default carrier service or matching routing rule. Do not replace a
missing tariff or credentials with an invented successful label.

Apply the label retry, label exception and SLA queue migrations before running the
current worker. A missing `shipments.label_retry_count` prevents its recovery reads.
The exception open/resolve SQL functions return `void`: execute them with
`$executeRaw`, rather than asking Prisma to deserialize their result through
`$queryRaw`. Otherwise the PDF can be stored successfully while the database label
reference rolls back, and the fifth-failure exception can roll back as well.

For a confirmed booking, label recovery only downloads/stores the existing label;
it must not create another booking. Verify the confirmed tracking identity, PDF
object and committed `label_url`, not just the fulfillment status.
