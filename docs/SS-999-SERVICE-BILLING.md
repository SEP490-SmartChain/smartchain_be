# SS-999 service tariffs and idempotent billing

Source: ORCA Task List S14 (Task row 16), Report 3 §3.47 UC-117/120,
UC-09, BR-34/35/36/43/50/51. S16 owns complete settlements/debt and S17
owns daily snapshot scheduling and monthly invoices.

## Public tariff API

Admin and Accountant use `/api/v1/commercial/service-tariffs`:

- `GET ?cursor=<uuid>&limit=20`: standard success envelope, `data` array and
  `meta.pagination`. Maximum 100 versions per page.
- `POST`: create a DRAFT, with code, versionNo, effectiveFrom, nullable
  effectiveTo, lines and audit reason.
- `PUT /:id`: edit DRAFT content; include expectedUpdatedAt and reason.
- `POST /:id/publish`: expectedUpdatedAt and reason. No overlapping published
  windows for the same code; half-open quantity bands must be contiguous.
- `POST /:id/close`: expectedUpdatedAt, reason and a future effectiveTo.
  Published content stays immutable; the DB rejects excluding recorded events.

`service_tariff.*` is restricted to the service tariff tables. It does not
grant Accountant plan/agreement publication or seller finance mutations.
Service tariffs have a separate scope from carrier purchase/seller freight.
Tariff changes produce platform audit outbox evidence with actor/reason and
before/after snapshots. No seller or warehouse role receives these endpoints.

## Internal recording contract

`@orca/shared` exports `ServiceBillingPort`; `@orca/billing` exports its
`BillingFacade` implementation. `BillingWorkerModule` binds the port and runs
the durable outbox consumer. Feature packages use the shared port, with
bindings at the composition root; do not import billing across forbidden Nx
edges. The unrelated orders `canAcceptOrder()` stub is unchanged.

The internal command is:

```ts
await billing.record({ tenantId, type, qty, refType, refId }, { sourceEventId });
```

Quantity is an exact decimal string with at most six fractional digits;
non-storage services use whole counts. The trusted producing worker commits
its business effect and outbox intent together. The producer must validate
the original physical/business evidence; this is not a public mutation API.
Human API database actors cannot insert billing intents, even if their source
operation may emit ordinary notifications. Existing producer job RLS must
explicitly permit its source operation and outbox insert. This feature does
not give a new worker job blanket producer permissions.

The intent uses ownerScope TENANT, schemaVersion 1, type
`billing.service_requested`, aggregateType `service_usage`, aggregateId refId.
Its payload conforms to `ServiceBillingIntentPayload`:

```json
{
  "tenantId": "<authenticated seller UUID>",
  "type": "PICK_PACK_ORDER",
  "qty": "1",
  "refType": "ORDER",
  "refId": "<parent order UUID>",
  "contractId": "<source contract UUID>",
  "eventAt": "2026-10-17T00:00:00.000Z",
  "orderKind": "SALES"
}
```

Never populate tenant, original event time, quantities or contract authority
from arbitrary request fields. No prices are accepted from the source. The
worker uses the contract's assigned historical tariff and the plan effective
at eventAt, retaining contract/plan/version/source and calculation snapshots.
Changing the latest catalog cannot reprice a committed event or its replay.

## Metering and durable effects

- Canonical key: seller + fee type + ref ID; server-owned
  `service-included-v1` and `service-charge-v1` components split the effect.
  Caller-selected component keys are not accepted.
  Changing refType under that key is a conflicting replay, not a new charge.
- An immutable payload hash detects conflicting replays. Identical duplicate
  deliveries return prior event IDs and amount. Different source delivery IDs
  cannot multiply the same logical effect.
- A transaction advisory lock per seller serializes metering and deduplication.
  Source completion, usage, billable components and OPERATING fee debit commit
  together. Failure rolls back all financial effects.
- Included work has unit price and amount 0, with explicit metering evidence.
  Only positive charges create a negative FEE ledger entry; DEPOSIT is untouched.
- Business timezone is Asia/Ho_Chi_Minh. Parent order/carton counters use
  calendar months; storage volume allowance uses seller/date across warehouses.
  Contract and plan-change date-only boundaries use that local business date;
  timestamp-based tariff windows still use the original event instant.
- SALES pick/pack requires one ORDER reference and qty 1. The owning packing
  workflow emits one intent for the parent, not one per split parcel.
  WITHDRAWAL is chargeable and never consumes the SALES allowance.
- Plan `includedServices.inboundCartonAllowance` must be a configured integer
  string. Missing allowance fails explicitly; ASN declared cartonCount or SKU
  unit counts are not substituted for physically confirmed cartons.
- Decimal pricing uses [lower, upper) tiers based on chargeable operation
  quantity; fractional amounts round upward to whole VND. Published rounding
  policies must explicitly use version 1 / CEIL_VND.
- Approved corrections use separate ADJUST/reversal flows, never updates to
  billable evidence or posted ledger. SUSPENDED does not block billing for
  already accepted work.

Demo rates are configured, not hardcoded in the pricing engine: 8,000 VND per
excess parent order, 20,000 per excess physical carton, 5,000 per inspected
returned parcel. Storage/combo/material prices require explicit configured
rates. The illustrative 13,000 return freight belongs to the freight tariff,
separate from return inspection. Existing dispatch FREIGHT events and their
keys remain unchanged; do not post them again through this service facade.

## Delivery boundary

SS-999 releases the facade, consumer and service tariff API/UI. Receiving,
packing, returns and daily snapshot owners must emit their validated source
intents as those workflows are integrated. Receiving still needs confirmed
carton evidence; no billing is fabricated from the current declared ASN
cartonCount. No historical usage or existing freight event is backfilled.
Do not mark those downstream business tasks complete from SS-999 alone.

Consumers poll pending intents independently of n8n. Transient failures use
bounded exponential retry with deterministic jitter. Domain-invalid or
exhausted intents remain FAILED with a sanitized error code for intervention.
Replaying financial effects remains idempotent even after delivery retries.

## Migration and verification

Apply the additive `20261017100000_service_billing` migration through normal
reviewed rollout before using the new worker. It adds service_usage_meters,
scoped RLS, source immutability/admission and tariff integrity guards. No DB
project migration is run as part of development. Prisma generate is local.

Run the dedicated isolated test runner:

```sh
node scripts/run-service-billing-tests.mjs
# Optional coverage for the three new critical services:
BILLING_TEST_COVERAGE=1 node scripts/run-service-billing-tests.mjs
```

It creates a memory-limited PostgreSQL 16 container on a random loopback port,
applies migration history and synthetic fixtures, provisions restricted app
and worker roles, runs SS-999 integration tests and deletes the container.
It never uses a project DATABASE_URL. Docker is required.

Unit/API verification uses billing:test and api:test via Nx, plus the normal
`npm run check:local` before each commit. FE uses its TypeScript, lint,
format, test and build gates. The seven-role tariff boundary, exact money,
quota contention, replay/conflict, immutable pricing, rollback and DB-role
isolation are acceptance cases. A skipped integration suite is not evidence.

On 2026-10-17 the isolated runner passed 13 PostgreSQL integration cases,
including the worker discovery path and tariff draft/revision/publication/closure
audit. Its coverage scope is exactly BillingFacade, ServiceTariffService and
ServiceBillingOutboxService: 83.82% lines (171/204), 76.11% branches (153/201).
This is not a coverage claim for the entire existing billing package or for
downstream receiving/packing/returns producers. HTML evidence is generated at
`coverage/packages/billing/index.html` by the optional coverage command.
