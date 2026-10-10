# Sprint 4 — P3 inventory

Scope: taitvde180532, SS-1115 (SS-1117–1120), SS-1121 (SS-1122–1125), SS-1306.
SS-1116 Figma is excluded by explicit user request.
Source: Jira read 08/10/2026; current Report3, UC-45–50, BR-05–11/17–19,
NFR-07/08. SRS approval status has not been independently verified.

## SS-1119 public contract

Import `InventoryFacade` from `@smartchain/inventory`; import `InventoryModule` in the
consumer. Commands always carry seller, warehouse and a durable operation key. Context
comes from the authenticated caller, never request body. A stub rejects with
`INVENTORY.NOT_READY` until the implementation branch is included.

`receive` recognizes verified actual receipt in a RECEIVING/QUARANTINE position.
`move` transfers within one warehouse; confirmed putaway is required before SELLABLE.
`adjust` requires approved physical count evidence. `reserveFefo` returns source lot/bin
and reservation references. `consume` requires confirmed picking evidence. `release`
only releases unpicked holds; order cancellation and carrier verification belong to P4.
No mutation endpoint grants sellers free stock writes.

For a multi-line allocation use `facade.transaction(context, tx => ...)` and pass `tx`
to every `reserveFefo` call. A thrown insufficient-stock error must escape that callback
so all previous holds roll back. Context on a supplied transaction must match its owner.

Branches are stacked on the integrated ORCA code, because main still lacks required
schema/auth dependencies. Each task branch records its dependency; do not merge a child
without its parent. Production migrations are outside this local implementation request.

## SS-1117 movement implementation

Dependency: `feat/SS-1119-inventory-facade-contract` (fdff18b), integrated ORCA base 0311892.
`receive` uses reviewed actual quantities, keeps receiving stock non-sellable, and requires a
separate quarantine bin for mixed receipts. Inbound shelf life uses the warehouse local date.
`move` only transfers unreserved units within one warehouse; sellable putaway requires a completed
physical task and cannot post that evidence twice. `adjust` requires approved count evidence,
the unchanged snapshot and an observed balance at least as large as existing holds.

Each operation stores a request hash and immutable replay result. Same key/different payload is
a conflict; balance, source-linked ledger, operation result and outbox commit or roll back together.
Callers must use `inventory.update`; a supplied transaction is checked against the actor/action.
Tests run against a disposable PostgreSQL 16 database through restricted `app_user`, not owner.

## SS-1118 lot/bin and immutable ledger

Dependency: SS-1117 (34d378e). GET `/api/v1/inventory/positions` implements UC-46 for
Seller Owner, Seller Staff and assigned Warehouse Manager. GET `/api/v1/inventory/ledger`
implements UC-47 for Seller Owner, assigned Ops Dispatcher and Warehouse Manager.
Platform readers must select an assigned warehouse; sellers derive scope from authenticated
identity. Both read models allowlist operational fields and support cursor pagination and filters.
The frontend branch `feat/SS-1118-lot-bin-inventory-ui` (a177ecb) consumes these endpoints.
Tests cover HTTP roles/validation/envelopes/Swagger and restricted PostgreSQL cross-seller isolation.

## SS-1122 atomic allocation

Dependency: SS-1118 BE (4737fb1). Allocation holds mapped SELLABLE positions only; SKU,
warehouse, bin and storage zone must be active, and blocked/expired/short shelf-life lots
are excluded. Outbound eligibility uses the warehouse local date and SKU minimum (default 30 days).
FEFO ties use first receipt, lot UUID, stock UUID; non-expiry SKUs use FIFO.
Bins lock in UUID order before ordered stock locks; SKU/lot metadata share locks protect
eligibility against concurrent changes. The metadata lock policy denies actual metadata writes.
Lock timeout is 3 seconds. The full line is planned before any counter change, and a caller-owned
transaction rolls back all lines on shortage. Source allocation, 30-minute reservation, immutable
RESERVE ledger, durable replay and outbox are atomic. This primitive does not implement P4 routing
or change order status; P4 must supply validated mapped parcel lines and authorization.

