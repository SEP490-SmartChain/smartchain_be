# SS-1304 — Manager override of a suggested putaway bin

An assigned Warehouse Manager can retarget a current OPEN/ASSIGNED inbound putaway task to another active STORAGE bin in the same warehouse. The unplaced balance must fit the destination's remaining weight and volume, including other open tasks. Single-seller ownership, reviewed QC, active lot and physical RECEIVING source remain mandatory.

## HTTP contract

- `GET /v1/warehouses/:warehouseId/putaway/:taskId/bin-options?search=`: minimal compatible bin identities, current task version and bounded 100-item result. Search at most 64 characters; code substring or exact barcode.
- `GET .../bin-overrides`: latest 100 immutable decisions, newest revision first. Manager only; no tenant/price/source-stock projection.
- `POST .../bin-override`: `{operationKey: UUIDv4, expectedVersion, toBinId: UUIDv4, reason}`. Reason is trimmed 3–500 characters. Returns immutable audit ID, task/revision, old/new bin IDs/codes, actor, reason and timestamp. Same exact operation returns the original result even after later physical confirmation; changed payload conflicts. Authentication, role and live warehouse access are checked again on replay.

## Atomicity and physical confirmation

The transaction locks receipt, task and ordered source/old/new bins; records the immutable Manager decision; advances only destination/version; claims the new seller occupancy and releases the old claim only when no physical stock or open task needs it. Deferred SQL proof requires the matching task transition and occupancy to commit together. Direct destination writes and orphan proofs fail. All previous planning/capacity/ASSIGN/CONFIRM guards remain active, including legacy behavior outside the planner namespace.

No InventoryFacade stock/ledger operation occurs here. Assignee, quantity, QC and state remain unchanged. Staff must scan the new destination and confirm the full task through the existing guarded InventoryFacade putaway flow before SELLABLE stock exists. The Manager does not gain physical confirmation authority.

Frontend freezes task/warehouse/relocation controls after uncertain replies and retries the exact operation. Definitive 400/403/404/409/422 responses refresh current task state.

## Validation

Restricted PostgreSQL integration exercises actual receipt → QC → Manager review → stock post → planning, then override/physical confirmation. It covers OPEN/ASSIGNED tasks, immutable audit, exact retries, stale/changed/completed requests, live permission revocation, wrong roles/scope, cross-warehouse/ownership, weight/volume/inactive/source destination, direct SQL and orphan-proof rollback, concurrent identical retries and competition for the last capacity slot. HTTP guards/DTO and frontend adapter/action-policy tests supplement the database tests.

Task acceptance still needs the independent teammate review requested by Jira SS-1304. Billing/quota and downstream allocation/rating/SLA dependencies are outside this change.

## Physical placement by assigned Staff (UC-43)

Staff can retain the original plan and confirm the actual quantity in another eligible active storage bin in the same assigned warehouse. A different bin requires a reason. The placement options endpoint shows the quantity that fits after current stock and other tasks' holds. The write transaction repeats the capacity and ownership check under ordered bin locks.

Confirmation records the destination, actor, reason and the quantity of this scan. The task remains assigned with a cumulative confirmed quantity until its entire balance is stored. The unconfirmed balance stays in receiving. Exact operation retries return the original cumulative result. The inventory ledger keeps a source and destination movement per confirmation. Receipt completion counts the confirmed placements across all bins.

Assigned managers can read task placement history through `GET /v1/warehouses/:warehouseId/putaway/:taskId/placements` and reassign work with its confirmed balance preserved. Staff can read eligible bins for their own assigned task through `GET /v1/warehouses/:warehouseId/putaway/:taskId/placement-options`. The existing Manager operation above still retargets a whole unconfirmed planned task.
