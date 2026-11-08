# SS-1314 — UC-115/116 claims baseline

Branch: `feat/SS-1314-claims-baseline` in BE and FE. Independent of the SS-1214 and SS-1221 branches.

## Workflow and boundaries

Seller Owner or assigned Ops opens a claim for one fulfillment item in one parcel. The server binds the seller, warehouse and parcel; locks the source item; and reserves the affected units across all non-rejected claims. Rejection releases those units. Concurrent opens cannot claim more units than the parcel contains.

The cap is frozen from the contract effective on the original order date: STANDARD terms accepted by that date, or CUSTOM terms confirmed by that date. An existing order-item declared-cost snapshot is authoritative. Without that historical snapshot, a seller/Ops declaration is explicitly marked for human review; retail price is never substituted. Currency is integer VND throughout, including values above JavaScript's safe-number range.

Missing verified evidence keeps the investigation pending. Ops records `ORCA_WAREHOUSE`, `CARRIER` or `SELLER`. A carrier case requires an uncancelled, tracked shipment with a confirmed or completed booking for the correct outbound/return leg and receives a linked carrier dispute. Its recovery amount remains pending; recovery does not delay seller compensation.

After Ops completes the investigation, Accountant can approve or reject. Approval is exactly `min(declared unit cost × affected units, contract cap)`. Seller liability cannot be compensated. Role unions within PLATFORM scope follow the existing authorization policy; no extra separation-of-persons rule is added.

Positive approval and a durable credit intent commit in one transaction. `q.reconciliation.claim-credit` leases pending intents, retries failures with bounded delay and calls the existing `LedgerCreditPort` / `LedgerFacade` using `APPROVED_CLAIM`. The existing financial source validation, unique ledger key and credit-committed trigger produce one `CLAIM_CREDIT` and mark the claim `CREDITED` together. A zero approval has no financial intent and reports no credit due.

The next unclosed fee statement consumes the credit as a negative `CLAIM_CREDIT` line, uniquely linked to its ledger entry. Statement close waits for relevant approved credits still awaiting ledger posting. Invoicing does not post money again. Uninvoiced claim credits also remain a closeout blocking financial source.

## Authorization and evidence

| Actor                          | Read                                           | Open / upload                        | Investigate                  | Decide               |
| ------------------------------ | ---------------------------------------------- | ------------------------------------ | ---------------------------- | -------------------- |
| Seller Owner                   | Own seller                                     | Own seller                           | No                           | No                   |
| Ops                            | Selected assigned warehouse                    | Selected assigned warehouse          | Selected assigned warehouse  | With Accountant role |
| Accountant                     | All warehouses                                 | With Ops role and assignment         | With Ops role and assignment | Yes                  |
| Admin                          | All warehouses                                 | With Ops role and assignment         | With Ops role and assignment | With Accountant role |
| Warehouse Manager              | Assigned task projection only; no claim detail | Evidence via dedicated task API only | No                           | No                   |
| Seller Staff / Warehouse Staff | No claim access                                | No                                   | No                           | No                   |

`warehouseId` is an optional query parameter (`?warehouseId=<uuid>`), never a mutation-body field. Ops must send the selected, currently assigned warehouse for each Ops-scoped read, source, create, investigation and evidence action. SQL rechecks the live assignment and exact match against the claim/source warehouse; a query value is not itself a grant. Seller Owner can omit it because the server binds access to the authenticated seller. Accountant/Admin can omit it for global reads, and Accountant decision does not require it; if supplied, SQL still requires an exact claim-warehouse match. Admin's global read does not replace an Ops assignment for operational writes. Cross-scope role combinations remain denied. Direct API-principal writes to claim/evidence/journal tables are blocked; narrow gateways own state transitions.

The Warehouse Manager task projection is a separate capability, not `claim.read`: it does not expose the general claim list/detail, notes, evidence metadata or bytes, customer/order details, compensation/financial values, investigation, decision, credit, download, or delete actions.

Private images use existing `EvidenceStorage`: JPEG/PNG/WebP, up to 5 MB, ten active intents. Signed PUT binds SHA-256 and MIME. Confirmation checks actual object bytes and metadata, with authorization before and after storage I/O. Verified photos cannot be edited. New verified evidence increments the case version and invalidates completed investigation. Downloads are short-lived and reauthorized after signing. No arbitrary object key or recipient/contact fields enter the claim projection.

