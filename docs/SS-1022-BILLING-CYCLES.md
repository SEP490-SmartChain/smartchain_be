# SS-1022 — daily storage and monthly invoices

## Business scope and source

ORCA Task List, S17 (sheet 2 row 19), and Report 3 downloaded revision (5),
UC-121–124, BR-34–36, BR-40, BR-51–52 and BR-59. S16 owns settlements,
deposit offsets and debt enforcement; S53 owns SePay. Existing onboarding and
verified bank receipts remain the payment authority. No wallet is introduced.

1. `q.billing.daily` captures physical LOT_BIN stock, including quarantine and
   blocked lots, using the stock position's frozen unit volume. Reserved units
   are not subtracted from physical storage. The daily seller allowance spans
   every warehouse. A seller/date run freezes snapshots and billing intents in
   one transaction. One seller/day intent references the run and its snapshots;
   SS-999 prices the total exactly once so tariff bands and rounding do not
   change with warehouse/product splits. Suspended service
   does not stop storage billing. Legacy unmapped positive stock requires
   reconciliation rather than silently being excluded.
2. On day one, `q.billing.invoice` creates the next subscription document using
   the effective frozen plan. The activation/onboarding month is not charged
   twice. PLAN is the existing database name for invoice kind SUBSCRIPTION;
   FEE with source SUBSCRIPTION is the existing ledger representation of the
   task's SUBSCRIPTION_DEBIT. No public enum is renamed. Due date is seven
   business-calendar days after issue in Asia/Ho_Chi_Minh.
3. Accountant explicitly closes a completed month (UC-123); scheduled jobs do
   not close SERVICE periods. Monthly SERVICE invoices copy priced events and explicit ADJUST ledger
   corrections, retaining one unique source per line. Fees were debited when
   the source was posted: issuing a SERVICE document must not debit them again.
   Unprocessed billing intents prevent closing. Late events and corrections
   carry into the next open statement; ISSUED documents stay immutable.
4. Owner reads own invoices; Accountant reads and closes seller periods;
   Admin retains existing financial read. Seller Staff, Ops and warehouse
   roles receive no invoice payload. Detail and PDF use the same scope.
5. The payment button opens outstanding invoice obligations/instructions.
   Only existing verified bank receipts or the separately delivered S53
   payment integration can change payment state. No ReturnUrl/mock success.

## Cut-off and recovery

Daily capture runs at the configured business-day boundary and records its
actual capture instant. A delayed run does not fabricate an earlier stock
snapshot from today's balance. Retries reuse the frozen seller/date result.
Missing historical cut-offs require an evidenced reconciliation; do not seed
backdated physical balances or rewrite immutable snapshots. Schedules and
operational limits are documented with the implementation below.

## Acceptance scenarios

- Exact decimal volume, per-day plan allowance across warehouses, quarantine,
  reserved stock, zero stock and unmapped legacy rejection.
- Duplicate/concurrent daily runs and price deliveries create one effect;
  rollback leaves no partial snapshot batch or intent.
- Subscription first day, activation month, applied plan change, suspended
  seller, seven-day deadline, zero-fee plan and concurrent retry.
- Monthly source traceability, pending-intent barrier, no second fee debit,
  late correction carry-forward and immutable issued lines.
- Cross-seller, seven-role, app impersonating worker, revoked authority,
  pagination, PDF/export and payment evidence privacy.
- Real disposable PostgreSQL app/worker roles; unit/API/FE checks plus required
  repository quality gates. A skipped integration suite is not passing evidence.

## Runtime and API

`BillingCycleWorkerModule` registers `q.billing.daily` at 00:00 and
`q.billing.invoice` at 00:15 Asia/Ho_Chi_Minh. A sweep discovers seller IDs
through a restricted read model and enqueues independent retryable seller jobs.
The invoice sweep catches up the current subscription only. An authenticated,
currently authorized Accountant closes SERVICE periods through the API/UI;
the worker has no automatic close path. Storage uses the actual capture instant, not an invented historical
cut-off. A completed seller/date capture is immutable, including an empty one.
Period closures also persist empty results so late evidence cannot alter a
previously closed period. Sources not yet priced block SERVICE issuance.

- `GET /api/v1/billing/invoices`: cursor/limit/month/documentType; platform users
  supply a seller resource filter. Owner identity always fixes the seller.
- `GET /api/v1/billing/invoices/:id`: header and verified payment projection.
- `GET /api/v1/billing/invoices/:id/lines`: paginated source/tariff references.
- `GET /api/v1/billing/invoices/:id/pdf`: issued deterministic PDF, private/no-store.
- `GET /api/v1/billing/invoices/:id/payment-instructions`: Owner-only read; no posting.
- `POST /api/v1/billing/tenants/:tenantId/periods/close`: Accountant-only, `{month}`.