## SS-1123 pick, cancellation primitive and TTL

Dependency: SS-1122 (7879cbe). `consume` requires an assigned reservation and immutable pick
confirmation matching its source and authenticated picker. It reduces on-hand and reserved balances,
increments picked/consumed counters and posts PICK evidence atomically, once per confirmation.
Cancellation releases only remaining unpicked units after P4 marks the parcel CANCELLED; picked
stock still requires the separate physical putback workflow owned by P4.

Worker imports `InventoryWorkerModule`, schedules `q.reservation.sweep` every minute with retry,
and scans at most 100 due unassigned ACTIVE holds per run. PICK_ASSIGNED or partially consumed holds
never expire. Discovery and each write use distinct SYSTEM scopes through `WORKER_DATABASE_URL`;
the write scope binds job ID to the exact reservation and seller/warehouse. RLS plus write guards
deny API-role SYSTEM writes, unrelated fields, unknown jobs and foreign sellers. No n8n DB writes.
Integration requires `INVENTORY_TEST_WORKER_URL` for a loopback disposable `_test` database.

## SS-1124 reproducible contention demo

Dependency: SS-1123 (871945c). The `SS-1124 demo` integration case builds 100 distinct mapped
parcel lines against one mapped eligible unit, then concurrently calls the actual facade through
restricted app-user connections (pool limit 10). It requires exactly one successful hold and 99
`INVENTORY.INSUFFICIENT_STOCK` outcomes, final balances 1/1/0 and exactly one reservation,
RESERVE ledger and operation record. Output is a synthetic JSON summary with no customer data.
Each logical request retries only retryable `INVENTORY.CONTENTION` with the same operation key,
up to four attempts. The pool is explicitly capped at 10 on every runner. Final business outcomes
still require one winner and 99 insufficient-stock errors; unexpected errors or exhausted retries fail.
Set the three `INVENTORY_TEST_*_URL` values for a migrated disposable PostgreSQL database and run
`npm exec nx -- run inventory:integration`. This is a facade/DB contention demo, not an HTTP load test.

## SS-1306 eligibility acceptance

Dependency: SS-1124 (c66b8d7). Production selection uses the tested calendar-day eligibility predicate
on locked candidates, then stable FEFO/FIFO. Entered expiry may use SKU shelf-life duration when
manufacturing date is unavailable (BR-05); exactly 50% inbound shelf life is accepted, below it stays
quarantined. Missing expiry/duration is rejected. A real PostgreSQL case covers 29/30-day outbound
boundaries across warehouse midnight, receipt-time ties, near-expiry, quarantine, recall and expiry.
The deterministic property case compares the actual production selector against an independent
individual-unit oracle for 10,000 random orders (SRS NFR-08) and more than 10,000 generated lots
(Jira SS-1306). Separate real DB tests prove atomicity and the 100-request last-unit invariant.

## SS-1120 movement acceptance and evidence locking

Dependency: SS-1306 and SS-1118 seed-ID compatibility (cfae8cb). Restricted PostgreSQL cases
cover mixed actual receipt, quarantine below the default 50% inbound boundary, entered expiry,
missing expiry recheck, physical putaway, approved count, duplicate evidence, stale snapshot and
count below held quantity. Putaway uses the schema's INBOUND receiving-record provenance plus
the RECEIVE ledger/source bin, rather than the RELOCATION-only `sourceStockId` field.
Receipt/task/count evidence permits dependency row locks under inventory action, with triggers
denying edits through that action; count also share-locks its parent approval. The receipt SQL
guard accepts directly entered expiry with a configured duration (BR-05) while still rejecting
accepted quantities below shelf-life eligibility: QC must classify those units as quarantine.

## SS-1125 reservation acceptance

