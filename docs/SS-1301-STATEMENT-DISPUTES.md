# SS-1301 — Line disputes, payout and immutable invoices

## Scope and baseline

This task completes the existing SS-1012/SS-1022 workflow; it does not introduce a
second ledger, payout engine or invoice editor. Working source: Report 3 SRS (5),
SHA-256 `f2aa4c924072ceda478529730ce7b4a76ef201bb0662121288e4d5f4c25b6abb`,
UC-123/124/130–134 and BR-35/36/52/60, compared with Report 1 (2) and Report 2 (2).
Independent report approval and an updated approved diagram remain unverified.
Backend base: develop `b19516d`; frontend base: develop `1c3bd90`.

## Business flow

1. Monday 06:00 Asia/Ho_Chi_Minh: capture immutable ledger source lines in DRAFT.
   Accountant sends the statement. Unsent drafts cannot silently auto-confirm.
2. Own Seller Owner reviews SENT lines before Wednesday 00:00, the exclusive end
   of Tuesday's review window. Opening a dispute preserves the original amount
   and advances the statement version in the same transaction as the dispute,
   operation receipt and outbox. A stale tab must reload before confirmation or
   another dispute. Exact operation replay returns its original committed result.
3. Deadline processing marks open disputed lines DEFERRED and only undisputed
   lines CONFIRMED. Owner confirmation similarly confirms the undisputed portion;
   the open dispute remains authoritative until Accountant approval defers it.
4. Wednesday Accountant approval considers frozen eligibility, **undisputed
   eligible proceeds**, the actual operating balance, other approved payouts
   and held credits from **all** unresolved seller statements.
   Bank overpayments cannot replace disputed COD as freely withdrawable money.
   Approval creates no transfer or payout ledger debit.
5. Accountant performs a bank transfer outside ORCA and records its actual
   amount/time, unique bank reference and uploaded private evidence. Transfer,
   one PAYOUT debit, paid lines, statement and operation receipt commit together.
6. Accountant resolves a deferred dispute on a completed statement. A nonzero
   correction creates one explicit ADJUST entry, never rewrites the original
   ledger, payout source or ISSUED invoice. Original source and correction enter
   a later cutoff; a resolution at/after the cutoff cannot retroactively release
   the old source into that cutoff without its correction. A zero correction
   rejects the dispute without fabricating a money effect.

For example, credits 1,000 + 100 less fees 900 leave frozen eligibility 200.
If the 100 credit is disputed, only 100 can be paid and 100 stays held. If fees
are 1,000, the only remaining 100 is disputed and no payout is allowed. A later
statement cannot spend that held credit either: approval deducts all unresolved
credit holds from the actual balance before reserving a new payout. The frozen
period cap separately excludes its own disputed credits; the minimum of these
independent caps preserves both review scope and money held across periods.

## Contracts and boundaries

- Existing endpoints/actions remain. GET `/v1/billing/statements/:id` adds
  `review.openDisputeCount`, `disputedCreditsVnd`, `disputedDebitsVnd` for the
  **whole statement**, independently of line pagination. All amounts are exact
  decimal strings; credit/debit dispute totals are separate, not netted away.
- Detail also returns a nullable recorded WEEKLY `transfer` with only ID, bank
  reference, exact amount and actual timestamp. Private artifact keys/URLs,
  request hashes and internal financial fields are excluded.
  Detail takes the shared seller-finance lock so its header, dispute totals and
  transfer cannot mix revisions across a concurrent payout command.
- The FE reads this additive contract, shows dispute totals, line badges,
  adjustment references and actual transfer confirmation. Older API deployments
  may omit the additional detail fields; the UI then omits those sections rather
  than calculating totals from a partial page or inventing a zero balance.
- Owner own-seller review, Accountant financial mutations and existing
  Admin/Owner/Accountant financial reads retain their original scope. Seller
  Staff, warehouse roles and Ops receive no new financial grant.
- Additive migration `20261026090000_payout_dispute_review_revision` permits
  Owner's exact `payout_review.create` path to advance **only** version/updated_at
  on an open SENT snapshot with an open own-statement dispute. Both permissive
  and restrictive policies agree; triggers still reject amount, approval,
  source, cutoff or financial-state edits. No generic resource helper, worker
  table privilege, legacy invoice or previously applied migration is rewritten.
- Existing invoice header/line freeze and ledger append-only triggers are reused.
  Corrections continue into subsequent monthly documents through SS-1022.

## Verification and rollout

Use the existing disposable runners; never project or production database URLs:

```bash
npm exec nx -- run billing:test --testPathPatterns='payout-command.service.spec|weekly-payout.service.spec|payout-query.service.spec' --runInBand
npm exec nx -- run api:test --testPathPatterns='ledger-payout.controller.spec|invoices.controller.spec' --runInBand
node scripts/run-service-billing-tests.mjs --payout
node scripts/run-service-billing-tests.mjs --cycles
npm exec nx -- run db:rls
npm run check:local
```

FE: `node --test tests/payout-workspace.test.mjs`, TypeScript, ESLint, Prettier,
full tests and production build. Browser fixtures are isolated UI checks, not
evidence of live banking, production storage or end-to-end notification delivery.
The PostgreSQL tests use restricted application/worker roles and synthetic data.

Observed results: 62 focused billing tests and 47 API tests passed; disposable
payout 15/15 and billing cycles 19/19 passed. Fresh/develop/prototype upgrade and
RLS regressions passed. Replacing the command/deadline services with the previous
implementation caused four regression failures, including cross-period credit
holds and stale review revisions; the current sources were restored afterward.
The full backend gate passed all 19 test projects, including 1,814 API cases;
52 skipped billing integration cases in that unit command are not counted as
database verification. The dedicated disposable suites above supply that evidence.

Frontend: 1,164/1,164 tests, TypeScript, lint (zero errors) and production build
passed. All seven changed FE files pass scoped Prettier. Full source formatting
still reports 42 unchanged develop files; these remain untouched per the user's
scope instruction. Existing lint warnings and bundle-size warnings remain.
The actual detail component was checked on desktop and 390px mobile using an
isolated fake API, including dispute submission and the read-only paid state.
This does not claim live API/database or real bank/storage browser verification.

Deploy the additive migration before the backend service that advances dispute
revisions, then deploy the compatible FE. No new environment variables,
dependencies, real bank transfers or project database changes are required by
this implementation. Local checks do not establish remote CI success.