SERVICE uses payment status LEDGER and is a reporting document: fees already
affect OPERATING when the original billable event is posted. Do not collect the
same fees a second time from this statement. PLAN creates one PLAN_FEE obligation
and one subscription FEE debit. Existing Accountant verified-bank endpoints also
accept PLAN; receipt/allocations and the operating PAYMENT credit remain atomic.
PLAN payment instructions carry a SePay VietQR (`ORCA` + compact `SUB-` invoice no) and
`orca_sepay_post_receipt` auto-matches ISSUED ONBOARDING and PLAN invoices (migration
`20261201090000_sepay_plan_invoice_match`); SERVICE statements are never auto-matched.
ONBOARDING behavior is retained. Payment projection excludes cancelled obligations.
S16 owns deposit offset/settlement evidence and its invoice allocation contract;
S53 owns SePay initiation/verification; S19 owns email PDF delivery. These are not
fabricated by this task.

## Review corrections

- Resolved P1 — `billing-cycle-worker.module.ts` / `MonthlyInvoiceService.close`:
  the nightly invoice job previously closed the prior SERVICE month, including
  empty months, before an Accountant decision. UC-123 closure requires an Accountant, including inside the service, and
  emits the initiating actor. The subscription schedule cannot issue SERVICE
  documents or freeze an empty period before review.
- Resolved P1 — `BillingFacade.record` / `MonthlyInvoiceService.subscribe`:
  a due plan change could freeze the old allowance, or an application between
  the APPLIED lookup and pending check could issue the old fee. BR-51: a due SCHEDULED plan change blocks subscription issuance and source
  pricing until application/rejection. Read the effective APPLIED version after
  this barrier so a concurrent application cannot freeze the previous allowance.
- Resolved P2 — `InvoiceQueryService.list`: a newer invoice with a smaller
  random UUID previously appeared after older documents. Invoice pagination sorts by creation time and ID, rather than random UUIDs.
  Totals shown in the workspace describe loaded documents, not the seller ledger.

Resolved P1 — a nonzero invoice with cancelled/no active collection obligations
was projected as PAID solely because the remaining collectible sum was zero.
`InvoiceQueryService.summary` now keeps it UNPAID and non-payable until reconciled;
no receipt is fabricated. The detail UI explains the absence of an active
obligation, and a PostgreSQL regression verifies payment instructions are denied.

Re-review evidence on 19 October 2026: 17 actual disposable PostgreSQL cases,
1,018 frontend tests, FE TypeScript/lint/format/build and live HTTP/BullMQ checks.
The queue check confirms no SERVICE closure and the HTTP check confirms payment
instructions do not post money. Desktop and 390px mobile UI were visually checked.
Normal unit gate skips PostgreSQL suites unless explicitly configured; the 17
cases above were run separately with real restricted app/worker roles.

Accepted boundaries: no additional SERVICE debit/collection; own-seller scope,
explicit Accountant closure and existing scoped Admin read remain enforced.
The pending pricing barrier rejects a scheduled plan application rather than
guessing an allowance. Capture/statement limits remain 10,000 rows, PDF 4 MB;
larger enterprise periods require an explicit supported batching/export design.

Scope conclusion: the code defects above are resolved; acceptance of SS-1022
depends on its own calculations, immutable documents, source references and
published contracts. S16 offset/settlement, S53 SePay and S19 email delivery
are downstream consumers, not additional orchestration to build inside SS-1022.
Their end-to-end acceptance belongs to those tasks. Verified-bank upload/posting
still needs its own end-to-end run with configured private artifact storage.
No fake payment or email completion is used in their place. Critical-service coverage
has not been remeasured in this review; passing case counts are not coverage.

Source status: the downloaded Report 1 (2), Report 2 (2), Report 3 (5) and task
workbook were rechecked. Approval of these revisions is not independently
verified. Report 4 remains a legacy/draft source with BYOA and 14 libraries;
its embedded BE diagram was directly inspected and does not describe the
current billing package. The packaged page renderer failed because the bundled
runtime has no LibreOffice executable. Therefore approved package-diagram
compliance is **unverified**, not inferred from a passing Nx build. This review
adds no package or dependency edge and does not silently replace that diagram.

## Consumer handoff

