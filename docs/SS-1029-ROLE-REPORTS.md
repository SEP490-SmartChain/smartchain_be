# SS-1029 — Role-scoped reports and audit

## Baseline and boundary

Working source: Report 3 `Report3_Software Requirement Specification (5).docx`,
SHA-256 `f2aa4c924072ceda478529730ce7b4a76ef201bb0662121288e4d5f4c25b6abb`;
FE-53/54, UC-147–154, BR-01/41/43/44. Independent report approval and a revised
approved diagram have not been established by this change. The existing
`api → platform → shared/db` dependency boundary is retained. The older task-list
UC numbers do not replace this source.

Reports are read projections. They do not approve payouts, clear failures, rerun
jobs, mutate inventory, change billing, or treat an HTTP success as physical
confirmation. Existing non-report RLS branches delegate unchanged to the previous
function. No worker, seller-staff finance, or warehouse write grant is added.

## HTTP contract and authority

All routes below are authenticated `GET /v1/reports/...` with the standard
envelope and Swagger definitions. The API's existing global prefix still applies.

| Suffix      | Allowed actor                                 | Scope                                                                     |
| ----------- | --------------------------------------------- | ------------------------------------------------------------------------- |
| `options`   | Owner, Staff, Manager, Ops, Admin, Accountant | Live roles and allowed warehouse metadata                                 |
| `seller`    | Seller Owner / Staff                          | Authenticated seller; Staff has no financial section or financial query   |
| `inventory` | Owner / Manager                               | Own seller / explicit live assigned warehouse                             |
| `warehouse` | Manager / Ops                                 | Explicit live assigned warehouse                                          |
| `carriers`  | Admin / Ops                                   | Admin all or selected warehouse; Ops explicit live assigned warehouse     |
| `finance`   | Admin / Accountant                            | Financial read projection; optional warehouse filter                      |
| `audit`     | Admin                                         | Append-only user action audit; allowlisted fields                         |
| `logs`      | Admin / Manager                               | Admin all or selected warehouse; Manager explicit live assigned warehouse |
| `health`    | Admin / Ops                                   | Bounded system telemetry; no business payload or mutation                 |

Warehouse Staff, legacy/mixed actor scopes and unknown roles are denied. Role and
assignment revocation is rechecked in PostgreSQL rather than trusting the token.
The tenant never comes from request filters. Per-view `warehouseRequiredViews`
also handles actors with multiple roles in the same scope.

Date filters `from`/`to` are inclusive **Vietnam business dates**, maximum 92 days;
the default is 30 dates ending today. SQL uses an exclusive UTC upper bound.
`generatedAt` is the read generation time, not a promise of a historical stock
snapshot. Orders/fees/movements use the period; stock and lot ageing are current.
Amounts/counts are decimal strings; missing measurements are `null`.

Audit uses actor/entity UUID and bounded action/date filters. Technical logs use
actor/warehouse/kind/date filters. Cursor pagination is newest insertion first,
maximum 100 records; search failures produce a typed 503, never empty success.
There are no report export or audit update/delete endpoints in this change.

## Metric definitions and upstream gaps

- Seller order counts use parent orders created in the period. Warehouse filtering
  uses `EXISTS`, so split fulfillment does not duplicate the parent. Daily series
  includes zero days. Current stock separates on-hand, reservations, quarantine,
  expired and unmapped provenance. Physical free stock is not an allocation promise.
- Inventory age uses the lot's first receipt timestamp, with an explicit unknown
  bucket. Stock decrease counts only recorded negative disposal/count adjustments;
  it does not infer loss from sales or a drop between snapshots.
- Warehouse throughput uses confirmed inventory movements. Parcel completion and
  backlog use the created-in-period cohort; elapsed handover hours exclude missing
  or reversed timestamps. **Historical cutoff/calendar deadline evidence is not
  persisted by upstream today. On-time handover SLA is unavailable**, not 100% or
  an invented comparison against the current mutable calendar.
- Carrier delivery rate is delivered / (delivered + failed + returned). Open and
  cancelled parcels are separate; a zero denominator is null. The cohort is active,
  confirmed/completed outbound bookings on production carrier accounts. Sandbox
  and unknown accounts cannot support real-service claims. Carrier/status groups
  cap at 200 and mark partial at that limit.
  When the selected dates and authorized warehouses contain only sandbox bookings
  with known accounts, the API keeps production counts at zero and the rate null
  in `sections`. A separate optional `sandboxPreview` section supplies the same
  metrics and groups for the dashboard's labelled test view. Any production match
  suppresses the preview. Unknown accounts never contribute to either view.
- Service fees sum immutable billable-event accrual exactly once; COD principal,
  deposits, invoice copies and ledger mirrors are not added as revenue. Warehouse
  fee attribution is unavailable where the events do not contain this evidence.
- Freight margins pair each recorded seller price with expected/reconciled cost
  on the same booking. Actual-cost coverage is explicit. Unreconciled records do
  not get a fabricated zero cost. Fees are accrual, not cash receipts.
  `sellerFreight` covers the full priced booking cohort. The additive VND metric
  `reconciledSellerFreight` covers only seller prices paired with a reconciled cost,
  so `reconciledSellerFreight - actualCost = actualMargin` for that same cohort.
  Missing seller prices are excluded from both paired sums; no paired rows yields
  null, while a recorded zero stays zero. Existing totals and field meanings stay
  unchanged.
