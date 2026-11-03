# SS-1072 — Recognize reviewed actual stock

Physical lots are created once by UC-38 counting. This receiving step reuses those lots and
Manager-approved QC evidence; it never creates stock from Seller declarations or changes the
counted quantity. `ReceiptStockService` delegates all stock/occupancy/ledger effects to the
existing P3 `InventoryFacade.receive()` in one caller-owned restricted-role transaction.

## API and permissions

`GET/POST /v1/warehouses/:warehouseId/asns/:asnId/receiving/records/:recordId/stock` is scoped
to the actual record, its ASN and selected assigned warehouse. GET permits Warehouse Staff
and Manager, uses `asn.read`, and projects physical QC quantities, recognition evidence and
active receiving/quarantine bin codes. Optional `binSearch` matches a literal bin-code fragment
or exact barcode, at most 64 characters. Results are bounded; `moreBins` asks clients to narrow
the search. No Seller financial data, actor identifiers, private object keys or ledger balances
are exposed.

The read model also returns only physical SKU measurements (cm/g/m³), the effective
receiving/quarantine quantities after shelf-life policy, and each bin's maximum and
remaining weight/volume capacity as exact decimal strings. Per-destination blockers
(`WEIGHT`, `VOLUME`, `OWNER`, `ZONE`) keep unsuitable choices visible but disabled.
Occupancy owner IDs and other Sellers' stock rows are never projected. Receiving bins
have weight and volume limits; separate rack length/width/height is not configured.

POST permits pure PLATFORM Warehouse Staff with a current warehouse assignment. Its
`inventory.update` transport grant is used only by this reviewed receiving workflow; no generic
inventory editing endpoint is opened. The service rechecks the live Staff role and row scope.
Manager may approve QC separately but cannot perform this Staff stock command. Body contains
only UUID-v4 operationKey, receipt expectedVersion, primary binId and optional quarantineBinId.
Quantities, Seller identity, actor, record/lot authority and sellable state cannot be supplied.

## Physical effects and retries

First posting requires a counted APPROVED record, a Manager review evidence key, an APPROVED
receipt and READY_FOR_PUTAWAY ASN with the current receipt revision. The facade locks the
physical record and current lot/bin metadata, verifies approval and current eligibility,
checks exclusive bin ownership and capacity, and appends RECEIVE ledger rows, durable operation
result and `inventory.receive_committed` outbox intent atomically.

Accepted units enter RECEIVING; quarantined units enter QUARANTINE in a distinct quarantine
location for mixed receipts. Rejected units do not enter stock. An entirely rejected receipt
creates no invented zero stock. These positions remain ineligible for FEFO allocation until
the separate confirmed-putaway workflow releases eligible goods into storage.

The facade operation key binds physical record, authenticated Staff and client operation UUID.
An exact retry reuses it and returns the same immutable source effects even with an old client
receipt revision. Changing bins conflicts. A new operation or another Staff cannot receive the
same physical record twice. Competing operations serialize on the record. Failed capacity,
bin type, ownership or evidence checks roll back stock, ledger, operation and event together.
Count/QC/photo/approval provenance and parent receipt/ASN remain unchanged by this step.

The facade rechecks remaining capacity while holding the destination bin and physical
metadata locks, using the stored unit snapshots. Insufficient capacity rolls back the
whole receipt and returns `INBOUND.STOCK_CAPACITY_EXCEEDED` (409), with allowlisted
required/available physical values and an actionable translated message. Exact replays
still return their original effects even when the bin has since filled. No migration
or new read/write grant is required for this capacity projection.

## Narrow metadata policy prerequisite

Migration `20261012200000_receipt_stock_metadata_read` permits assigned Staff under
`inventory.update` to read SKU metadata only when that SKU is linked to counted, Manager-
approved physical receipt evidence in the selected warehouse. This supplies the P3 facade's
weight/volume and shelf-life checks. The helper is SECURITY INVOKER; existing metadata guards
still reject SKU changes. No privileged request client, Seller-wide read grant or finance
projection is introduced. Apply after the Manager review migration through normal deployment.

## Verification and remaining work

Local verification on 12 October 2026: all 19 backend projects passed `check:local`; the API
gate passed 690 tests with 9 environment-dependent skips. Dedicated restricted PostgreSQL and
Redis inventory integration ran 200/200 tests in 13 suites without skips, including 9 new
stock-workflow cases. Domain operation identity has 7 cases; HTTP input/role/query tests have
21 cases. Fresh and legacy migration/RLS replay passed on PostgreSQL 15 and 16.

The frontend passed its five required gates and 496 tests. Actual HTTP testing posted 3
accepted and 1 quarantined unit from 5 physically counted units, excluding 1 rejected unit.
A successful reply was deliberately discarded before exact retry: only two RECEIVE ledger
rows, one facade operation/event and four actual stock units remained, with no SELLABLE state.
Manager writing was denied and original count/QC/photo evidence remained unchanged.

SS-1073 receiving billing/`asn.received` fanout, actual Seller notification delivery, putaway,
demo/UAT and full SS-1070 completion remain separate work. No shared/production database was
modified during verification; the test API and frontend listen only on loopback.
