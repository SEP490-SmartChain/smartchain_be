# SS-1073 — reviewed ASN receipt notification

Scope: UC-41 / BR-10–11 / BR-46 / NFR-15. Manager APPROVE of the complete actual count/QC/discrepancy revision appends one `asn.received` event and one `receipt_notifications` row in the same transaction. RETURN, draft/declared quantities and failed approval do not create this event. Exact review replay does not append another row. All-zero or rejected receipts still produce their truthful reviewed summary. This milestone does not claim that stock has been posted or become SELLABLE.

The old `receipt.reviewed` intent is retained. The new event has a closed v1 envelope: eventId, eventType, schemaVersion, occurredAt, recordedAt, ownerScope TENANT, tenantId, warehouseId and payload. Payload: asnId, asnCode, receiptId, reviewId, receiptVersion and received/accepted/quarantined/rejected quantities. No staff identifiers, private photos, addresses, recipient, credentials, fees or billable data. SQL compares the payload to approved source evidence, binds notification/event/review and rejects orphan or duplicate events. API actors gain no outbox SELECT access.

## Edge delivery and recovery

Fanout's existing restricted worker, per-seller endpoint subscriptions, immutable delivery identity, Redis retry and replay now allow `asn.received`. Its HTTP body is `{eventId,topic,schemaVersion:1,occurredAt,tenantId,sentAt,data}`. `sentAt` is generated on each POST and included in the raw-body HMAC; it is independent of the historical business timestamp. Shipment/stock alert bodies retain their prior shape. Headers remain X-Orca-Event-Id and X-orca-Signature (`sha256=<hex>`).

WF-05 captures raw UTF-8 bytes, computes HMAC-SHA256 with a Crypto v2 credential, compares fixed-length digests, then validates the strict projection and signed timestamp (maximum five minutes old or thirty seconds in the future). It reads the authoritative notice through a Seller Owner JWT and matches every payload field before acknowledging the webhook. Acknowledgement means the core notice exists durably, not that email was delivered.

The workflow's recovery schedule reads at most 100 PENDING notices per run. It claims each notice before SMTP. The first claim response alone has `shouldSend:true`. Replaying a claim, including after a lost first response, has `shouldSend:false`; concurrent/different claims conflict. The recipient is the authenticated active Owner's email read from the database, never an event/input address. Multi-owner shops get one claim per notice. Other seller users/roles and revoked grants cannot read/claim it.

SMTP acknowledgement records DELIVERED (not proof of mailbox delivery). Any provider error is conservatively UNKNOWN. Claim and outcome persistence may retry with the same UUID; SMTP itself is never retried automatically. CLAIMED/UNKNOWN/FAILED notices are excluded from recovery polling. After an uncertain response or process crash, inspect provider logs before any manual delivery; there is no automatic reset endpoint. A successful SMTP send with lost outcome persistence also remains claimed until the same outcome is recorded. No receipt, QC, stock or financial mutation is available through these endpoints. n8n being down does not prevent core receipt approval, stock recognition or putaway.

Public API, with standard success/error envelopes:

- GET `/api/v1/asn-notifications`: bounded oldest pending notices.
- GET `/api/v1/asn-notifications/:eventId`: own notice summary/status.
- POST `/:eventId/claim`: UUID-v4 claimRef; first response alone permits sending.
- POST `/:eventId/outcome`: original claimRef and DELIVERED/FAILED/UNKNOWN. Terminal intent is immutable; exact outcome replay is accepted.

Read/update actions `asn_notification.read/update` are Owner-only and live SQL role checks remain authoritative. DTOs reject recipient/tenant/status-reset/provider-error fields. Unknown provider errors are not stored as raw text.

## Deployment

### Backend-triggered WF-05

ORCA-WF05-001 uses the existing approved receipt, durable notification and
`asn.received` transaction. After a new notice commits, the API wakes the worker.
The worker sends authenticated ticket batches to
`/webhook/orca-wf05-receipt-push` and rediscovers pending notices every 30 seconds.
The public seller event and the Seller Owner API remain available for their existing consumers.

1. Apply the additive `20261126120000_asn_receipt_notice_edge_directory` migration
   before deploying the supporting API/worker. Keep ASN dispatch disabled by
   leaving `ORCA_ASN_NOTIFICATION_N8N_ORIGIN` empty on the worker.
2. Set distinct random 32–256 character keys for
   `ORCA_ASN_NOTIFICATION_EDGE_KEY` and `ORCA_ASN_NOTIFICATION_TICKET_KEY`.
   The API needs both keys. The worker and n8n use the edge key. Keep the ticket
   key in the API environment. Set `ORCA_ASN_NOTIFICATION_EDGE_FROM` to the
   approved UTC cutoff and `ORCA_ASN_NOTIFICATION_EDGE_TENANT_ID` to the canary
   seller UUID. Review the pending backlog before choosing the cutoff.
