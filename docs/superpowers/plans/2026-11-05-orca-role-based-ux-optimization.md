# ORCA Role-Based Workflow Optimization Plan

> Implementation follows the repository's test-first workflow. Execute one milestone at a time, review the milestone against its user outcome, then continue. Do not merge or deploy without the repository's normal PR and release checks.

**Goal:** Reduce avoidable waiting, context switching, uncertainty and cross-role handoffs for each ORCA role while preserving stock, financial, tenant and warehouse controls.

**Architecture:** Keep the current React/Vite frontend, NestJS/Nx modular monolith, PostgreSQL/RLS, and queue/outbox. Deliver trustworthy read models and recovery first, then warehouse capacity-aware batching, then role-specific navigation and operational visibility. Add a UI action only when the API, permission and durable state transitions needed to honor it exist.

**Tech Stack:** TypeScript, React, NestJS, PostgreSQL/Prisma, RLS, Zod, Node test runner, Jest, Nx.

**Design and evidence:** [User-flow audit](../../../../docs/orca-user-flow-audit-20261105.md); [outbound design](../specs/2026-11-05-orca-outbound-capacity-design.md); [outbound implementation checkpoint](./2026-11-05-orca-outbound-implementation.md); [competitor workflow research](../../orca-competitor-workflow-research-20261105.md).

## User outcomes

| Role              | Main job                                                              | Expected improvement                                                                                                               |
| ----------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Seller Owner      | Know which orders are blocked and whether the seller or ORCA must act | Order/parcel timeline, actionable import errors, accurate links from fees and fulfillment status                                   |
| Seller Staff      | Answer customer progress questions                                    | Refreshable, readable order-to-shipment timeline with no financial or mutation access                                              |
| Warehouse Staff   | Pick, pack and hand over the correct physical parcel                  | Scan-first task flow, explicit destination, recoverable commands, clear next task and no cross-parcel mixups                       |
| Warehouse Manager | Keep work moving without overloading people or stations               | Eligibility/backlog reasons, capacity-aware bounded waves, assignment/WIP and exception visibility                                 |
| Ops Dispatcher    | Resolve carrier failures safely                                       | Scoped exception queue, safe next action, ownership, age, audit trail and bounded label retries                                    |
| ORCA Admin        | Find shared configuration failures                                    | Read-only readiness and cross-tenant operational indicators without bypassing seller scope                                         |
| ORCA Accountant   | Trace money/evidence to the physical fulfillment event                | Read-only business references between settlement/COD evidence, shipment and order; never infer cash collection from delivery state |

The user-reported “one order at a time” experience is the only directly observed feedback so far. The rest of the table is a task-based hypothesis from the code audit; validate it with role users before broad UI changes.

## Constraints and guardrails

- Keep seven-role capability policy, tenant/warehouse scope, RLS and least privilege authoritative on the server.
- Keep pick waves capped at 50 parcels and 500 pick lines. Never create or reserve one wave for all 1,000 waiting orders.
- Do not enable multi-order tote/cart scanning until the database and API represent tote identity, parcel mapping, active claims, fenced confirmations and physical reassignment.
- Preserve FEFO, lot provenance, split-parcel identity, reservation expiry, immutable evidence and confirmed carrier bookings.
- An uncertain command reuses the same operation ID and exact payload. UNKNOWN carrier booking is verified before any create retry; label-only failure never creates a second waybill.
- Do not add fake success, unsupported role grants, unscoped update rights, or new dependencies/microservices.
- No hard throughput promise until a baseline and measured pilot exist. No production data or live carrier account in synthetic tests.

## Milestones and tasks

### Milestone 0 — Validate the jobs and establish a baseline

**Deliverable:** An agreed task map and baseline for each role before treating inferred pain points as facts.

**Files:** `docs/orca-user-flow-audit-20261105.md`; add a dated pilot note under `docs/` after observation.

- [ ] Walk one real task with each available role: create/import and track order; pick/pack/handover; resolve dispatch error; review configuration; reconcile carrier settlement/COD.
- [ ] Record role, starting page, intended outcome, each navigation/context switch, scan/action count, wait time, error, recovery path and cross-role handoff. Record no customer PII.
- [ ] Measure queue age and handling time separately for pick, pack, label and handover; capture p50/p95, WIP by stage, timeout retry rate, scan correction rate, and exception age.
- [ ] Verify the role/action matrix against current FE route guards, backend use-case policy and RLS. Do not use the legacy report as policy authority.
- [ ] Mark each audit item as reproduced defect, observed usability issue, or unverified hypothesis; attach an owner and acceptance measure.

