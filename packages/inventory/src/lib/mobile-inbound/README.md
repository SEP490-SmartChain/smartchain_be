# Mobile Inbound & Putaway (WAREHOUSE_STAFF)

Vertical slice for receiving goods on an iPhone: scan the seller's ASN, record the
unboxing video, count every SKU line, scan the destination bin and confirm
putaway without a manager approval gate.

## Routes

All routes live under `/api/v1/warehouses/:warehouseId/mobile-inbound` and require
`WAREHOUSE_STAFF` in the `PLATFORM` actor scope.

| Method | Path                                        | Package |
| ------ | ------------------------------------------- | ------- |
| GET    | `/lookup?code=…`                            | C03     |
| POST   | `/asns/:asnId/start-inspection`             | C03     |
| POST   | `/asns/:asnId/evidence/presign`             | C04     |
| POST   | `/asns/:asnId/evidence/:evidenceId/confirm` | C04     |
| GET    | `/asns/:asnId/evidence`                     | C04     |
| POST   | `/asns/:asnId/submit-count`                 | C05     |
| POST   | `/asns/:asnId/prepare-putaway`              | C06     |
| GET    | `/bins/lookup?code=…`                       | C06     |
| POST   | `/asns/:asnId/confirm-putaway`              | C06     |

Static routes are declared before dynamic `:asnId`/`:evidenceId` siblings. The
HTTP boundary is `apps/api/src/app/inventory/mobile-inbound.controller.ts`
(the API composition root may depend on both `@orca/iam` and `@orca/inventory`;
the inventory package may not import IAM).

## Invariants

- `InboundLineDoc.declaredQty` is immutable. A declared 800 / actual 750 receipt
  stores `declaredQty = 800`, `receivedQty = 750`, `varianceQty = -50`.
- Video evidence is session-scoped (`receiptId = receipt.id`,
  `receivingRecordId = null`) and must be confirmed before counting.
- `MATCHED` stock is `SELLABLE`. A quantity discrepancy keeps the physically
  received, intact units accepted and `SELLABLE` (800 declared / 750 received:
  750 accepted, 50 shortage); the open `inbound_discrepancies` row keeps the
  receipt/ASN awaiting seller confirmation. Only damaged units
  (`quarantined_qty > 0`) go to a `QUARANTINE` zone.
- Discrepancies enqueue `inbound.discrepancy.seller_notified` in the outbox in the
  same transaction as the count.
- Unknown ASN codes return `404 INBOUND.ASN_NOT_FOUND` and never create a receipt.

## Verification

```bash
cd smartchain_be
npx tsc --noEmit -p packages/inventory/tsconfig.lib.json
node tools/test-inbound-c03.mjs … c06.mjs
node tools/test-inbound-c07.mjs … c10.mjs   # static only without Flutter SDK
node tools/test-inbound-c11.mjs             # repository, Prisma mapping/DI, worker
node tools/test-inbound-c12.mjs             # API boundary + E2E
node tools/test-inbound-e2e.mjs
npx jest --config packages/inventory/jest.config.cts --runInBand test/mobile-inbound
npx jest --config apps/api/jest.config.cts --runInBand \
  apps/api/src/app/inventory/mobile-inbound.controller.spec.ts
npx nx build inventory
```

Backend package tests: 89 passing across C03–C06, the outbox worker, module
wiring, the Prisma repository mapping/DI tests and the end-to-end flows. Flutter
tests are written but **not executed** on this machine because the Flutter/Dart
SDK is absent; C07–C10 gates are static.

## Runtime status

- **Done:** C03–C06 domain services/controllers now depend on the repository-shaped
  `MobileInboundRepository` port. `ContentPersistenceMobileInboundRepository`
  keeps the in-memory/test harness working; `PrismaMobileInboundRepository`
  uses named Prisma queries under a transaction-local ORCA RLS context.
- **Activated through the existing-service adapter:** `AppModule` registers
  `MobileInboundController` and `MobileInboundServiceAdapter`. The adapter uses
  the existing inbound/putaway services, so RLS actions and triggers stay
  intact. The alternate `MobileInboundModule` + `PrismaMobileInboundRepository`
  path remains available but is not the registered production path. The existing PostgreSQL guards are stricter than this
  simplified slice: `putaway_tasks` requires a `putaway-plan:*` task with
  `putaway_actions` assignment/scan evidence, RLS helpers expect actions such as
  `asn_count.create`, `asn_discrepancy.create`, `putaway.update` and
  `inventory.update`, and receipt/count/outbox triggers enforce their own
  state transitions. Registering the routes before aligning those guards would
  turn every write into a guaranteed 500. Activation needs either an RLS/trigger
  integration migration reviewed against the existing inbound services, or an
  application adapter that delegates these commands to
  `ReceiptCountService`/`ReceiptDiscrepancyService`/`PutawayConfirmationService`.
  Static routes are already declared before dynamic `:asnId`/`:evidenceId`
  siblings, and the controller requires `WAREHOUSE_STAFF` through the global
  auth guard once registered.
- **Migration:** `20261115120000_mobile_inbound_request_operation_key` adds
  nullable `request_operation_key` columns plus indexes to `receipt_counts` and
  `receiving_records`. It is additive and has **not** been applied to any
  database. `prisma validate` passes; run the migration before starting the API.
