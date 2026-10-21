# @orca/tracking

Nx tags: `type:feature`, `scope:tracking`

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
or disable checks. SQL regression `packages/db/prisma/tests/sprint6-tracking.sql` is part of
the disposable PostgreSQL runner documented in `packages/db/README.md`.

This package does not implement WF-07/channel delivery (SS-1273), available-stock sync
(SS-1317), reverse booking/cancellation orchestration (SS-1315), SePay (SS-1277/1318),
gross/net reconciliation (SS-1316) or business-calendar SLA (SS-1319, Sprint 7).
Passing unit/SQL tests is not evidence of live carrier portal configuration or project DB deployment.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
