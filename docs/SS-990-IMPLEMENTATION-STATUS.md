# SS-990 implementation and handoff

Updated: 2026-10-13. BE and FE branch: `SS-990-plans-contract-signnow`.
Implementation is split into commits by responsibility. No project or production database was migrated.

## Requirements and implemented scope

Baseline: ORCA Report 3, UC-08–UC-13, D-09 and BR-59; existing identity UC-01–UC-05 is reused. Report 1/2 provide context; Report 4 contains historical diagrams; Report 5 was excluded at the user's request. Source identities and mappings: [manifest](SRS-SOURCE-MANIFEST.json), [traceability](ORCA-SRS-TRACEABILITY.md).

Standard terms are published by Admin and accepted by the current Seller Owner inside ORCA through signNow. No individual Admin approval. Custom/Enterprise contracts are negotiated and signed externally, then Admin records terms, uploads the signed PDF and confirms. Acceptance alone never activates service: verified initial fee and deposit allocations are required. Deposit and operating balances remain separate.

| Subtask | Deliverable                                                                                                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SS-991  | Working responsive screens and screenshots; no new Figma file was published.                                                                                                                                        |
| SS-992  | Immutable Basic 4M VND / 1 warehouse / 500 orders; Standard 12M / 3 / 1,500; explicit Enterprise terms; Admin publication and quota projection. Storage and claim cap require explicit values.                      |
| SS-993  | Versioned contracts, frozen plan/two tariff references, deposit 3M and credit limit 5M defaults, private evidence, guarded lifecycle/plan changes.                                                                  |
| SS-994  | Owner embedded signing; current authority/document/invite/history verification; immutable acceptance; custom inquiry/draft/evidence/confirmation.                                                                   |
| SS-995  | Idempotent INITIAL invoice after verified acceptance/confirmation, fee/deposit obligations, seven-day due date. Accountant bank evidence, replay protection, allocations, ledger and activation in one transaction. |
| SS-996  | Owner Contract tab; Admin Plans, Quotas and tenant Contract tab; Owner/Accountant billing; auth-scope cancellation and role/action visibility.                                                                      |
| SS-997  | Swagger request/response envelope schemas; API/config/grant documentation in billing README.                                                                                                                        |
| SS-998  | Domain/adapter/worker/financial/security tests, disposable PostgreSQL RLS/migration checks, FE contracts/policy tests and live UI preparation.                                                                      |

## Real signNow preparation test

Selected newer one-signer template member: `9f25f5181c124b26b1be40a1e165e0f3e2e0ae25`, role `Role 1`, provider origin `https://api.signnow.com`. Credentials are server-only, outside source/committed environment files/frontend config.

The real UI test authenticated a disposable Owner, selected Basic, copied the template, froze eleven text fields and one required Owner signature, saved the prepared PDF privately, created an embedded link invite and displayed the provider document inside ORCA. The separate-window fallback also loaded. No final signature was submitted.

Protocol corrections have regression tests:

- Original `/document/{id}/download` bytes are stable. Collapsed PDFs are rendered afresh and cannot identify the published template. Prepared/signed files retain separate evidence hashes. Reference SHA-256: `d401ae4fd0c2dd55fa9ee22a4da9baecbaa1646622c5970b3d1ed7aafd6ca100`.
- Embedded `field_invites.email` can append an API application label and 13-digit timestamp. Only that bounded observed form is normalized. Exact recipient, invite ID and role are still verified; arbitrary suffixes/different recipients are rejected.

