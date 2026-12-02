# Sprint 6 P3: returns, QC, trace and recall

Scope: SS-1134, SS-1307 and SS-1139; Report 3 UC-60–63/105–111,
BR-28/29/30/32/33/47. This implementation is on
`feat/SS-1134-sprint6-p3`, including the Sprint 5 workflow/migration prerequisites
from the previously uncommitted `feat/SS-1308-sprint5-completion` working tree.
The migrations have only been applied to disposable PostgreSQL fixtures.
Completion update: 01/11/2026 adds reverse booking/tracking, signed seller-channel
notifications and warehouse SMTP delivery. Historical 28/10 checks remain below.

Develop integration on 02/11/2026 retains the SS-1035 billing/order delivery intents
alongside P3 in the shared fanout validator, topic mapping and signed sentAt.
Additive migration `20261102010000_p3_seller_notification_fanout` preserves both
topic families under the existing worker/tenant RLS gates. The disposable billing
runner supports returns/completion and the existing notifications/rehearsal modes.
Migration `20261102011000_reverse_freight_ledger_source` retains the outbound
freight source and adds the confirmed authorized return source to the same
source-checked ledger posting path. Reverse freight is debited once by its
RETURN_ORDER billable event, including reference lookup recovery after timeout.

## Return lifecycle

`ReturnWorkflowService` owns the request, physical arrival, inspection and independent
review. `ReturnStockService` owns the scanned stock effect. Neither shipment events,
return authorization nor QC approval increases stock.

1. Seller Owner or assigned Ops selects original picked provenance from a delivered
   child. The request must be at or before `deliveredAt + 7 × 24 hours`; future or
   missing delivery evidence is rejected. A partial request includes a reason and
   private pickup snapshot; the origin warehouse comes from the child.
2. The request is system-authorized in the same transaction when its declared
   reverse parcel can be measured (migration `20261125090000_return_auto_authorization`):
   a whole-parcel return reuses the original packing record; a partial return sums
   catalog unit weight and takes the largest unit side, capped by the packed parcel.
   It stores `auto_authorized_at` (never with an Ops authorizer) and emits
   `return.reverse_requested`. The carrier reweighs at pickup; differences surface in
   carrier reconciliation. Without measurable sources the request stays REQUESTED and
   Ops authorizes it with bounded declared measurements, as before. Either path queues the
   dispatch worker. The worker freezes RETURN-direction pricing, uses the buyer pickup
   as sender and original warehouse as recipient, with zero COD and no declared-value
   insurance. Authorization is not a confirmed waybill.
   The disposable returns runner covers automatic partial/whole-parcel requests, concurrent
   replay and quantity caps. The existing manual approval/privacy fixtures use oversized
   source measurements to keep testing the Ops fallback; automatic requests proceed directly
   to physical arrival at version 1.
3. For failed delivery, the restricted returns worker consumes verified
   `shipment.returned` events whose current outbound shipment is
   RETURNING/RETURNED and has no delivery timestamp. It creates one expected return
   per original shipment, across duplicate events. Physical arrival remains null.
4. Assigned Staff scans the return reference (bare or as the `orca-r-<id>` customer
   order code on the label) or matching waybill; for GHTK, the number encoded in the
   label barcode (`<number>` of `S<shop>.<route>.<number>`) also matches. Server arrival
   starts the 48-hour inspection deadline. A late inspection remains possible;
   the worker records a durable `RETURN_QC_OVERDUE` exception.
5. Staff records actual positive quantity up to requested quantity, one classification
   per provenance line (ACCEPTED/DAMAGED/UNKNOWN), and a verified private image.
   Images use checksum-bound signed upload and scoped short-lived downloads.
6. An independent assigned Manager approves the classification or requests correction
   with a reason. Staff cannot approve their own inspection or write review fields.
7. Staff scans the destination bin, SKU and original lot. Only reviewed ACCEPTED stock
   with a currently eligible lot can enter SELLABLE storage. Damaged, unknown or
   blocked stock enters an active QUARANTINE bin. Seller occupancy, volume and weight
   capacity are checked under lock. A scan/capacity/tariff failure rolls back the
   whole command.
