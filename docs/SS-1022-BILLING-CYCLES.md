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
3. Monthly SERVICE invoices copy priced events and explicit ADJUST ledger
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
The invoice sweep catches up the current subscription and previous SERVICE
period. Storage uses the actual capture instant, not an invented historical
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
ONBOARDING behavior is retained. Payment projection excludes cancelled obligations.
S16 owns deposit offset/settlement evidence and its invoice allocation contract;
S53 owns SePay initiation/verification; S19 owns email PDF delivery. These are not
fabricated by this task.

Apply `20261019120000_billing_cycles` only through reviewed rollout. It adds
immutable capture/closure evidence, typed adjustment-line references, narrowly
scoped worker/RLS read models and grants. No project DB has been migrated here.
Run `node scripts/run-service-billing-tests.mjs --cycles` for the fresh isolated
PostgreSQL suite; this never reads project DB URLs and removes its container.
