# Uploads

`POST /api/v1/uploads/presign` creates a short-lived `PUT` URL for direct browser uploads.
The request must include a supported `purpose`; the service owns the key/purpose policy instead of
allowing clients to choose arbitrary object keys. Purpose-level role authorization is enforced by
the central ORCA policy (`packages/iam/src/lib/domain/authz.ts`) at the API boundary, not by role
names inside this package.

- `AVATAR`: any authenticated tenant user; JPEG, PNG, or WebP; maximum 5 MiB; object keys are
  scoped to `tenants/<tenantId>/users/<userId>/avatars/`.
- `WORKSPACE_LOGO`: Tenant Admin only; JPEG, PNG, or WebP; maximum 5 MiB; object keys are scoped to
  `tenants/<tenantId>/workspace/logo/`.
- `RECONCILIATION`: Tenant Admin or Accountant; CSV, XLS, or XLSX; maximum 50 MiB; object keys are
  scoped to `tenants/<tenantId>/reconciliation/uploads/`.

The client must upload using the returned `Content-Type` header. Redis limits presign requests per
tenant and user (10 requests per 60 seconds by default); quota exhaustion returns `429` with a
`Retry-After` response header.

`POST /api/v1/uploads/workspace-logo-url` accepts a private workspace logo object key and returns
a short-lived signed `GET` URL. Only Tenant Admins can request it, and the service only signs keys
inside the authenticated tenant's `tenants/<tenantId>/workspace/logo/` namespace.

`POST /api/v1/uploads/avatar-url` accepts a private avatar object key and returns a short-lived
signed `GET` URL for display. The service only signs keys under the authenticated tenant's
`tenants/<tenantId>/users/<userId>/avatars/` namespace; malformed or cross-tenant keys return
`403`, while object-storage failures return `503`.
