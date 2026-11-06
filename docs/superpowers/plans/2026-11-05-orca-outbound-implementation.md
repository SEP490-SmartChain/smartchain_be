# ORCA outbound reliability and multi-order pilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make warehouse outbound operations recoverable after uncertain failures, correctly validate carrier measurements, and let warehouse teams operate several bounded picking/packing tasks without dispatching an unsafe 1,000-order wave.

**Architecture:** Keep the existing React/Vite clients, NestJS/Nx modular monolith, PostgreSQL RLS, and outbox. First close known reliability defects with regression tests and existing contracts. Only add batching workflow contracts after confirming that their storage, permission, and physical parcel mapping can be represented and tested safely; if any required policy/schema contract is absent, record the gap and stop that subtask rather than mock success.

**Tech Stack:** TypeScript, React, NestJS, Prisma/PostgreSQL, Nx, Jest, Node test runner, Zod.

**Spec:** `docs/superpowers/specs/2026-11-05-orca-outbound-capacity-design.md`

## Global Constraints

- Preserve tenant and warehouse RLS, role/action/resource checks, immutable physical evidence, and provider-specific API limits.
- Do not add dependencies, microservices, production DB changes, or public error-code changes without compatibility coverage.
- Retry an uncertain command only with its original operation ID and exact payload; never retry carrier booking when outcome is unknown.
- A wave remains bounded by the current 50-parcel/500-line limits; never create one wave for all 1,000 queued orders.
- Do not claim benchmark, physical scanner/printer, carrier sandbox, or 1,000-order runtime coverage unless those checks actually ran.
- Existing uncommitted packing-contract changes in BE are out of scope and must remain untouched.

## Review Focus

- `408`, contention, and idempotency conflict must retain the exact pending command and operation ID.
- A principal/session change must never replay another actor's pending command.
- Fractional dimensions must be converted only according to the selected provider's documented field contract.
- A confirmed waybill with an unavailable label must retry label retrieval only and become visible to an authorized operator.
- Concurrent pickers or station users must not claim/confirm the same physical parcel or tote mapping twice.

---

### Task 1: Picking command retry safety

**Files:**

- Modify: `smartchain_fe/src/features/orders/components/PickingWorkspace.tsx`
- Test: `smartchain_fe/tests/fulfillment-retry.test.mjs`

**Interfaces:** Reuse `isRejectedOperation` in `src/features/orders/lib/fulfillmentRetry.ts`; do not invent a second HTTP classifier.

- [ ] Add regression tests that distinguish definite rejection from 408, contention, idempotency conflict, 5xx, and network errors.
- [ ] Run `npm test -- tests/fulfillment-retry.test.mjs` and verify the current classifier's intended behavior; add a component-handler regression proving uncertain pick errors preserve their command and only definite validation rejection clears it.
- [ ] Update the picking command catch path to use the shared classifier and keep the pending command for uncertain outcomes.
- [ ] Run focused test, full `npm test`, `npx tsc --noEmit`, lint, format check, and build.

### Task 2: Provider-specific parcel measurement validation

**Files:**

- Modify: `smartchain_be/packages/dispatch/src/lib/adapters/real-carrier-booking.client.ts`
- Modify: `smartchain_be/packages/dispatch/src/lib/services/dispatch.service.ts`
- Test: `smartchain_be/packages/dispatch/src/lib/adapters/real-carrier-booking.client.spec.ts`
- Test: `smartchain_be/packages/dispatch/src/lib/services/dispatch.service.spec.ts`

**Interfaces:** Keep persisted/rated physical dimensions as Prisma decimal; preserve provider payload type and API field names. GHN and Viettel Post retain existing integer limits unless an official contract and test establish otherwise; GHTK uses its documented decimal dimension fields.

- [ ] Add tests that show GHTK receives the original fractional centimetres and GHN rejects non-integer centimetres before HTTP.
- [ ] Run the focused adapter tests and observe the current GHTK rejection.
- [ ] Move validation to provider-specific rules without silently rounding physical evidence.
- [ ] Add a dispatch preparation regression that ensures the quote snapshot preserves the same decimal dimensions sent to the adapter.
- [ ] Run scoped dispatch tests, package lint/build, and backend `npm run check:local`.

### Task 3: Pending operations survive read refresh and session boundaries safely

**Files:**

