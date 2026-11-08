# SS-1214 Total Cost Allocation Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Implement the TOTAL_COST requirements of SS-1214 and its subtasks.

**Architecture:** Extend the existing allocation orchestration and inventory read model. Keep reservations, decision evidence and order transition atomic. Reuse seller tariff estimation and the P1 sales velocity baseline through public inventory APIs.

**Tech Stack:** NestJS, Nx, Prisma, PostgreSQL, React, TypeScript.

**Spec:** Jira SS-1214; baseline SRS UC-75/78, BR-13–16/25/50/54. The user approved direct implementation from Jira/SRS on 2026-10-30.

## Global Constraints

- One parent Jira task per branch in each affected repository; commit before switching tasks.
- Bases: BE `6b7c433`; FE `6106ac8`, pulled from develop.
- No production DB, secret, RLS bypass, new dependencies or unrelated refactor.
- Integer VND; bounded search is never described as a global optimum.
- Missing prices, cost basis or required eligibility facts invalidate the affected plan.

## Review Focus

- A feasible one-parcel option must not hide cheaper multi-parcel options.
- Expiring stock risk must favor rescuing at-risk goods, rather than penalizing the selected expiring warehouse.
- Missing declared cost must not silently use selling price as cost of goods.
- Duplicate allocation and stock races must retain existing transaction/idempotency guarantees.
- Decision evidence and UI must preserve seller/warehouse privacy.

## Execution

- [x] Add failing domain tests for feasible option enumeration across parcel counts, risk calculation, exact money, missing facts and stable ties.
- [x] Run allocation tests and confirm the new scenarios fail for the expected missing behavior.
- [x] Implement bounded candidate enumeration and a documented deterministic 30-day velocity/shelf-life risk model.
- [x] Integrate lot-level eligible stock, declared cost and P1 velocity; compare total seller freight, residual stock loss and split penalty.
- [x] Persist chosen and nearest baseline cost components, extraShippingFeeVnd and savedGoodsValueVnd in versioned decision snapshots.
- [x] Add orchestration and restricted PostgreSQL coverage for missing facts, correct selection, duplicate calls, scope and rollback.
- [x] Expose and render authorized decision evidence through existing order/rule interfaces; add FE tests if contracts change.
- [x] Update API/business documentation, run scope checks and mandatory repository quality gates; review diff and commit.

## Subsequent parent tasks

Only after SS-1214 is committed: SS-1221 exception queue; SS-1314 claim approval and exactly-once credit; SS-1227 rehearsal and same-order-set one-versus-three-warehouse experiment. Each receives its own plan, branches, tests and commit.