3. Import `infrastructure/n8n/workflows/orca-wf05-webhook-asn-received.json` and
   bind **ORCA ASN Notification Edge** as HTTP Header Auth on the trigger,
   claim and outcome nodes. Its header name is `Authorization` and value is
   `Bearer <edge key>`. Bind SMTP and use a verified From address. Constrain
   the HTTP credential to the trusted API host and keep execution payload saving disabled.
4. Publish WF-05, disable the legacy WF-05 copies and retire subscriptions that
   target those copies. Set
   `ORCA_ASN_NOTIFICATION_API_ORIGIN` and `ORCA_ASN_NOTIFICATION_N8N_ORIGIN`
   on the worker. Use HTTPS origins in production and loopback HTTP for local
   dispatcher tests. Approve one new receipt for the canary seller and verify
   one SMTP acknowledgement and `DELIVERED`. Review results before removing the canary restriction.

Webhook ACK indicates batch acceptance. The API independently requires the
integration key and a valid notice-specific ticket for `claim` and `outcome`.
The first claim returns a recipient chosen from the database. Follow-on claims
return `shouldSend:false`. Receipt approvals remain independent of delivery.
SMTP uncertainty or lost outcome can leave a `CLAIMED` or `UNKNOWN` notice.
Use SMTP evidence to reconcile these states. For rollback, disable ASN dispatch,
unpublish the new workflow and retain the additive SQL and notice evidence.

Local acceptance uses disposable PostgreSQL and Redis plus real API/worker
processes and n8n 2.38.7 with a synthetic SMTP sink. Run it from the backend repo.

```sh
node scripts/run-asn-receipt-notification-edge-e2e.mjs
```

### Legacy per-seller WF-05

Migration `20261014180000_asn_received_notifications` adds the evidence table, source/claim guards, new topic RLS and unique received-event reference. Existing receipt reviews are preserved without backfilling or sending historical emails. Apply the additive migration before deploying the new API and worker. Old API instances can continue approving during a rolling update without the new notification; only approvals handled by the new API produce the new notice. Complete the API rollout before activating WF-05. New notices and received events still require source evidence and must commit together. No historical reviews are backfilled; no project or production DB was modified during development.

Import inactive `infrastructure/n8n/workflows/orca-wf05-asn-received.json`. Bind:

1. Crypto credential **ORCA ASN Webhook HMAC**, using the plaintext secret of this seller's subscribed HTTPS endpoint (secret remains in credential storage).
2. HTTP Header Auth **ORCA Seller JWT**, Authorization `Bearer <Owner access token>` for the same seller. Refresh this through the normal login flow when expired.
3. SMTP credential **ORCA SMTP**, replace the intentional `notifications@example.invalid` sender with a verified environment sender.

Register the endpoint `/webhook/orca/asn-received` for `asn.received` through the normal seller endpoint UI/API. Ensure backend and edge clocks are synchronized. The export targets the existing ORCA API origin; local fixtures substitute only loopback addresses. Workflow saves no success/error/manual execution payload. No database credential, new dependency, unsigned sender or transport bypass is introduced. Arbitrary endpoint DNS-rebinding risk remains the pre-existing fanout limitation; this change does not claim to resolve it.

Regenerate and verify:

```sh
node infrastructure/n8n/build-asn-notification-workflow.mjs
node --test infrastructure/n8n/asn-notification-workflow.test.mjs
```

Runtime regression executes the actual business nodes in pinned n8n 2.38.7, network-none, with synthetic HTTP/SMTP/Crypto credentials. Trigger/response transport is replaced by a manual test fixture; production webhook activation and external SMTP delivery are separate deployment acceptance. Runtime covers signature/timestamp/projection rejection, matching authoritative data, duplicate/poll recovery, multiple notices, lost claim/outcome and uncertain SMTP. HTTP and PostgreSQL tests separately verify real API contracts, roles, source guards and immutable claims.

**Scope of this notification milestone:** it did not implement receiving fees. After SS-999/SS-1300, the separate [actual-carton billing implementation](SS-1073-RECEIVING-BILLING.md) adds physical confirmation, quota and immutable pricing. Notification delivery acceptance and whole-parent SS-1070 remain separate.

Sources: [n8n Crypto credentials](https://docs.n8n.io/integrations/builtin/credentials/crypto), [Crypto raw-file HMAC](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.crypto), [Webhook raw body](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook).
