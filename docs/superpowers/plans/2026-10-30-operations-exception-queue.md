# SS-1221 Operations Exception Queue Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement task-by-task. The user approved direct implementation from Jira/SRS.

**Goal:** Deliver UC-112/113 exception investigation and safe retry, with a real ORCA UI, tests and local design artifacts.

**Architecture:** `platform` owns exception triage and read projections, existing domain packages own recovery validation/effects, and composition binds a narrow shared recovery port. A durable outbox intent bridges database recovery state and BullMQ; retries retain business references. A scoped worker collects failed orders and sanitized failed/DLQ queue metadata. No new dependency or package.

**Tech Stack:** Existing NestJS/Nx/Prisma/PostgreSQL/BullMQ, React/RHF/Zod and shared components.

**Spec:** Jira SS-1221, subtasks1222–1226; current Drive SRS UC-112/113/114, BR-26/43/48/49/58. Claims scope SS-1225 is fulfilled with the separate baseline parent SS-1314, avoiding duplicate implementation.

## Global Constraints

- Separate branches `feat/SS-1221-operations-exception-queue` in BE/FE from pulled develop (6b7c433/6106ac8). SS-1214 is already committed separately (ed073ac/c3a3f11).
- Ops Dispatcher performs triage/retry; Admin and assigned Manager retain existing read authority only. Seller and Warehouse Staff cannot access this operational screen.
- Live warehouse assignment/revocation and related parent/parcel scope are rechecked on every mutation/replay.
- General queue views omit payloads, raw errors/stacks, recipient data, credentials and financial fields. UC-114 has a separate Ops-only address projection for editable SALES orders; its private old/new evidence is omitted from general history.
- Never close an exception before its business state is resolved. Notes/manual resolution never invent stock, fulfillment or payment success.
- Uncertain carrier outcomes retain the active booking and stable reference verification path.
- No project/production database changes; migration and integration use disposable services only.

## Review Focus

- A retry after the business effect completed must fail without enqueueing a duplicate.
- Warehouse scope revocation must deny a stale command and its idempotent replay.
- Redis failure must not be reported as zero failures or block database exception investigation.
- Concurrent notes/retries require optimistic version checks and durable operation deduplication.
- Unknown queue jobs must remain sanitized, with recovery unavailable until a supported business owner can validate their state.

## File/Interface Map

- `packages/platform/src/lib/services/operations-exception.service.ts`: list/options and versioned NOTE/ASSIGN/RESOLVE/RETRY commands; consumes `OperationsRecoveryPort`.
- `packages/platform/src/lib/dto/operations-exception.dto.ts`: bounded query/mutation/view contracts.
- `packages/platform/src/lib/operations-worker.module.ts`: bounded collection and durable retry-intent relay; reuses BullMQ/Redis and worker principal.
- `packages/shared/src/lib/ports/operations-recovery.port.ts`: `recover(tx, context, exception): Promise<OperationsRetryJob>` where supported kinds map only to canonical normalize/allocate/dispatch/wave queues and server-derived references.
- Existing Orders/Dispatch/Allocation public services: validate and prepare recovery inside the same transaction. Composition adapter only delegates.
- `packages/db/prisma/schema.prisma` and new additive migration: exception version/source dedup, immutable operation records, strict row/scope helpers and recovery/relay gateways, dual API-principal grants.
- `apps/api/src/app/platform/operations-exceptions.controller.ts`: authenticated thin transport, Swagger/envelopes/action/role gates.
- `src/features/orders/components/OperationsExceptionQueue.tsx` plus feature-internal API/schema/hooks: typed bounded list, filters, evidence, assignment/notes/retry/resolve forms and async states.
- Existing `/exceptions` route/page and central capability policy: Ops-only mutations; read roles unchanged.
- Both i18n catalogs, README/contract/runbook and local HTML/SVG design artifact; no Figma upload without a supplied target.

## Execution

- [x] Write failing domain/API tests for scope, version, completed effects, uncertain booking and duplicate operation semantics; verify RED.
- [x] Add schema/migration and domain recovery/exception services; verify targeted GREEN.
- [x] Add sanitized queue/order collector and durable retry relay; test actual failed and DLQ jobs with disposable Redis.
- [x] Build real exception UI using existing components/RHF/Zod, own-session cancellation and i18n; write failing then passing contract/policy/render tests.
- [x] Run disposable PostgreSQL/Redis migration, RLS/revocation/concurrency/duplicate-effect and carrier-fault recovery acceptance.
- [x] Run mandatory BE/FE gates; independent read-only review; fix important findings and verify again.
- [ ] Commit BE and FE before creating the next parent-task branch.

Verification: full BE gate passes for all 20 lint/build/runtime projects and 19 test projects; FE typecheck/lint/build/format and all 1,353 tests pass. Final disposable PostgreSQL/Redis Ops acceptance is 23/23; full allocation/picking/dispatch regression is 72/72. Review findings were reproduced and resolved; final independent read-only review found no remaining issue. Source implementation/runbook: `docs/SS-1221-OPERATIONS-EXCEPTIONS.md`.
