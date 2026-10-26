# SS-1012 — Seller ledger, weekly payout and closeout

Working baseline: Report 3 SRS (5), SHA-256
`f2aa4c924072ceda478529730ce7b4a76ef201bb0662121288e4d5f4c25b6abb`,
UC-126 and UC-130–136, BR-35/36/39/40/49/52/59/60; Report 2 (2), section 2.1.
Independent report approval and an updated approved billing diagram remain
unverified. This change reuses existing billing/iam/db and tenants UI boundaries.

## Disposition of supplied findings

- **P1 tests: accepted.** Add service tests for role/seller boundaries, immutable
  versions, durable operation replay/conflict, review cutoff, disputes, approval
  caps, evidence and actual transfer recording. HTTP tests exercise the real
  Nest authentication/action guards, validation, envelopes and Swagger, with
  service ports stubbed. These are not RLS integration evidence.
- **P2 clock bypass: not adopted.** BillingClock is already an injected provider.
  Tests supply a fixed clock and verify Vietnam Wednesday boundaries, regardless
  of the machine date/timezone. No request header or off-cycle flag may change
  financial time. Actual manual transfer time must include its timezone.
- **P2 missing FE: accepted.** Owner /statements now provides separate operating
  and deposit balances, debt-block explanation, paginated immutable ledger,
  weekly statement review and line disputes. The /billing statements tab also
  supports authorized platform reads and Accountant send/approve/resolve/manual
  transfer recording. All amounts and financial state come from the API.
- **P3 capacity warning: accepted.** More than 8,000 captured source rows emits
  structured WARN `COMMERCIAL.PAYOUT_CAPTURE_NEAR_LIMIT`, with seller, period and
  captured count. More than 10,000 still fails atomically; this change does not
  pretend to implement chunked statement capture or remove the safety bound.

## Additional defects reproduced by tests

The IAM action catalog omitted Owner `statement_review.update` and
`payout_review.create`, blocking valid confirmation/disputes before the service
transaction. Add exactly those Owner grants, with independent seven-role API
and IAM matrix expectations. This does not grant Owner financial posting.

The allocation trigger used SELECT FOR UPDATE on immutable ledger sources,
requiring worker UPDATE privileges. The additive
`20261021120000_payout_allocation_append_only_lock` migration serializes all
allocation writers with the seller-finance transaction lock and reads sources
under the caller's seller RLS scope. It preserves source sign and total allocation
caps without granting worker UPDATE on the ledger. Legal line transitions allow
Prisma's updated_at timestamp while still freezing amounts/source/allocation.

## Reproducible verification

```bash
npm exec nx -- run billing:test --testPathPatterns='payout-command.service.spec|weekly-payout.service.spec' --runInBand --coverage --collectCoverageFrom=src/lib/services/payout-command.service.ts --collectCoverageFrom=src/lib/services/weekly-payout.service.ts
npm exec nx -- run api:test --testPathPatterns=ledger-payout.controller --runInBand
npm exec nx -- run iam:test --testPathPatterns=ss-1302-permission-matrix --runInBand
node scripts/run-service-billing-tests.mjs --payout
node scripts/run-service-billing-tests.mjs --orders
npm exec nx -- run billing:test --coverage --collectCoverageFrom='src/lib/services/**/*.ts' --runInBand
npm run check:local
```

The payout runner creates its own loopback PostgreSQL container, replays
migrations and tests restricted app/worker logins. It removes that container in
finally. Fixtures are synthetic historical money sources. Private artifact
storage remains a boundary fake; a passing DB suite does not prove S3 or real
bank transfer verification. No project database is queried or migrated.

Report 2's 70% target is line coverage for the critical **billing group**.
The full services glob (`src/lib/services/**/*.ts`, including uncovered files)
measured **70.10%**: 1,327 / 1,893 lines; 409 unit tests passed. Four integration
suites / 47 cases are skipped in this unit command and are not credited as DB
verification. The payout and cycle disposable suites run separately.
PayoutCommandService alone is 98.66%; WeeklyPayoutService is 100%.

