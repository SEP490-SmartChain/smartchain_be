# SS-1302 — field, API and download permission audit

## Scope and source

Backend snapshot: `origin/develop` at `8f58941`, on
`codex/SS-1302-permission-audit`. SS-990 remains on
`SS-990-plans-contract-signnow` at `f588f13`; its commercial endpoints, templates,
workers and acceptance testing are not included in this audit.

Expected behavior follows the working ORCA baseline recorded in
[traceability](ORCA-SRS-TRACEABILITY.md), especially UC-08, UC-14–17,
UC-18–29, UC-31–41, UC-46–47, BR-01/02/41/42/44 and NFR-12/16/19,
and [conventions §8/13](CODE-CONVENTIONS.md). Original Report 1–3 files were not
found in this workspace; report approval is not independently verified. This
audit does not establish compliance of unimplemented use cases.

The seven tested roles are `ORCA_ADMIN`, `OPS_DISPATCHER`,
`WAREHOUSE_MANAGER`, `WAREHOUSE_STAFF`, `ORCA_ACCOUNTANT`, `SELLER_OWNER`
and `SELLER_STAFF`. Tenant identities access their own seller; operational
platform roles require current warehouse assignments. Multi-role grants union
only within one actor scope and use the roles granted the particular action,
not another role's warehouse reach.

## Acceptance scenarios

- Independently specified expected results cover all 26 core actions and every
  implemented resource action used by the current transport inventory.
- Every registered controller and HTTP handler is accounted for. A new
  controller/handler requires a new audit entry; unknown actions and intentionally
  closed legacy reservation routes do not gain access.
- Every protected transport gate is exercised for all seven roles and without
  authentication. Public and API-key routes are classified separately; API-key
  routes must retain their credential guard.
- Cross-seller resource access, unassigned/revoked warehouses, mixed scopes,
  legacy roles and attempts to borrow another role's global warehouse reach deny.
- Staff receiving and photo reads return operational field allowlists, including
  nested lines/counts/lots. COD, order value, invoices, recipient contact and
  secrets do not appear when the internal fixture contains those fields.
- Only assigned Staff/Manager may request a confirmed receipt-photo download.
  Revocation, unassigned warehouse, missing scoped IDs, unverified evidence,
  arbitrary storage keys and anonymous requests cannot reach the storage signer.
- PostgreSQL isolation is tested with non-owner, non-superuser roles in a
  disposable container; mocked DB ports in HTTP tests are not RLS evidence.

## API inventory and role boundaries

The executable per-handler inventory is
[`ss-1302-route-permissions.spec.ts`](../apps/api/src/app/ss-1302-route-permissions.spec.ts).
It checks actual `AuthGuard` and `OrcaActionGuard` with reflected metadata.
It does not invoke business handlers. Additional handler restrictions are covered
by their HTTP/service suites and must not be inferred from a broader transport gate.

| API group                                               | Allowed boundary                                                    | Additional restriction / evidence                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Auth/register/email/reset/invitation acceptance; health | Explicit public routes                                              | Token/origin/input validation still applies; auth suites                 |
| Auth `me`                                               | Authenticated identity                                              | Safe own profile; auth response tests                                    |
| SKU catalog                                             | Seller Owner                                                        | Own seller; priced fields never reach Seller Staff; catalog tests        |
| ERP SKU/order ingestion                                 | Scoped API key                                                      | Credential guard, tenant derived from key; ingestion tests               |
| API-key issue/list/revoke                               | Seller Owner                                                        | Raw key only on issue, `no-store`; masked lists, no hash; API-key suites |
| Seller staff administration                             | Seller Owner                                                        | Fixed Seller Staff role; Staff profile update only for self              |
| Platform staff/assignment                               | Admin                                                               | Current grants and assignment constraints; staff suites                  |
| Workspace settings                                      | Seller Owner                                                        | Own seller; logo path authorization                                      |
| Seller ASN lifecycle                                    | Owner/Staff                                                         | Own seller; no stock posting from declaration                            |
| Warehouse ASN directory/detail                          | Admin/Ops/Manager/Staff and scoped seller read grants               | Warehouse read projection and live scope; ASN suites                     |
| Receiving counts                                        | Staff write; platform receiving read context                        | Action and warehouse checked; real projection HTTP audit                 |
| Receipt QC/discrepancy/review/posting                   | Staff/Manager reads; Staff QC/discrepancy/posting; Manager approval | Exact action, current warehouse and state/evidence checks                |
| Receipt photos                                          | Staff upload/confirm; Staff/Manager read/download                   | Original uploader confirms; only confirmed files are signed              |
| Stock list/summary                                      | Owner/Staff                                                         | Own seller; no SKU pricing or other seller stock                         |
| Lot/bin positions                                       | Owner/Staff/Manager                                                 | Handler narrows `inventory.read`; assigned warehouse for Manager         |
| Immutable stock ledger                                  | Owner/Ops/Manager                                                   | Handler excludes Seller Staff; no actor contact information              |
| Legacy reservation list/summary/release                 | Nobody                                                              | Intentionally fail closed until an approved action exists                |
| Carrier registry/accounts                               | Admin                                                               | Masked credential projection; account suites                             |
| Platform dashboard/tenant management                    | Admin                                                               | Status mutation also requires its specific action                        |
| Rules                                                   | Admin/Ops                                                           | Scoped rules and targets, current assignment, publication/state rules    |
| Warehouse directory/calendar                            | Eligible seller/platform directory roles                            | Platform ownership and scope; excludes Accountant directory grant        |
| Warehouse create/status                                 | Admin                                                               | Status checks retain accepted work                                       |
| Warehouse metadata/calendar/layout writes               | Assigned Manager                                                    | Admin layout access is read-only                                         |
| Warehouse outstanding/downtime reads                    | Admin/Ops/Manager                                                   | Assigned scope except explicit all-warehouse role                        |
| Webhook endpoint management                             | Seller Owner                                                        | Own seller, secret only on issue/rotate; masked normal reads             |
| Generic upload/download URLs                            | Authenticated transport gate                                        | Avatar tenant scope; logo Owner; reconciliation upload closed            |