- **Derived projections:** the frozen domain docs contain fields the Prisma
  schema does not store directly. The repository derives them:
  `declaredQtySnapshot`/`varianceQty` from the ASN line and received quantity;
  discrepancy `declaredQty`/`actualReceivedQty` from the receiving record;
  `videoEvidenceId` from `ReceivingRecord.evidenceKey`; task
  `resultingStockState` from the stock row; `putawayAt` from task `createdAt`;
  bin availability from `inventory_stocks` weight/volume. `ReceivingQCState`
  maps `QUARANTINED_DISCREPANCY` to `REVIEW_REQUIRED`, and shipment status
  `DISCREPANCY_PENDING` to the `DISCREPANCY` enum.
- **Verified without PostgreSQL:** 5 repository mapping tests (including the
  per-line `operation_key` / request-key split and derived bin capacity) and a
  Nest DI composition test that resolves `PrismaService` + the repository.
  The live migration, RLS policy behavior and real SQL execution were **not**
  run because this task must not touch a real/production database.
- **Seller worker:** implemented and tested against the in-memory/repository
  adapter. A production worker still needs a SYSTEM-scoped Prisma outbox
  scheduler wired to a delivery transport; the HTTP slice only enqueues the
  `inbound.discrepancy.seller_notified` event transactionally.
- **Concurrency note:** bin capacity is checked before the putaway transaction;
  a production hardening pass should lock the bin row (`FOR UPDATE`) or add a
  constraint-level guard for simultaneous putaways to the same bin.
- **Flutter:** C07–C10 code and tests exist, but the Flutter/Dart SDK is absent
  on this machine; those gates are static only.

## Production adapter mapping (next phase)

The user decision is: **no Manager approval gate** for routine receipts; the
Manager reviews the warehouse occasionally instead. The existing inbound
workflow still has to be honoured. Mapping the mobile wizard onto it requires
these steps, in order:

1. `AsnService.list/get` (or a scoped read) to resolve the scanned code; carton
   labels need a fallback query because `AsnService.list` searches only
   `asnCode`/`externalReference`.
2. `AsnArrivalService.checkIn` to open the receipt (`asn_arrival.create`).
3. `ReceiptEvidenceService.presign/confirm` with `recordId = null` and
   `expectedRound`; this already supports session videos and storage verification.
4. `ReceiptCountService.record` once per SKU line, using a per-line operation
   key and `generateLotCodes` when the mobile input has no lot code. The receipt
   version advances after every line, so the adapter must re-read it between
   lines.
5. `ReceiptInspectionService.propose` for every receiving record, then
   `ReceiptReviewService.decide` with `APPROVE`. The approved product decision
   has now been applied: `asn_review.create` includes `WAREHOUSE_STAFF`, the
   permission-matrix test is updated, and the accompanying SQL migration relaxes
   the review function plus `putaway_bin_overrides` policies/guards so Staff can
   self-review and override to the scanned bin
   (`20261115223000_mobile_inbound_staff_review_and_override`).
6. `ReceiptStockService.post` to a receiving bin (intact accepted units), then
   `PutawayPlanningService.generate` to create `putaway-plan:*` tasks, then
   `PutawayConfirmationService.assign/confirm` for Staff self-claim and
   confirmation.

Still needs explicit product defaults before code is wired:

- Which receiving/quarantine bin is auto-selected when the mobile UI has no
  receiving-bin scan step?
- Should the adapter auto-generate/self-assign plan tasks, or should the mobile
  UI show waiting tasks?
- Existing `PutawayConfirmationService.confirm` requires `fromBinScan`,
  `toBinScan`, `skuScan`, `lotScan` and `qty`. Mobile only scans the destination
  bin, so either the adapter derives the remaining scans from the task or the UI
  must add SKU/lot/from-bin scans.
- `ReceiptStockService.post` needs an `inventory.update` action and a physical
  receiving bin; the mobile storage-bin QR is the destination, not the
  receiving bin.

the API cannot expose a partially correct stock path.

### Production adapter status

`apps/api/src/app/inventory/mobile-inbound.service-adapter.ts` now contains the
end-to-end orchestration against the existing services:

`AsnService` → `AsnArrivalService` → `ReceiptEvidenceService` →
`ReceiptCountService` (one record per line, derived UUIDv5 operation keys) →
`ReceiptInspectionService` (accepted intact units) →
`ReceiptDiscrepancyService` → `ReceiptReviewService` (Staff self-review) →
`ReceiptStockService` (first available receiving bin) →
`prepare-putaway` → `q.inbound.putaway` (worker creates missing tasks) →
`PutawayBinOverrideService` (scanned storage bin) →
`PutawayConfirmationService` (derived from-bin/SKU/lot scans).

`prepare-putaway` checks the current receipt round and reports `READY` only
when persisted tasks cover the accepted quantities. It returns a reason for
`WAITING`, `BLOCKED`, or `NO_PUTAWAY`. Mobile keeps the bin scanner closed
until `READY`. Repeated requests reuse the job for each receiving record.
A subsequent call with `retryFailed: true` requeues a failed planning job.

Quantity discrepancies now create an `OPEN` `inbound_discrepancies` row with
`seller_acknowledged_at = null` and enqueue
`inbound.discrepancy.seller_notified` in the outbox
(`20261115234000_mobile_inbound_discrepancy_notification`). Intact units remain
`SELLABLE`; only damaged units need a `QUARANTINE` zone.

It typechecks, lints, builds and is registered in `AppModule`. Still unverified
without a disposable PostgreSQL run: receiving-bin capacity and auto-selection,
split planned tasks overridden to one scanned bin, damaged-quantity capture (the
current mobile form has no damaged-qty input), expiry-driven quarantine, and the
new outbox policy against live RLS. Apply the migrations and run a disposable
PostgreSQL integration test before deployment.