- Modify: `smartchain_fe/src/features/orders/components/PackingWorkspace.tsx`
- Modify: `smartchain_fe/src/features/orders/components/HandoverWorkspace.tsx`
- Modify: `smartchain_fe/src/features/orders/lib/exceptionPending.ts` only if an existing pattern is reusable.
- Tests: FE node-runner tests for operation session and workspace callbacks.

- [ ] Inspect existing server idempotency/readback endpoints before adding persistence.
- [ ] Add a failing test for refresh/navigation preserving operation reference and exact body in the actor+warehouse+resource scope, with logout/session switch purging it.
- [ ] Implement the smallest safe recovery using an existing server operation reference; if no compatible server query exists, do not persist recipient PII or create a new API without the missing use-case/RLS contract. Record the blocked server readback as a contract gap and keep uncertain UI state visible for same-session retry.
- [ ] Verify 409 stale state preserves user input and does not execute a changed payload with the same key.

### Task 4: Dispatch label failure visibility and bounded retries

**Files:**

- Modify: dispatch repository/service and existing shipment/operations projections only where an existing contract allows.
- Tests: dispatch repository/service specs and API route/RLS tests.

**Interfaces:** Do not use `verifyCount` for label attempts; do not rebook a confirmed shipment. Use the existing operational exception aggregate only with its current RLS grants and event/version semantics.

- [ ] Add failing tests proving a confirmed booking with a label failure increments a separate bounded label retry counter and opens one exception episode after exhaustion.
- [ ] Add a test that label success resolves only the matching open episode.
- [ ] Implement with migration, PostgreSQL role grants, versioned/idempotent Ops command, API DTO/Swagger and FE role-scoped error cause only if the schema/auth contract supports it.
- [ ] If any required migration grant, action code, or UC mapping is missing, leave the new command deny-by-default and report the precise contract needed instead of adding blanket rights.

### Task 5: Multi-order pilot prerequisites and bounded wave planner

**Files:** existing allocation/picking API and FE PickingWorkspace; add schema/API only after Task 3 confirms tote and claim lifecycle contracts.

- [ ] Add a synthetic 1,000-order fixture to test bounded preview output, pagination, eligibility reasons, and no reservation writes before manager confirmation.
- [ ] Test competing wave creation and two pickers attempting the same parcel/tote with independent principals and live assignment checks.
- [ ] Test split orders, multiple lots/bins, FEFO, and quantities across tote mapping.
- [ ] Implement manager preview and several simultaneous bounded waves only within the current server capacity limits. Keep 20 totes per cart as a configurable pilot proposal; do not hard-code throughput claims.
- [ ] If the DB does not expose parcel-to-tote identity or fenced claims, stop before enabling multi-order scanning and report the migration/API/RLS/physical-handoff contract required.
- [ ] Run disposable PostgreSQL/RLS integration tests and FE role/privacy tests; do not use a project or production database.

## Acceptance

- Definite rejection releases a pending command; uncertain outcome preserves the original operation ID and payload.
- GHTK fractional dimensions stay fractional; provider integer contracts remain enforced for other carriers.
- Confirmed bookings never rebook after label-only failures; each retry is observable and bounded.
- A 1,000-order queue is processed through small eligible waves with measurable progress and no all-at-once assignment.
- Any unsupported server recovery or physical tote contract is reported as an explicit blocked prerequisite; no mock success or unsupported permission is added.

## Implementation checkpoint (2026-11-05)

- Implemented FE recovery for pick, pack and manifest commands using the original operation ID/payload, scoped to the current actor and warehouse in session storage. Sensitive shortage/evidence form fields are not persisted.
- Picking retains an uncertain command and releases a definitely rejected command. Confirmed packed parcels can replay the exact pack command through the server's existing idempotency behavior.
- Added allowlisted shipment failure guidance for authorized dispatch users. This is presentation-only; bounded label retry and exception resolution are not implemented because the required attempt counter and compatible scoped exception command are absent.
- GHTK dimension decimals are preserved per its documented API. GHN and Viettel Post remain integer validated.
- Existing wave limits (50 parcels / 500 lines) remain the safe batch size. No tote/cart assignment API or physical tote identity exists; clustered multi-order scanning and 1,000-order load/concurrency coverage remain unimplemented prerequisites.
- Verification: FE build and TypeScript check passed; focused outbound suite passed 18/18; FE full suite passed 1,434/1,437 (the three failures are claim-investigation UI tests outside this work); dispatch Jest passed 86, skipped 10. FE global format check and lint have repository-wide findings; changed implementation files were individually formatted. No production DB, live carrier or deployment was used.
