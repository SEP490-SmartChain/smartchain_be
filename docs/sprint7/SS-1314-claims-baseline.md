# SS-1314 — UC-115/116 claims baseline

Branch: `feat/SS-1314-claims-baseline` in BE and FE. Independent of the SS-1214 and SS-1221 branches.

## Workflow and boundaries

Seller Owner or assigned Ops opens a claim for one fulfillment item in one parcel. The server binds the seller, warehouse and parcel; locks the source item; and reserves the affected units across all non-rejected claims. Rejection releases those units. Concurrent opens cannot claim more units than the parcel contains.

The cap is frozen from the confirmed contract effective on the original order date. An existing order-item declared-cost snapshot is authoritative. Without that historical snapshot, a seller/Ops declaration is explicitly marked for human review; retail price is never substituted. Currency is integer VND throughout, including values above JavaScript's safe-number range.

Missing verified evidence keeps the investigation pending. Ops records `ORCA_WAREHOUSE`, `CARRIER` or `SELLER`. A carrier case requires an active confirmed, tracked shipment for the correct outbound/return leg and receives a linked carrier dispute. Its recovery amount remains pending; recovery does not delay seller compensation.

After Ops completes the investigation, Accountant can approve or reject. Approval is exactly `min(declared unit cost × affected units, contract cap)`. Seller liability cannot be compensated. Role unions within PLATFORM scope follow the existing authorization policy; no extra separation-of-persons rule is added.

Positive approval and a durable credit intent commit in one transaction. `q.reconciliation.claim-credit` leases pending intents, retries failures with bounded delay and calls the existing `LedgerCreditPort` / `LedgerFacade` using `APPROVED_CLAIM`. The existing financial source validation, unique ledger key and credit-committed trigger produce one `CLAIM_CREDIT` and mark the claim `CREDITED` together. A zero approval has no financial intent and reports no credit due.

The next unclosed fee statement consumes the credit as a negative `CLAIM_CREDIT` line, uniquely linked to its ledger entry. Statement close waits for relevant approved credits still awaiting ledger posting. Invoicing does not post money again. Uninvoiced claim credits also remain a closeout blocking financial source.

## Authorization and evidence

| Actor                                              | Read                        | Open / upload                | Investigate                  | Decide               |
| -------------------------------------------------- | --------------------------- | ---------------------------- | ---------------------------- | -------------------- |
| Seller Owner                                       | Own seller                  | Own seller                   | No                           | No                   |
| Ops                                                | Selected assigned warehouse | Selected assigned warehouse  | Selected assigned warehouse  | With Accountant role |
| Accountant                                         | Financial read              | With Ops role and assignment | With Ops role and assignment | Yes                  |
| Admin                                              | Read only                   | With Ops role and assignment | With Ops role and assignment | With Accountant role |
| Seller Staff / Warehouse Manager / Warehouse Staff | No claim access             | No                           | No                           | No                   |

Every database gateway rechecks live roles and the exact assignment. Admin's universal read does not replace an Ops assignment. Cross-scope role combinations remain denied. Direct API-principal writes to claim/evidence/journal tables are blocked; narrow gateways own state transitions.

Private images use existing `EvidenceStorage`: JPEG/PNG/WebP, up to 5 MB, ten active intents. Signed PUT binds SHA-256 and MIME. Confirmation checks actual object bytes and metadata, with authorization before and after storage I/O. Verified photos cannot be edited. New verified evidence increments the case version and invalidates completed investigation. Downloads are short-lived and reauthorized after signing. No arbitrary object key or recipient/contact fields enter the claim projection.

An immutable command journal binds operation ID, actor, input hash and result. Exact replays return the original result; stale versions or changed payloads conflict. FE keeps uncertain commands in memory under the current actor/role/assignment scope and retries the original operation. Scope changes cancel requests and clear pending private state. Lost photo-confirmation responses reconcile against the verified evidence snapshot.

Historical claims retain their data. New source fields stay nullable for compatibility; cases without a bound fulfillment item are read-only through the new workflow. Parcels with a non-rejected unbound historical claim are excluded from new claim choices until their source is reviewed. Unknown previously claimed units are never silently reused.

## Public surface

`GET /v1/claims`, `/options`, `/:id`; `POST /v1/claims`, `/:id/investigation`, `/:id/decision`; private evidence `presign`, `confirm`, `download`, and cancellation of pending intents. Explicit Swagger DTOs document all routes. Mutations use version and operation IDs; financial amounts/caps are server-derived.

FE: `/claims` and `/claims/:claimId`, shared role-filtered navigation, Owner/Ops opening form, private evidence view, Ops investigation and Accountant decision. Warehouse deep links retain Ops context. Monetary fields remain strings; UI messages are vi/en.

## Verification

- `node scripts/run-claims-tests.mjs`: runner-owned loopback PostgreSQL, Redis and MinIO only; all migrations/invariants, both restricted API logins, real private object verification, cap/liability/rejection, quantity races, role unions/revocation, ledger retry/replay and statement uniqueness. Containers are removed in `finally`.
- `nx test reconciliation --runInBand`: exact-money and storage authorization boundaries.
- `nx test billing --runInBand --testPathPatterns=monthly-invoice-ledger.spec.ts`: next-statement deduction without a second posting.
- Mandatory BE `npm run check:local` and normal commit hooks.
- FE `tsc --noEmit`, lint, all Node tests, build, format check; independent seven-role route/capability audit and checksum/session/retry tests.

No project/production database, carrier service or cloud object storage was used for acceptance. These changes are committed locally per task; publishing and deployment are separate actions.
