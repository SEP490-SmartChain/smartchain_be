# @orca/tracking

Nx tags: `type:feature`, `scope:tracking`

Inbound GHN/GHTK/Viettel Post setup is available to Admin through
`/api/v1/platform/carrier-webhooks`; see
[configuration and secret rotation](../../docs/CARRIER-WEBHOOK-CONFIGURATION.md).
Saved per-environment token verifiers override legacy environment secrets immediately.

## SS-1266 / UC-102–103

`POST /api/v1/webhooks/carriers/GHN` accepts GHN `switch_status` JSON after checking
`X-Orca-Webhook-Token`. Configure the same custom header in GHN's portal.
GHTK uses `/api/v1/webhooks/carriers/GHTK?hash=...` and accepts JSON or URL-encoded
status callbacks. These are shared-secret admission protocols, not provider HMAC signatures.
Secrets belong to platform configuration; redact callback query strings at the ingress/log layer.
The callback returns HTTP 200 after PostgreSQL receipt admission; failed persistence never ACKs success.
Bodies are limited to 64 KiB and only normalized evidence is retained.

The worker's `TRACKING_INGEST_ENABLED=true` poller uses the restricted `orca_worker_app`
principal. Duplicate/stale/informational events keep evidence without repeating shipment/outbox effects.
Status changes, parent roll-up, system history and outbox writes share one transaction.
Sibling callbacks serialize on their parent; the event checkpoint is checked again under the write lock.
Unknown statuses and invalid transitions create a deduplicated `operational_exceptions` case.
Physical fulfillment states, stock, ledger and return restocking are not changed by tracking callbacks.

`GET /api/v1/shipments/:id/timeline?limit=50&cursor=<event-id>` returns cursor-paginated
events using the same `shipment.read` authorization/RLS as shipment details. Limit is 1–100;
the projection excludes free-text carrier reasons, recipient data, money and credentials.
All-delivered/all-returned/all-cancelled children map to the matching parent outcome;
mixed deliveries stay PARTIALLY_DELIVERED, while moving/returning children stay IN_TRANSIT.
An unbooked child prevents the parent from becoming fully delivered. Cancelled/failed parents
are not reopened by tracking. These are shipment journey aggregates, not stock confirmations.

## Verification and remaining sprint scope

Run `npm exec nx -- test tracking --runInBand` and the API shipment/route-permission suites.
On Windows with a stale Nx native cache, set `NX_SKIP_NATIVE_FILE_CACHE=true`; do not patch Nx
or disable checks. SQL regression `packages/db/prisma/tests/ss-1266-carrier-tracking.sql` is part of
the disposable PostgreSQL runner documented in `packages/db/README.md`.

This package does not implement WF-07/channel delivery (SS-1273), available-stock sync
(SS-1317), reverse booking/cancellation orchestration (SS-1315), SePay (SS-1277/1318),
gross/net reconciliation (SS-1316) or business-calendar SLA (SS-1319).
Passing unit/SQL tests is not evidence of live carrier portal configuration or project DB deployment.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## SLA monitoring (SS-1319 / UC-104, BR-21)

`orca_sla_scan` (worker job `sla_monitor`, `SlaMonitorRunner` when `SLA_MONITOR_ENABLED=true`) opens
operational exceptions and resolves them automatically with evidence:

- `SLA.HANDOVER_OVERDUE` — a fulfillment child not handed over after its deadline. The deadline is
  the warehouse cut-off of the day the child became eligible (created) if before cut-off, otherwise of
  the next working day, in the warehouse time zone; non-working days, closed dates and cut-offs inside
  downtime are skipped (`orca_sla_handover_deadline`). Resolved when handed over or cancelled.
- `SLA.TRACKING_STALLED` — an active outbound shipment handed over but without a carrier event for
  `SLA_TRACKING_STALL_HOURS` (default 48, 1–720). Resolved by the next carrier progress or a terminal
  status.

A partial unique index allows one open/assigned exception per object and reason, so re-running the
scan never duplicates. `GET /v1/sla-exceptions` lists breaches of the warehouses the operator may
access (Admin all; Ops Dispatcher/Warehouse Manager by active assignment) without seller money or
recipient data; `POST /v1/sla-exceptions/:id/assign` lets Ops/Admin take ownership (idempotent for the
same operator, conflict for another). The 48-hour default is a configuration value, not an SRS figure.

SQL tests: `packages/db/prisma/tests/ss-1319-sla-exceptions.sql`.

## Mock 3PL simulator callbacks

`POST /api/v1/webhooks/mock3pl` accepts `apps/mock3pl` callbacks (`x-mock-timestamp` +
`x-mock-signature` = HMAC-SHA256 of `<timestamp>.<raw body>` with `MOCK_CALLBACK_SECRET`, five-minute
window, closed v1/v2 payload) and stores them as ordinary carrier receipts, so the same worker, state
machine, dedup and parent roll-up apply. Disabled when `CARRIER_ENVIRONMENT=PRODUCTION` or the secret is
empty. The simulator's return branch is `IN_TRANSIT → DELIVERY_FAILED → RETURNING → RETURNED`.

## Sprint 6 reverse tracking

`TrackingModule.register({ imports: [UploadModule] })` is worker wiring for reverse
shipments when DISPATCH_ENABLED=true. It uses public dispatch account/adapter ports,
not raw carrier webhooks. A bounded DB discovery claim throttles each confirmed
reverse shipment; verified source observations append the timeline and signed
return.tracking_changed event. No physical arrival or stock effect follows a
carrier observation. Unknown/backwards/stale responses do not overwrite state;
three poll failures create an operational exception. See [P3 contract](../../docs/SPRINT6-P3-RETURNS-RECALL.md).

## Delivery event details (A5)

Migration `20261121100000_delivery_event_details` adds bounded normalized receipt details,
event hub/reason/attempt/weight/proof evidence and a masked carrier-courier registry.
The existing worker transaction stores these details with the timeline event and opens a
warehouse-scoped operational exception for delivery/pickup failure, loss, damage, reweigh,
COD shortfall, address change or an explicit delay. Stale events do not open new cases.
The eight standard shipment states and stock/financial side effects remain unchanged.

Timeline projection adds nullable `reasonCode`, `hubCode`, `hubName`, `attemptNo`,
`weightGram` and `courier {externalCode,displayName,phoneMasked,vehiclePlate}`. It excludes POD
URLs and raw callback evidence. Courier SELECT requires `shipment.read` plus a visible
referencing timeline event; other sellers cannot enumerate the directory. Callback v1 and its
payload hash remain compatible. GHN/GHTK raw reasons retain their existing behavior; numeric
carrier reason-code mapping is separate work, not guessed from simulator reason labels.
