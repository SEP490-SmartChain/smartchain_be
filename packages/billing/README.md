# ORCA commercial onboarding (SS-990)

SS-1301 completes line-dispute review revisions, eligible payout and immutable
invoice regression: see [statement disputes](../../docs/SS-1301-STATEMENT-DISPUTES.md).

Statement PDF downloads use PDFKit with embedded Be Vietnam Pro fonts, Vietnamese
labels, a white accounting layout, subtle gray table rules and a settlement summary
(UC-130 / BR-60). Full ledger/line IDs and carry-forward references remain intact.
Review deadlines display in Asia/Ho_Chi_Minh. Amounts remain exact frozen snapshots;
approval is never labelled as received money. Current disputes and recorded
transfers remain in the authenticated portal. Existing finance scope, 10,000-line
and 4 MiB export limits apply. Pages flush incrementally (`bufferPages: false`),
with an event-loop yield between pages and a bounded compressed output buffer;
no browser process or page-image rasterization is used at runtime.

PDFKit 0.20.2 is MIT-licensed. The two embedded Be Vietnam Pro fonts are distributed
under SIL OFL 1.1; their source, checksums and license are in
`src/lib/domain/assets/payout-fonts/`. Billing's tsc build and API/worker bundles
copy these assets beside the compiled renderer. Both production app manifests
declare PDFKit so pruned installations retain it. No database migration is needed.

SS-1299 contract lifecycle: see [plan change, termination and deposit settlement](../../docs/SS-1299-CONTRACT-LIFECYCLE.md).

SS-1012 seller ledger, weekly payout and approved closeout: see [business contract, API and verification](../../docs/SS-1012-PAYOUT-REVIEW.md).

SS-1300 freezes service-effect keys and versioned pricing evidence: see [billable-event contract](../../docs/SS-1300-BILLABLE-EVENT-CONTRACT.md).

SS-1022 storage/subscription/monthly invoices: see [business contract and acceptance](../../docs/SS-1022-BILLING-CYCLES.md).

SS-999 service tariffs and billing: see [contract, API, metering and verification](../../docs/SS-999-SERVICE-BILLING.md).

`@orca/billing` owns immutable plans/agreements, contracts, signNow verification, initial invoices, verified bank receipts and lifecycle. Import only through `src/index.ts`. API/worker are composition roots; dependencies are shared, db, iam and uploads. Business baseline: UC-08–UC-13 and BR-59. See [implementation handoff](../../docs/SS-990-IMPLEMENTATION-STATUS.md).

## Authorization

| Operation                                                                                                   | Actor                                                         |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Standard intent/session, custom inquiry, change/closure request                                             | Current TENANT Seller Owner                                   |
| Plan/agreement publication, custom/evidence/confirmation, service control, closeout, UNKNOWN reconciliation | PLATFORM Admin                                                |
| Contract/invoice read                                                                                       | Owner own seller; authorized Admin/Accountant seller resource |
| Verified bank evidence/receipt                                                                              | PLATFORM Accountant                                           |
| Verification/invoice/plan application                                                                       | SYSTEM exact seller/contract job                              |
| Callback admission                                                                                          | SIGNNOW_WEBHOOK HMAC, private durable hint only               |

Staff and warehouse roles do not receive financial fields. Identity determines tenant context. Platform path IDs are authorized resource filters. RLS plus response allowlists apply. Transaction-local DB context is closed before provider/storage calls. CAS leases prevent stale workers.

## API

Prefix `/api/v1/commercial`, standard JSON envelopes; explicit DTOs in Swagger.

