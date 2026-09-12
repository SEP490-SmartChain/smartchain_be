# @smartchain/iam

Nx tags: `type:feature`, `scope:iam`

Tenant, người dùng, vai trò, quyền RBAC, phiên đăng nhập, xác thực email, Super Admin console, cấu hình webhook đầu ra, đo lường tài nguyên theo tenant. Ánh xạ FE-01 → FE-07.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Authentication (SS-338)

`IamService` exposes login, refresh, authenticate and logout. `AuthGuard` denies anonymous
requests by default; opt public routes in with `PublicRoute`. Use `RequireRoles` (any role)
and `RequirePermissions` (all grants), then `CurrentUser` for the verified identity.
Workspace role assignments cannot confer SUPER_ADMIN. Platform users have no tenant identity.
Downstream repositories must pass `user.tenantId` to `PrismaService.withTenant`; never use
client tenant headers. Permission codes are loaded from the existing RBAC tables, not JWT claims.

See `docs/AUTH-SCOPE.md` for scope and acceptance scenarios. Access TTL is 900 seconds;
refresh lifetime is 7 days, with atomic rotation and immediate server-side session revocation.
Apply migration `20260906000000_auth_sessions` and the existing RLS bootstrap using the owner
before starting API with the restricted application role. Configure `JWT_ACCESS_SECRET`,
`JWT_REFRESH_SECRET` and `AUTH_WEB_ORIGIN`; deploy API and SPA on the same site for strict cookies.

Integration tests use an explicitly configured disposable database whose name ends in `_test`:

```bash
AUTH_TEST_OWNER_URL=postgresql://owner:password@localhost:5432/smartchain_auth_test \
AUTH_TEST_APP_URL=postgresql://app_user:password@localhost:5432/smartchain_auth_test \
npm exec nx -- run iam:integration
```

Apply migrations and `scripts/sql/00-rls-bootstrap.sql` to that test database first.
Unit tests run via `npm exec nx -- test iam`; HTTP contract tests run via `npm exec nx -- test api`.

## Password Reset Requests (SS-346)

`POST /api/v1/auth/password-reset-requests` allows tenant users to initiate a password reset flow.
Scope is strictly link dispatching: no password alteration, no session modification or revocation, and tenant-only (no platform account recovery).

- **Request & Response**: Takes `{ "email": string }` (normalized: lowercase, trimmed, max 254 chars). Always returns generic 200 `{ "success": true, "data": { "messageKey": "auth.passwordResetRequested" } }` with `Cache-Control: no-store` to prevent account enumeration. Origin header is validated against `AUTH_WEB_ORIGIN`.
- **Rate Limits**: Atomic Redis Lua limiter enforcing 20 requests/15 minutes per IP (exceeding returns 429), 1 request/60 seconds cooldown per email, and 5 requests/1 hour per email (exceeding suppresses dispatch silently while returning generic 200). `TRUST_PROXY_HOPS` configures trusted hops for client IP extraction.
- **Link & Token**: Token is issued using HMAC-SHA256 (`<deliveryId>.<mac>`) over canonical context with dedicated `PASSWORD_RESET_SECRET` (64 hex characters required). The token secret is passed in the URL fragment (`#token=...`) so it is not sent in HTTP referrers. TTL is 900 seconds (15 minutes).
- **Worker & Delivery**: BullMQ queue `password-reset` processes `send-password-reset-link` jobs (single source of truth for delivery commands, `jobId = deliveryId`; no outbox events). The processor re-checks account eligibility, writes a hashed `UserToken` (`PASSWORD_RESET`, 900s) inside `withTenant`, and sends the email via `SmtpEmailTransport`. Retry, exponential backoff and de-duplication are handled by BullMQ (`attempts: 3`); an account that is no longer eligible when the job runs is skipped silently. There is no `PasswordResetDelivery` table or per-delivery status tracking.