- Health reads Redis queue metadata and counts waiting/active/delayed/**failed**
  jobs; failed jobs are not labelled a dedicated DLQ. Only expiring live worker
  heartbeats count. Discovery is bounded; Redis errors return unavailable.
  Queue-count probes run concurrently within the existing 100-queue discovery cap;
  a failed probe does not publish a partly collected queue list as complete.
  Historic uptime remains unavailable. A bounded operational projection shows
  dispatch outcomes from the last 24 hours and current failed/retrying outbox work,
  with
  business UUIDs, attempt numbers and recorded retry schedule. Validation rejection,
  timeout, circuit-open and unknown outcomes are distinct. No raw exception text,
  payload or credential is returned. This screen cannot resolve parcels.
  Webhook retry/exhaustion reads are bound to the authorized originating outbox
  event, so Ops cannot see another warehouse's business references. Recorded
  `job_executions` DLQ counts cover the last 24 hours and are explicitly distinct
  from live Redis counts; an absent execution source is unavailable.

UC-148's historical SLA and UC-154's historical uptime/live dedicated-DLQ mapping are
**upstream integration gaps**, not claimed as fully implemented metrics. Consumers
must retain the availability/basis fields when using these results.

## Log privacy and durability

User audit reads the existing `audit_logs` Mongo collection; arbitrary before/after
snapshots are never returned. Only status, activation, version, role/warehouse IDs
and reason are projected, with bounded values and secret/contact masking.
Collection absence or storage failure is distinguishable from no matching records.
A nonempty audit search skips collection metadata. An empty search still checks
collection existence: MongoDB `find()` on a missing collection would otherwise
conceal an unprovisioned audit source as empty success. This preserves the missing
source versus no-matching-records distinction without probing metadata on every
successful read.

Technical telemetry records authenticated controller attempts after guards, from
registered route templates, outcome/category, timing and safe correlation. It
records only a scalar warehouse UUID from path, query or body (in that precedence),
normalized to lowercase on capture and technical-log filtering;
malformed/array/object values stay unscoped. This is the
requested resource of an attempt, not an authorization grant or proof of execution.
All other URL/query/body/headers/IP/response payload data remains excluded.
Requests rejected by authentication/guards are outside this interceptor's evidence.
Report polling is
excluded. Telemetry is best effort, 90-day TTL, and logs an operational gap on
failure; it does not replace canonical transactional audit/outbox. No historical
attempts are backfilled and no missing log proves an operation succeeded.

## Rollout and verification

Migration `20261022120000_role_scoped_reports` adds scoped read authority and report
indexes. It has a five-second lock timeout and is transactional; plan index creation
for the deployed data volume. It has **not** been applied to the project database.
No Prisma model, dependency, environment variable or CI/deployment file is changed.
Existing `MONGO_URL` / `REDIS_URL` configure the optional log/health sources.
Fresh installations must run the existing RLS bootstrap after provisioning request
roles. It binds the same report read policies to roles created after migrations;
it does not grant a worker broader table access.

Run the real-source integration with:

```sh
node scripts/run-report-tests.mjs
```

It creates and removes only its own loopback disposable PostgreSQL, MongoDB and
Redis containers; it does not read a project `.env` or migrate a real database.
The service tests use restricted `orca_app` for report reads; fixture-owner access
is confined to disposable setup. See the test files for seller/warehouse isolation,
revocation, read-only authority, source masking, pagination and real queue counts.

Before committing, also run `npm run check:local`, `db:rls`, and billing-cycle,
payout and order-intake regression suites. Local success is not remote CI evidence.

Local evidence on 22/10/2026: report PostgreSQL/Mongo/Redis integration 16/16
(including the UTC-evening/Vietnam business-date boundary);
API permission/Swagger/privacy tests 600/600; payout 12/12, billing cycles 17/17,
order intake 15/15, and complete migration/RLS replay passed. The complete local
quality gate passed (19 test projects; existing integration skips are not counted
as integration evidence). Frontend typecheck, lint, 1,112 tests and build passed;
the whole frontend formatter still reports 26 files unchanged from develop,
outside this task and intentionally preserved. Task-owned files are formatted.

Frontend uses the same report API in Dashboard, Analytics, Admin Audit and health
pages. Options and data are cleared when identity changes; requests are aborted
on unmount/filter changes. Loading, denied, empty, partial and source-error states
are separate; no hardcoded successful KPI or operational action is supplied.

Follow-up review on 22/10/2026: 38 focused API/service tests and 20 isolated
PostgreSQL/MongoDB/Redis integration tests passed. They cover path/query/body
warehouse metadata without payload leakage, concurrent queue probes and source
failure, audit missing-versus-empty storage and metadata-query avoidance, and
exact reconciled freight pairs including missing prices and warehouse isolation.
No schema, RLS permission or business write flow changes are part of this follow-up.