An immutable command journal binds operation ID, actor, input hash and result. Exact replays return the original result; stale versions or changed payloads conflict. FE keeps uncertain commands in memory under the current actor/role/assignment and selected warehouse, and retries the original operation. Warehouse switches cancel in-flight requests and isolate pending commands; returning to the original warehouse restores its operation reference. Authentication/role/assignment changes clear pending private state. Lost photo-confirmation responses reconcile against the verified evidence snapshot.

Historical claims retain their data. New source fields stay nullable for compatibility; cases without a bound fulfillment item are read-only through the new workflow. Parcels with a non-rejected unbound historical claim are excluded from new claim choices until their source is reviewed. Unknown previously claimed units are never silently reused.

## Public surface

`GET /v1/claims`, `/options`, `/:id`; `POST /v1/claims`, `/:id/investigation`, `/:id/decision`; private evidence `presign`, `confirm`, `download`, and cancellation of pending intents. `warehouseId` travels in the query string on routes that accept `ClaimQueryDto`; it is not in the JSON body. Ops sends the selected warehouse; Seller Owner may omit it; Accountant/Admin may omit it for global read. When supplied, SQL still binds it to the claim's actual warehouse, and Ops assignment is checked live. Explicit Swagger DTOs document this contract. Mutations use version and operation IDs; financial amounts/caps are server-derived.

Warehouse Manager uses only the dedicated routes `GET /v1/claims/evidence-tasks?warehouseId=<uuid>&after=<claimId>`, `POST /v1/claims/evidence-tasks/:claimId/evidence/presign?warehouseId=<uuid>`, and `POST /v1/claims/evidence-tasks/:claimId/evidence/:evidenceId/confirm?warehouseId=<uuid>`. `warehouseId` is required on all three and is a selector, never a grant. Each database call checks the Manager role, exact selector match, current warehouse assignment, and the claim–fulfillment–item–warehouse link. The queue projection allowlists only `claimId`, `fulfillmentOrderId`, `sequenceNo`, `incidentType`, `status`, `version`, and `canSubmitEvidence`; pages return at most 50 rows with an exclusive `after` cursor. It includes only `LOST`/`DAMAGED` claims in `OPEN`/`INVESTIGATING` status with a bound fulfillment item.

Manager evidence upload is a raw signed PUT using only the two returned headers, `Content-Type` and `x-amz-checksum-sha256`; the signature binds the expected SHA-256. A read-only scope preflight runs before rate limiting; limiter denial or failure never creates an upload intent. Only after allowance does the write gateway recheck authorization and create/reuse the intent. If signing or the final scope check fails, a newly created or reactivated intent is marked `PRESIGN_FAILED` only while that generation has not issued a URL; the same `evidenceId` and metadata can retry, while an already-active idempotent intent is left untouched. The successful post-sign scope check atomically records an internal `presignIssuedAt` marker before returning a URL. Issuance and cleanup serialize on the evidence row: a successful concurrent retry protects the shared intent from another request's later cleanup; if cleanup wins first, the pending request cannot return a URL and must retry. Reactivation resets this marker, and generation/owner checks prevent old cleanup from cancelling a later generation. No database transaction stays open across storage I/O. The API also verifies stored bytes before confirmation and rechecks role/assignment/link after storage I/O. A revoke after PUT therefore denies confirmation; verified task evidence is immutable and the Manager has no evidence download or delete route. No generic claim/evidence endpoint grants this capability.

FE: `/claims` and `/claims/:claimId`, shared role-filtered navigation, Owner/Ops opening form, private evidence view, Ops investigation and Accountant decision. Warehouse deep links retain Ops context. Monetary fields remain strings; UI messages are vi/en.

## Verification

- `node scripts/run-claims-tests.mjs`: runner-owned loopback PostgreSQL, Redis and MinIO only; all migrations/invariants, both restricted API logins, real private object verification, cap/liability/rejection, quantity races, role unions/revocation, ledger retry/replay and statement uniqueness. Containers are removed in `finally`.
- `nx test reconciliation --runInBand`: exact-money and storage authorization boundaries.
- `nx test billing --runInBand --testPathPatterns=monthly-invoice-ledger.spec.ts`: next-statement deduction without a second posting.
- Mandatory BE `npm run check:local` and normal commit hooks.
- FE `tsc --noEmit`, lint, all Node tests, build, format check; independent seven-role route/capability audit and checksum/session/retry tests.

