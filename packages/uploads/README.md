# Uploads

`POST /api/v1/uploads/presign` creates a short-lived `PUT` URL for direct browser uploads.
The request must include a supported `purpose`; the service owns the key/purpose policy instead of
allowing clients to choose arbitrary object keys. Purpose-level role authorization is enforced by
the central ORCA policy (`packages/iam/src/lib/domain/authz.ts`) at the API boundary, not by role
names inside this package.

- `AVATAR`: authenticated seller or PLATFORM user; JPEG, PNG, or WebP; maximum 5 MiB. Seller keys
  use `tenants/<tenantId>/users/<userId>/avatars/`; PLATFORM keys use
  `platform/users/<userId>/avatars/` without a seller workspace.
- `WORKSPACE_LOGO`: Tenant Admin only; JPEG, PNG, or WebP; maximum 5 MiB; object keys are scoped to
  `tenants/<tenantId>/workspace/logo/`.
- `RECONCILIATION`: Tenant Admin or Accountant; CSV, XLS, or XLSX; maximum 50 MiB; object keys are
  scoped to `tenants/<tenantId>/reconciliation/uploads/`.

The client must upload using the returned `Content-Type` header. Redis limits presign requests per
tenant and user (or the platform namespace and user, 10 requests per 60 seconds by default); quota exhaustion returns `429` with a
`Retry-After` response header.

`POST /api/v1/uploads/workspace-logo-url` accepts a private workspace logo object key and returns
a short-lived signed `GET` URL. Only Tenant Admins can request it, and the service only signs keys
inside the authenticated tenant's `tenants/<tenantId>/workspace/logo/` namespace.

`POST /api/v1/uploads/avatar-url` accepts a private avatar object key and returns a short-lived
signed `GET` URL for display. The service only signs keys under the authenticated tenant's
`tenants/<tenantId>/users/<userId>/avatars/` namespace. PLATFORM callers can read only their own
`platform/users/<userId>/avatars/` objects. Malformed, cross-user PLATFORM or cross-tenant keys return
`403`, while object-storage failures return `503`.

## Private receipt photos (SS-1071 / UC-39)

`EvidenceStorage` implements the shared storage port for the receipt workflow;
the generic upload-purpose endpoints above do not authorize receipt photos.
The caller derives a receipt/record key under live warehouse authorization.
See [receipt photo contract](../../docs/SS-1071-RECEIPT-PHOTOS.md).

Photo PUT signatures bind JPEG/PNG/WebP content type, size and SHA-256 checksum.
Confirmation uses HEAD then GET through `S3_ENDPOINT` to verify metadata, exact
bytes/hash and image signature. Browser signatures use `S3_PRESIGN_ENDPOINT`
(fallback: `S3_ENDPOINT`); deployments with an internal MinIO hostname must set
both endpoints appropriately. The API must be able to reach the internal endpoint.
This is signature validation, not a complete image decoder or malware scanner.
Storage failures remain retryable and never mark a photo verified.

Keep the bucket private and allow frontend-origin PUT/GET CORS with
`Content-Type` and `x-amz-checksum-sha256`. Photo uploads expire within 900 seconds;
private downloads within 300 seconds, or earlier if configured. Reusing a signed
PUT can only replay bytes under the original signed content type and checksum.

`npm exec nx -- run uploads:integration` performs six real S3-compatible checks
against a disposable loopback MinIO fixture. It requires
`ORCA_DISPOSABLE_STORAGE=1` and
`EVIDENCE_TEST_ENDPOINT=http://127.0.0.1:59100`, with the synthetic credentials
and private `orca-evidence-test` bucket defined in the integration fixture.
Never point this target at project or production storage. Normal unit tests
exclude this dedicated target; an ordinary unit pass does not prove object I/O.

## Receipt videos

Receipt-session evidence also accepts MP4/WebM up to 50 MiB, with bounded storage
verification, checksum and container-signature checks. Lot QC photos retain the
5 MiB image-only contract. See [web receiving contract](../../docs/RECEIVING-WEB-MEDIA.md).
