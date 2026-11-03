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
  Resolution records the outcome only — no money is posted; corrections remain separate evidence.
  Correspondence is append-only.

SQL tests: `packages/db/prisma/tests/ss-1288-settlement-review.sql`.
