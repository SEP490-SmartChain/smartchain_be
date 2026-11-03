# SS-1071 — Staff QC proposals (UC-39)

After physical count and private photo confirmation, assigned Warehouse Staff submits a
per-lot inspection to
`POST /v1/warehouses/:warehouseId/asns/:asnId/receiving/records/:recordId/inspections`.
Staff and assigned Manager can read the same path with GET. This does not grant Manager
approval or change physical inventory; UC-40/41 discrepancy and disposition remain separate.

The command contains a UUID operation key, current receipt version, accepted/quarantined/
rejected quantities, reason code (`NONE`, `DAMAGED`, `SHORT_SHELF_LIFE`, `OTHER`), reason and
up to ten confirmed receipt-photo IDs. Quantities are integers, their sum equals the counted
record, and exceptional units require an explanation. Damaged goods require a verified photo
belonging to the same record. Ineligible lots cannot contain accepted units; warehouse local
receiving date and the SKU shelf-life threshold determine eligibility.

One transaction locks ASN → receipt → record and persists immutable `ReceiptInspection` and
associated `QCResult` findings, changes `qcState` from `PENDING` to `REVIEW_REQUIRED`, and
advances the receipt revision. PostgreSQL checks photo provenance, Staff actor, full finding
partition, pending/open state and permitted parent changes. It does not change ASN status,
accepted/rejected physical quantities, approval fields, inventory balances or ledger rows.

A retry with the same operation UUID, actor and normalized payload returns the original
proposal, including after a lost response. A changed payload, a new operation while review is pending, or a stale receipt
returns 409. The canonical hash excludes the retry receipt revision. Live warehouse assignment
is rechecked before reads/replays. The API projects only inspection quantities, reasons,
verified photo IDs, timestamps, status and receipt revision; no declarations, finance, private
object keys or uploader identity are exposed.

Apply `20261012130000_receipt_qc_inspections` through the normal deployment workflow after the
receipt-photo migration. No new runtime configuration or dependency is required. The matching
frontend preserves the exact command after uncertain transport outcomes and shows pending
Manager review only after server confirmation.

## Verification

- Unit: `inventory:test --testPathPatterns=receipt-inspection.spec`.
- HTTP: `api:test --testPathPatterns=receipt-inspection.controller`.
- Restricted PostgreSQL: `inventory:integration --testPathPatterns=receipt-inspection.service`
  with explicit loopback `INVENTORY_TEST_OWNER_URL`, `INVENTORY_TEST_APP_URL` ending in `_test`
  and `ORCA_DISPOSABLE_DB=1`. The app role must be NOSUPERUSER/NOBYPASSRLS.
- The integration suite retains immutable audit rows. Dispose the whole test database afterwards;
  never disable audit triggers or relax RLS for fixture cleanup.
- Replay all migrations with the existing disposable PostgreSQL 15/16 fresh/legacy harness.
- Run `npm run check:local` before commit. A passing build does not mean UC-40/41 or SS-1070
  is complete; actual Manager disposition, discrepancy report and stock release are outstanding.

Verified locally on 12 October 2026: all 19 projects passed `check:local`, including 447 API
tests and 67 inventory unit tests (14 QC domain cases). The separate restricted PostgreSQL
run passed 163/163 without skips, including 16 QC cases and actual BullMQ/Redis worker tests.
Fresh and legacy migration/RLS/concurrency replay passed on PostgreSQL 15 and 16. Database
guards also roll back a proposal if its findings or receipt revision update are omitted.

The matching frontend passed TypeScript, ESLint, Prettier, production build and 420/420 tests
(17 inspection API/schema/policy cases). Real local browser verification covered empty and
incorrect partitions, required damage photos, verified MinIO evidence, Staff submission,
Manager read-only viewing and a 390px viewport. A local test proxy discarded one successful
QC response after the real commit; retry returned the same operation, revision and finding
count. Two synthetic UI receipts remained `REVIEW_REQUIRED` with no approver, stock or
inventory transaction rows. No production environment was modified.