Dependency: SS-1120 (718a9e4). Tests exercise the real BullMQ scheduler and processor against
disposable loopback Redis (`INVENTORY_TEST_REDIS_PORT=16379`) and restricted worker PostgreSQL,
including rejection of unknown jobs without retry. Assignment/TTL races preserve either the assigned
hold or one expiry effect; no-op TTL attempts do not persist a replay record that could block a later
expiry. A held bin proves the 3-second lock timeout returns retryable `INVENTORY.CONTENTION`, rolls
back every effect, and can retry with the original key. Cancellation, pick evidence and caller-owned
transaction context have explicit negative cases. Receive and putaway share-lock SKU/lot metadata.
Prisma relations are aligned with the already-existing operation-record migration foreign keys.
The reusable CI job supplies the restricted worker URL and dedicated Redis port. Its provisioning
script enables worker login only on the disposable loopback `smartchain_test` database and retains
the migration-defined worker grants and RLS.

## Verification and branch handoff

SS-1118 platform projection fix depends on SS-1125 (9d1937b). The controller validates
query warehouse IDs through `orcaDatabaseContext` using only inventory-granted roles.
A SELECT-only SKU dependency policy covers stock/ledger in the selected warehouse with
a live assignment; platform readers do not need a seller ID. Restricted DB tests cover
Manager and Dispatcher, an unassigned Manager/Admin union, revoked assignment, unstocked
SKU denial and unchanged metadata write denial. Existing tenant write policies are unchanged.

- Full BE gate: `npm run check:local` (19 projects); FE: typecheck, lint, format, 153 tests and build.
- Combined inventory unit/integration run: 81 passed, one existing warehouse-downtime case skipped
  because it requires its separate legacy fixture database (`ORCA_DB_TEST_*_URL`). All new Sprint 4
  cases ran. Inventory coverage: statements 91.42%, branches 79.34%, functions 99.11%, lines 91.33%;
  facade lines 85.55%, branches 82.37%.
- Migration fresh/upgrade replay and existing SQL RLS/provenance/concurrency checks run only on
  disposable PostgreSQL 16. Application and worker behavior uses restricted logins; owner is fixture setup.
- Chrome fpt.edu.vn visual QA uses a loopback-only synthetic authentication harness with the actual
  controllers, read services, validation, serialization and PostgreSQL RLS. Owner lot/quarantine filtering,
  Ledger and platform warehouse selection are checked. HTTP tests separately cover all seven real role
  contracts. This is not production authentication/deployment evidence.

Task branches are stacked, not independent cherry-picks. Use the aggregate story branches after
including their base ORCA dependencies; main does not yet contain that integrated base.

| Task    | BE branch                                                                                                             | FE branch                           |
| ------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| SS-1115 | `feat/SS-1115-inventory-facade` (aggregate)                                                                           | SS-1118 below                       |
| SS-1117 | `feat/SS-1117-inventory-movements`                                                                                    | —                                   |
| SS-1118 | `feat/SS-1118-inventory-detail-api`, `fix/SS-1118-seed-id-compatibility`, `fix/SS-1118-platform-inventory-projection` | `feat/SS-1118-lot-bin-inventory-ui` |
| SS-1119 | `feat/SS-1119-inventory-facade-contract`                                                                              | —                                   |
| SS-1120 | `fix/SS-1120-movement-evidence-locks`                                                                                 | —                                   |
| SS-1121 | `feat/SS-1121-fefo-reservations` (aggregate)                                                                          | —                                   |
| SS-1122 | `feat/SS-1122-atomic-fefo`                                                                                            | —                                   |
| SS-1123 | `feat/SS-1123-reservation-lifecycle`                                                                                  | —                                   |
| SS-1124 | `test/SS-1124-contention-demo`                                                                                        | —                                   |
| SS-1125 | `fix/SS-1125-reservation-acceptance`                                                                                  | —                                   |
| SS-1306 | `feat/SS-1306-inventory-eligibility`                                                                                  | —                                   |

SS-1116 is excluded. Peer review by another owner remains required before accepting Jira Done.
P2 owns receipt/QC/putaway orchestration; P4 SS-1179 owns routing/allocation orchestration and the
later pick/cancel workflows. These branches provide the P3 port/effects and standalone acceptance
evidence; they do not assert that those external consumers or the full ASN-to-pick flow are complete.
