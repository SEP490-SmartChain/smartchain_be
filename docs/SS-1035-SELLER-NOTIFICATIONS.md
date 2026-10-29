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

## Installation and release order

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
4. Deploy the API version supporting `LoginDto.shortSession` **before executing
   or publishing** the new exports. Inactive drafts may be imported beforehand.
   Create one **HTTP Request / Custom Auth** credential named `ORCA Seller Login`
   per seller. Configure its JSON in the encrypted credential editor:

   ```json
   {
     "body": {
       "email": "seller@example.test",
       "password": "<configured-in-credential-store>",
       "workspaceSlug": "<if-required>"
     }
   }
   ```

   Omit `workspaceSlug` when the account is unambiguous. Bind it only to
   **Authenticate Seller Owner**, never put its contents in workflow JSON or nodes.
   The workflow POSTs `/api/v1/auth/login` with `shortSession:true` on every run,
   validates live TENANT/SELLER_OWNER identity, and passes only the returned access
   token to subsequent HTTP nodes. Access and refresh session expire after 900
   seconds; default browser login remains seven days. No manual JWT refresh is
   needed. A revoked role, suspended seller or invalid login fails closed before
   capture/claim/SMTP. Rotate the account password in the credential store using
   the normal account process. Never use platform/admin or database credentials.
   Replace the API origin in **all** HTTP nodes when using another deployment.
   Use HTTPS outside isolated loopback QA; redirects remain disabled.

5. Duplicate the template for additional sellers and assign a unique webhook
   path to each copy (for example `orca/wf11-seller-notices-<seller-alias>`), so
   publishing another seller never replaces or collides with an existing route.
   Bind that copy to its own Seller Login and endpoint HMAC credentials.
   Configure one HTTPS webhook endpoint per workflow/seller. Subscribe WF-11 to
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
node scripts/run-service-billing-tests.mjs --notifications-edge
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

## Connected local acceptance and DevOps handoff

`node scripts/run-service-billing-tests.mjs --notifications-edge` creates and
migrates its own PostgreSQL, then starts disposable Redis and Mailpit. The real
NestJS controllers use the real IAM module (Argon2, JWT, session repository and
Redis blacklist), restricted app/worker roles and transaction-local RLS. Actual
n8n 2.38.7 executes the generated WF-11/13 nodes against that API and Mailpit SMTP.
This local acceptance uses Docker Desktop host forwarding (`host.docker.internal`);
it is separate from the server activation procedure.
No project `.env`, project database or existing inbox is used. The edge receives
only synthetic Owner/Staff login credentials, API/SMTP addresses and test HMAC
keys; it has no database credentials. Containers have memory limits and clean up.

The acceptance checks two PDFs (invoice and SENT statement), held/backordered
order links, one recipient from the authenticated Owner, durable DELIVERED receipts,
replay without another email, a denied expired session followed by fresh login,
Staff denial and cross-seller isolation. Ledger entries and order statuses must
remain unchanged. It writes `.nx/ss1035-connected/status.json` only after assertions
pass. `--edge-preview` keeps the isolated Mailpit inbox available for up to three
minutes; its URL is in that evidence file. Create
`.nx/ss1035-connected/stop-preview` to finish early (remove it before the next preview).

Mailpit receives real SMTP messages but does not deliver to Internet inboxes.
The same workflow can use a server-reachable Mailpit SMTP credential on the n8n
host for staging. A laptop `localhost:1025` refers to that laptop only; on remote
n8n, `localhost` refers to its own runtime/container. DevOps must bind an accessible
SMTP hostname/port, not expose the developer laptop inbox publicly.

For production, DevOps binds the per-seller login, separate WF-11/WF-13 HMAC and
real SMTP credentials; sets a verified From address; configures API/portal origins
and signed endpoint subscriptions; tests in a sink; then publishes the workflows.
Domain drafts alone are not production acceptance. External email/Zalo delivery,
production credentials, the server task-runner topology and remote CI require
separate verification on that environment. No financial mutation or approval is
performed by these workflows.

### Local verification on 29 October 2026

- IAM session unit regression: 13/13, including unchanged default seven-day
  sessions and expiry of both tokens in the optional 900-second session.
- Mapping/export contracts: 7/7; actual pinned n8n regression: 14/14, including
  valid/tampered/stale signed entry, duplicate delivery, PDF failure, lost claim
  and uncertain SMTP acknowledgement.
- Connected acceptance: passed with four Mailpit messages, two real API PDFs and
  four durable DELIVERED receipts. Replay kept four messages. Expired sessions
  were denied and the next execution authenticated afresh. HTTP Staff and
  foreign-seller financial reads were denied; invoice remained ISSUED, statement
  remained SENT, ledger entries and order states were unchanged.
- WF-11/WF-13 were saved as inactive drafts on the n8n domain. Real server
  credentials, remote API connectivity, provider delivery and server activation
  have not been verified. The local evidence does not claim those checks.

- Full `npm run check:local`: passed in the repository's existing serial
  low-memory mode; all 19 test targets passed (18 valid cache hits). The API
  target executed 62 passing suites / 1,861 passing tests. Disposable suites are
  opt-in; the connected SS-1035 acceptance above was separately executed with
  no skipped scenario. An initial 1,536 MiB non-recycling run exhausted the API
  test heap; no assertions, CI rules or hooks were relaxed to resolve it.
- ShellCheck and all five CI Compose configurations passed with synthetic CI
  values; service env-file resolution was disabled to avoid reading project
  secrets. Remote CI remains unverified until a pull request runs.