8. All physically received units must be accounted for before COMPLETED. Missing
   units are not invented or returned to requestable quantity: the original requested
   amount continues to consume the cumulative cap. Quarantine is retained until a
   separate authorized disposition. The worker emits at most one reminder per line
   per ISO week, starting seven days after review, while physical quarantine remains.

The immutable RETURN ledger movement represents the business RETURN_IN operation;
the existing public enum is preserved. Each completed return emits one source-backed
`billing.service_requested` intent: RETURN_HANDLING, quantity 1, refType RETURN_ORDER,
refId return ID, using the effective contracted PARCEL tariff. The billing consumer
posts the fee once. Freight and handling are seller liabilities; no buyer refund or
seller credit is created by this workflow.

## HTTP and authorization

All paths below are under `/api/v1/warehouses/:warehouseId`. Identity and seller are
derived from authentication. Every service command, including replay, checks live
role and assignment before reading its journal. RLS and field allowlists also apply.
Seller Staff, Admin and Accountant receive no additional operational authority.

| Method and suffix                                                   | Action                  | Human role                               |
| ------------------------------------------------------------------- | ----------------------- | ---------------------------------------- |
| GET `returns` and line evidence                                     | `returns.read`          | Owner, Ops, assigned Manager/Staff       |
| GET `returns/bins`                                                  | `returns.read`          | assigned Manager/Staff                   |
| GET `returns/eligible`, POST `returns`                              | `returns.create`        | Owner or assigned Ops                    |
| POST `returns/:id/authorize`                                        | `returns.update`        | assigned Ops                             |
| POST `returns/:id/arrival`                                          | `return_receipt.update` | assigned Staff                           |
| POST `returns/:id/lines/:lineId/evidence`, `returns/:id/inspection` | `return_qc.update`      | assigned Staff                           |
| POST `returns/:id/review`                                           | `return_review.update`  | assigned Manager                         |
| POST `returns/:id/stock`                                            | `inventory.update`      | assigned Staff                           |
| GET `trace/lots/:id`                                                | `trace.read`            | assigned Ops                             |
| GET `trace/parcels/:id`                                             | `trace.read`            | assigned Ops/Manager                     |
| GET `trace/lots/:id/affected`                                       | `trace.read`            | assigned Ops                             |
| POST `trace/lots/:id/recall`                                        | `recall.update`         | Ops assigned to every affected warehouse |

`POST trace/lots/:id/notifications` uses `recall.update`, Ops only, with
`operationId`, `expectedVersion` and optional UUID `cursor`. It returns `queued`,
`examined` and `nextCursor`; queued means durable work, not customer receipt.
The existing webhook report displays actual delivery/ACK status. Seller Owner
configures an active HTTPS endpoint subscribed to the new topics in Settings.

The return list, eligible-source and trace APIs use ascending UUID cursors and
50-row pages. Bin options are bounded at 500 and disclose truncation. Response
envelopes follow the existing API decorators. Return responses exclude pickup
contacts, order money, billing amounts, object keys and provider secrets.
`GET returns/eligible/:fulfillmentOrderId/pickup` (Seller Owner/Ops, `returns.create`)
returns the original order recipient for one parcel inside the open return window, so the
request form starts from the delivery address; the seller may still change it. Recipient
contacts never appear in the eligible list itself. DTOs and
Swagger describe the new request/return response fields. Evidence upload bytes
go directly to the signed URL without the application bearer token.

All mutations accept a stable UUID `operationId`; later lifecycle commands also
require `expectedVersion`. The journal hashes the complete command, actor,
seller, warehouse, command kind and resource ID. Same-content replay returns the
saved result; changing content with the same operation ID conflicts. FE retains
the exact pending command after an uncertain response.

## Trace and recall

Trace follows original `FulfillmentItemLot` and immutable pick confirmations to
the parent/child, lot/bin, picker/time and outbound shipments. It does not infer
historical lots from current stock. Forward trace is Ops-only; reverse parcel
trace also permits the assigned Manager. Affected-recipient export includes only delivered units still with the customer
(picked less physically returned), masks name and phone, emits an audit event per
page and escapes CSV formula characters. After recall, Ops can explicitly queue a
page of up to 50 customer notices through the selected seller channel. The source
query chooses recipients; the command cannot supply phone numbers, emails or a
seller. A permanent lot × parcel event ID prevents duplicate customer notices even
across new operation IDs. The seller channel resolves its own order reference and
sends the customer message, as selected by the user on 01/11/2026.

