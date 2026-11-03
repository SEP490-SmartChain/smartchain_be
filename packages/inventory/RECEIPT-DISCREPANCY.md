# SS-1071 — UC-40 receipt discrepancy reports

UC-40 records actual quantity/quality variance after independent physical counting and QC.
Assigned Warehouse Staff submits an immutable OPEN report; assigned Warehouse Managers can
read it. Manager decisions are separate immutable records in [RECEIPT-REVIEW.md](RECEIPT-REVIEW.md).
Inventory posting and inbound billing/webhook delivery remain separate unfinished commands.
Creating a report does not approve the receipt or create stock.

## Transport and authorization

`GET/POST /v1/warehouses/:warehouseId/asns/:asnId/receiving/discrepancies` uses the
`asn_discrepancy.read/create` database actions. The JWT identity must be purely PLATFORM;
creation requires WAREHOUSE_STAFF and reads also permit WAREHOUSE_MANAGER. The restricted
PostgreSQL policies recheck active role and current warehouse assignment, including replays.
The selected warehouse is a filter, not a grant. Seller, admin, dispatcher, accountant, legacy
roles and mixed identities cannot write this report.

The command contains only a UUID-v4 operationKey, expectedVersion of the receipt, inboundLineId,
discrepancyType and a nonblank reason (up to 1000 characters). Quality reports also require a
receivingRecordId; SHORT/OVER reports forbid it. Extra authority, quantities, photo IDs and hashes
are rejected by HTTP validation.

## Physical evidence and concurrency

Every ASN line must have an explicit immutable count, including zero. Every nonzero physical
lot must have a PROPOSED inspection and REVIEW_REQUIRED receiving state. Declared quantities
remain null in the warehouse comparison even after all counting and QC are complete. Once
ready, `variance` contains only the server-derived SHORT/OVER type and quantity, or null
for an exact count. Before readiness, variance remains null. The warehouse ASN
list/detail contract contains only operational identity and physical quantities; Seller ASN
routes require Seller roles, so an alternative directory URL cannot reveal declared quantities.
Seller reads keep their existing declaration contract.

SHORT/OVER quantities are derived from declared minus physical quantities (or the reverse),
with `count:<countId>:<type>` as source. Quality quantities are quarantined plus rejected units
from the current immutable inspection, with `inspection:<inspectionId>:<type>` as source.
Photos come from that inspection and must still be verified for the same record. The preview
includes the actual lot code so Staff can distinguish exceptions in multiple physical lots.
An exact count produces no artificial quantity discrepancy.

The transaction locks ASN then receipt, checks the receipt revision, inserts one OPEN report,
advances the receipt revision, and moves the ASN to DISCREPANCY while advancing its own version.
The database trigger independently checks physical provenance, complete evidence and actor.
Deferred checks reject a report without its parent changes. Parent guards require a report
inserted in the current transaction; an old report cannot justify another revision change.

Same operation, actor and normalized payload replays the original result even if the client
still has the old receipt version. Reusing an operation for different data or a different actor
conflicts. A unique receipt/source key prevents duplicate reports under new operation UUIDs.
Counts, receiving quantities, QC proposals, photos, approval and all inventory tables remain
unchanged. Submitted reports cannot be updated/deleted, even through an owner fixture connection.
The UC-41 decision contract extends these review guards and preserves original report
provenance. Report status remains its original OPEN submission state; the receipt decision
history is authoritative for disposition.

## Read model and migrations

Responses expose report ID, line/record IDs, physical type/quantity/reason, verified photo IDs,
receipt version, OPEN status and report time. Private storage keys, hashes, actor identifiers,
Seller financial fields and ledger data are excluded.

The migration adds nullable provenance to `inbound_discrepancies`, preserving legacy rows.
New OTHER reports are allowed only with the new provenance contract. Production migration
execution is an operator step; local verification uses an explicit disposable PostgreSQL
instance and restricted app role, never the project's shared database.

## Frontend

Staff opens the discrepancy section in the standalone receipt workspace, compares completed
count/QC evidence and selects a real unreported exception. The server owns quantity and photo
selection. Inputs freeze after an uncertain submission; retry reuses the same UUID and payload.
Known validation/permission/conflict responses allow a fresh attempt after reload. Actor,
warehouse or ASN changes clear pending form and displayed evidence. Manager sees a read-only
comparison/history. API adapters validate response identities and provenance before display.

The 15 October UX contract requires a coordinated backend/frontend release: old strict
clients reject the added variance field, and new clients reject raw declared quantities.
Do not loosen either client's field allowlist to conceal a mixed-version deployment.
