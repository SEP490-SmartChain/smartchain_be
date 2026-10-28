# SS-1305 — Warehouse calendar, cutoff and downtime

Extends the assigned-Manager warehouse operations in SS-1057 (FU-17/FU-19,
UC-19/UC-25) and supplies the BR-14/BR-21 calendar facts used by allocation and
SLA consumers. Existing orders, waves, stock and bin labels are retained when the
calendar changes. Operations can review outstanding work through the existing
directory/downtime panel; rescheduling remains an explicit authorized workflow.

## Public contract

- `GET /api/v1/warehouses/{id}/calendar?at=<UTC instant>` uses `warehouse.read`.
  The optional instant defaults to the server clock. Live role/warehouse scope is
  rechecked in PostgreSQL; inaccessible warehouses return 404.
- `PATCH /api/v1/warehouses/{id}/calendar` uses `warehouse.update`. Only an assigned
  Warehouse Manager may update `{workingDays, closedDates, expectedVersion}`.
  Admin and Ops have read access without calendar write access. A stale revision
  returns `WAREHOUSE.STALE` (409), without overwriting a concurrent edit/downtime.
- Working days are unique ISO weekdays (Monday 1 through Sunday 7), at least one.
  Closed dates are unique real local dates in `YYYY-MM-DD`, maximum 366. Empty
  `closedDates` clears the exceptions. Existing warehouses default to all seven
  working days and no exceptions, preserving their previously configured hours.
- Hours, cutoff and daily capacity remain editable through the existing operating
  metadata endpoint. Dates and minutes use `Asia/Ho_Chi_Minh`; downtime uses UTC
  instants, with inclusive start and exclusive end.

The calendar response includes configuration/version, `checkedAt`, `localDate`,
`localMinute`, `capacityUsed`, `capacityRemaining`, and three separate decisions:

| Decision                  | Meaning                                                            |
| ------------------------- | ------------------------------------------------------------------ |
| `intakeEligible`          | Active, working day, within `[opening, closing)`, outside downtime |
| `allocationEligible`      | Intake conditions plus available daily processing capacity         |
| `sameDayHandoverEligible` | Allocation conditions plus strictly before cutoff                  |

Reasons are `INACTIVE`, `CLOSED_DAY`, `OUTSIDE_HOURS`, `DOWNTIME`,
`CAPACITY_REACHED` and `AFTER_CUTOFF`. After-cutoff work can remain eligible for
allocation; the response never promises same-day handover for it. P5 owns target
date/alert orchestration and P4 owns ranking/retry, using these calendar facts
and the existing downtime endpoint. A historical/future query evaluates that
instant against the **current configuration**, not a versioned historical SLA
snapshot or a forecast of future order volume.

Daily processing capacity counts non-cancelled fulfillment children created on
the queried warehouse-local date, one child per slot. Cancellation releases its
slot. This is distinct from bin volume/weight and receiving-storage capacity;
ASN declarations do not consume fulfillment slots or create SELLABLE stock.

## Transactions and data boundaries

`orca_warehouse_calendar` is an authorized aggregate read model, returning only
calendar facts/counts. Its private SECURITY DEFINER implementation has PUBLIC
execution revoked and is never granted to application roles. The wrapper checks
live `warehouse.read` authorization. Bootstrap grants only the scoped wrappers
to `app_user` and the restricted CI role `orca_app`, including when the
roles are provisioned after migrations.

New fulfillment/reservation writes and reservation-quantity increases lock the
warehouse row and recheck calendar eligibility. New fulfillment children also
recheck capacity after the lock using a fresh statement snapshot, preventing
two concurrent transactions from consuming the last slot. Calendar edits,
downtime and status changes serialize on that same warehouse row. Established
work is retained for inspection and explicit rescheduling.

The allocation worker's scoped `orca_allocation_warehouse_eligible` boolean now
delegates to the same private calendar facts as the fulfillment write guard.
Migration `20261027090000_allocation_calendar_eligibility` closes an operating-hours
gap: the earlier worker predicate could choose a warehouse outside opening hours,
then fail when inserting its child instead of considering another warehouse or
leaving BACKORDER. The replacement preserves its worker/job/seller gate and
existing EXECUTE grants; callers gain no access to private calendar aggregates.
After cutoff, allocation remains eligible during opening hours while same-day
handover is false. Migration must precede acceptance of the corrected behavior.

ASN create, draft arrival changes and submission recheck eligibility inside the
transaction. A provided arrival slot must be within operating hours on a working
day outside downtime. An ASN without an arrival slot can be drafted outside
opening hours, but the current day must be working and outside downtime. A
committed identical create/submit retry is returned before revalidation;
cancellation remains possible after downtime begins. Conflicts use
`INBOUND.ASN_WAREHOUSE_UNAVAILABLE`, translated in English/Vietnamese.

The new migration is tested only on disposable PostgreSQL. It has not been
applied to the project database. It does not implement P4 allocation or P5 SLA
alerts, authorize downtime overrides, or alter bin-label identities.

## Verification

Restricted PostgreSQL tests cover Vietnam-date boundaries, opening/closing and
cutoff, invalid/duplicate dates, overlapping downtime, concurrent edits, revoked
assignments, private-helper denial, last-slot concurrency and cancellation.
ASN integration verifies unavailable slots, submission revalidation and retained
idempotent retries. HTTP tests verify query/DTO contracts and denied roles.
Frontend tests verify parsing, date forms, identity-free requests, stale edits
and production build; browser checks exercise the Manager form against the real
local API. Inventory regression fixtures explicitly use a full-day warehouse
so their physical-effects assertions are independent of the wall-clock hour.

Cross-package regression in `apps/api/src/app/orders/allocation.integration.spec.ts`
exercises the real worker, restricted PostgreSQL and InventoryFacade. It compares
the worker/public calendar at opening, cutoff and closing boundaries; denies an
unbound job and direct private-helper reads; checks BACKORDER without holds for
closed hours/days, non-working days and downtime; and selects an open alternate
warehouse without duplicating holds on retry. Later calendar edits preserve the
committed parcel and reservations. See [acceptance record](SS-1304-1305-ACCEPTANCE-20261027.md).

CI explicitly sets `ORCA_DISPOSABLE_DB=1` for its job-owned PostgreSQL service,
preserving the ASN suite's safety gate. Release-reservation fixtures retain legacy
stock positions but arrange their new fulfillment children in full-day platform
warehouses; their isolation, ledger, outbox and race assertions remain unchanged.
