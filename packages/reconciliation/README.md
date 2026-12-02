# @orca/reconciliation

Nx tags: `type:feature`, `scope:reconciliation`

Tải file quyết toán 3PL, xử lý theo stream để tạo lô đối soát, đối chiếu vận đơn, gắn cờ Matched / Overcharged / Undercharged, ticket khiếu nại, xuất báo cáo. Ánh xạ FE-41 → FE-46.

SS-1316 exports pure `normalizeCarrierRemittance` and `compareCarrierSettlement` contracts.
Integer VND strings distinguish gross COD, net carrier remittance and withheld purchase freight;
freight comparison uses the frozen purchase cost, never the seller freight tariff. Missing
independent collection evidence remains unknown; contradictory evidence is an anomaly.
These functions do not verify bank evidence, credit a ledger, upload files or complete SS-1288.
The streaming/financial orchestrator must supply verified source evidence and transaction-level
posting idempotency before any COD credit. Return freight and negative cash settlements require
explicit adjustment evidence rather than passing negative COD into this normalization contract.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

SS-1288: the Accountant uploads a settlement CSV (format v1, up to 128 MB) to
`POST /api/v1/reconciliation/settlement-batches`. Only the header is checked synchronously; the file
is stored in private object storage (`SettlementFileStorage`) and the worker reads it in 1 MB byte
ranges and 1,000-row chunks with a durable (row, byte) checkpoint. Malformed rows and repeated
waybills are kept as `INVALID` records; completing a batch locks it and posts one `COD_CREDIT` per
parcel across all batches. Benchmark evidence and limits: `docs/SS-1294-SETTLEMENT-BENCHMARK.md`.

## Accountant review (SS-1288 / UC-140–143)

`SettlementReviewService` serves the ORCA Accountant after the worker has processed a batch. Every
SQL function re-checks `ORCA_ACCOUNTANT` and the action; none is callable by the ingest worker.

- **Manual match** — `POST /v1/reconciliation/settlement-batches/:batchId/records/:rowNumber/match`
  `{trackingNumber, reason}`. Only `NOT_FOUND`/`AMBIGUOUS` rows of a batch that is still
  `PROCESSING`; the shipment must be the batch carrier's and appear once in the batch. The stored row
  is re-validated and reclassified with the same `buildSettlementRecord` as the worker, the record
  becomes `MANUALLY_MATCHED` and `reconciliation_match_overrides` keeps the original waybill, reason
  and Accountant. Completion verifies and posts manual matches like automatic ones (one
  `COD_CREDIT` per parcel across batches, BR-39).
- **Export** — `GET .../:batchId/export?exceptionsOnly=true|false` streams an `.xlsx` page by page
  (2,000 rows per query) without holding the batch in memory. Amounts are numbers when they fit a
  safe integer, otherwise exact strings; text starting with `= + - @` is prefixed with `'`.
  Authorization and existence are checked before the download starts.
- **Carrier disputes** — `/v1/reconciliation/carrier-disputes`: open from discrepancy or unknown
  waybill rows of one batch (a row belongs to one dispute only), list by status/batch, detail with
  rows and correspondence, `PATCH` to add a note or move
  `OPEN → SUBMITTED → ACKNOWLEDGED → RESOLVED | REJECTED` with `expectedVersion`. A manual
  submission needs the carrier ticket reference or a note; resolving needs the integer VND agreed.
  Freight-only resolution records internal recovery; COD resolution posts funded COD with explicit adjustment evidence.
  Correspondence is append-only.

SQL tests: `packages/db/prisma/tests/ss-1288-settlement-review.sql`.

## Reconciled cost baseline (UC-139/141, BR-39)

