# SS-1266 shipping integrations (tracking, SePay, cancel, settlement) — implementation and verification, 18/10/2026

Branch: `feat/SS-1266-tracking-and-channel-payment-integrations` in BE and FE.
This report describes local working-tree code, including the staged SS-1266 work that
was already present. It does not assert Jira completion, a merged PR, live deployment
or approval of a changed SRS baseline.

## Implemented in this continuation

- UC-102: parent journey roll-up from all child fulfillments' active outbound shipments.
  Parent row locking serializes sibling writes. Only the last child reaching DELIVERED
  completes the parent; mixed delivery outcomes remain PARTIALLY_DELIVERED. Physical
  pick/pack/return inventory and ledger effects are not inferred from tracking.
- BR-27: event-time checkpoint checked inside the SQL write lock, not only on the earlier
  worker read. Repeated-status events may advance the checkpoint without publishing a
  duplicate shipment change. Tracking mutation, parent history and outbox commit atomically.
- Unknown status/invalid transition creates a deduplicated operational exception with
  references to receipt, shipment and raw status code. Raw free-text reasons are not
  returned by the timeline API or stored in frontend state.
- UC-103: paginated `GET /api/v1/shipments/:id/timeline`, guarded by the same live
  `shipment.read` policy as details and restrictive shipment-based PostgreSQL RLS.
  Frontend detail modal renders localized events with loading/empty/error states and
  cancellation on unmount/auth revision changes.
- SS-1316 foundation: pure integer-VND gross/net normalization and comparison against
  frozen purchase freight/COD, exposed through `ReconciliationService`. Collection/remittance
  inconsistency is retained as an anomaly. These functions do not authenticate remittance,
  post money or implement the streaming pipeline; P1 financial orchestration/SS-1288
  integration remains pending.

Canonical requirements re-read from the connected Report 1/2/3 folder during the preceding
status review: UC-102/103, BR-27, financial evidence/dedup and Report 2 DoD. Provider contracts
checked against GHN callback documentation and GHTK webhook documentation; GHN custom-header
token and GHTK query hash are shared-secret authentication, not provider HMAC signatures.
See [tracking README](../packages/tracking/README.md) and
[reconciliation README](../packages/reconciliation/README.md) for API/contract boundaries.

## Verification actually run

