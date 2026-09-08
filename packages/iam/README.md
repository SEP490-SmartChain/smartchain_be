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

## Password Reset Requests (SS-346)

`POST /api/v1/auth/password-reset-requests` allows tenant users to initiate a password reset flow.
Scope is strictly link dispatching: no password alteration, no session modification or revocation, and tenant-only (no platform account recovery).

- **Request & Response**: Takes `{ "email": string }` (normalized: lowercase, trimmed, max 254 chars). Always returns generic 200 `{ "success": true, "data": { "messageKey": "auth.passwordResetRequested" } }` with `Cache-Control: no-store` to prevent account enumeration.
- **Rate Limits**: Atomic Redis Lua limiter enforcing 20 requests/15 minutes per IP (exceeding returns 429), 1 request/60 seconds cooldown per email, and 5 requests/1 hour per email (exceeding suppresses dispatch silently while returning generic 200).
- **Link & Token**: Token is issued using HMAC-SHA256 (`<deliveryId>.<hmac>`) over canonical context with dedicated `PASSWORD_RESET_SECRET` (64 hex characters). The token secret is passed in the URL fragment (`#token=...`) so it is not sent in HTTP referrers. TTL is 900 seconds (15 minutes).
- **Worker & Outbox**: BullMQ queue `password-reset` processes `send-password-reset-link` jobs. Worker creates `userToken` and `outboxEvent` (`PASSWORD_RESET_REQUESTED`) atomically with advisory lock inside `withTenant`. On SMTP success, the outbox record is marked `PUBLISHED` with `publishedAt`. On failure, `recordFailure` updates attempts and `lastError`.
