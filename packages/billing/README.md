# ORCA commercial onboarding (SS-990)

`@smartchain/billing` owns immutable plans/agreements, contracts, signNow verification, initial invoices, verified bank receipts and lifecycle. Import only through `src/index.ts`. API/worker are composition roots; dependencies are shared, db, iam and uploads. Business baseline: UC-08–UC-13 and BR-59. See [implementation handoff](../../docs/SS-990-IMPLEMENTATION-STATUS.md).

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

- `GET plans`, `GET published-terms`, `POST plan-versions`, `POST agreements`.
- `GET agreements/:id/preview`, `GET contracts`, `GET tenants/:tenantId/contracts`.
- `POST signing-requests`: stable operation UUID, agreement ID/version.
- `GET signing-requests/:id`, `POST signing-requests/:id/session`.
- `GET signing-requests/:id/original-pdf`, `signed-pdf`, `history`.
- `POST tenants/:tenantId/signing-requests/:requestId/reconcile`: UNKNOWN only.
- `POST custom-inquiries`, `GET tenants/:tenantId/custom-inquiries`.
- `POST tenants/:tenantId/custom-contracts`, `POST tenants/:tenantId/contracts/:id/signed-evidence`, `confirm`.
- `GET invoices`, `GET financial-sellers`, `GET tenants/:tenantId/invoices`.
- `POST tenants/:tenantId/invoices/:id/bank-evidence`, `bank-receipts`.
- `GET quotas`, `GET tenants/:tenantId/quotas`, `POST plan-changes`, `POST tenants/:tenantId/plan-changes/:id/schedule`.
- `POST closure-requests`, `POST tenants/:tenantId/service-status`, `POST tenants/:tenantId/finalize-closure`.
- `POST signnow/events`: Base64 HMAC-SHA256 `X-SignNow-Signature` over raw bytes.

PDF multipart uploads ≤20 MB. Mutable commands use version/reason as defined. Private links are short-lived/no-store; never log/persist signing URLs.

## Configuration / migration

API and worker need the same provider and private storage. No signNow secret in VITE config.

- `SIGNNOW_API_BASE_URL`: approved eval/production origin.
- `SIGNNOW_ACCESS_TOKEN`: server credential; empty disables signing.
- `SIGNNOW_TEMPLATE_ID`: one-signer normal document template member.
- `SIGNNOW_TIMEOUT_MS`: bounded timeout, default 15 seconds.
- `SIGNNOW_WEBHOOK_SECRET`: separate callback shared secret.
- `AUTH_WEB_ORIGIN`: ORCA signing return origin.
- `S3_ENDPOINT`, `S3_PRESIGN_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, credentials, `S3_FORCE_PATH_STYLE`: private artifacts/browser downloads.
- `BANK_MERCHANT_REF`: configured verified-bank merchant reference.
- API normal app role; worker `WORKER_DATABASE_URL` scoped worker role. No superuser/BYPASSRLS request path.

Use `.env.example`, never commit real credentials. The additive SS-990 migration was tested only on disposable PostgreSQL. Apply to project environments through reviewed deployment/cutover; do not fabricate accepted legacy contracts.

## Uncertainty and money

Persist COPY/INVITE attempts before network calls. Lost responses become UNKNOWN, not blind duplicate creates. Admin candidate reconciliation requires worker proof of origin/name/owner, frozen terms and exact signer/role. Only fulfilled provider invitation, matching signer history, private PDF/audit and fresh Owner authority accept a standard contract. Original PDF bytes identify templates; prepared/audited downloads have separate evidence hashes.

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