Migration `20261121090000_reconciliation_booked_cost` uses the confirmed
`carrier_charged_fee_vnd`, falling back to `purchase_expected_fee_vnd` for older bookings,
in both automatic lookup and manual candidates. Same-carrier return bookings are eligible too.
New matches capture `expected_fee_source` (`CARRIER_CHARGED` / `PREBOOKING_QUOTE`);
historical records stay NULL rather than being reinterpreted. Batch completion freezes
`shipments.reconciled_cost_vnd` from the actual fee independently of whether a positive
COD credit exists. A later batch cannot overwrite that first cost. COD posting requires
a positive matching parcel expectation and excludes returned evidence, including manual matches. No seller adjustment
or bank-verification behavior is introduced by this migration; verified remittance remains
a separate BWF-08 requirement. SQL regressions: `reconciliation-booked-cost.sql` and
`ss-1288-settlement-streaming.sql` (fallback and cross-batch preservation).

## Verified weekly COD (22 November 2026)

Deploy migrations `20261122090000` through `20261122094000` before API/worker.
No project DB is migrated by this task; verification uses disposable PostgreSQL.

- `POST settlement-batches/:id/remittances`: Accountant attestation `{bankReference, amountVnd, receivedAt, evidenceRef}`. Keep the bank receipt at `evidenceRef`. N immutable receipts may fund one batch; a reference cannot fund two batches.
- `POST settlement-batches/:id/sepay-remittances`: `{notificationId}` links persisted authenticated, unmatched **PRODUCTION** SePay evidence. Amount comes from the notification; invoice matching cannot reuse it. Sandbox receipts never fund COD.
- `GET settlement-batches/:id/remittances`: linked evidence, up to 200 rows.
- Completion requires verified **net** cash before gross COD credit. Withheld purchase freight is added back once; seller freight is billed separately. Failed completion rolls back cost, verification, posting and ledger writes. Zero-COD returns need no funding.
- Batch fee netting (`20261203100000_recon_batch_fee_netting`): the carrier transfers the net of the whole statement, so purchase freight it withheld on matched rows that never credit COD (zero-COD parcels, return legs, `RETURN`/`RETURNED` rows) counts as funding. Example: COD 835,000 − fee 31,905 plus a return leg fee 34,032 completes with the 769,063 actually received. Overcharged rows net at most the frozen expected fee; a shipment already in another `COMPLETED` batch is not netted again; `NOT_FOUND`/`AMBIGUOUS`/`INVALID` rows never reduce the cash required. A credited COD row whose fee exceeds its COD still nets only up to its COD. No ledger entry is created by netting.
- COD resolution requires `codResolutions: [{rowNumber, amountVnd}]` for every matched COD discrepancy. Values are agreed **gross** COD; `resolvedAmountVnd` covers their sum. Expected COD plus a sourced `CARRIER_DISPUTE` adjustment equals agreed COD. No allocation across sellers is inferred; previously credited shipments receive no second effect.
- Batch lists expose `dueForWeek`, `reconDeadlineAt` (Sunday end of day), `isLate`. Late posting enters a later immutable Monday snapshot.
- `GET settlement-batches/cod-aging`: paginated overdue COD grouped by carrier/seller. `COD_AGING_DAYS` defaults to 7, accepts 1–365.
- Sunday 18:00 Vietnam time emits durable `reconciliation.batch_due` platform notification intents, deduplicated per batch/week. The Accountant screen shows pending-batch warnings; email delivery still needs a downstream consumer. The scheduler itself sends no email.
- Freight-only agreed recoveries persist in `carrier_freight_recoveries` without seller ledger effects. Mixed freight/COD recovery needs a separate business allocation.

Native GHN/GHTK settlement adapters await real sample files. CSV v1 remains supported; native headers are never guessed.

Apply `20261125082000_completed_settlement_conflict` and
`20261125083000_completed_settlement_business_error` for the repeated-completion
error contract. The final function raises `BATCH_ALREADY_COMPLETED` as SQLSTATE
`P0001`, because Prisma masks messages raised with unique-violation SQLSTATE
`23505` even when a constraint name is supplied. The public error remains
`RECONCILIATION.BATCH_ALREADY_COMPLETED` (409). The settlement-streaming SQL
regression checks the exact business reason; money and locking guards are unchanged.