- `GET plans`, `GET published-terms`, `POST plan-versions`, `POST agreements`. `GET plans` exposes `warehouseSelectionEnabled` (controlled by `COMMERCIAL_WAREHOUSE_SELECTION_ENABLED`, default `false`).
- `ORCA-SELLER-WH-001` adds optional `warehouseIds?: UUID[]` to `POST signing-requests` and `POST plan-changes` (required when `COMMERCIAL_WAREHOUSE_SELECTION_ENABLED=true`, or on `plan-changes` when the seller already has a saved selection): Basic selects 1 active ORCA warehouse, Standard selects 1–3. Legacy/Enterprise contracts retain `asn_warehouse_selection = NULL`. Selections are normalized and frozen on `seller_contracts.asn_warehouse_selection`, `contract_signing_requests.snapshot.asnWarehouseSelection`, and `seller_plan_changes.asn_warehouse_selection`. Replay rejects conflicting sets with `409 COMMERCIAL.IDEMPOTENCY_CONFLICT`, plan changes require retaining warehouses with `on_hand_qty > 0` or open submitted ASNs (`422 COMMERCIAL.WAREHOUSE_SELECTION_REQUIRED_IN_USE`), and `PlanChangeWorkerService` re-validates via `public.orca_plan_change_worker_warehouse_check(uuid[])` before `APPLIED`. `GET contracts` and `GET quotas` project `selectedWarehouses` (`id`, `code`, `name`, `isActive`) for Owner/Admin and omit it for Accountant (no `warehouse.read`).
- The admin-only published terms response includes each plan version's quotas, included services and effective dates for the version details view.
- Admin chooses `includedServices` codes from `published-terms.includedServiceOptions`. `POST plan-versions` accepts an empty array, deduplicates codes, and returns `COMMERCIAL.INVALID_INCLUDED_SERVICE_CODE` (400) for a code outside the catalog. The immutable version stores bilingual labels with the codes and carries forward the previous version's separate JSON configuration, including `inboundCartonAllowance` when present.
- Seller plan, contract and quota responses project `includedServiceLabels` from the corresponding version. Legacy strings are preserved as saved. The Admin response includes `includedServiceSelections` for new versions and retains `includedServices` as display text.
- The response also includes the latest published agreement settings for replacement and the effective plan version that superseded each older row, if any. Publish a replacement with its own agreement reference.
- `GET agreements/:id/preview`, `GET contracts`, `GET tenants/:tenantId/contracts`.
- `POST signing-requests`: stable operation UUID, agreement ID/version.
- `GET signing-requests/:id`, `POST signing-requests/:id/session`.
- `GET signing-requests/:id/original-pdf`, `signed-pdf`, `history`.
- `POST tenants/:tenantId/signing-requests/:requestId/reconcile`: Admin verifies an uncertain or stopped signing request, or requeues the initial invoice for a verified request.
- `POST custom-inquiries`, `GET custom-inquiries` (Owner own seller), `GET tenants/:tenantId/custom-inquiries` (Admin).
- `GET custom-inquiries/pending-sellers?cursor=…` (ORCA Admin). Returns seller ID, name and stage for pending requests and custom drafts. The Admin directory opens the seller's Contract tab from this list.
- `POST tenants/:tenantId/custom-contracts` requires a custom-plan inquiry from that Seller Owner. Without one, the API returns `COMMERCIAL.CUSTOM_INQUIRY_REQUIRED` (409). The seller must still be pending activation and have no current contract.
- `POST tenants/:tenantId/contracts/:id/signed-evidence`, `confirm`.
- `GET tenants/:tenantId/contracts/:id/signed-pdf` issues a temporary URL for saved contract evidence. Only an ORCA Admin can preview saved evidence while a custom contract is in draft.
- `GET invoices`, `GET financial-sellers`, `GET tenants/:tenantId/invoices`.
- `POST tenants/:tenantId/invoices/:id/bank-evidence`, `bank-receipts`.
- `GET quotas`, `GET tenants/:tenantId/quotas`, `POST plan-changes`, `POST tenants/:tenantId/plan-changes/:id/schedule`.
- `POST closure-requests`, `POST tenants/:tenantId/service-status`, `POST tenants/:tenantId/finalize-closure`.
- `POST signnow/events`: Base64 HMAC-SHA256 `X-SignNow-Signature` over raw bytes.

PDF multipart uploads ≤20 MB. Mutable commands use version/reason as defined. Private links are short-lived/no-store; never log/persist signing URLs.

Custom onboarding accepts one inquiry while awaiting consultation. A seller-row lock
serializes fresh references; another reference returns `COMMERCIAL.CUSTOM_INQUIRY_PENDING`
(409), while an identical original reference replays without another event. The latest
20 persisted inquiries expose only operation reference, message and submission time.
Existing duplicate history is retained. A current contract uses the plan-change flow.
Apply migration `20261115020000_custom_inquiry_inbox` to authorize the Admin inbox
read of inquiry keys under `contract.read`. Inquiry messages remain accessible
through the seller-specific route.
The effective quota plan is resolved independently of the latest 20 history entries.
For a new custom contract, publish or select an Enterprise plan version with
the agreed monthly fee and quotas. The initial invoice uses that version's fee
plus the deposit recorded in the contract.
Publishing identical terms again returns the latest matching version without creating a new one.

