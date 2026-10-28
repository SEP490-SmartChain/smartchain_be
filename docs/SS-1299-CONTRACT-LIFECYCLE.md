# SS-1299 — Contract lifecycle, plan change and deposit settlement

Working baseline: Report 3 SRS (5), SHA-256
`f2aa4c924072ceda478529730ce7b4a76ef201bb0662121288e4d5f4c25b6abb`,
UC-12, UC-13 and UC-136; BR-40/50/51/52/59. Report 1/2 are supporting sources.
Independent approval of the reports and an updated approved component diagram
remain unverified. The task screenshot provides the title, without further AC.

This task starts from BE develop `a0516cd` and FE develop `13c3442`. SS-990 already
owns contract/plan lifecycle; SS-1012 already implements evidenced closeout.
Reuse those billing services and the tenants UI, rather than another ledger or
contract state machine.

## Business flow and ownership

1. Current Seller Owner requests a published Basic/Standard plan. The API locks
   the seller, checks current active contract/version and stock-bearing warehouse
   occupancy. One pending change per contract is enforced by PostgreSQL. Stable
   operation references replay the persisted result even after later lifecycle
   changes; different plan/initiator content conflicts. Enterprise remains the
   negotiated custom-contract flow.
2. Admin schedules a REQUESTED change while the contract/service remains active
   and before the requested cycle. A new rejection endpoint lets Admin reject an
   unapproved or expired request with the current contract version and audit
   reason, freeing the pending slot. Scheduled/applied changes cannot be rejected
   through this endpoint. Repeating rejection creates no duplicate audit event.
3. The scoped worker applies at the start of the next Vietnam billing date. It
   rechecks current contract, requesting Owner authority, plan validity and
   occupancy; a failed check rejects the change. The signed contract, existing
   invoice lines and pricing snapshots stay immutable. Billing/quota readers use
   the APPLIED record for the matching business period.
4. Owner requests termination: contract becomes TERMINATING and service becomes
   SUSPENDED. Stop new sales orders/ASNs; accepted work and storage charging
   continue. Existing goods are neither deleted nor automatically withdrawn.
5. Accountant verifies debt and may approve a deposit offset, with private PDF
   evidence and separate append-only operating/deposit legs. Uncovered debt still
   requires verified payment. Withdraw goods through the existing warehouse flow.
6. Complete stock/reservations, accepted work, claims/disputes, charges, payment
   obligations and statements. Accountant records the actual final bank transfer
   with a unique reference and evidence; no payment gateway or browser action
   directly marks a refund complete. Admin closes only when readiness is clear
   and both balances are zero. Deposit is never a spendable wallet.
   Retrying the completed closure with its original contract version returns the
   completed state without another update or audit event; stale versions fail.

## API and compatibility

Existing `/v1/commercial/plan-changes`, plan-change schedule, closure requests,
finalize closure and `/v1/billing/closeout` APIs remain in place. Add:

`POST /v1/commercial/tenants/:tenantId/plan-changes/:id/reject`

Body: `{ expectedVersion, reason }`; response payload:
`{ id, status: "REJECTED", effectiveOn }` inside the standard envelope.
Current PLATFORM Admin only, `contract.update`, resource-scoped RLS. Existing
`PLAN_CHANGE_NOT_CURRENT`, `PLAN_CHANGE_STALE` and `ADMIN_REQUIRED` codes apply.
Outbox audit event: `commercial.plan_change_rejected`, version `1.0`, with seller,
contract, change, acting Admin and reason; no ledger effect.

`effectiveOn` remains a date-only value. Scheduling converts it to Vietnam
midnight for `availableAt`; the worker compares that same instant. Quota periods
and APPLIED-plan selection now share the billing calendar used by invoices.
No schema, permission grant, dependency or environment change is required.
Existing persisted dates/events and historical prices are not rewritten. Already
queued legacy events retain their stored availability; overdue jobs still apply
through the same idempotent worker once eligible for dispatch.

FE keeps existing routes/capabilities. The contract panel remounts on seller or
auth revision changes, clearing prior financial data and pending operation keys.
It hides duplicate plan requests while one is pending, exposes Admin rejection,
allows an Owner with a suspended signed contract to request closure, and explains
the settlement sequence with a link to `/statements`. The API owns all balances,
permissions, state and final settlement decisions.

## Acceptance and verification

- Next-cycle choice immediately before/after Vietnam month boundaries, including
  year rollover; outbox and worker use the same local midnight.
- Request replay/conflicting payload, stale version, role denial, warehouse cap,
  duplicate pending request and later loss of Owner authority.
- Admin rejects expired REQUESTED changes once; cannot reject SCHEDULED/APPLIED
  changes or use another current contract's request.
- Owner termination suspends intake and emits audit without moving money/stock.
- Existing closeout regressions cover offset caps, replay, remaining obligations,
  exact actual refund and final Admin closure. These services are reused unchanged.

Reproducible commands:

```bash
npm exec nx -- run billing:test --testPathPatterns='plan-lifecycle.service|commercial-lifecycle.service|commercial.rules|commercial-usage.service' --runInBand
npm exec nx -- run api:test --testPathPatterns=commercial.controller --runInBand
node scripts/run-service-billing-tests.mjs --cycles
node scripts/run-service-billing-tests.mjs --payout
npm run check:local
```

The integration runners create their own disposable PostgreSQL containers and
exercise restricted app/worker roles. No project database is queried or migrated.
Frontend contract tests use synthetic HTTP responses; isolated browser preview
does not connect to a database or prove real bank/storage/provider integration.
