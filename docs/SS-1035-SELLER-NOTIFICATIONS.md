# SS-1035 — seller documents and order reminders

Scope: SS-1036/WF-11, SS-1037, SS-1038/WF-13, SS-1039 and SS-1040.
Task-list source: `ORCA_Task_List (1).xlsx`, S19. Business baseline: Report 3
`Report3_Software Requirement Specification (5).docx` (SHA-256
`f2aa4c924072ceda478529730ce7b4a76ef201bb0662121288e4d5f4c25b6abb`),
UC-72/73/122–124/130–134, BR-16/35/36/46/60 and NFR-15. Report 1/2 confirm
edge independence. This records the working source, not independent approval.

## Behavior

| Public topic                                      | Eligibility at discovery and again at claim                                                                                     | Destination                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `invoice.issued`                                  | Issued invoice, including onboarding and recurring documents                                                                    | Authorized invoice PDF and `/billing?invoiceId=…`                                      |
| `invoice.due_soon`                                | Vietnam business date is due date minus two, with an outstanding verified-payment/offset obligation; SERVICE summaries excluded | Same PDF and live payment instructions in invoice detail                               |
| `payout.sent`                                     | Current-baseline SENT statement, before Tuesday 06:00                                                                           | Statement PDF and `/statements?statementId=…` with existing Confirm / Dispute controls |
| `payout.review_reminder`                          | Still SENT, Tuesday 06:00 through the exclusive Wednesday 00:00 review deadline                                                 | Same authenticated statement link                                                      |
| `payout.approved`                                 | Approved evidence exists, status APPROVED or PAID                                                                               | Statement PDF; explicitly says approval is not proof of transfer                       |
| `order.on_hold`, `order.backorder`                | Own sales order in that state, first 24 hours of the current episode                                                            | `/orders?orderId=…`                                                                    |
| `order.hold_reminder`, `order.backorder_followup` | Still in that same episode after 24 hours, once per episode                                                                     | Same order detail; no automatic confirm, cancellation or reservation                   |

Initial order/SENT messages expire when their reminder takes over, so outage
recovery does not send an old initial message and its reminder together. A due-soon
message expires at the end of its due-minus-two business day. The existing
BACKORDER_MAX_DAYS reminder/continue-or-cancel policy is unchanged; the 24-hour
follow-up does not replace or accelerate that business decision.

WF-13 implements the Email option in the task's Zalo/Email requirement. No Zalo
provider contract or live gateway is invented. Email uses the authenticated live
Owner's address, not the buyer, webhook sender or a client-supplied recipient.

## Ownership, compatibility and recovery

Billing and Orders expose read-only `SellerNotificationSource` ports. They decide
eligibility using their normal transaction-local finance/orders RLS contexts.
Fanout owns `seller_notifications` and delivery state. API composition injects the
two sources; no cross-domain imports or new Nx package are introduced.

The n8n schedule calls bounded Owner-only refresh, then reads pending notices.
Discovery anti-joins captured episode keys, so more than 100 documents progress
over successive runs. Initial catch-up includes existing issued invoices and
currently eligible statements/orders; configure and test each seller before
activation if historical invoice email is not wanted operationally.

Each captured intent and its paired `seller.notification_requested` outbox row
commit atomically. Its public webhook topic is the original business topic above.
This separate delivery intent does **not** consume, republish or change the
existing billing/order core events, their payloads or consumer ownership. Existing
fanout leases, HMAC, encrypted secrets, endpoint scope, retries and delivery
uniqueness are reused. The new topic guard returns before touching notification
storage for unrelated workers; they receive no new table grant.

Webhook body: `{eventId, topic, schemaVersion:1, occurredAt, tenantId, sentAt, data}`.
`data` is the closed `{topic, resourceId, sourceVersion, occurredAt, notBefore,
expiresAt}` projection. No amounts, buyer PII, private object keys or bearer tokens
are sent. HMAC-SHA256 signs exact raw UTF-8 bytes. WF-11/13 use Crypto credentials,
Node `crypto.timingSafeEqual`, a five-minute signed delivery window and an
authoritative same-seller API read. Fresh delivery timestamps allow old business
events to replay safely.

