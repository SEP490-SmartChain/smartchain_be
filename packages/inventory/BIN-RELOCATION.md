# Same-warehouse bin relocation (SS-1078 / FU-22 / UC-44)

Assigned Warehouse Manager and Warehouse Staff can relocate mapped, unreserved
stock inside their current warehouse. The transport action is `putaway.create`;
the scoped consumer delegates physical effects to the existing P3
`InventoryFacade.move` inside the same transaction. Manager is not granted the
generic inventory-update HTTP action.

`GET /v1/warehouses/:warehouseId/putaway/relocation` returns up to 100 minimal
stock positions and an opaque UUID cursor. It includes SKU/name, lot, source bin,
stock state, revision and unreserved quantity. It excludes Seller IDs, prices,
private ledger and financial data. The destination lookup
`GET .../:stockId/bins?search=...` returns at most 500 active same-state bins,
excluding the source and bins claimed by another Seller. Search is bounded and
SQL wildcard characters are escaped. These lookups are advisory; the command
rechecks all authoritative constraints under locks.

`POST .../:stockId` requires the observed source/destination scans, SKU, lot,
positive whole quantity, current source revision, a 3–500 character reason and an
operation UUID. Client-supplied Seller, actor or stock effects are rejected.
SELLABLE stock moves only between STORAGE bins, with an eligible, unexpired lot.
QUARANTINE stock moves only between QUARANTINE bins and never becomes SELLABLE.
Receiving stock uses the separately reviewed, assigned putaway workflow.

The transaction locks bins in ID order, then the source stock, matching P3. It
checks current assignment, scans, revision, unreserved quantity, Seller occupancy
and exact destination weight/volume. Capacity includes physical stock plus
outstanding inbound OPEN/ASSIGNED putaway tasks. An immutable `RelocationProof`,
the P3 durable operation and two RELOCATE ledger entries commit together. A
deferred constraint binds the actor, source, destination, SKU/lot and quantities;
a proof for one destination cannot commit a physical movement to another.
Failure rolls back all effects. The request path uses the restricted app role.

An exact committed retry returns the original minimal proof even when the source
revision has advanced. Changed scans, reason, destination, quantity or revision
with the same operation are denied; a new operation with a stale revision is
denied. Live role and warehouse assignment are checked on replay. The existing
receiving count, photos, QC, review and lot provenance remain unchanged.

Migration `20261013000500_inbound_bin_relocation` adds the append-only proof,
RLS policies, scan/capacity and commit guards. Operational product and occupancy
read helpers stay scoped to the assigned warehouse; no privileged CRUD path or
generic inventory-read grant is introduced. Apply and verify the preceding
planner and task-confirmation migrations first.

Validation includes pure command/DTO tests, real HTTP AuthGuard tests and
restricted PostgreSQL integration for Manager/Staff, wrong scans/warehouse/roles,
reserved or excessive quantity, stale/replayed/concurrent intents, immutable and
incomplete proof, mismatched physical destination, occupied Seller bins,
outstanding task capacity and quarantine state conservation. Run the existing
`inventory:integration` target with all documented disposable owner/app/worker
URLs, `ORCA_DISPOSABLE_DB=1` and `INVENTORY_TEST_REDIS_PORT`.

UC-44 does not deliver Seller notifications, record receiving fees, release
quarantine for sale or prove completion of the whole-parent demo/UAT.