Recall locks parent orders, parcels, affected SKU bins in stable order and the lot.
It releases only unpicked reservation remainder, preserves picks/shipments, and
reserves eligible replacement stock in the same warehouse. It detaches released
unpicked lines from their old pick wave. The exclusive lot lock blocks concurrent
allocation while releases/replacements occur; the recalled status is written in
the same transaction after these effects, before commit.

Picked/shipped parcels or a replacement shortage create one durable recovery
exception per parcel. Open RECALL_RECOVERY/RECALL_STOCK_SHORTAGE exceptions freeze
further physical picks through the existing pick-readiness guard. Closing a
technical error is not proof that physical recovery occurred. Cross-warehouse
replanning and customer recovery remain explicit operations, rather than silently
cancelling delivered parcels. Ops lacking any affected warehouse assignment is
denied before the recall changes anything.

## Persistence and worker contract

Migration `20261028120000_returns_recall_workflows` adds return version/reason/pickup
and evidence/review metadata, indexes, cumulative source and lifecycle guards,
action-specific RLS and restricted worker functions. Source quantities are locked
and capped by both the picked counter and actual PICK-backed confirmations;
existing putback is included. Original seller/child/lot references cannot change.
P3 read/lock authority does not grant product/lot insert or delete authority.

`ReturnsWorkerModule` registers `q.returns.ingest` every five seconds. Each run
performs a bounded SLA sweep and ingests up to 100 events. It uses the dedicated
`returns_ingest` system job with `orca_worker_app`, never the request connection
or an owner connection. Consumer receipts are separate from shipment fanout state.
Malformed sources are recorded with a sanitized failure code, deferred for 30
seconds and excluded after five failures so one invalid event cannot starve later
events. Failure evidence is retained for operator repair; it is not discarded.

| Event                                      | Current effect / downstream boundary                                                            |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `return.requested`                         | Signed seller-channel request notice, with independent HTTP delivery/ACK history                |
| `return.reverse_requested`                 | Stable return ID; dispatch must load the authorized case and private pickup under its own scope |
| `return.expected`                          | Signed seller notice and original-warehouse SMTP notice; no arrival or stock effect             |
| `return.reverse_booked`                    | Confirmed waybill notice to seller channel and original warehouse                               |
| `return.tracking_changed`                  | Source-validated reverse status notice; no physical receipt or stock effect                     |
| `return.disposition_reminded`              | Signed weekly quarantine reminder; no automatic disposal                                        |
| `billing.service_requested` / RETURN_ORDER | Existing billing worker consumes a validated completed-return source exactly once               |
| `lot.recalled`                             | Durable recall evidence and signed seller notice with released/reallocated/recovery counts      |
| `recall.customer_notification`             | Source-bound notice for seller channel to contact the affected customer; ACK is channel receipt |
| `recall.exported`                          | Actor, warehouse, cursor and row IDs; no unmasked contact payload                               |

## Historical verification — 28/10/2026

Commands run on 28/10/2026:

- `npm run check:local`: exit 0; lint/build/runtime-check for 20 projects and
  test for 19 projects passed. The default unit gate retains its existing
  integration skips. Nx flagged historical flakiness for `mock3pl:test`; this
  run passed. No lint rules, assertions or test configuration were weakened.
- `node scripts/run-service-billing-tests.mjs --returns`: 15 restricted PostgreSQL
  return/recall cases and one real billing-consumer acceptance case passed. The
  runner creates PostgreSQL 16, replays migrations/RLS/invariants and removes its
  container. It does not read the project database URL.
- `node scripts/run-allocation-tests.mjs`: 48 allocation regressions passed on a
  disposable database/Redis, including the allocation baseline used by recall.
- Focused API DTO/action contract: 73 tests passed; permission route audit: 682
  passed; inventory unit scope: 232 passed. These are component/API contract tests,
  not carrier sandbox or browser-to-live-API evidence.
- FE typecheck, lint, formatting, 1,219 tests and production build passed. Existing
  lint warnings and large bundle warnings remain. Synthetic browser fixtures
  exercise role controls and forms; they do not verify a live carrier.

## Completed integration — 01/11/2026