**Exit:** Every selected change maps to a reproduced user task or a clearly labeled pilot hypothesis; baseline metrics can be collected without widening role visibility.

### Milestone 1 — Warehouse Staff: reliable task continuity

**Status:** Partially delivered by the outbound implementation checkpoint. Complete the remaining recovery and real-device verification before expanding the workflow.

**Files:** `smartchain_fe/src/features/orders/components/PickingWorkspace.tsx`, `PackingWorkspace.tsx`, `HandoverWorkspace.tsx`; `smartchain_fe/src/features/orders/lib/fulfillmentPending.ts`; `smartchain_fe/src/features/orders/api/pickingApi.ts`, `packingApi.ts`; corresponding `tests/fulfillment-*.test.mjs`, `tests/picking-retry-regression.test.mjs`, `tests/packing-user-review.test.mjs`, `tests/handover-user-review.test.mjs`.

- [ ] Add component-level recovery tests for refresh, task switch, warehouse switch, session expiry and actor change for pick, pack and manifest operations. Assert a replay never crosses actor or warehouse scope.
- [ ] For stale version/409 and definite validation rejection, retain user-entered measurements and show the server's current state plus a correction path; never resend a modified payload with the previous operation ID.
- [x] Show a persistent task identity (order, parcel, wave, bin/lot and next action) on scan and recovery screens, with text plus optional sound feedback; do not rely on color alone. **Partial:** order/parcel, wave, bin and lot now remain visible in the pick list; next-action continuity, recovery screen and real scanner feedback still need pilot verification.
- [ ] After partial pick, keep the remaining quantity and next valid scan target visible. Ensure repeated scan/retry cannot double-post stock effects.
- [ ] Verify scan keyboard, camera/scanner, supported browser printing, label selection and warehouse device behavior in a supervised pilot; synthetic tests are not device acceptance.

**Exit:** A worker can recover an uncertain action after reload and continue the correct physical task without duplicate effects or losing unsaved non-sensitive measurements.

### Milestone 2 — Warehouse Manager: bounded backlog and multi-order work

**Deliverable:** Several users can work separate bounded waves in parallel; a single picker can cluster parcels into a cart only after server-owned tote controls exist.

**Files:** `smartchain_be/packages/allocation/src/lib/services/picking.service.ts`, picking DTO/controller/API schemas and allocation integration tests; Prisma schema plus additive migration and role grants only if tote/claim contracts are approved; `smartchain_fe/src/features/orders/components/PickingWorkspace.tsx`; `smartchain_fe/tests/packing-queue.test.mjs` and new planner/role integration tests.

- [x] Add a read-only, warehouse-scoped backlog page (100 unassigned allocated pick lines) with ready vs reservation-required status. Assert the projection creates no reservation or assignment. **Partial:** this first increment reports page-scoped line totals only; order/parcel totals and hold, expiry, shortage, and configuration reason rollups still need an authoritative broader projection.
- [x] Add manager capacity preview and requested cart slots. Server clamps requests to 50 parcels and enforces the 500-line ceiling; preview scans up to 1,000 oldest candidates and warns when capped. **Partial:** warehouse-level configured capacity and a selectable priority rule are not wired yet.
- [x] Preserve stable selection order: cutoff eligibility, then oldest eligible parcel, then stable ID. Do not alter existing lot allocation/FEFO to make a prettier route.
- [ ] Before multi-order scan is enabled, add server-owned tote/slot identity, parcel-to-tote mapping, live assignment check and fenced/atomic confirm. Reject wrong tote, wrong parcel, stale claim and duplicate confirmation without inventory effects.
- [ ] Add reassignment/handover rules: only unconfirmed work may be reassigned by an authorized manager; already picked physical goods require an auditable physical handover. Expired reservations and removed assignments must invalidate claims immediately.
- [ ] Test 1,000 synthetic orders with split parcels, multiple lots/bins, holds, backorders, cancellations and expiries. Verify bounded paginated output, no bulk reservation write, concurrent wave creation, two pickers racing the same parcel, and zero duplicate pick effects using disposable PostgreSQL/RLS roles.
- [ ] Pilot cart sizes (20 slots is a starting hypothesis from the audit), observe travel and scan errors, and adjust per warehouse only from measured capacity. Never display 20 as a guaranteed optimum.

