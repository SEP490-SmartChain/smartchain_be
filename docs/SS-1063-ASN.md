# SS-1063 — Seller ASN lifecycle

Manual intake supports UC-31 through UC-35, with Seller Owner/Staff operating only
in their authenticated seller workspace. Warehouse Manager/Staff and platform
readers use the selected assigned warehouse and cannot edit seller notices.

## HTTP contract

Paths below are relative to `/api/v1` and use the shared response envelope.

| Endpoint                                  | Contract                                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /asns`                               | Cursor pagination, literal code/reference search, status and warehouse filters                       |
| `GET /asns/sku-options`                   | Own active SKU identifiers with complete dimensions; no prices                                       |
| `POST /asns`                              | Required UUID `operationKey`, active platform warehouse, 1–100 lines and 1–1000 cartons              |
| `GET /asns/:id`                           | Declared lines, actual received/accepted/quarantined/rejected totals, receipt/discrepancy references |
| `PATCH /asns/:id`                         | Draft only; required current `version`; destination is immutable                                     |
| `POST /asns/:id/submit`                   | Required draft `version`; generates stable carton identifiers; replay returns the same identifiers   |
| `POST /asns/:id/cancel`                   | Required `version` and reason; only DRAFT/SUBMITTED before arrival; retains history                  |
| `GET /warehouses/:warehouseId/asns[/:id]` | Operational read model in the selected warehouse; excludes drafts                                    |

Quantities are integers from 1 to 1,000,000; line numbers are unique positive
integers. Expiry is a strict date-only value. No draft/submission adds available
stock. SKU ownership and active state/dimensions are checked again on submission.
Suspended sellers cannot create or submit; they can still cancel an eligible ASN.
Intake also requires `Tenant.serviceStatus = ACTIVE`, independently of the account's
`status`. Pending activation, suspended service and closed service return HTTP 403
`INBOUND.ASN_SERVICE_NOT_ACTIVE` with localized activation instructions. The tenant
row stays share-locked through intake validation and writes. Reads, eligible
cancellations and replays of previously accepted submissions remain available.

Draft edits preserve an omitted `expectedArrivalAt`; explicit `null` clears it.

Creation retries reuse `operationKey` within the same seller. A transaction advisory
lock and unique tenant/key constraint serialize concurrent retries. A different
payload under the same key returns `INBOUND.ASN_DUPLICATE`. Edit, submit, cancellation
and future receiving check-in serialize on the same ASN row. Stale edits return
`INBOUND.ASN_VERSION_CONFLICT`. Errors retain stable codes and have vi/en messages.

Migration `20261010160000_asn_lifecycle` adds creation replay evidence, carton count,
submitted version and cancellation history. It permits declared line replacement
only on a seller-scoped draft and adds scope-limited receiving read projections.
Application queries use `withOrcaContext` with live role grants and assignments;
the API never uses the owner connection. Financial fields are excluded from the
ASN/SKU DTO projections even where legacy product table policies permit reads.

Each successful command records one transactional outbox audit (`asn.created`,
`asn.updated`, `asn.submitted`, `asn.cancelled`). Payload V1 contains ASN identity,
actor, revision and status. These entries are audit evidence; this change does not
claim notification delivery or expose arbitrary worker execution.

## Dependencies and acceptance limits

- UC-36 replenishment suggestions depend on P1 SS-1004. That integration remains
  pending in the original SS-1063 scope. SS-1004 now provides the read-only API
  and seller draft suggestion panel; see `packages/inventory/README.md`.
- Arrival/receiving/QC are P2 SS-1070; putaway is SS-1076. This change reads their
  persisted results but does not claim those workflows are complete.
- Fanout/notification delivery needs the P5 event contract and consumer. No delivery
  claim follows from merely writing an outbox audit.

## Verification

- Fresh PostgreSQL 16 disposable database: all migrations and RLS bootstrap replayed.
- Restricted `app_user`, real role grants/warehouse assignments: 24 ASN integration
  tests covering concurrent retries, state/version guards, cross-seller and selected
  warehouse isolation, revoked grants, actual quantities and no stock from draft.
- HTTP authorization/DTO suite: 27 cases; translation coverage: 4 cases.
- Full local quality gate and frontend browser evidence are recorded in the PR.
  Migrations have not been applied to the project database.
