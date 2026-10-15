# SS-1071 — UC-41 Manager receipt review

Assigned Warehouse Managers approve the complete current physical QC disposition or return
the receipt for Staff reinspection. This command preserves the original count, lot, receiver,
timestamps, photos, QC findings and discrepancy reports. It does not post stock or money.

## API and live authorization

`GET/POST /v1/warehouses/:warehouseId/asns/:asnId/receiving/reviews` uses
`asn_review.read/create`. Both assigned Staff and Manager may read; only assigned Manager may
create a decision. JWT scope must be purely PLATFORM. PostgreSQL rechecks active roles and
warehouse assignments on every read, write and replay. Other, legacy and mixed identities
are denied. Responses omit actor IDs, hashes, private storage keys and Seller financial data.

POST contains a UUID-v4 `operationKey`, current receipt `expectedVersion`, `APPROVE` or
`RETURN`, a nonblank reason of at most 1000 characters, and the exact current `inspectionIds`
and `discrepancyIds`. The evidence arrays are unique and limited to 5000 and 5100 respectively.
Clients cannot supply physical quantities, approvers, Seller identity or delivery state.

Every ASN line must have an immutable physical count, including explicit zero. Each nonzero
lot must have a latest PROPOSED inspection with REVIEW_REQUIRED receiving state. APPROVE
also requires a provenance report for every quantity variance and every current quality
exception. RETURN permits another inspection before all exceptions have been reported.
Stale/incomplete evidence or a changed operation intent returns 409.

GET also returns structural readiness `blockers`: `RECEIPT_NOT_OPEN`, `COUNT_REQUIRED`,
`INSPECTION_REQUIRED`, and `DISCREPANCY_REPORT_REQUIRED`. Each has nullable `inboundLineId`
and `receivingRecordId` references, without declaration quantities or internal errors.
Multiple missing reports can refer to one line's physical lots; clients must not describe
their count as a count of distinct products. This projection explains the current count,
QC and reporting prerequisites. It does not guarantee POST eligibility: verified photos,
live lot/shelf-life, assignment, exact evidence and revision are still rechecked on write.
The frontend warns that RETURN affects the entire receipt and retains evidence history.

## Atomic decision and effects

One restricted-role transaction locks ASN, receipt and receiving records; lot/product row
locks protect current eligibility checks. Manager approval rechecks verified photo provenance
and warehouse-local shelf-life eligibility before copying the selected QC partition onto the
physical receiving record. A newly immutable decision binds every effect to the exact current
inspection IDs, report IDs, Manager and receipt revision.

APPROVE sets records to APPROVED with Manager attribution and a decision-specific evidence
key, the receipt to APPROVED, and the ASN to READY_FOR_PUTAWAY. RETURN sets records to PENDING
and ASN/receipt to RECEIVING, preserving counted quantities and physical evidence. Staff then
appends inspection version 2 or later; old proposals/findings and reports remain immutable.
The inspection GET projection includes `lastDecision` so clients can distinguish a valid
returned PENDING record with history from inconsistent unreviewed state.

An exact replay with the same operation, normalized intent and Manager returns the original
decision despite an old client revision. Changed intent/actor conflicts. Concurrent decisions
serialize on the parent; only one competing decision commits. Database triggers reject raw
approval, metadata changes, physical count rewrites, omitted parent updates and omitted events.

Each decision creates one minimal TENANT outbox intent of type `receipt.reviewed`, aggregate
`receipt_review`, with only version, reviewId, receiptId, decision and receiptVersion. The
response reports `notificationState: PENDING`: Seller delivery is not implemented by this
command. The fanout delivery/topic adapter must be integrated and tested before claiming the
notification part of UC-41 complete. No stock balance, inventory ledger or billable event is
created. SS-1072 receive and SS-1073 billing/webhook remain separate work.

## Migration and compatibility

Apply `20261012190000_receipt_manager_reviews` after the discrepancy migration through the
normal deployment workflow. It adds immutable `receipt_reviews`, scoped RLS actions and
decision/effect guards; existing legacy receipts remain valid. The matching frontend must
recognize receipt APPROVED and returned QC history. No dependency or environment change is
required. No shared or production database was modified during verification.

The deferred commit validator is a narrow SECURITY DEFINER trigger with pinned search_path
and public execution revoked. It checks only the decision's linked receipt, records and outbox
event. API request paths still use the restricted app role; they gain no outbox SELECT access
or privileged Prisma client. This prevents dropping the notification intent while avoiding
exposing worker-private outbox rows through Manager reads.

## Verification on 12 October 2026

- `npm run check:local`: all 19 projects passed.
- Restricted PostgreSQL/Redis inventory integration: 191/191, 12 suites, no skips; 11 new
  review scenarios cover approval, return/reinspection, races, exact retry, role/scope,
  assignment revocation, immutable provenance and transaction rollback.
- Review HTTP contract/role tests: 26/26; domain normalization and invalid-input tests passed.
- Fresh and legacy migration/RLS/concurrency replay passed on PostgreSQL 15 and 16.
- Actual HTTP/Pg/Redis/MinIO workflow passed RETURN → Staff reinspection → new quality report
  → APPROVE, including a committed 200 deliberately discarded before exact retry. Review,
  event and parent effects were not duplicated; physical evidence stayed unchanged and stock
  and inventory transaction rows remained zero.
- Matching frontend passed all five gates and direct local browser Staff/Manager checks.
  Seller notification delivery and receiving stock posting remain unverified/unimplemented.