PostgreSQL concurrency/isolation regression: with `ORCA_DISPOSABLE_DB=1` and
`BILLING_TEST_OWNER_URL` / `BILLING_TEST_APP_URL` pointing to a dedicated `*_test`
database with migrations/RLS applied, run
`npm exec -- nx run billing:test --testPathPatterns=custom-contract.integration --runInBand`.
No project database is used by this test.

## Configuration / migration

API and worker need the same provider and private storage. No signNow secret in VITE config.

- `SIGNNOW_API_BASE_URL`: approved eval/production origin.
- `SIGNNOW_ACCESS_TOKEN`: server credential; empty disables signing.
- `SIGNNOW_TEMPLATE_ID`: reviewed two-role SignNow template ID.
- `SIGNNOW_ADMIN_SIGNER_EMAIL`: email of the authorized ORCA representative with a current PLATFORM `ORCA_ADMIN` account.
- `SIGNNOW_TIMEOUT_MS`: bounded timeout, default 15 seconds.
- `SIGNNOW_WEBHOOK_SECRET`: separate callback shared secret.
- `AUTH_WEB_ORIGIN`: ORCA signing return origin.
- `S3_ENDPOINT`, `S3_PRESIGN_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, credentials, `S3_FORCE_PATH_STYLE`: private artifacts/browser downloads.
- `BANK_MERCHANT_REF`: configured verified-bank merchant reference.
- API normal app role; worker `WORKER_DATABASE_URL` scoped worker role. No superuser/BYPASSRLS request path.

Use `.env.example`, never commit real credentials. The additive SS-990 migration was tested only on disposable PostgreSQL. Apply to project environments through reviewed deployment/cutover; do not fabricate accepted legacy contracts.

## Standard contracts with two SignNow signers

The Admin published-terms response includes the latest non-retired bilateral agreement version reference for each plan version. A null reference indicates that this plan version has no published bilateral agreement. The reference records publication history for that plan version; the seller catalog separately determines which terms are available to sign.

For new Basic and Standard contracts (UC-08, BR-59), ORCA Admin and Seller
Owner sign the same document in the same signing step. The worker checks both
fulfilled invitations and the signature audit for each role before recording
acceptance and queuing the initial invoice.

Apply migration `20261115000000_commercial_bilateral_signing` before rollout.
Prepare a SignNow template with required signatures for the configured Seller
Owner role and the exact `ORCA Admin` role. Keep the frozen text fields under
the Seller Owner role. Set both environment variables and publish new Basic
and Standard agreement versions using `BUSINESS_PROFILE_V1` or `EXISTING_FIELDS`.
Requests already created follow the signing mode captured in their snapshots.
New requests use the latest agreement for the highest effective plan version with published bilateral terms. Creating the plan version alone leaves the currently published offer open. Once the new version opens, older plan versions and agreement references are closed to new requests. Existing signing requests keep their published snapshot.

Migration `20261115010000_commercial_signer_preflight` binds newly published
terms to the configured email after IAM verifies an active, unambiguous
ORCA Admin. Republish agreements after migration or a signer email change.
Opening a signing link still requires the live authenticated signer and the
provider invitation for that role.

An Owner can replace an unsuccessful draft after ORCA confirms that no
provider document was created or that the old invitations have closed. For a
known provider document with a stopped request, Admin can submit the document
ID for reconciliation. Close outstanding invitations in SignNow first. The
worker preserves the old request and its evidence. Ambiguous creates remain
subject to provider reconciliation.

The assigned Admin opens the seller's Contract tab at `/admin/tenants`. The
Seller Owner uses `/settings/contract`. The existing session endpoint issues an
individual private link. Changing the configured admin email applies to future
requests. The configured representative must have authority to sign for ORCA.

## Uncertainty and money

Persist COPY/INVITE attempts before network calls. Lost responses become UNKNOWN, not blind duplicate creates. Admin candidate reconciliation requires worker proof of origin/name/owner, frozen terms and the assigned signer roles. Acceptance requires fulfilled invitations for the request, matching signature history, private PDF/audit and fresh Owner authority. Original PDF bytes identify templates; prepared/audited downloads have separate evidence hashes.

Verified bank references have cross-provider replay protection. Receipt/allocations/ledger/activation are atomic. Fee and deposit allocate independently; excess is recorded for future settlement. Payment never clears Admin suspension. Callback/ReturnUrl/unverified input cannot post money. No unrestricted wallet or automatic refund.

## Low-memory tests

```powershell
$env:NX_DAEMON='false'
$env:NX_ISOLATE_PLUGINS='false'
$env:NODE_OPTIONS='--max-old-space-size=768'
$env:ORCA_LOW_MEMORY='1'
npm.cmd exec -- nx run billing:test
npm.cmd exec -- nx run billing:build
```

API tests may need 1024 MB. Set `CHECK_LOCAL_PARALLEL=1` for serial `npm.cmd run check:local`; all normal checks remain required. Windows needs Git Bash on PATH. Follow `packages/db/README.md` for disposable SQL tests; never use a project/production DB.

## Reviewed templates and standard-plan publication

Only BASIC and STANDARD may publish standard signNow agreements. ENTERPRISE follows the negotiated custom-contract workflow with separately signed PDF evidence and Admin confirmation.

Basic is standardized at 4,000,000 VND/month (1 warehouse / 500 parent orders / 10 m³) and Standard at 12,000,000 VND/month (3 warehouses / 1,500 parent orders / 30 m³), with default deposit 3,000,000 VND and credit limit 5,000,000 VND per Report 1, ORCA_SRS_v1.2, and BR-52. Existing historical versions and contracts keep their recorded amounts. Monthly fees, deposits and service debt limits are different quantities.

`BUSINESS_PROFILE_V1` adds ten named fields to the eleven commercial fields: declared address, registration number, representative name/title, authority basis, phone, authenticated Owner email, preparation date and both tariff version references. The nested business profile is required only for this explicit template version. Validate it, freeze its allowlisted values in the hashed snapshot and reject changed-profile retries with the same operation UUID. It never supplies tenant, authenticated email, price, role or bank authority. Existing template modes and intents retain their original mapping.

Every new Owner reads the same published catalog; a personal contract is created only when that Owner chooses and confirms preparation. The portal hides plan choices as soon as the account has a current contract. Contract summaries read the fee from that contract's immutable plan version rather than the latest catalog. The rev3 completed demo template has 28 native Word pages plus two electronic confirmation pages, 21 locked text fields and one required Owner signature. No bracket blanks, unchecked options or repeated paper signature boxes remain in its common terms. The sample PDF is read-only; party information is entered in ORCA before preparing the signable copy. The provider/company identity, operational SLA targets and payments remain explicitly simulated, with no real transfers or mail invitations.

New templates default to `EXISTING_FIELDS`. Review all pages and configure one Seller Owner role, at least one required signature, and exactly the eleven `COMMERCIAL_TEMPLATE_FIELDS` text fields. Each field needs a unique provider ID/name, the reviewed role, a valid integer page and finite positive size. All text values are overwritten from the immutable server snapshot and locked before inviting the Owner. Extra text, missing signatures, foreign roles and mismatched signing-history field IDs fail verification.

The rev2 draft reviewed on 2026-10-13 has 30 signNow pages: the 29-page master plus a commercial snapshot page. It is marked DRAFT TEST ONLY while provider identity, complete legal/commercial choices and annexes remain unfilled. Do not publish this draft to real customers. Publish a completed, reviewed template as a new agreement version with an explicit template ID; preserve previously published originals, accepted contracts and evidence. `ORCA_REFERENCE_16_V1` remains available only for its pinned original hash and geometry.

Expanded billing suites can need 2048 MB for TypeScript/Jest in a serial worker. An OOM is not a passing test and does not justify reducing assertions or skipping suites.

New signing intents pin `pdfTextSnapshot: true` inside the hashed snapshot. The adapter writes the same frozen values as sender text elements so collapsed pre-sign downloads contain the commercial data; verification requires those rendered values to match the locked recipient fields before invitation, reconciliation and acceptance. Legacy intents without the flag retain their previous verification contract. A successful PUT replay returns without appending duplicate elements; conflicting or partial rendered data stops for reconciliation. Never turn a draft into a real agreement by merely removing its test label.

## Demo onboarding payment (15 October 2026)

User-requested demo exception to UC-08/BR-59: `POST /api/v1/commercial/mock-payments`
accepts `{ contractId }` from the current Seller Owner. It requires
`COMMERCIAL_MOCK_PAYMENTS_ENABLED=true` and is available in development, staging and
production only with explicit configuration. The switch defaults to false.
The Seller contract UI no longer offers a mock-payment action; use invoice payment instructions.
`GET plans` keeps the additive `mockPaymentsEnabled` field for compatibility.

Deploy migration `20261015120000_demo_onboarding_payment` before deploying the API
with the switch explicitly on.
It adds the narrow `demo_payment.create` Owner action and preserves existing finance
grants. The authenticated actor remains the Owner through RLS. Only a signed, effective
current contract with an issued initial invoice is eligible. Missing invoice preparation
returns a refresh/retry instruction; suspended/closed accounts cannot be reopened.

The seller lock serializes clicks. Amounts come from outstanding initial fee/deposit
obligations, with a single deterministic receipt reference per contract. Receipt
(`MOCK`/`SANDBOX`), allocations, separate operating/deposit ledger entries, activation
and audit outbox event commit together. Failure rolls them all back. Retrying a funded
contract creates no additional receipt or ledger entry. No bank evidence or transfer is
claimed. This path still satisfies the initial obligations and activates the seller,
so use it only when that demo activation is intended for the account.

Coverage: `mock-onboarding-payment.service.spec.ts`, commercial HTTP tests, and
`packages/db/prisma/tests/demo-onboarding-payment.sql` in the disposable PostgreSQL harness.

## SS-1041 finance rehearsal

See [screen-six rehearsal and synthetic money evidence](../../docs/SS-1041-FINANCE-REHEARSAL.md).
Run `node scripts/run-service-billing-tests.mjs --rehearsal` for the isolated PostgreSQL/HTTP scenario; no project database is used.

## SS-1035 seller notifications

Owner-scoped delivery intents and WF-11/WF-13 use the existing fanout and scoped
public APIs. Business eligibility remains in Billing/Orders; no notification
posts money or changes orders/stock. Contract, release order, recovery and tests:
[SS-1035](../../docs/SS-1035-SELLER-NOTIFICATIONS.md).

## Owner onboarding VietQR

GET /api/v1/billing/invoices/:id/payment-instructions retains its Owner-only,
own-seller read. For an outstanding ISSUED ONBOARDING invoice, an optional
bankTransfer field supplies configured bank identity, exact transfer content
and an offline-encoded NAPAS QRIBFTTA payload with CRC. Set SEPAY_BANK_CODE,
SEPAY_BANK_BIN and SEPAY_ACCOUNT_NUMBER; SEPAY_ACCOUNT_NAME is optional. Missing
or invalid bank settings omit QR and retain the existing manual instructions.
QR amounts use current outstanding obligations, never the original total or
client input. SERVICE/PLAN invoices do not acquire SePay auto-matching from
this display change. Reading/scanning a QR does not mark an invoice PAID;
verified SePay callbacks and the existing activation worker remain authoritative.
No schema/migration or financial-write permission is added.

## Weekly payout corrections (22 November 2026)

On-demand statements additionally require migration
`20261125080000_on_demand_payout_operation_kind`. Without it, the database rejects
the `ON_DEMAND_CREATE` idempotency receipt and rolls back statement creation.
The PostgreSQL regression `on-demand-payout-operation.sql` checks the deployed
constraint, preserves every legacy operation and rejects unknown operations.
Both disposable billing and migration replay harnesses run it.
Migration `20261125081000_on_demand_approval_statement_time` compares approval
with the current UPDATE statement time. The application samples its clock after
the transaction begins, so comparison with PostgreSQL `now()` (transaction start)
rejects a legitimate approval. The real-clock PostgreSQL payout regression also
verifies one PAYOUT on replay and exclusion from the next weekly capture.
Partial-day on-demand periods store the day after the last included Vietnam
date as their exclusive `periodEnd`. The exact timestamp cutoff and ledger
selection are unchanged. This keeps the default "today" request valid under
the existing nonempty calendar-period constraint; a midnight end is not extended.

Generation freezes DRAFT lines then sends atomically with `sentAt` and
`payout.generated` / `payout.sent` outbox events. Replay sends no second event.
Manual SEND remains for open drafts. Frozen `pendingReconBatchCount` warns about
unfinished carrier batches without blocking already verified seller proceeds.
Financial-source outbox work still blocks incomplete snapshots.

Vietnam calendar: reconciliation due Sunday 23:59:59.999; cutoff Monday 06:00;
review ends Wednesday 00:00. Accountant approval is permitted from that deadline
until the following Monday 06:00. Actual transfer must follow approval, be no later
than now and precede that cutoff. An in-window transfer can be recorded later.
`transfer.isLate` marks transfers after Wednesday. Approval and remittance remain
separate evidence. `CARRIER_DISPUTE` corrections count toward payable COD.
