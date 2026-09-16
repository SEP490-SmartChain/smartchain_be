# @smartchain/iam

Nx tags: `type:feature`, `scope:iam`

Tenant, người dùng, vai trò, quyền RBAC, phiên đăng nhập, xác thực email, Super Admin console, quản lý trạng thái doanh nghiệp (đình chỉ / phục hồi).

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

## Password Reset Confirmation

`POST /api/v1/auth/password-reset-confirmations` consumes the one-time link and sets a new password.

- **Request & Response**: `{ token, newPassword }`. Always returns `{ "success": true, "data": { "messageKey": "auth.passwordResetConfirmed" } }` on success, or the generic `AUTH.PASSWORD_RESET_TOKEN_INVALID` (400) error for any unknown/expired/used/ineligible token — no distinction is made to avoid an oracle. Origin header and `Cache-Control: no-store` match the request endpoint.
- **Rate Limits**: a dedicated `PasswordResetRateLimiter.consumeConfirmAttempt` IP bucket (20 req/15 min), independent of the request-flow limiters.
- **Token Lookup**: `PasswordResetRepository.consumeResetToken` resolves the owning tenant via a pre-authentication SELECT on `user_tokens` (RLS policy `password_reset_token_lookup`, transaction-local `app.reset_token_hash`), then atomically claims the token (`usedAt: null` conditional update) inside `withTenant`. No HMAC re-verification is needed — the `token_hash` lookup itself is the proof.
- **On success**: updates `user.passwordHash` (Argon2id via the existing `PasswordHasher`), marks every other outstanding `PASSWORD_RESET` token for that user as used, and revokes all of that user's active `refresh_tokens` (signs out every other session/device). The client is not auto-logged in.
- Platform account recovery is out of scope; only tenant `users` are resolved.

See `docs/AUTH-SCOPE.md` for the full acceptance scenarios.

## Tenant Management & Super Admin Console (SS-354)

`TenantManagementService` cung cấp các use-case quản trị dành cho Super Admin:

- `GET /v1/platform/tenants`: Liệt kê doanh nghiệp với phân trang keyset (`limit` tối đa 50, mặc định 20), tìm kiếm theo tên, slug, hoặc email admin đăng ký, lọc theo trạng thái và khoảng thời gian đăng ký.
- `GET /v1/platform/tenants/:idOrSlug`: Xem chi tiết thông tin định danh, hạn mức realtime, người quản trị, và lịch sử đình chỉ / phục hồi mà không làm rò rỉ danh sách nhân sự nội bộ của tenant (`data minimization`).
- `PATCH /v1/platform/tenants/:id/status`: Chuyển đổi trạng thái doanh nghiệp giữa `ACTIVE` và `SUSPENDED`.

### Kiến trúc Ports & Adapters

- **`TenantManagementRepository`**: Quản lý persistence trên PostgreSQL/Prisma. Tuân thủ nghiêm ngặt PostgreSQL `FORCE ROW LEVEL SECURITY`:
  - Mỗi tenant được đọc trong transaction `withTenant(id)` để load đúng thông tin gói cước, chỉ số sử dụng và quản trị viên mà không bị RLS chặn.
  - Tìm kiếm theo email dùng policy `auth_email_lookup` qua `app.login_email` để tra cứu `tenantId`.
  - Khóa hàng tranh chấp bằng `SELECT ... FOR UPDATE` và conditional update chống race condition khi có nhiều request đồng thời.
  - Xóa bỏ dữ liệu vòng đời cũ (stale lifecycle settings) khi chuyển đổi qua lại giữa SUSPENDED và ACTIVE.
- **`TenantAccessCachePort` / `RedisTenantAccessAdapter`**:
  - Khi SUSPENDED: Kích hoạt cờ chặn `tenant:${id}:status = SUSPENDED`, đặt blacklist `auth:blacklist:tenant:${id} = 1`, quét và xóa sạch các cache keys liên quan (`ratelimit:*`, `quota:*`, `apikey:*`).
  - Hỗ trợ cơ chế retry tự động 3 lần với exponential backoff.
- **`AuditLogPort` / `MongoAuditLogAdapter`**:
  - Ghi bản ghi audit trail bất biến vào MongoDB collection `audit_logs` với action chuẩn hóa (`TENANT_SUSPENDED`, `TENANT_UNSUSPENDED`) và ghi đúng `oldStatus`. Tự động retry tối đa 3 lần.
- **`TenantNotificationPort` / `SmtpTenantNotificationAdapter`**:
  - Gửi email thông báo trạng thái tới Tenant Admin, tự động escape HTML đầu vào và mask email trong log vận hành.