No project/production database, carrier service or cloud object storage was used for acceptance. These changes are committed locally per task; publishing and deployment are separate actions.

## QA corrections — 2 November 2026

Both repositories incorporate develop BE `0b9eb17` / FE `1533af0`. Additive migration `20261102172000_claims_review_fixes` retains existing gateway ACLs and adds three nullable evidence cancellation-audit fields. Apply through the normal reviewed release workflow before the updated API; no project database was migrated here.

STANDARD claims no longer require a CUSTOM-style Admin confirmation. Acceptance/confirmation must precede the original order and effective dates must still cover it. Missing or later acceptance and unconfirmed CUSTOM terms remain denied.

A canonical posted CLAIM_CREDIT resolves its original claim contract through a bounded, finance-close-scoped SQL read model. Invoice grouping uses that frozen contract even after expiry or renewal; accounting still uses the credit's effective date. Unbound legacy credits fail closed for reconciliation rather than guessing a current contract. The statement consumes the ledger entry once and never posts compensation again. Both API principals, including late provisioning, receive only the explicit helper grant.

Unverified image intents expire after 30 minutes. A new authorized presign reclaims expired intents under the claim lock, storing cancellation time, reason, actor scope and actor ID; it never cancels verified photos or deletes objects. The original uploader receives EVIDENCE_EXPIRED for an expired or remotely reaped intent after ownership checks. Another actor retains opaque not-found behavior. A previously signed URL may still write its unique orphan object, but cannot revive the expired intent or alter another verified record. The service maps this SQL error to the existing business-error envelope with vi/en text; FE clears its stale upload reference and permits selecting the image again.

Verification: all 27 disposable PostgreSQL/Redis/MinIO scenarios passed, including 19 original cases, historical contract selection, expired-source attribution despite renewal, single statement consumption, wrong financial role/seller, both API principals, ten live/verified image limits, audited expired-slot reclamation, concurrent confirmation/reclamation and the real service expiry boundary before/after remote cleanup. The seven evidence-service tests and 16 monthly-invoice tests passed. FE TypeScript, lint, format, 1,392 tests and production build passed. Required BE full-repository verification is also enforced by the normal commit hook; its result is recorded separately.

Chrome UI used production components with synthetic API responses. Confirmed: A unknown create result → B independent blank form and create → A restoration/replay without another case; expired-image feedback and replacement via the actual input/upload handlers; Ops completes investigation only after verified evidence; Accountant approval displays the capped amount and closes decision controls. Filter defaults and uncertain-request guidance were corrected. The preview's explicit PNG button supplies a fixed synthetic File into the real input because native chooser transport was not verified. Private download integrity and asynchronous ledger recovery were tested in disposable services, not claimed as live browser-to-database E2E. Preview command and UI limits are documented in FE `docs/SS-1314-UI-VERIFICATION.md`.

## QA corrections — 3 November 2026

This branch incorporates develop BE `d4a9678` / FE `ad84121`. Additive migration `20261103091000_claims_return_source` preserves gateway privileges and uses a private validator at opening and approval. A return-bound claim must match the immutable return manifest item and its requested quantity, in addition to the original parcel item limit. Non-rejected claims reserve units; rejection releases them. Source row locks serialize competing claims. Requested quantities support lost units that never arrive; system failed-delivery returns do not require a human authorization marker. Invalid legacy sources cannot be approved, but can still be investigated and rejected. Already-approved credit obligations remain unchanged.

Carrier attribution uses the same tenant, parcel and outbound/return leg, a tracking reference, and an uncancelled CONFIRMED or COMPLETED booking. Operational `active=false` after successful delivery no longer invalidates historical carrier evidence. Cancelled legs remain ineligible. Exact compensation, evidence requirements and unique ledger posting remain unchanged.

The Ops warehouse follows the current validated URL on every navigation. Browser Back/Forward remounts the correct scope, preserving request isolation and the original uncertain operation for that warehouse.

The disposable PostgreSQL/Redis/MinIO suite passes 36 scenarios, including wrong return SKU/quantity, cumulative concurrency, legacy approval rejection, delivered reverse legs before investigation/approval, completed outbound legs, cancelled legs, and exactly one credit on replay. Full repository gates and browser proof are recorded in the execution report. No project database was migrated.
