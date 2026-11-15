# SS-1071 — physical quantities and lots (FU-21 / UC-38)

Assigned Warehouse Staff records observed units after UC-37 arrival. Seller
declarations are never copied into actual quantities. A count may be short, over
or zero. Zero is explicit evidence with no fabricated product lot. This slice
does not approve QC, post stock, complete receiving or send a seller notification.

## API

`GET /v1/warehouses/:warehouseId/asns/:id/receiving` requires `asn.read`.
Assigned Staff and Manager can read the receipt revision, operational SKU expiry
settings, seller-declared `cartonCount`, per-line `declaredQty` and recorded counts.
The per-line `barcode` is the product's scan code, or `null` when none is configured.
These declaration fields support comparison in both Staff and Manager receiving
views. They never prefill or create actual counts. Uncounted lines have `count: null`;
a saved zero has a count with `receivedQty: 0`. Seller lot/expiry declarations,
financial fields, credentials and recipient PII remain excluded. The warehouse
ASN directory retains its separate minimal projection. No database migration is required.

`POST /v1/warehouses/:warehouseId/asns/:id/receiving/counts` requires
`asn_count.create`, a live PLATFORM Staff role and current warehouse assignment.

```json
{
  "operationKey": "00000000-0000-4000-8000-000000000001",
  "expectedVersion": 1,
  "inboundLineId": "00000000-0000-4000-8000-000000000002",
  "receivedQty": 7,
  "generateLotCodes": true,
  "lots": []
}
```

`expectedVersion` is the receipt revision, not the ASN revision. Quantities must
be integers from 0 to 1,000,000. With `generateLotCodes`, the server creates a
stable `RCV-<operation UUID>` reference for received units; the Staff form never
asks for a LOT code. Expiry/manufacture-controlled goods can send up to 50
date-specific quantity rows without codes; the server generates a code per row.
If a trusted packaging code is explicitly provided, it remains the lot code.
Positive lot quantities must sum exactly to the total. Zero uses an empty lot
array. Manufacture/expiry are real `YYYY-MM-DD` calendar dates. Future manufacture,
inconsistent dates, missing required expiry/duration and changes to existing lot
provenance are rejected. SKU duration can derive expiry from physical manufacture.
BR-05/06 evaluation reuses the inventory shelf-life rule and the warehouse date.
Expired, short-life or already blocked lots remain quarantined pending QC.

HTTP 200 returns count identity, observed quantity, the committed receipt revision,
timestamp and lot evidence. 400 rejects invalid input/extra authority fields;
403 rejects role/scope/assignment; 404 conceals unavailable ASN/line; 409 covers
stale receipt, incompatible state, a second initial count or operation/lot conflicts.
The existing error envelope localizes messages without exposing SQL or Prisma data.

## Atomicity, retries and provenance

The lock order is ASN then receipt, shared with arrival and seller cancellation.
Count summary, lot records, ASN RECEIVING transition, receipt revision and one
`receipt.counted` audit outbox event commit together. New receiving records are
PENDING, accepted/rejected zero and have no approval actor or evidence claim.
There is no stock, reservation, ledger, putaway or billing write here.

Each initial receipt line has one immutable count. The same operation UUID and
business payload return the original evidence even with an old revision or after
receipt completion. A changed payload under the same UUID conflicts. Replays
still recheck live grants and assignment. Corrections need a reviewed workflow;
the initial-count API does not overwrite physical evidence.

Migration `20261011180000_receipt_actual_counts` adds RLS-protected count summaries,
lot linkage, actor/state guards and deferred total/revision checks. Unrelated
worker outbox inserts return from procedural scope gates before querying inbound
tables, preserving the restricted worker's existing privileges. Apply migrations
through the normal reviewed workflow; development verification uses disposable
databases only.

## Verification and remaining scope

Domain tests cover quantities, lot identity, real dates, configured thresholds
and existing provenance. HTTP tests cover roles, strict DTOs, scope and public
error envelopes. Restricted PostgreSQL tests cover zero/multiple lots, shortage/
overage, threshold and midnight boundaries, concurrent replay and revision races,
revocation, immutable evidence, completion replay and rollback on audit failure.
The inventory integration target also covers the existing P3 facade and worker.

Local verification on 12 October 2026 passed: domain 33/33, ASN HTTP 65/65,
count PostgreSQL 19/19 and all inventory integration suites 131/131, with no
skips in those dedicated runs. `check:local` passed all 19 projects. Fresh and
legacy PostgreSQL 15 replay passed all 50 migrations and the existing RLS,
provenance and concurrency checks. Real browser/API counts of 7, 6 and 0 units
produced three audit events, six quarantined units and no inventory/ledger rows.
Manager read-only, warehouse switching, assignment revocation and 390px layout
were also verified against the disposable local environment.

UC-39 QC evidence, UC-40 discrepancy reporting and UC-41 Manager review remain
separate work. Manager read access grants no count write. SS-1072 still needs actual
reviewed QC evidence before calling the P3 facade; SS-1073 still depends on P1/P5
billing and outbound notification contracts. The new audit topic does not prove
fanout or billing integration.
