# SS-1071 — ASN arrival check-in (FU-21 / UC-37)

An assigned Warehouse Staff member confirms that a submitted ASN has arrived.
The command changes the ASN to ARRIVED and opens exactly one RECEIVING receipt.
Repeated scans return the original receipt and arrival time, including retries
with the original version. Manager read access does not grant check-in.

## API

`POST /v1/warehouses/:warehouseId/asns/:id/arrival`

```json
{ "version": 1 }
```

HTTP 200 returns the standard success envelope containing `asnId`, `asnCode`,
`warehouseId`, `receiptId`, `arrivedAt` (UTC timestamp) and the current ASN
`version`. Actor, seller, warehouse assignment and arrival time are derived from
authenticated identity, current grants and server time. Body fields other than
`version` are rejected.

- 400: malformed UUID, version or extra body fields.
- 401: authentication required.
- 403: no Staff role, wrong actor scope or warehouse outside current assignment.
- 404: ASN is not visible in the selected warehouse, including drafts.
- 409: stale initial version, cancelled/incompatible state or lock contention.

After a conflict, reload the ASN before retrying. After a lost response, retry
the same ASN; do not create another receiving operation identifier.

## Transaction and database authority

The `asn_arrival.create` action requires PLATFORM scope, a live Warehouse Staff
role and a live assignment to the selected warehouse. It does not reuse
`execution.update`, seller ASN edits or Manager QC approval rights.

A parent ASN row lock serializes check-in with seller cancellation and concurrent
scans. ASN transition, receipt and `asn.arrived` outbox event commit together.
The stable receipt operation key is `asn-arrival:<asnId>`. RLS rechecks current
role/assignment; a database trigger restricts the action to SUBMITTED → ARRIVED
and the matching receipt. Arrival scope cannot alter seller declarations or
complete a receipt. Outbox seller/warehouse ownership comes from the locked ASN.

Apply `20261011153000_asn_arrival` through the normal reviewed migration workflow.
Follow it with `20261011170000_asn_arrival_outbox_isolation`. The latter moves
the ASN ownership lookup into a procedural invoker-rights predicate, so unrelated
outbox producers do not require SELECT on inbound tables. It preserves current
RLS, the restricted reservation-sweep branch and warehouse audit checks without
granting worker access to ASN or receipt tables. Previous migrations stay unchanged.
Migration validation uses disposable databases only.

## Verification

- HTTP/controller tests cover Staff identity, all other roles, assignment,
  authentication, strict DTO/version validation and typed conflict envelopes.
- Real restricted PostgreSQL integration covers first/repeated/concurrent scans,
  stale versions, cancelled/draft ASNs, wrong warehouse, current role/assignment
  revocation, seller declaration and receipt-completion guards, and a concurrent
  seller cancellation versus Staff arrival.
- Arrival outbox rejects foreign seller/warehouse/aggregate, wrong topic/owner
  scope and an ASN that has not arrived. Real restricted-worker integration
  verifies that TTL release still emits one durable event and retries safely,
  while inbound table SELECT remains denied, including the actual BullMQ processor.
- Migration replay covers fresh/legacy databases plus existing RLS/invariant and
  concurrent reservation/bin ownership regressions.

Integration command (requires an explicitly disposable loopback `*_test` database,
both INVENTORY_TEST URLs and `ORCA_DISPOSABLE_DB=1`):

```sh
npm exec nx -- run inventory:integration --testPathPatterns=asn-arrival.service.integration.spec.ts
```

The package's ordinary unit target does not run this database suite. Skipped
integration tests are not evidence of successful database verification.

## Remaining receiving scope

This is the UC-37 slice of SS-1071, not completion of SS-1071 or SS-1070. It does
not record actual quantities, create lots, approve QC/discrepancies, call
InventoryFacade.receive(), post stock or fees, or send a seller notification.
UC-38 is now implemented by the separate [physical count command](SS-1071-RECEIVING-COUNTS.md).
UC-39–41 still require QC/evidence, discrepancy reporting and Manager review. SS-1072 connects the
existing P3 inventory facade. SS-1073 still depends on P1 BillingFacade.record()
and P5's `asn.received` topic/fanout contract. `asn.arrived` is an audit event; its
presence does not prove a receiving notification was delivered.
