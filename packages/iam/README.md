# @orca/iam

Nx tags: `type:feature`, `scope:iam`

Tenant, người dùng, vai trò, quyền RBAC, phiên đăng nhập, xác thực email, Super Admin console, quản lý trạng thái doanh nghiệp (đình chỉ / phục hồi).

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Authentication (SS-338)

Registration creates explicit UUIDs for the tenant, initial user, contact settings and
fallback Owner role. It does not rely on a database UUID default (initial migrations
have no such default). A PostgreSQL integration regression test covers registration
under app_user, the resulting Owner grant and PENDING_ACTIVATION service status.

`IamService` exposes login, refresh, authenticate and logout. `AuthGuard` denies anonymous
requests by default; opt public routes in with `PublicRoute`. Use `RequireRoles` (any role)
and `RequirePermissions` (all grants), then `CurrentUser` for the verified identity.
Workspace role assignments cannot confer SUPER_ADMIN. Platform users have no tenant identity.
Downstream repositories must pass `user.tenantId` to `PrismaService.withTenant`; never use
client tenant headers. Permission codes are loaded from the existing RBAC tables, not JWT claims.
An unknown or cross-scope role grant denies the whole account. Valid roles in
one actor scope union their authorized actions, even when a warehouse staff
role is held alongside an accountant role.

SS-1302 adds an independent seven-role permission matrix and a registered API,
field and private-download audit. Financial contract reads are Seller Owner
only; custom contract approval is Admin only (UC-08). See
[audit scope and verification](../../docs/SS-1302-PERMISSION-AUDIT.md).

See `docs/AUTH-SCOPE.md` for scope and acceptance scenarios. Access TTL is 900 seconds;
refresh lifetime is 7 days, with atomic rotation and immediate server-side session revocation.
Login, refresh and `/auth/me` additionally allowlist the live seller `serviceStatus`;
platform identities return null. This minimal state is available to Owner and Staff
without contract, invoice, deposit or other financial fields. Service inactivity
does not end the login session; the relevant business intake enforces its own gate.
Apply migration `20260906000000_auth_sessions` and the existing RLS bootstrap using the owner
before starting API with the restricted application role. Configure `JWT_ACCESS_SECRET`,
`JWT_REFRESH_SECRET` and `AUTH_WEB_ORIGIN`; deploy API and SPA on the same site for strict cookies.

Integration tests use an explicitly configured disposable database whose name ends in `_test`:

```bash
AUTH_TEST_OWNER_URL=postgresql://owner:password@localhost:5432/orca_auth_test \
AUTH_TEST_APP_URL=postgresql://app_user:password@localhost:5432/orca_auth_test \
npm exec nx -- run iam:integration
```

Apply migrations and `scripts/sql/00-rls-bootstrap.sql` to that test database first.
Unit tests run via `npm exec nx -- test iam`; HTTP contract tests run via `npm exec nx -- test api`.

## Sales Channel System API keys (SS-473)

External systems (ERP/POS/e-commerce) call orca with an `X-Api-Key` header instead of a JWT.
Mark such a route with `ApiKeyRoute(...scopes)`: it sets the metadata that makes the global
`AuthGuard` skip JWT **and** attaches `ApiKeyGuard`, so a route cannot drop JWT without checking a
key. Read the verified identity with `CurrentApiClient()`; the tenant always comes from the key.

- **Format**: `sck_<16 hex prefix>_<43 base64url secret>` (`adapters/api-key-codec.ts`). Only the
  prefix (unique) and a SHA-256 hash of the full key are stored in `tenant_api_keys`.
- **Lookup**: `PrismaApiKeyRepository` sets transaction-local `app.api_key_prefix`; RLS policy
  `api_key_prefix_lookup` (migration `20260924000000_api_key_prefix_lookup`) exposes only that
  active, unrevoked, undeleted, unexpired row before the tenant is known.
- **Errors**: malformed/unknown/revoked/expired key or wrong secret → generic 401
  `AUTH.UNAUTHENTICATED`; suspended or deleted workspace → 403 `AUTH.ACCOUNT_SUSPENDED`; missing
  scope → 403 `AUTH.FORBIDDEN`. Scopes live in `API_KEY_SCOPES`: `catalog:write`,
  `orders:write`, and the dedicated `notifications:deliver` scope.
