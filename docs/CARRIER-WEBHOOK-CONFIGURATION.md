# Inbound carrier webhook configuration

Report3 UC-92 (Admin-owned secrets) and UC-102 (authenticated tracking admission).
The existing `carriers.credentials.manage` frontend capability and API
`ORCA_ADMIN` role gate apply. Seller webhook subscriptions are outbound and separate.

- `GET /api/v1/platform/carrier-webhooks` returns masked configuration for GHN,
  GHTK and Viettel Post, for `CARRIER_ENVIRONMENT` only (SANDBOX by default).
- `PATCH /api/v1/platform/carrier-webhooks/:carrierCode` accepts `publicBaseUrl`
  (origin only), `enabled`, `expectedVersion`, and optional `token` (32–128 URL-safe
  ASCII letters/digits/underscores/hyphens). Omit token to preserve it.
- Production requires HTTPS. HTTP loopback is accepted only in sandbox for local
  testing; carriers cannot reach localhost. No host is inferred from request headers.
- Responses never contain a token or its verifier. The browser can copy a newly
  entered secret after a successful save; it is discarded when the view closes.
- Provider registration remains manual. Enabled/configured is receiver configuration,
  not evidence of live carrier delivery. A carrier API health test is separate.

Uses existing `system_settings` global configuration with reserved, unique keys
`CARRIER_WEBHOOK:<environment>:<carrierCode>`. No schema migration is required.
Each value contains only a SHA-256 token verifier, public origin, enabled flag and
version. Management rechecks `orca_resource_allowed('carrier',NULL,NULL,'update')`
inside the actor's transaction, including live role revocation. Settings access is
application-authorized global configuration; it is not a new tenant data table or
a generic settings CRUD endpoint. Optimistic compare-and-swap and the primary key
reject concurrent edits/creation with HTTP 409, preserving the caller's draft.

When no saved row exists, `CARRIER_WEBHOOK_TOKEN_GHN/GHTK/VIETTEL_POST` remain
compatible. `CARRIER_WEBHOOK_PUBLIC_BASE_URL` optionally supplies a public origin.
Once a row exists, it takes precedence, including disable and rotation; the old
environment token is no longer accepted. Callback admission reads the current
verifier each time, so no process restart is needed. Database read failures fail
closed. Configure provider changes immediately after rotation to limit interruption.

## Provider setup

- GHN: register `/api/v1/webhooks/carriers/GHN`, custom header
  `X-Orca-Webhook-Token: <secret>`, and `switch_status` events on the Developer
  Portal for the correct environment. GHN documents a roughly 15-minute cache.
  [Official callback guide](https://developer.ghn.vn/en/docs/webhook/callback-order-status).
- GHTK: register `/api/v1/webhooks/carriers/GHTK?hash=<secret>` for the matching
  account/environment. The receiver accepts JSON and URL-encoded bodies.
  [Official webhook protocol](https://api.ghtk.vn/docs/submit-order/webhook/).
- Viettel Post: the existing receiver expects `TOKEN` in JSON (root or `DATA`).
  Coordinate URL/token registration and confirm that interface with the carrier.
  The screen does not assert automatic registration or a verified live integration.
- J&T Express has no inbound receiver in this version and is explicitly labelled
  unsupported. Adding carrier metadata does not add an adapter.

Ingress/proxy access logs must remove callback query strings as they can contain
GHTK secrets. API request logging strips carrier callback queries and redacts the
GHN header, token form field and Viettel token fields. Response metadata also removes
the callback query. Secrets must never be pasted into issues or screenshots.

Stored callbacks still need the existing receipt migrations and the worker's
`TRACKING_INGEST_ENABLED=true` to update shipment state; saving configuration does
not enable the worker or change shipment state. Validate live delivery separately
after deploying both API and frontend.
