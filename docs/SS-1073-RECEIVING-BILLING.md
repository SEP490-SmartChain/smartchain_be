# SS-1073 — actual receipt cartons and receiving fees

Jira SS-1073, Lợi Phan. Baseline: RP3 UC-38/41/120, BR-10/11/34/35/36/43.
This completes the billing implementation after SS-999/SS-1300 landed on develop.
The existing [review notification/WF-05](SS-1073-RECEIVING-NOTIFICATION.md) remains
independent. Deployment acceptance, real SMTP and whole-parent SS-1070/UAT are separate.

## Physical evidence and API

Seller ASN `cartonCount` is a declaration, and receipt SKU units are not carton counts.
After the current Manager APPROVE, an assigned Manager explicitly confirms actual
cartons and a note. The count starts blank on the receiving screen. Zero is allowed
only when the receipt's physical unit count is zero; quarantined/rejected units still
represent physical receipt. This command changes no stock/QC state.

GET/POST `/api/v1/warehouses/:warehouseId/asns/:asnId/receiving/cartons` use the
existing `asn_review.read/create` authorization. Staff/Manager may read scoped
operational evidence; only Manager may create. Live assignment/role checks remain
in SQL, including exact retries. No new capability, seller/warehouse selector or
financial projection is granted.

POST accepts only UUID-v4 `operationKey`, receipt `expectedVersion`, integer
`actualCartonCount` (0–1,000,000) and trimmed `reason` (3–1,000 characters).
One immutable confirmation binds the current APPROVE review. A stable operation
replays the same actor/receipt/evidence even with an older expected version.
Changed evidence, another operation, RETURN, stale receipt and revoked assignment
fail without an additional source. Responses contain only confirmation id,
reviewId, actualCartonCount, reason and confirmedAt; GET adds receiptId,
receiptVersion, canConfirm and nullable confirmation.

FE freezes the command after an uncertain response and retries the same UUID/body.
Other receipt commands and navigation remain locked until resolved. Identity or
warehouse changes invalidate requests and cached evidence. Known 400/403/404/409/422
responses keep the draft and reload state. Warehouse roles never receive contract,
price, quota or ledger data.

## Durable worker and financial boundary

Migration `20261020160000_receipt_carton_billing` adds `receipt_carton_confirmations`.
A private trigger captures the original confirmation timestamp and current contract
identity covering its Vietnam business date. Missing contract evidence rolls back
the confirmation; clients cannot supply a financial source. Confirmation and one
`inbound.cartons_confirmed` outbox event commit together. Sources cannot be edited
or deleted. Existing approved receipts are not backfilled or charged automatically.

`ReceiptBillingWorkerModule` polls at five seconds. Its `receipt_billing` principal
discovers only committed physical events, then binds tenant/job id to that exact
event. It has no stock/identity/finance write permission. Positive counts produce
one immutable `billing.service_requested` intent with INBOUND_CARTON,
RECEIPT_CARTONS and confirmation id. Zero counts acknowledge without an intent.
The transaction locks the source, enforces a unique intent and cannot acknowledge
a positive physical source without the matching intent. This producer cannot
acknowledge financial intents; that is the existing billing consumer's job.

Existing BillingFacade handles allowance, service tariff, immutable calculation
snapshots and ledger atomicity. At a configured 20,000 VND excess-carton tariff,
three actual cartons with an allowance of two produce two included units and one
20,000 VND charge. Included/charge components share the stable business source;
concurrent delivery cannot increment usage or debit again. Never hardcode the
price into the warehouse UI or substitute a newer contract during worker retry.

Producer failures preserve the same source, increment attempts optimistically and
use exponential backoff with bounded jitter. Non-retryable failures or the fifth
attempt become FAILED; only sanitized error codes are stored. Operators inspect
the physical source and financial consumer separately before recovery. No automatic
reset endpoint or external notification dependency is introduced.

## Rollout and verification

Apply the additive migration through the team's normal deployment before the new
API/worker; regenerate Prisma client and deploy BE before this strict FE contract.
No project database, real seller data or external delivery was used for development.
No new dependencies, environment variables or deployment files are needed.

Run `node scripts/run-receipt-carton-tests.mjs` with Docker available. The runner
creates a resource-capped loopback PostgreSQL, replays all migrations, provisions
non-superuser/non-BYPASSRLS app/worker logins, runs SQL invariants, the new composed
receipt-to-billing suite and existing review/stock/billing regressions, then removes
the container. It does not read a project database URL. Normal no-DB unit runs
explicitly skip this integration suite and must not count it as executed.

Acceptance includes below/at/over allowance; actual versus declared count; exact,
changed and concurrent confirmations; concurrent worker/financial delivery; zero
receipt; RETURN/stale/revoked access; contract absence and delayed processing;
field privacy; immutable source; no acknowledgement without financial intent;
and denial of forged/wrong-tenant/finance-consuming worker activity.

HTTP tests cover strict DTOs, seven roles, mixed scope, warehouse assignment and
authentication. FE `tests/receipt-cartons.test.mjs` validates projection, command,
retry and limits. `node tests/ss-1073-carton-browser.mjs` starts the actual FE with
explicit synthetic transport for desktop/mobile visual checks and lost-response
recovery; it is not evidence of a deployed API or real financial posting.