Frontend: `node --test tests/payout-workspace.test.mjs`, then the repository
TypeScript/lint/format/test/build gates. Unknown mutation outcomes retain their
operation reference for retry. Session/seller changes discard pending reads and
the old seller's financial view. No browser action directly sets PAID.

## Closeout and obligations (UC-136 / BR-52/59)

Only Accountant may approve an evidenced deposit offset on the current requested
TERMINATING contract while seller service is SUSPENDED. The amount is capped by
both actual operating debt and separate deposit funds. Two immutable opposite
DEPOSIT_OFFSET legs and obligation allocations commit with the operation receipt
and audit outbox. This is not a fictitious bank receipt. Bank allocation and
invoice payment state include approved offsets, preventing another collection
of the same obligation. Offset may clear debt before physical withdrawal.

GET /v1/billing/closeout exposes scoped readiness and exact balances. POST
closeout/evidence accepts a private PDF; closeout/offsets records approved offsets;
closeout/refunds records an actual completed manual bank transfer of the exact
final operating overpayment plus deposit remainder. Refunds require no remaining
stock/reservations, accepted work, claims/disputes, pending financial sources,
unbilled fees, unpaid obligations or open statements. Replay preserves the
operation reference, and global bank-reference uniqueness prevents double payment.
Closeout refunds are separate from BR-60 weekly Wednesday payments. Admin alone
finalizes contract closure after both balances are zero; settlement never
reactivates suspended service. The approved aggregate SQL read model exposes
blocking facts without granting finance raw warehouse or recipient access.

## Module handoff

LedgerCreditPort accepts only verified source IDs and seller context. Its scoped
worker derives amount and evidence from verified remittance, approved capped
claim or verified BANK/SEPAY payment; callers cannot author money. It preserves
net-of-freight normalization and durable source-effect uniqueness. Existing bank
receipt posting replays the same canonical source key. Upstream owners should
invoke this port after committing their verified source and retry it durably;
this PR does not substitute ReturnUrl or an uncertain callback for verification.
The pending-source barrier prevents statements freezing before such committed
financial effects are posted. Source producers retain their own orchestration.

The order intake debt gate runs inside the acceptance transaction after durable
request replay. It uses seller-finance serialization and a scoped boolean read
model, returning ORDERS.PAYMENT_REQUIRED (402) for excess/overdue FIFO debt.
Verified credits immediately affect the next check. Accepted work continues;
Admin suspension and contract activation remain separate gates. Withdrawal
implementations consume the debt state and closeout offset result through their
own Owner-only workflow; this change does not add a general suspended-sales bypass.

payout.sent, payout.generated, payout.auto_confirmed, payout.paid and financial
audit events are durable outbox outputs for notification/reporting integrations.
The web view reads committed statements. Production email/notification delivery
belongs to the existing downstream integration; it has not been smoke-tested here.

## Verification and deployment limits

Disposable payout PostgreSQL: 12/12 cases (restricted roles, rollback/replay,
concurrent generation, disputes/carry, deadline recovery, verified source credit,
debt clear, deposit offset/refund and final Admin closure). Storage HEAD remains
a boundary fake. Disposable billing-cycle regression: 17/17; order intake
regression: 15/15. Fresh, develop-upgrade and prototype RLS regression all passed
after updating to backend develop 0dfe330. Frontend base is e53e1d4.

Frontend full tests: 1,091/1,091; TypeScript and build passed. Lint passes with
5,501 existing warnings. The user explicitly chose to leave 19 unrelated existing
format failures from the refreshed develop (the original 17 plus two incoming AI files); changed task files pass scoped Prettier. No live
bank/S3 or browser smoke test is claimed. Repeat full gates after rebasing and
record actual remote CI status separately; local results do not prove CI green.

Deploy additive migrations in order with the reviewed backend release. Run the
normal RLS bootstrap when provisioning app roles after migrations; the new
closeout helper is explicitly granted with PUBLIC still revoked. No project or
production DB was queried or migrated during this work.