`PENDING → CLAIMED → DELIVERED | FAILED | UNKNOWN`; stale PENDING becomes
SUPPRESSED. The first successful claim alone returns `shouldSend:true` and the
Owner recipient. Same-reference replay returns false, with no recipient. A
different claim conflicts. Database constraints protect seller/source identity,
paired events, recipient ownership and terminal evidence. Staff, platform actors,
revoked Owners and workers cannot claim or read recipients.

PDFs are fetched before claiming, with the same Owner credential, an allowlisted
relative API path, no redirects and a 4 MiB limit. Claim rechecks current business
state after PDF retrieval. Eligibility is a snapshot at claim time, not a promise
that no later business transition can happen before SMTP delivery.

SMTP is attempted once per confirmed claim. Network retries reuse the same API
claim/outcome reference; HTTP error bodies are not retried as transport errors.
Pending discovery/document reads recover on the next schedule. An uncertain
claim, execution crash after claiming, or lost SMTP acknowledgement requires
operator verification; it is never reset or blindly resent. UNKNOWN/FAILED and
stranded CLAIMED are explicit operational exceptions, not successful delivery.
Outcome persistence retries independently of SMTP. Watch sanitized SS1035 error
codes and the claim/outcome API; do not log recipients, document bodies or secrets.

Notification failure never posts a receipt, payment, ledger entry, approval,
stock movement or order decision. API/worker continue when n8n, SMTP or PDF
delivery is unavailable. The backend has no dependency on the edge's uptime.

## API and document contract

All routes use the standard JSON envelope, JWT and live Seller Owner scope;
there is no tenant, recipient, URL, clock or operation override input.

- `POST /api/v1/seller-notifications/refresh` with `{family:BILLING|ORDERS}`:
  at most 100 intents, `{captured,hasMore}`. Safe replay and concurrent refresh.
- `GET /api/v1/seller-notifications?family=…`: up to 100 PENDING notices.
- `GET /api/v1/seller-notifications/:id`: allowlisted notice and navigation/PDF
  references, without the stored recipient.
- `POST …/:id/claim` with `{claimRef:uuid}`: first claim or safe replay/suppression.
- `POST …/:id/outcome` with `{claimRef,status:DELIVERED|FAILED|UNKNOWN}`:
  same-reference terminal replay only.
- `GET /api/v1/billing/statements/:id/pdf`: existing finance read authority,
  current-baseline sent statements only; binary PDF, private/no-store, bounded to
  10,000 lines and 4 MiB. Contains frozen line amounts and labeled current review
  state, never a private evidence key or an invented proof of bank payment.

New errors: `SELLER_NOTIFICATION.FORBIDDEN` (403), `NOT_FOUND` (404),
`CLAIM_CONFLICT`/`SOURCE_CONFLICT` (409), `INVALID_SOURCE`/`PORTAL_UNAVAILABLE`
(422), and `COMMERCIAL.PAYOUT_PDF_NOT_SENT`/`PAYOUT_EXPORT_LIMIT` (422).
None authorizes a business retry with another operation key. Swagger documents
the input/output DTOs and binary endpoint.

## Shared WF-11 and WF-13 without Seller Owner credentials

### Backend-triggered installation

Import `orca-wf11-webhook-seller-notifications.json` and
`orca-wf13-webhook-seller-notifications.json`. Bind the same **Header Auth**
credential (Authorization: Bearer <edge key>) on the Webhook trigger and the
three API nodes of both workflows. Bind SMTP and a verified sender. The backend
worker uses `ORCA_SELLER_NOTIFICATION_API_ORIGIN` and
`ORCA_SELLER_NOTIFICATION_N8N_ORIGIN` with the existing
`ORCA_SELLER_NOTIFICATION_EDGE_KEY`. Use HTTPS origins for production. For a
host-based local worker use `http://localhost:3000` and `http://localhost:5678`,
and point n8n's API nodes to `http://host.docker.internal:3000`.