Download semantics: primary [signNow .NET document service](https://github.com/signnow/SignNow.NET/blob/develop/SignNow.Net/Service/DocumentService.cs). Callback admission follows the provider [raw-body Base64 HMAC-SHA256 contract](https://docs.signnow.com/docs/guides-webhooks). Callbacks/ReturnUrl are hints; only fresh provider verification accepts a contract. They cannot post money.

The selected PDF still has draft party/legal placeholders. The added commercial snapshot is technically verified; the draft is not an approved production legal template. Complete and approve it before real contracts. Changing original bytes requires a reviewed layout/agreement version.

## Verification

- Final BE `npm.cmd run check:local`: passed on the exact SS-990 source snapshot, 60 tasks / 20 projects (89 billing tests). Snapshot excludes the unrelated ERD/demo files being edited by the user. All normal checks remain enabled; serial Nx, bounded heaps and Jest recycling were used.
- Billing: 89 tests / 8 suites passed (protocol, uncertainty, revocation, stale leases, bank replay/funding/allocations, lifecycle and quota action/tenant boundaries).
- API security: 14 tests passed in the full gate (seven roles, foreign seller denial, forged input, envelopes, financial action separation).
- Prisma validate/generate and API/worker/billing builds passed.
- Disposable SQL fresh/upgrade migrations, SS-985 scope RLS, financial/provenance guards and stock concurrency passed. SS-990 checks deny human/callback/worker evidence and money forgery.
- ShellCheck on both changed shell scripts passed using the existing isolated 128 MB container.
- `ORCA_LOW_MEMORY=1` also splits staged lint into small serial batches, with the same
  Prettier/ESLint checks. This avoids retaining several package TypeScript programs
  in one lint process. Husky and the full `check:local` gate remain enabled.
- Existing integration suites that skip without their dedicated environment are not claimed as integration coverage. Disposable SQL and isolated runtime provide separate evidence.
- FE full gate passed: TypeScript, format, 419 tests, build; lint has zero errors and 23 preexisting warnings. Build reports its existing large-chunk warning.

Synthetic live HTTP financial/lifecycle smoke passed: custom draft/PDF/confirmation, worker initial invoice, fee-only payment remains PARTIAL/PENDING_ACTIVATION, full fee+deposit activation, idempotent receipt replay, overpayment recording without clearing Admin suspension, explicit funded Admin reactivation, and refusal of closeout with remaining deposit/operating balances. These were clearly labelled TEST ONLY fixtures in disposable DB; no real transfer or legal signature.

The human subsequently completed signing on the original disposable Owner account;
fresh contract/signing API reads reported ACCEPTED/COMPLETED with evidence. No real
bank transfer, notification delivery or production deployment was performed.

### Owner PDF preview regression

Basic and Standard are both published in the disposable catalog. Their original
PDF preview and prepared contract view now open inside ORCA without an asynchronous
popup. The bundled PDF worker renders one page at a time. Browser checks passed
with `window.open` blocked, both 16-page templates, page navigation/close, a 390 px
viewport, a failed download and fresh-link retry. API tests also deny a private
preview response after the auth revision changes.

The shared local MinIO instance allows the default web port 2324. The disposable
2326 runtime uses a localhost-only, 64 MB signed GET/HEAD proxy on port 9002 scoped
to `orca-ss990-test`; it adds CORS only for `http://localhost:2326`. Project MinIO
configuration is unchanged. Production storage CORS must match the real web
origin; private downloads remain signed and authorized.

Financial defaults come directly from tasklist SS-992 (plan fees/allowances),
SS-993 (3M deposit and 5M credit limit) and SS-995 (deposit + first-month fee).
The credit limit is not an additional initial charge. Refund/deduction conditions
require the agreed contract terms; this implementation does not invent an
unrestricted wallet or automatic refund policy.

The baseline [BR-52 mapping](ORCA-SRS-TRACEABILITY.md) also specifies the 3M
separate deposit and 5M credit limit. BR-40/BR-50 require an approved, evidenced
debt offset during termination and a remaining-deposit refund only after final
settlement. The handoff Report 3 snapshot's BWF-01 explicitly describes the first
invoice as deposit plus first-month fee. Settlement/refund orchestration remains
the S16 dependency; these references do not mean it is implemented by this task.

The live Owner Quotas regression was fixed by reading the plan under `tariff.read`, then restoring seller-scoped `contract.read` for aggregate usage. No RLS policy was weakened. Actual HTTP now returns Basic / 1 warehouse / 500 orders; new role/tenant unit tests and disposable SQL context assertions passed.

The financial smoke exposed a missing bank-notification RLS dependency. Additive migration `20261013001000_ss990_bank_notification_scope` authorizes only Accountant finance contexts tied to a verified BANK parent with matching seller/environment/merchant. It does not grant finance access to carrier reconciliation. Processed bank replay evidence is immutable; SQL tests cover foreign seller, merchant mismatch, unauthenticated inserts and update forgery.

## Manual test

FE `http://localhost:2326`; API `http://localhost:3006/api/v1`. Only disposable `ss990_test` PostgreSQL, isolated Redis/Mongo and a private test artifact bucket are used. API/worker heaps: 512 MB each; Vite: 384 MB. Do not point the fixture runtime at a project database.

Owner workspace: `ss990-test-2`; email is the user's selected signer; synthetic password is provided in the conversation. The first failed preparation is preserved. Its fixture owner was soft-deleted and a new fixture used, rather than forging successful state or issuing duplicate invitations.

Admin Plans/Quotas (including an actual selected seller), Owner Billing and Accountant Billing were exercised with their fixture logins; the Owner Contract page passed a 390 px mobile horizontal-overflow check. Enterprise switching clears inherited Basic/Standard values and requires explicit negotiated inputs.

Owner → Settings → Electronic contract → review prepared PDF → Sign. Final signature is supplied by the human. Worker verifies provider evidence, records acceptance and issues the invoice. Accountant → Billing → select seller → bank PDF evidence → verified reference/receipt. Fully funded verified initial obligations activate service. Use genuine evidence for real operations, not fixture evidence.

## Dependencies / limits

| Tasklist group | Boundary                                                                                                                                                    |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S12 / SS-985   | Reuses transaction-local RLS and FE auth-scope isolation.                                                                                                   |
| S14            | Published service/freight tariffs required; tariff editors/repricing separate.                                                                              |
| S16            | Final settlement/deposit offsets/refunds separate; closure refuses unresolved obligations/balances.                                                         |
| S17            | Recurring/storage invoices and effective-plan consumers separate. SS-990 issues initial invoice/exposes allowances.                                         |
| S53            | SePay adapter separate; verified bank flow works. No fake SePay/ReturnUrl credit.                                                                           |
| S23, S3/S4     | Warehouse/physical stock supply occupancy and closeout checks.                                                                                              |
| S32            | Persistence checks serviceStatus ACTIVE; historical BillingFacade stub remains a separate integration gap. Quota charging must consume effective-plan data. |
| S19/S52        | Durable events produced; actual welcome/notification delivery separate.                                                                                     |

Source tasklist does not identify individual ticket IDs or assignees for these groups. Do not invent ownership. Figma publication, real signature completion and these integrations are not already completed.

## Change hygiene

Preserve/exclude preexisting BE ERD/generator files and `scripts/sql/13-demo-super-admin-console.sql`. Preserve/exclude the unrelated Retry deletion in FE `PlatformStaffAssignments.tsx`. FE LF normalization changes no unrelated Git content; review actual diffs instead of line-ending status noise. Never commit private runtime/session config, signing URLs or access tokens.