**Exit:** Multiple bounded waves run concurrently; the 1,000-order fixture drains through pages/waves without unbounded assignment; tote mismatch and competing claims are rejected server-side. If physical identity or scoped grants are not viable, keep cluster picking disabled and ship the paginated backlog/parallel-wave UX only.

### Milestone 3 — Ops Dispatcher: recoverable carrier exceptions

**Status:** Scoped exception queue and bounded label-only retry are implemented. Database/RLS replay and carrier-facing acceptance remain unverified.

**Files:** `smartchain_be/packages/dispatch/src/lib/services/dispatch.service.ts`, dispatch repository/schema/migration, `smartchain_be/apps/api/src/app/shipments/` controller/DTO/policy and integration tests; `smartchain_fe/src/features/shipments/components/ShipmentManager.tsx`, `src/features/shipments/lib/dispatchFailureGuidance.ts`, `src/features/orders/api/operationsExceptionApi.ts`, and shipment/dispatch tests.

- [x] Define scoped API contracts for the exception list, assignment and label-only recovery action; unknown actions deny by default. **Partial:** this reuses the SLA queue projection and does not yet include exception detail or an optimistic version field.
- [x] Implement a label-only attempt counter/backoff separate from booking/verification counters; after five attempts, open one exception episode. Label success resolves only its matching episode; renewed exhaustion reopens the same episode for the assigned operator.
- [ ] Retry create only for authoritative, definite failure after live account/tariff/address/stock preconditions pass. UNKNOWN requires provider lookup/evidence; confirmed shipment retries label retrieval only.
- [x] Return a privacy-safe reason, owner and tracking reference in the scoped Ops queue. Hide credentials, raw carrier body and price/cost from warehouse staff and sellers. **Partial:** per-attempt detail/age is not yet projected.
- [ ] Add API/RLS tests for each role, duplicate commands, stale versions, recovery after tariff/account repair, label exhaustion and success, UNKNOWN booking and confirmed-label recovery.
- [ ] Verify operational label artifact versus carrier label and the `label-ready` prerequisite for handover; do not describe browser print as carrier label acceptance.

**Exit:** Authorized Ops can see and resolve real exceptions; label failures stop in a visible bounded state without duplicate booking; queue and commands honor RLS and are auditable. If the required exception aggregate/action grants do not exist, retain read-only safe guidance and do not expose a retry button.

### Milestone 4 — Seller Owner and Seller Staff: order transparency

**Status:** Refreshable detail and stale-response protection are partially delivered; role-specific timelines and import recovery remain.

**Files:** `smartchain_fe/src/features/orders/components/SellerOrders.tsx`, `OrderDetail.tsx`, `src/features/orders/hooks/useOrderDetailRefresh.ts`, `src/pages/workspace/OrdersPage.tsx`; existing seller order APIs and scope/route tests.

- [ ] Make import eligibility and blocked reasons visible before upload; keep reading, tracking and valid withdrawal actions available when creation is blocked. Replace silent return/no-op actions with a clear result and recovery guidance.
- [x] Show order-to-parcel-to-shipment progress for split orders with last-updated time, current owner (seller/warehouse/ORCA/carrier) and the next meaningful step. **Partial:** seller detail now has parcel/shipment state, latest normalized carrier milestone and order update time; authoritative current owner/next-step mapping and shipment event freshness remain open. Do not expose internal credentials, supplier costs, or another seller's identifiers.
- [x] Add refresh that reconciles from authoritative seller-scoped snapshot; stale responses cannot overwrite a newer order or cross auth scope. **Partial:** manual refresh is on the detail view and order-version monotonicity is enforced; shipment event age, current owner and stale/offline timeline state remain open.
- [ ] Link order to eligible shipment/timeline and fee evidence only when the existing endpoint contract supports it. If unsupported, show a truthful unavailable state and direct the user to a real support path rather than a dead link.
- [ ] Add tests for owner vs staff capabilities, split parcels, late updates, stale response, hidden finance, blocked import, allowed withdrawal and cross-seller direct URL/API denial.

**Exit:** Seller Owner can identify whether they need to act; Seller Staff can answer “where is the order?” from the scoped timeline; neither role gains internal financial or cross-tenant data.

### Milestone 5 — ORCA Admin and Accountant: trustworthy read-only lookup

**Files:** `smartchain_fe/src/pages/workspace/OrdersPage.tsx`, `src/features/analytics/`, `src/features/reconciliation/`, role capability catalog/route tests; BE adds read projections only where current modules can honor tenant/action policy.