Publish the webhook workflows before enabling dispatch on the worker. The worker
checks for persisted pending tickets every 30 seconds and posts only non-empty
batches to the published webhook paths. The webhook acknowledges receipt, and
the API claim determines whether a ticket can send mail. A webhook transport
failure leaves that page for the next attempt, and any ticket still pending
is rediscovered. Each poll handles reminders due at that time as well as newly
eligible notices. The existing delivery table prevents both workflows or a
replayed webhook from sending twice. Disable the scheduled shared workflows
when switching over to backend-triggered delivery.

The worker reports `SELLER_NOTIFICATION.DISPATCH_SLOW` when the API poll or
n8n webhook stage takes at least two seconds. Failed stages report
`SELLER_NOTIFICATION.DISPATCH_RETRY`. Both report the family, stage, duration
in milliseconds, and HTTP status when received. Use `stage: poll` for API and
database investigation and `stage: webhook` for investigation of n8n ingress.

Use the shared WF-11/WF-13 exports for system-wide automatic delivery. They
poll once per minute, so issuance, order-state changes and time-based reminders
use the same discovery path. Each successful poll advances a cursor over ten
sellers and returns at most two pending delivery tickets per seller. The BE
reuses the existing eligibility and durable claim/outcome rules. Each workflow
only requests its own family (`BILLING` or `ORDERS`). This mode does not depend
on configuring a webhook or login credential for every workspace.

When no notification is due, refresh skips the write transaction and advisory
lock. New notifications and their paired outbox events are saved in one
transaction. The edge poll reads at most two pending notices per seller after
checking live Owner access in the same read transaction.

1. Apply `20261118120000_seller_notification_edge_directory` before deploying the
   new API. Configure `SELLER_PORTAL_URL` with the portal origin and set
   `ORCA_SELLER_NOTIFICATION_EDGE_KEY` to a random secret of 32–256 characters.
   Set `ORCA_SELLER_NOTIFICATION_EDGE_TENANT_ID` to an approved test seller UUID
   for a canary. Without that optional setting, discovery includes all eligible
   sellers and can deliver previously unprocessed invoices and other notices.
2. Import `orca-wf11-shared-seller-notifications.json` and
   `orca-wf13-shared-seller-notifications.json` as inactive workflows. Set the API
   origin on their HTTP nodes. Bind one n8n **HTTP Header Auth** credential
   **ORCA Seller Notification Edge**, name `Authorization`, value `Bearer <key>`,
   to both workflows. Bind SMTP and a verified From address. For local testing
   use a local SMTP sink. Set the n8n credential's allowed domain to the trusted
   API host. Never send the integration key to a seller's browser.
3. With the canary restriction set, manually run **Check for seller notices**.
   Use a newly issued invoice and a newly held/backordered order. Verify the
   correct Owner inbox, PDF/link, `DELIVERED` and no duplicate on repeat. Publish
   the shared schedules to enable automatic delivery. Remove the canary setting
   only after reviewing existing eligible notices and disabling the redundant
   per-seller workflow copies. Existing delivery records remain authoritative.

`POST /api/v1/seller-notification-edge/poll` returns a bounded page of HMAC-signed
tickets. The API selects one active Owner per seller from a column-limited RLS
directory, choosing the lowest Owner UUID deterministically if multiple Owners
are present. `claim` accepts only a valid returned ticket and a claim reference,
rechecks live scope, and returns the email and optional scoped PDF only for the
first successful claim. `outcome` only updates the matching claimed delivery.
The endpoints never issue an Owner JWT and accept no seller, invoice, email, or
order override. Reports remain in the existing notification rows. A lost SMTP
acknowledgement remains `UNKNOWN` and is handled by operator reconciliation.
Leave execution payload persistence disabled on n8n.

## Per-seller workflow installation and release order

1. Apply additive migration `20261026140000_seller_notification_delivery` before
   rolling out this backend. Never run these commands against a project/production
   database during agent verification. Old API/worker versions remain compatible.
2. Set `SELLER_PORTAL_URL` to the real public HTTPS origin, without a path or
   credential. Loopback HTTP is permitted for local QA. The API requires this
   configuration when presenting delivery links; no real domain is guessed.