| Check                                          | Result                                                                                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run db:generate`                          | Prisma Client 6.12 generated; no database migration/query                                                                                  |
| Nx tracking tests                              | 37 passed                                                                                                                                  |
| Nx API shipment/SS-1302 route-permission tests | 488 passed                                                                                                                                 |
| Nx carrier-webhook HTTP tests                  | 4 passed, including raw JSON/form body, forged token and failed persistence                                                                |
| Nx reconciliation tests                        | 12 passed, including net/gross, exact large integers, overflow and tolerance boundary                                                      |
| Tracking/reconciliation builds                 | Passed; dependent shared/db builds also passed                                                                                             |
| API/worker/tracking lint                       | Passed with existing warnings; reconciliation lint passed                                                                                  |
| `node scripts/run-rls-tests.mjs`               | Passed on a disposable network-none PostgreSQL 15 container: fresh/upgrade replay and existing SQL regressions plus 17 tracking assertions |
| FE TypeScript noEmit                           | Passed after restoring the already-declared `@noble/hashes@2.4.0` locally                                                                  |
| FE full tests                                  | 1,002 passed, including three new timeline contract regressions                                                                            |
| FE production build                            | Passed; existing chunk-size warning remains                                                                                                |
| Format/diff checks                             | Passed on changed task files; frontend format gate passed                                                                                  |

The disposable SQL tests cover duplicate admission, wrong-carrier denial, API/worker role
separation, idempotent tracking effects, partial/all-delivered roll-up, event checkpoint
conflict, unmapped exception, atomic outbox/history and own/foreign/missing-scope timeline reads.
The tests use restricted runtime roles; owner access is limited to synthetic fixture setup
and verification. They do not constitute a simultaneous multi-worker load test or live
carrier end-to-end acceptance.

Nx's stale Windows native-file cache was avoided with `NX_SKIP_NATIVE_FILE_CACHE=true`;
no dependency version, lint rule or test assertion was weakened. The frontend missing
declared dependency was restored without modifying package.json or its lockfile.

`npm run check:local` was attempted with the native-cache setting. It found 21 failing
tests in `orders` suites `seller-sheet-import.spec.ts` and `order-import.service.spec.ts`,
outside the files changed here. The broad run was interrupted after those failures;
it is **not green** and remaining global tasks are not claimed complete. Separate checks
above verify the changed scope. No unrelated order behavior/tests were changed to hide failures.

## Remaining before calling SS-1266, SS-1273, SS-1277, SS-1315–SS-1318 complete

| Task    | Remaining                                                                                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SS-1266 | Live GHN/GHTK staging callback/portal evidence, full worker restart/concurrent sibling acceptance and project deployment/UAT; no completion claimed from unit tests alone |
| SS-1273 | WF-07 signed receiver/channel status application and outage/replay acceptance                                                                                             |
| SS-1277 | SePay VietQR, authenticated bank webhook and verified receipt/obligation/ledger integration                                                                               |
| SS-1315 | Cancellation/reverse booking orchestration and simulator cancellation contract                                                                                            |
| SS-1316 | Connect normalized amounts to verified remittance evidence and idempotent financial posting, retaining P1 ownership                                                       |
| SS-1317 | Available-stock producer/outbox/channel receiver with version ordering and scope                                                                                          |
| SS-1318 | Record the owner-approved SePay bank-webhook contract and resolve SRS C02; do not silently substitute gateway/SHA512 fields                                               |

No real carrier calls, payments, production DB access, project migrations, push, commit,
Jira mutation or Drive edits were performed. Existing catalog edits and ERD files are preserved.

## SS-1315 waybill cancellation — 20/10/2026 continuation

Business decisions recorded by the owner: a successfully cancelled waybill voids the seller's
freight fee; a carrier-side cancellation charge, if any, is a separate fact and is not assumed.

- `DispatchService.cancel` / `DispatchRepository.claimCancel|cancelConfirmed|cancelUnknown|cancelRefused`:
  CONFIRMED -> CANCEL_REQUESTED -> CANCELLED only on positive carrier confirmation;
  uncertain outcome -> CANCEL_UNKNOWN (booking stays active, retried, exception after repeats);
  carrier refusal (handover started) -> stays CONFIRMED with an operational exception.
- Mock3PL adapter cancels by stable package reference; real GHN/GHTK adapters cancel by waybill.
- Migration `20261020110000_freight_fee_reversal`: append-only `freight_fee_reversals` written only by
  `orca_dispatch_void_freight` inside the cancel transaction, once per billable event.
- Entry point (owner-approved 20/10/2026): `POST /api/v1/shipments/:id/cancel` for ORCA_ADMIN and
  OPS_DISPATCHER (`shipment.update` grant). `orca_request_waybill_cancel` re-checks role, warehouse
  assignment and the not-handed-over precondition and records CANCEL_REQUESTED; the dispatch relay
  picks it up and `DispatchService.process` routes it to cancellation. CANCEL_UNKNOWN retries up to
  five verifications, and calling the endpoint again re-schedules an immediate re-check.
- Not done: stock put-back for picked goods when the whole fulfillment is cancelled (UC-50 / BR-19
  physical confirmation) and a cancel button in the frontend shipment screen. Repository methods are
  covered by unit-level service tests and SQL tests for the fee void, not by a repository
  integration test on PostgreSQL.

## SS-1316 / SS-1288 assessment — 20/10/2026

What exists: schema/migrations for `reconciliation_batches`, `reconciliation_records`,
`reconciliation_match_overrides`, `reconciliation_postings` (with an insert guard trigger) and the
pure SS-1316 functions `normalizeCarrierRemittance` / `compareCarrierSettlement`. The Mock3PL
simulator exports a settlement CSV (format_version 1).

What does not exist (SS-1288 foundation): no upload/storage endpoint, no batch worker that streams
rows (UC-137/138), no matcher that writes records (UC-139/140), no Accountant review/complete/lock
(UC-141), export (UC-142) or COD_CREDIT posting (UC-125), and no GHN/GHTK settlement file schema.
SS-1316 posting cannot be wired until these exist; no financial flow was invented.

SRS answers: same-carrier rows only, freight tolerance RECON_TOLERANCE default 500 VND (BR-39), one
COD_CREDIT per parcel (UC-125), completed effects never re-posted in another batch (BR-39).
Open owner decision: whether "verified remittance" (UC-125 precondition) is the Accountant completing
and locking the batch (UC-141) or additionally requires matching bank evidence of the carrier's
transfer.

## Continuation 22/10/2026

SS-1273 (WF-07 status to the sales channel), SS-1317 (UC-70 available stock) and the follow-up work
(SS-1288 review/export/disputes, SS-1319 SLA, SS-1294 benchmark and failover drill) are recorded in
[SS-1324 acceptance evidence](SS-1324-UAT-EVIDENCE.md). Still outside P5: putback of picked
goods on full fulfillment cancellation (P4, UC-50) and live carrier staging evidence.
