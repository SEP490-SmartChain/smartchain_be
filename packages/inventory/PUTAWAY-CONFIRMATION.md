# SS-1078 / FU-22 — assigned inbound putaway (UC-42/43)

`PutawayConfirmationService` consumes P3 InventoryFacade.move; the physical primitive and its durable operation journal are unchanged. The SS-1077 planner creates reviewed recognized `putaway-plan:` tasks. Manager can assign/reassign a live Staff in the same assigned warehouse; Staff can claim an OPEN task only for themselves. Only its assigned Staff can confirm the entire task quantity. Queue splitting creates separate quantities when one destination cannot hold all units.

Routes under `/v1/warehouses/:warehouseId/putaway`:

`GET waiting?cursor=` is a separate read-only ASN projection for assigned Manager
and Staff (`asn.read`, with both role and warehouse checks). It returns at most 100
current approved receipt lots with accepted units not covered by non-cancelled
inbound tasks, plus an independent cursor. Old receiving rounds, rejected and QC
quarantined quantities and fully planned records are excluded. Physical recognition
can still place accepted goods into quarantine under shelf-life policy; that row is
shown as quarantined rather than advertised as ready for storage.

The allowlist is record ID, ASN/SKU/product/lot codes, source bin code, unplanned
quantity, exact total grams/m³, and a current reason. Missing recognition, unavailable
source, lot/warehouse eligibility and destination capacity are recomputed from
persisted data. Capacity uses the same Decimal candidate calculation as the worker,
including storage-zone filtering, exclusive Seller occupancy and outstanding task
reservations. Historical capacity events cannot keep a recovered receipt blocked.
This read never invokes a worker or posts inventory. Existing assigned ASN related
read policies supply this projection; no migration or new write grant is needed.

- GET, optional UUID cursor: at most 100 minimal operational tasks; Staff sees OPEN plus their own tasks, Manager sees the assigned warehouse. The next cursor is the last visible ID. No Seller/finance/stock balance/ledger projections.
- GET staff: Manager-only minimal ID/display-name picker through IAM's public service. No email, account administration or warehouse-grant mutation.
- POST `:taskId/assignment`: operation UUID, expected task version, live Staff ID.
- POST `:taskId/confirmation`: operation UUID, expected task version, receiving/storage bin scan (code or barcode), exact case-sensitive SKU/lot scans, observed whole quantity.

The server derives Seller, source stock, lot, bins and actor. RLS remains warehouse/role scoped. `putaway.read/update` are dedicated grants; Manager does not gain the existing inventory.update action. Confirmation locks the original receiving record, then task; P3 owns ordered bin and stock locks. Immutable assignment/scan evidence and optimistic task revision are bound to the transaction. A deferred constraint requires the CONFIRM proof to commit with exactly two actor-bound PUTAWAY ledger deltas and one durable P3 operation. Wrong scans, stale assignments, changed capacity/ownership, blocked or expired lots and unavailable stock roll back the proof, task and both movements.

An exact retry returns the original minimal result even after completion; it still checks the live warehouse/role and assigned Staff. Changed payload or a new operation cannot move a completed task again. Responses contain only task ID, revision, status, confirmed quantity and assigned Staff. No aggregate stock balance is cached in the reply.

Migration `20261012230000_inbound_putaway_confirmation` adds task version and append-only `putaway_actions`. Only the new planning namespace can use scan-evidenced task transitions; existing P3/internal task contracts remain unchanged. Metadata guards still reject stock-driven SKU/lot/source/layout edits. Boolean policy predicates perform private evidence checks only and cannot post stock.

Count, QC, photos and Manager review remain immutable. Quarantine/rejected units do not become SELLABLE through this flow. Receipt/ASN headers keep their independently owned status; this change does not falsely complete receipts with unresolved quarantine. UC-44 relocation, SS-1073 billing/notifications, SS-1304 integration and overall SS-1076 completion are separate remaining work.