- **WF-05 notification keys** must use `notifications:deliver` alone. Issuance binds
  the key to the current Seller Owner; the delegation is immutable and is checked
  with the live Owner grant by notification RLS. No Seller password/browser JWT is
  used by n8n. Accepted-work notification delivery can continue during intake
  suspension, while deleted tenants still deny; other scopes keep their existing
  ACTIVE gate. See [integration contract](../../docs/WF05-INTEGRATION-KEY.md).
- **Managing keys** (ORCA `SELLER_OWNER`, D8 v3 `apikey.manage` for writes and `apikey.read` for masked list; `ApiKeyManagementService`, `apps/api` `ApiKeysController`):
  - `POST /api/v1/iam/api-keys` `{ name (3–100), scopes, expiresInDays? (30|90|365) }` → 201
    `{ apiKey, rawKey }` with `Cache-Control: no-store`; `rawKey` is returned only here.
  - `GET /api/v1/iam/api-keys?limit=&cursor=` → keys newest first (`limit` ≤ 50, UUID cursor), never
    the hash. `status` is `ACTIVE`, `REVOKED` or derived `EXPIRED`.
  - `POST /api/v1/iam/api-keys/:id/revoke` → 200; 404 `IAM.API_KEY_NOT_FOUND`, 409
    `IAM.API_KEY_ALREADY_REVOKED`. Revocation keeps the row and takes effect on the next ERP request.
- **Last use**: a successful authentication updates `last_used_at` at most once per 60 seconds per
  key (`API_KEY_LAST_USED_RESOLUTION_MS`); rejected requests never touch it.
- **Audit**: issuing and revoking write `tenant.api_key_issued` / `tenant.api_key_revoked` outbox
  events in the same transaction; `TenantOutboxConsumerService` turns them into immutable
  `IAM_API_KEY_ISSUED` / `IAM_API_KEY_REVOKED` audit records (`entity_type: api_key`). Neither the
  raw key nor its hash is ever written to outbox, audit or logs.
- **Rolling deploy**: the tenant outbox consumer claims only the event types it handles, so an
  older worker leaves events introduced by a newer release `PENDING` instead of failing them.

CI runs the repository integration spec (`prisma-api-key.repository.integration.spec.ts`) and
`tenant-management.repository.integration.spec.ts` against real PostgreSQL after applying
`scripts/sql/00-rls-bootstrap.sql` (see `.github/workflows/reusable-node-ci.yml`).

## Workspace identity settings (SS-366)

`GET /api/v1/iam/workspace` returns the authenticated tenant's display name and private logo object
key. `PATCH /api/v1/iam/workspace` lets a Tenant Admin update either value; the display name is
trimmed and limited to 3–150 characters, while the logo key must belong to
`tenants/<tenantId>/workspace/logo/`. Persistence runs under `withTenant`, locks the tenant row and
writes a versioned `tenant.workspace_updated` outbox event in the same transaction. The worker
turns effective changes into an immutable `WORKSPACE_SETTINGS_UPDATED` audit record.

## Staff profile updates (SS-390)

`PATCH /api/v1/iam/users/:userId` updates `fullName`, `phone`, or `avatarUrl`. Tenant Admins may
update another staff account in their workspace; Dispatcher and Accountant accounts may only use
their own ID or `me`. Phone numbers use the canonical Vietnamese `0` plus nine digits format.
Avatars may be an HTTPS URL or a private object key scoped to the target user. Each effective
change writes a versioned `user.profile_updated` outbox event in the same transaction; the worker
turns it into an immutable `IAM_STAFF_PROFILE_UPDATED` audit record.

UC-16 also supports own PLATFORM profiles through the same endpoint (`me` or the current user ID).
PLATFORM callers cannot edit another user here. Apply migration
`20261015130000_platform_profile_avatar` before deploying: it adds nullable phone/avatar columns
and restricts `profile.update` to own profile fields and audit events. PLATFORM avatars use
`platform/users/<userId>/avatars/`. Login, refresh and `/auth/me` return the persisted fields.
Effective changes atomically emit `platform_user.profile_updated` with PLATFORM ownership and
no tenant; the existing audit consumer records the `platform_user` entity. No new environment
variables are required. Migration/RLS regression checks run only in the disposable fixture via
`packages/db/prisma/tests/run-postgres.sh`.

## Password Reset Requests (SS-346)

`POST /api/v1/auth/password-reset-requests` allows tenant users to initiate a password reset flow.
Scope is strictly link dispatching: no password alteration, no session modification or revocation, and tenant-only (no platform account recovery).

