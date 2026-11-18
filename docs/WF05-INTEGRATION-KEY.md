# WF-05 — dedicated notification API key

Scope: SS-1073 / UC-41 / BR-10–11 / BR-46 / NFR-15. This supersedes the proposed
Seller-password custom credential. No plugin or custom code must be installed in n8n.
The existing Owner JWT endpoints remain compatible for interactive account operations.

## Flow and authority

An authorized receiving finalization commits physical receipt/QC evidence, the
notification and `asn.received` outbox event together. It can be Staff finalization
or Manager approval under the existing receiving rules, including reinspection
rounds and all-zero receipts. The existing fanout sends the signed summary to n8n.

n8n verifies the raw-byte HMAC and replay window, then uses the dedicated API key
to read the authoritative notice, claim once, send SMTP and persist its outcome.
The tenant and delegated Owner come from the stored key, not webhook/body fields.
BE chooses the recipient from that active Owner's email. No account password or
interactive session token is needed by the workflow. Staff identities are not
added to the closed event projection by this change.

`notifications:deliver` must be the key's **only** scope. Issuance binds it to the
issuing Seller Owner. The delegation cannot be edited or moved to another shop;
revoke and issue a new key to change it. SQL checks current key status, expiry,
tenant, scope and the live Owner grant on each notification operation. Deleting
the tenant, locking/deleting the Owner or revoking that role stops access.
Notification delivery for accepted work continues during intake suspension; it
does not authorize new ASN/orders or bypass seller activation.

Each claim records both Owner and API key. Another key or an interactive JWT cannot
finish that claim. Exact replay never permits another SMTP send. UNKNOWN/FAILED
and CLAIMED are not reset or automatically resent. Rotation after an uncertain
send requires inspecting provider records and preserving the original delivery
evidence; it is not permission to send the same notice again.

## Backend release

Apply additive migration `20261118140000_asn_notification_integration_key` through
the normal deployment pipeline **before** the new API. It adds the nullable key
delegation and claim-key FK, dedicated-scope checks and live authorization guards.
Existing browser claims, key types and physical receiving rules remain valid.
No existing migration is edited and no historical notifications are backfilled.
The bootstrap grants the narrow boolean key-check helper to request roles created
after migration; it exposes no key/hash or staff directory.

New routes, using normal envelopes and `X-Api-Key`:

- GET `/api/v1/integrations/asn-notifications`: at most 100 pending notices.
- GET `/:id`: own seller notice summary.
- POST `/:id/claim` with `{ "claimRef": "<UUID v4>" }`.
- POST `/:id/outcome` with original claimRef and `DELIVERED`, `FAILED` or `UNKNOWN`.

Other scopes cannot call these endpoints. This key cannot access order intake,
inventory mutation, finance, user administration or the interactive Owner APIs.

## n8n setup

1. Once the backend release is available, the Seller Owner issues a dedicated key
   using the normal authenticated key-management API. This one-time setup needs
   the Owner account; WF-05 does not use that account's password or access token:

   ```http
   POST /api/v1/iam/api-keys
   Content-Type: application/json

   { "name": "WF-05 Receiving notifications", "scopes": ["notifications:deliver"], "expiresInDays": 90 }
   ```

   Store the returned `rawKey` directly in n8n credentials. It is shown only once.
   Use normal issuance/revocation for rotation; expiration is independent of the
   15-minute browser access token. The usual key API audit events are retained.

2. Create built-in **Header Auth** named **ORCA ASN Notification API Key**:
   Name `X-Api-Key`, Value the raw key. Bind it to all five WF-05 HTTP nodes.
3. Import `infrastructure/n8n/workflows/orca-wf05-asn-received.json` inactive.
   Bind the existing Crypto HMAC and SMTP credentials and replace the sender with
   a verified address. Use one WF-05 per seller; do not run two listeners on the
   same webhook path. Do not activate the earlier password-login workflow.
4. Execute only **Read pending seller notices** first. An empty list is valid.
   Keep the workflow inactive until the intended seller webhook/recipient and
   SMTP delivery setup are verified. A read check is not proof of email delivery.

Credential values stay outside the workflow export. There is no database credential
in n8n, no n8n SSH access to ORCA, and no browser-token refresh extension to install.
API key issuance changes security-sensitive access and should follow the normal
account-owner setup flow; do not put the raw key in chat, code, URLs or execution data.

## Verification

```sh
npm run db:generate
node infrastructure/n8n/build-asn-notification-workflow.mjs
node --test infrastructure/n8n/asn-notification-workflow.test.mjs
node scripts/run-receipt-carton-tests.mjs --notifications
```

The last command creates and destroys a separate loopback PostgreSQL test database,
replays migrations, tests key storage/RLS and actual receiving/notification claims.
It never uses the project database URL. HTTP tests cover missing/revoked keys,
scope mismatch, client authority injection and legacy JWT compatibility. The
network-none n8n runtime regression retains the signed-event/claim/SMTP/outcome
logic, using synthetic `X-Api-Key` and a local SMTP sink.

These checks do not deploy the backend, migrate production, issue a live key,
activate the webhook, send real email or alter real inventory.
