# SS-1071 — Receiving UX contract, 15 October 2026

The supplied UX proposal is implemented through its available count/inspection/review
sections. The supplied text stops at the server-error table header; later calendar,
sidebar restructuring and Admin sections were not available. Vietnamese labels are
updated without renaming public API paths, stored states or database fields.

## Contract and release

- Warehouse ASN list/detail adds nullable `expectedArrivalAt` as operational metadata.
  Drafts remain excluded; Seller declarations and private fields remain excluded.
- Discrepancy preview always returns `declaredQty: null`. Only after complete physical
  count/QC does `variance` expose server-derived SHORT/OVER quantity, or null for an
  exact count. Reporting still derives its evidence and quantity on the server.
- Review GET adds `blockers` with stable codes and nullable line/record references.
  These explain count, inspection and report prerequisites, not every live write check.
  POST continues to recheck photos, lot eligibility, assignment, evidence and revision.
- No migration, dependency, environment variable or new permission is needed.

Coordinate backend and frontend deployment. Old strict clients reject new response
fields; the new discrepancy client rejects the old raw-declaration response. Release
and, if necessary, roll back both artifacts together. Do not relax response allowlists
or restore declaration exposure to mask a mixed-version deployment.

## Frontend behavior and scope

The waiting queue reads submitted notices, distinguishes expected arrival from confirmed
arrival and previews safe product summaries from the existing list response. One assigned
warehouse is auto-selected. Multiple warehouses keep explicit selection and an explanation;
the proposed global work endpoint, scoped SQL projection and global pagination are separate
work. No client-side fan-out impersonates a global paginated list.

The standalone receipt workspace stays open after count saves. Expiry fields appear only
for expiry-tracked SKUs. One selected lot mounts its photos/QC/stock controls. Confirmed
photo uploads refresh QC choices while retaining the inspection draft. Exception reporting
reuses server evidence and the selected QC reason. Staff sees readiness/history; only an
assigned Manager sees decision controls. No new actor identity fields are exposed.

Manager review summarizes physical QC and server-projected missing prerequisites. An
older review response without blockers receives general guidance. RETURN requires explicit
whole-receipt confirmation and retains counts/history. Known conflicts refresh evidence
and preserve the typed reason; unknown outcomes retain the exact operation and payload.
Receipt Back, lot switching, count submission and parent reload cannot discard pending
child commands. The readiness display does not promise that the next POST will succeed.

## Verification

Base revisions after fetching `develop`: backend `62e43d7`, frontend `99168c7`.
Both remained current when fetched again before packaging the change.

- Backend `npm run check:local` passed: lint/build/runtime checks for 20 projects and
  test targets for 19 projects. Existing opt-in suites remain skipped by their normal
  configuration; this is not a claim that every optional integration ran.
- Restricted PostgreSQL 16 receipt review/discrepancy integration: **35/35**, two suites,
  no skips. Includes missing count/QC/report, exact/excess/short physical variance,
  declaration privacy, decisions, retries, live authorization and concurrency guards.
- HTTP contract/privacy/role suites: **118/118**, three suites, no skips.
- Frontend full suite: **921/921**, no skips. Final focused receiving/privacy/adapters:
  **98/98**. TypeScript, lint, source formatting and production build passed. Eighteen
  pre-existing lint warnings outside changed files and the existing bundle-size warning
  remain; changed source files have no lint warnings.
- Direct local browser checks used the real React app with explicit synthetic transport:
  one/multiple/no warehouse, failed directory load, submitted waiting queue, product
  expansion, blind count with no expiry inputs for a non-expiry SKU, Staff read-only review,
  missing QC/report guidance, shortage approval, confirmed whole-receipt RETURN, 409 reason
  retention, unknown-response locks and exact-operation retry. Confirmed synthetic photo
  upload appeared in QC without a manual reload or loss of the typed inspection reason.

Browser transport uses `tests/ss-1071-ux-browser.mjs` in the frontend repository. These UI
checks are separate from the real restricted-database tests; no shared database, live
storage provider, notification delivery or production end-to-end workflow was exercised.