Migration `20261101010000_reverse_dispatch_notifications` adds the measured reverse
parcel, restricted source lock, tracking checkpoints/failures, notification
projection and internal delivery receipts. It preserves event/business identities
when wrapping pending P3 events from the earlier expansion. Internal consumer tables
have forced RLS, including after the legacy bootstrap grants ALL TABLES.

`DispatchRelay` consumes `return.reverse_requested` through the existing queue. The
job is bound to its return ID and original seller/warehouse. Its stable reference is
`orca-r-<returnId>`. Creation freezes the authorized dimensions, contracted RETURN
sell tariff and matching directional purchase zone. It persists intent before HTTP,
keeps the active slot on timeout, and looks up the same account/reference before a
retry or fallback. It preserves the delivered outbound child and its original
waybill. A late event cannot book after Staff has recorded physical arrival.
Private label storage is reused. One RETURN_ORDER / return-freight billable event
records the seller liability when the booking is confirmed; handling remains the
separate completed-return charge. No COD, buyer refund or seller credit is created.

`TrackingModule.register` runs in the worker when DISPATCH_ENABLED=true. It polls
up to 25 due reverse shipments every 15 seconds, with at least 60 seconds between
polls for each shipment. Authenticated account-scoped reads validate carrier
identity, recognized status and source time. Updates are source-bound, reject
out-of-order/backwards/terminal changes, append a deduplicated timeline and emit
`return.tracking_changed`. Three consecutive failed polls create one operational exception;
a valid unchanged observation resets the failure count.
Carrier delivery never records physical warehouse arrival or stock. The Returns
projection/UI shows the waybill, carrier status and warehouse-notice status without
financial amounts or recipient contacts.

Tracking contracts follow the primary provider references:
[GHN order info](https://developer.ghn.vn/en/docs/order/info) and
[GHTK tracking status](https://api.ghtk.vn/docs/submit-order/tracking-status/).
Unknown codes remain unresolved; raw carrier contact/financial fields are discarded.
The separate simulator exposes the same normalized polling boundary for acceptance.

The fanout worker now handles return.requested, return.expected,
return.disposition_reminded, return.reverse_booked, return.tracking_changed,
lot.recalled and recall.customer_notification. These use a closed V1 envelope,
HMAC-SHA256 over raw body, event ID header and signed sentAt. Payloads contain only
business references and quantities; no buyer contacts, pickup snapshot, prices or
secrets. Disabled/unsubscribed endpoints are checked before POST. Missing subscribers
do not count as successful notifications. The existing bounded scheduling retries,
HTTP retry/ACK history and health reporting apply. A 2xx confirms receipt by the
seller channel; customer delivery is owned by that selected channel. Receivers must
deduplicate eventId before effects. Existing webhook DNS-rebinding debt documented
in fanout/README remains a release constraint; this change does not remove it.

WarehouseReturnNotifier independently sends return.expected/reverse_booked notices
to the original warehouse's current contactEmail using the existing SMTP transport.
Only a return reference and a prompt to open the scoped queue are sent. Its durable
receipt is independent of seller fanout. SMTP 4xx rejection permits bounded retries;
lost/unclear acknowledgements or an expired sending lease stay UNKNOWN for operator
verification before resend. SMTP acceptance is not proof that a human read the mail.
These emails never receive stock. Missing contact/configuration is visible as a
pending/failed notice, not silent success.

Run the integrated disposable story with:

```sh
node scripts/run-service-billing-tests.mjs --returns --completion
```

It provisions fresh loopback PostgreSQL 16 and Redis, builds/starts the HTTP carrier
simulator, and runs the original inventory acceptance plus reverse dispatch,
tracking, signed webhook/BullMQ retry and a real local SMTP receiver. Each service
uses restricted app/worker connections. No project .env URL, carrier credential or
real customer recipient is used. Containers and simulator are removed on exit.
Final command results are recorded in the local verification handoff. Live provider
credentials and the real seller endpoint must be configured for rollout; no live
carrier sandbox or customer transmission was performed here.

Before project rollout, review the migration sequence with the existing Sprint 5
migrations, configure actual evidence storage and contracted RETURN_HANDLING tariff,
and run the matching API/worker/FE versions against an approved nonproduction
environment. Project DB migration, deployment and Jira transitions are separate
rollout actions and have not been performed as part of this implementation.