- **Request & Response**: Takes `{ "email": string }` (normalized: lowercase, trimmed, max 254 chars). Always returns generic 200 `{ "success": true, "data": { "messageKey": "auth.passwordResetRequested" } }` with `Cache-Control: no-store` to prevent account enumeration. Origin header is validated against `AUTH_WEB_ORIGIN`.
- **Rate Limits**: Atomic Redis Lua limiter enforcing 20 requests/15 minutes per IP (exceeding returns 429), 1 request/60 seconds cooldown per email, and 5 requests/1 hour per email (exceeding suppresses dispatch silently while returning generic 200). `TRUST_PROXY_HOPS` configures trusted hops for client IP extraction.
- **Link & Token**: Token is issued using HMAC-SHA256 (`<deliveryId>.<mac>`) over canonical context with dedicated `PASSWORD_RESET_SECRET` (64 hex characters required). The token secret is passed in the URL fragment (`#token=...`) so it is not sent in HTTP referrers. TTL is 900 seconds (15 minutes).
- **Worker & Delivery**: BullMQ queue `password-reset` processes `send-password-reset-link` jobs (single source of truth for delivery commands, `jobId = deliveryId`; no outbox events). The processor re-checks account eligibility, writes a hashed `UserToken` (`PASSWORD_RESET`, 900s) inside `withTenant`, and sends the email via `SmtpEmailTransport`. Retry, exponential backoff and de-duplication are handled by BullMQ (`attempts: 3`); an account that is no longer eligible when the job runs is skipped silently. There is no `PasswordResetDelivery` table or per-delivery status tracking.

## Password Reset Confirmation

`GET /api/v1/auth/verify-reset-token` (pre-flight check) and `POST /api/v1/auth/reset-password`
(consumes the one-time link and sets a new password).

- **Request & Response**: POST body is `{ token, newPassword, confirmNewPassword }`; the service
  rejects a mismatch (`AUTH.PASSWORD_RESET_CONFIRMATION_MISMATCH`) before ever hitting the rate
  limiter or repository. GET query is `{ token }`, always returns `{ "valid": boolean }`. Both
  always return `{ "success": true, "data": {...} }` on success, or the generic
  `AUTH.PASSWORD_RESET_TOKEN_INVALID` (400) error for any unknown/expired/used/ineligible token —
  no distinction is made to avoid an oracle. A new password identical to the current one returns
  its own `AUTH.PASSWORD_RESET_SAME_AS_CURRENT` (400) — safe to disclose since reaching that check
  already required a valid, unexpired token; the token is **not** consumed, so the same link works
  again with a different password. Origin header and `Cache-Control: no-store` match the request
  endpoint (GET uses `verifyAuthOriginForRead`, which skips the JSON content-type check since a
  bodyless GET never sends one).
- **Rate Limits**: both endpoints share a `PasswordResetRateLimiter.consumeConfirmAttempt` IP
  bucket (20 req/15 min), independent of the request-flow limiters.
- **Token Lookup**: `PasswordResetRepository.consumeResetToken`/`verifyResetToken` resolve the
  owning tenant via a pre-authentication SELECT on `user_tokens` (RLS policy
  `password_reset_token_lookup`, transaction-local `app.reset_token_hash`). `consumeResetToken`
  re-checks eligibility and same-password reuse (via `PasswordHasher.verify` against the current
  hash) **before** atomically claiming the token (`usedAt: null` conditional update) inside
  `withTenant`, so a rejected attempt never burns the token. `verifyResetToken` runs the identical
  eligibility check read-only, without ever claiming anything. No HMAC re-verification is needed —
  the `token_hash` lookup itself is the proof.
- **On success**: updates `user.passwordHash` (Argon2id via the existing `PasswordHasher`), marks
  every other outstanding `PASSWORD_RESET` token for that user as used, and revokes all of that
  user's active `refresh_tokens` (signs out every other session/device). The client is not
  auto-logged in.
- Platform accounts (Super Admin) are supported the same way `refresh_tokens` already supports
  both owner kinds: `user_tokens` gained a nullable `platform_user_id` column, a
  `user_tokens_owner_check` CHECK constraint, and a `platform_password_reset_owner` RLS policy.
  `PrismaPasswordResetRepository` branches on which owner column a resolved token/target has;
  `PasswordResetRequestService`, `password-reset-confirm.service.ts`, the DTOs, the controller and
  all error codes are unchanged because they were already owner-agnostic.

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

Staff invitation jobs use stable colon-free IDs (invitation-<user UUID>) accepted by BullMQ. Replaying the outbox retains the same queue ID; payloads contain IDs only. No migration or permission change is required.