Core policy corrections found by the independent matrix:

1. `contract.read` granted Seller Staff access to financial contract terms.
   It now grants Seller Owner only.
2. `contract.approve` granted Accountant contract approval.
   It now grants Admin only; accounting receipt verification is a separate action.

The regression matrix failed for both grants before the correction. This changes
only core IAM policy; no SS-990 branch or commercial implementation was edited.

## Field and file boundaries

| Response / artifact    | Allowlist / restriction                                                               | Evidence                                                                |
| ---------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Receiving header       | Receipt ID/version/status, ASN ID/code/status, operational lines                      | Real `ReceiptCountService` through HTTP                                 |
| Receiving line         | ID/number/SKU/name, expiry configuration, physical count                              | Exact nested response comparison                                        |
| Count                  | ID, receipt/line references, quantity, revision, timestamp, lot confirmations         | Actor internals/hash/financial/PII markers excluded                     |
| Count lot              | Record/lot ID/code, actual/quarantined quantities, QC/status, physical dates          | Exact nested response comparison                                        |
| Receipt photo list     | ID, record ID, MIME, bytes, creation/verification timestamps                          | Exact projection with internal fields present in DB fixture             |
| Receipt photo download | ID, signed URL, expiry                                                                | No client storage-key selector; scoped record/photo query before signer |
| Carrier account read   | IDs, mapping metadata, `maskedPreview`, status, version/timestamps, carrier name/code | `carrierAccountProjection`; existing account tests                      |
| API-key normal read    | Key ID/name/prefix/scopes/status/expiry/use timestamps                                | Existing repository and API-key tests; hash/raw key excluded            |
| Warehouse ASN          | Operational warehouse projection                                                      | Existing `warehouseAsn` mapper and ASN suites                           |
| Inventory reads        | Explicit SQL/response read models; stock quantities, lot/bin and source evidence      | Existing inventory unit/integration and HTTP suites                     |

CSV/XLSX/PDF business exports and outbound packing labels are not registered in
this backend snapshot. They are **not verified**, rather than treated as passed.
No new exporter or label flow is introduced by SS-1302. When implemented, they
must enter this inventory with explicit action, row scope, column allowlist and
download-authorization tests. Optional AI retrieval and retention jobs are also
outside the implemented transport audit.

Previously issued signed URLs remain valid until their expiry (at most five
minutes for receipt images); revocation prevents issuing a new URL, not revoking
an existing storage signature. This is the existing documented photo contract.

## Verification and memory

Run tasks sequentially, with one Jest worker (`--runInBand`), Nx daemon/TUI off,
and a bounded Node heap. The default all-controller ts-jest program exceeded
768 MiB and 1 GiB heap limits. Runtime tests therefore use a **command-local**
isolated transform and are paired with a separate strict `tsc --noEmit` check;
repository Jest/TypeScript/CI configuration is unchanged.

PowerShell commands use `npm.cmd` so npm forwards flags through the Windows shim:

```powershell
$env:NX_DAEMON='false'
$env:NX_TUI='false'
$env:NX_NO_CLOUD='true'
$env:NODE_OPTIONS='--max-old-space-size=768'
npm.cmd exec -- nx run iam:test --skip-nx-cache --runInBand --testPathPatterns=ss-1302 --globals='{\"ts-jest\":{\"isolatedModules\":true}}'
npm.cmd exec -- nx run api:test --skip-nx-cache --runInBand --testPathPatterns=ss-1302 --globals='{\"ts-jest\":{\"isolatedModules\":true}}'
```

Strict `tsc --noEmit` for both API and IAM test projects passed on 2026-10-13.
The full API suite passed 961 tests (40 suites); IAM passed 511 tests (52 suites).
The disposable PostgreSQL runner passed fresh and upgrade migration replay,
non-owner RLS assertions for all seven roles, seller/warehouse isolation, revoked
scope and pooled context, plus the last-unit race scenario. No project database
was used.

The mandatory full local gate can retain its normal strict Jest transformation
with a 2 GiB heap and one task/worker:

```powershell
$env:PATH='D:/Git/Git/bin;'+$env:PATH
$env:NX_DAEMON='false'
$env:NX_TUI='false'
$env:NX_NO_CLOUD='true'
$env:NODE_OPTIONS='--max-old-space-size=2048'
$env:CHECK_LOCAL_PARALLEL='1'
$env:CHECK_LOCAL_JEST_WORKERS='1'
npm.cmd run check:local
```

The optional concurrency controls preserve every target and assertion and retain
the existing defaults when unset. The full gate passed: lint/build/runtime-check
for 19 projects and test for 18 projects, with 1,999 tests passed and 294 existing
integration tests skipped because their explicit test-service URLs were absent.
The separate strict API/IAM test-project checks passed; Nx does not infer a
`typecheck` target here merely because the gate names it.
`bash -n scripts/check-local.sh` and all five
Compose `config --quiet` checks passed with synthetic environment values.
ShellCheck is not installed locally; Docker's image-list endpoint returned HTTP
500 when checking for a container fallback. That static check is not verified.
Integration suites needing explicit test URLs are not counted as verified when
skipped; empty package suites are not evidence for their unimplemented UCs.
Project/production DB URLs are never used by this audit.
