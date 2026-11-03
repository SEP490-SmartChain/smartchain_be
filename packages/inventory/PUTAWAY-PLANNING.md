# SS-1077 — queued inbound putaway planning

RP3 FU-22 / UC-42 and BR-03/04/11 govern this workflow. Jira's Appendix C reference
does not override the current baseline: compatible seller bins, preference for
matching SKU/lot, exact capacity and no SELLABLE stock before physical confirmation.

The existing worker registers `q.inbound.putaway` with a durable minute scheduler,
five exponential retries and bounded completed/failed retention. The job accepts
only `plan` with an empty payload. It discovers up to 100 reviewed, actually
recognized accepted records from persisted state. A cursor advances across capacity
exceptions and wraps after reaching the end; restart safely repeats discovery.
No external API permits callers to run this internal job using arbitrary IDs.

Each generation uses the separate restricted worker login, job `inbound_putaway`,
action `execution.create`, and the persisted record/seller identity. Database
predicates derive the warehouse from that exact physical record. Count, Manager
approval, reviewed receipt, eligible lot and an actual RECEIVE source are required.
Unrecognized declarations, rejection, quarantine, recalled/expired lots and inactive
warehouses do not create storage tasks. The queue never consumes or changes the
existing inventory receive event.

Under deterministic record/bin/source locks, the planner counts immutable accepted
source units less non-cancelled tasks. It excludes another seller's occupancy,
inactive bins/zones and non-storage zones. Candidate capacity subtracts physical
weight/volume and open task reservations using PostgreSQL numeric and Prisma Decimal;
no physical snapshot or money is rounded through JavaScript floats. It prefers
matching SKU/lot, matching SKU, same-seller and empty bins with stable code/ID ties.
A whole compatible bin is selected before splitting; a split exactly conserves
accepted units. Insufficient capacity creates no partial tasks or occupancy claims.

Successful generation atomically creates unassigned OPEN tasks, same-seller
occupancy and one `inbound.putaway_planned` outbox intent. A capacity exception is
retained once per record as `inbound.putaway_capacity_required`; a later scheduler
run can plan it after capacity becomes available. These intents do not claim
notification/webhook delivery. No stock balance, count/QC/photo, Manager decision,
physical ledger, receipt/ASN status or SELLABLE state changes during planning.

Policy migration `20261012210000_inbound_putaway_planning` preserves existing
P3/return/putback contracts. New source, quantity, reservation and completed-evidence
constraints govern the `putaway-plan:` workflow namespace. The worker can insert
only scoped OPEN/unassigned tasks and minimal planning events. Row-lock grants do
not permit evidence, stock or layout edits; occupancy claims must commit with an
OPEN physical task. API login impersonation, contaminated/mismatched scope and
unrelated stock, identity or event writes are denied. Private SECURITY DEFINER
helpers only resolve boolean physical evidence for policies/constraints; they do
not grant a generic stock mutation API or execute warehouse work as a fake user.

Prisma schema, public P3 facade, dependencies and environment variables are unchanged.
Apply the migration through the normal reviewed deployment process; verification
uses disposable databases only. Staff task assignment/scan confirmation and UC-44
relocation are separate SS-1078/follow-up work. SS-1076 and full demo/UAT are not
complete merely because this planner passes tests.
