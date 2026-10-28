# Allocation calendar consistency

The allocation warehouse precheck now uses the same calendar facts as the
fulfillment insert guard. Previously it checked working days and capacity but
omitted operating hours, allowing a plan that failed repeatedly at insertion.

Migration: `20261025020000_allocation_calendar_consistency`. Existing migrations,
warehouse calendars, inventory and queue history are preserved. The helper still
requires the restricted `orca_worker_app` allocation context; API principals do
not receive execute access. Opening is inclusive and closing is exclusive.

Regression: `packages/db/prisma/tests/allocation-calendar-consistency.sql`.
Run on a disposable database with the real worker login, an existing fixture
order and `SYSTEM / order_allocation / inventory.update` context. Bind that order
through `app.job_id` and its seller through `app.current_tenant`. Set
`app.warehouse` to the fixture warehouse. The warehouse must be active, operate
08:00–23:59 every day, have spare capacity and no current closure or blackout.
The regression checks both hour boundaries, null time, wrong action and API
execute denial. The pre-fix helper fails the before-opening regression.

Local UAT may configure its explicitly designated QA warehouse to 00:00–24:00
for overnight testing. This is fixture configuration, not a default calendar
change or an exemption from the allocation/inventory guards. A failed order
must be retried through a guarded operational recovery with status history and
an atomic outbox event; do not mark it allocated manually or unlock count-held
stock to make a test pass.