- SS-999 consumes the durable `billing.service_requested` intent containing
  seller, contract, event time, quantity and stable business reference. It prices
  once; a pending plan application returns the retryable
  `COMMERCIAL.BILLING_PLAN_CHANGE_PENDING` error rather than freezing the wrong
  allowance. Existing bounded backoff/exhausted-job handling remains in effect.
- `invoice.issued` is committed with the issued document and source lines. Its
  versioned payload contains seller, invoice ID, document type, period and exact
  VND total. Payment/notification consumers load scoped details using that ID;
  an event is not evidence of received money or delivered email.
- SERVICE documents summarize existing ledger charges; they never create a
  second debit or new payment obligation. S16 owns settlement/debt/offset effects.
- PLAN creates the unique subscription document, obligation and subscription
  debit atomically. S53 or verified-bank posting owns evidence, allocation and
  payment credit. SS-1022 projects only verified allocations, never ReturnUrl.
- Invoice header, source-line pagination and issued PDF expose the same frozen
  document. S19 owns delivery/retry; notification failure cannot change totals.

User-confirmed boundary on 19 October 2026: return correct, durable billing
results for other flows to consume; do not implement those other flows here or
block this slice merely because their orchestration is delivered separately.

Review disposition: **Approve with non-blocking comments for the SS-1022 slice**.
Resolved findings above cover closure authority, effective pricing, chronological
pagination and truthful payment projection. The source/diagram, coverage and
large-period limits listed above remain explicit verification/rollout comments;
this is not approval of downstream payment, settlement or notification workflows.

Apply `20261019120000_billing_cycles` only through reviewed rollout. It adds
immutable capture/closure evidence, typed adjustment-line references, narrowly
scoped worker/RLS read models and grants. No project DB has been migrated here.
Run `node scripts/run-service-billing-tests.mjs --cycles` for the fresh isolated
PostgreSQL suite; this never reads project DB URLs and removes its container.

CI also runs `npm exec nx -- run db:rls` independently of the local quality gate.
Prototype-upgrade acceptance checks the public authorization entry point through
the billing wrappers, including wrong-seller, missing-job and non-worker denial.
The additive `20261020010000_billing_worker_receipt_least_privilege` migration
revokes the unused receipt/allocation read grants from invoice workers. Owner and
Accountant payment projections retain their existing authenticated read scope;
the SS-990 receipt-read denial remains enforced and tested.

## Bounded I/O review (20 October 2026)

The SS-1022 follow-up preserves UC-121–124 and BR-51 rather than changing
financial calculations or introducing a new billing flow:

- Daily capture validates all quantities before a bulk snapshot insert, within
  the existing seller/date advisory lock and scoped transaction. Snapshot IDs,
  decimal quantities, immutable evidence and the single seller/day pricing
  intent are unchanged. Empty cutoffs still persist an empty run. Prisma may
  split a large `createMany` at PostgreSQL parameter limits; this removes the
  application-level roundtrip per SKU without promising one SQL statement at
  every batch size. Duplicate rows are not silently skipped.
- PDF reads the authorized header and up to 10,001 allowlisted lines in one
  RLS transaction. It rejects more than 10,000 lines, closes the transaction,
  then renders the same frozen document and enforces the existing 4 MB limit.
  It no longer opens a transaction per 100-line page. Line pagination remains
  available for the UI.
- Detail and PDF accept only the optional, UUID-validated `tenantId` resource
  filter. Their Swagger parameters no longer include list filters/pagination;
  those unused query parameters now return validation errors under the normal
  strict validation pipe. Owner identity still fixes the seller and platform
  readers still require current financial authority. Existing FE clients send
  only the supported seller target on these routes.
- Seller discovery retains its bounded 100-seller cursor pages, enqueuing each
  page with BullMQ `addBulk` and the same five attempts, exponential 5-second
  backoff and retention. The Redis pipeline reduces roundtrips; it does not
  imply a single Redis command. Failed enqueueing fails the sweep, allowing
  retry; duplicate deliveries remain safe through durable billing idempotency.
- Seller jobs require the canonical UUID shape before database access and
  reject malformed IDs with `UnrecoverableError`. UUID versions are not newly
  restricted, preserving valid persisted seller identifiers.
- A due scheduled plan change still prevents subscription issuance or pricing
  the old plan. Subscription issuance now marks this temporary conflict
  `retryable: true`, matching `BillingFacade.record`; bounded queue retries do
  not bypass the pending-change barrier or apply the plan themselves.

There are no schema, migration, queue schedule, dependency or FE changes in
this follow-up. The performance regression tests assert bounded calls at the
DB/queue boundary; real PostgreSQL cycle tests separately verify transaction,
RLS, replay, concurrency and exact financial results. They are not a production
latency benchmark.