- [ ] Replace role-visible Orders placeholder with a read-only lookup only after defining a projection with the exact fields each role may see; Admin must not impersonate Seller or gain seller mutations.
- [ ] Link accounting evidence to order, parcel and shipment business references. Distinguish expected COD, carrier reported settlement, reconciled receipt and unresolved variance; a delivered status must never imply money collected.
- [ ] Add safe configuration/readiness indicators for Admin (carrier mapping, tariff validity, stale integration health) without exposing secrets or permitting bypass of tenant RLS.
- [ ] Add field-level API and FE tests for accountant/admin scope, direct URL, mixed roles, seller isolation and evidence immutability. If an existing financial projection cannot support these claims, leave the field absent and create a separate API contract task.

**Exit:** Accountant traces only authorized financial evidence to its shipment/order; Admin identifies systemic blockers without seller write access or secrets.

### Milestone 6 — Cross-role queue health, pilot and adoption

**Files:** `smartchain_fe/src/pages/workspace/AnalyticsPage.tsx` and existing analytics API; role-scoped dashboard tests; operational runbook/pilot note in `docs/`.

- [ ] Show role-scoped WIP and age by stage: ready-pick, assigned-pick, shortage/hold, ready-pack, booked-awaiting-label, ready-handover and open exception. Include blocked items in backlog totals.
- [ ] Separate queue waiting time from active handling time; include denominator, time window and warehouse filters to prevent misleading metrics.
- [ ] Run a supervised pilot with representative shifts, parcel mix and devices; compare against Milestone 0 baseline for p50/p95 stage time, scans per parcel, wrong-scan correction, retry, WIP age and duplicate-effect incidents.
- [ ] Publish only measured changes with scope and sample size. Roll back or pause a workflow change if stock discrepancies, wrong-tote events, duplicate waybills or unresolved exceptions rise.

**Exit:** Each role sees only actionable, permission-safe work; pilot demonstrates measurable improvement without worsening safety metrics. No throughput target is declared until observed.

## Sequence and release gates

1. **First:** Milestone 0 and finish Milestone 1 recovery; fix the three existing FE claim-investigation test failures or explicitly disposition them before using a green full-suite result as a release gate.
2. **Next:** Milestone 3 Ops contract and recovery, because warehouse throughput without visible carrier exceptions only moves the bottleneck downstream.
3. **Then:** Milestone 2 backlog and bounded waves; enable tote cluster pilot only when persistence, RLS, scanner and physical handoff acceptance all pass.
4. **After safe operations:** Milestones 4 and 5 role-specific transparency/read models, followed by Milestone 6 pilot metrics and rollout.

Milestones 2, 4 and 5 can be split into separate PRs because their API boundaries differ. Schema/RLS work must be reviewed as an additive expand/contract migration and validated with disposable database roles. All changes follow `smartchain_be/docs/DEVELOPMENT-WORKFLOW.md`; do not push directly to main, bypass tests or deploy a partially gated milestone.

## Overall acceptance

- Every shipped action is backed by a server contract and denied when the actor, warehouse, version or resource is no longer eligible.
- 1,000 queued orders remain a paginated backlog, never one all-at-once physical assignment; multi-order picking is enabled only with verified tote destination and fencing.
- Seller, warehouse, Ops, Admin and Accountant receive distinct views that answer their task without leaking another role's data.
- Unknown outcomes recover with the original operation identity; no duplicate stock effects or waybills; confirmed booking label failures never trigger a new booking.
- Full FE/BE quality gates and targeted disposable PostgreSQL/RLS integration tests pass; real device/carrier acceptance is separately recorded.

## Current implementation verification note

**QA update — 2026-11-05:** FE full suite passes (1,454/1,454), FE TypeScript and production build pass. Backend focused suites pass: orders 107, allocation 152, dispatch 88, tracking 59, API role/route inventory 817, and picking/seller-order HTTP contracts 37. Order-import and seller-sheet-import suites pass when isolated (27 and 7); the full Nx run hit their 5-second Jest timeout under parallel load, so those were rerun sequentially. That run also exposed missing audit entries for the new picking backlog/preview and label retry routes; the audit now includes them and the route suite passes. IAM (568), rules (202), Prisma schema validation, API production build and both repositories' `git diff --check` pass.

Docker Desktop's Linux engine still has no API pipe, despite its WSL distro remaining up. The disposable PostgreSQL migration/RLS replay and SQL role assertions therefore have **not** been verified, and no real workflow order was created. Do not treat this implementation as deploy-ready until that gate and the remaining role/device acceptance items pass.