3. Build the deterministic exports:
   `node infrastructure/n8n/build-seller-notification-workflows.mjs`.
   Import `orca-wf11-seller-notifications.json` and
   `orca-wf13-seller-notifications.json`. Both are inactive by default.
4. Bind a scoped **Seller Owner** API header credential to each seller's workflow
   copies. Use the existing authenticated API lifecycle/credential rotation;
   expired credentials fail closed. Never use platform/admin or database credentials.
   Replace the API origin in all HTTP nodes when using another deployment.
5. Configure one HTTPS webhook endpoint per workflow/seller. Subscribe WF-11 to
   the five invoice/payout topics and WF-13 to the four order topics above. Bind
   each endpoint's distinct secret to that workflow's own Crypto credential
   (`ORCA WF-11 Webhook HMAC` / `ORCA WF-13 Webhook HMAC`).
6. Bind ORCA SMTP and a verified sender in the Email node. Test with a sink first.
   The pinned `n8nio/runners:2.38.7` already allowlists the crypto built-in; no
   unrestricted module access, compose change or new dependency is required.
7. Deploy the small FE link support before enabling delivery. Login preserves the
   target, IDs only select existing detail views, and normal server/UI permissions
   remain authoritative. Query parameters never execute commands automatically.

Execution data saving is disabled for success, failure and manual runs. Keep
credential storage and SMTP configuration outside workflow exports. Rollback may
deactivate these workflows and roll back application code while retaining the
additive migration and delivery evidence; do not delete/reset notification rows.

## Verification scenarios and commands

Required scenarios: Owner/staff/platform/cross-seller/revocation, paired-event
rollback, concurrent discovery and claims, exact replay versus claim conflict,
immutable recipient/source/terminal state, local-time reminder boundaries,
payment after capture, review after capture, order state/episode change,
approved versus actually paid, scoped PDF and privacy, over-100 recovery, signed
and stale/tampered webhooks, multiple notices, lost claim/outcome acknowledgement,
SMTP UNKNOWN, no automatic business effects, and core operation without n8n.

```bash
node scripts/run-service-billing-tests.mjs --notifications
npm exec nx -- run fanout:test --testPathPatterns=seller-notification --runInBand
npm exec nx -- run api:test --testPathPatterns=seller-notifications.controller --runInBand
node --test infrastructure/n8n/seller-notification-workflows.test.mjs
docker run --rm --network none --mount type=bind,source=<absolute-n8n-folder>,target=/fixture,readonly --entrypoint node docker.n8n.io/n8nio/n8n:2.38.7 --test /fixture/tests/seller-notifications.runtime.spec.mjs
npm exec nx -- run db:rls
npm run check:local
```

The PostgreSQL runner creates/migrates/destroys its own loopback test container;
it never reads a project database URL. Runtime tests use the actual pinned n8n
nodes, synthetic credentials, a loopback API and SMTP sink inside a container
with no network. These checks do not prove production deployment, real SMTP/Zalo
delivery, bank transfer or live credentials. Record the actual test results at
handoff; an export/import alone is not end-to-end evidence.

### Local verification on 26 October 2026

- Backend `check:local`: passed, all 19 test targets (18 valid cache hits on the
  final run); separately executed PostgreSQL acceptance: 11/11, no skips.
- `db:rls`: passed fresh, develop and prototype upgrade/replay plus RLS suites.
- Actual n8n 2.38.7 runtime fixture: 14/14; mapping/export contracts: 6/6.
- API seven-role transport inventory: 617/617. ShellCheck and all five Compose
  config checks passed; Prisma client generation passed.
- Companion FE: TypeScript, lint (existing warnings), 1,166 tests and build passed;
  modified source files pass Prettier. Global `format:check` still flags 41
  unchanged files from develop. They are outside SS-1035 and were preserved.
- Real providers/credentials, production deployment, external-runner execution
  and remote CI for this new branch were not verified. The runtime fixture uses
  actual n8n nodes with its isolated CLI executor and a synthetic SMTP/API sink.
