# Authentication scope — SS-338

Sources: Report 1 §6.1 IAM, Report 2 Sprint 1, Report 3 §3.2.1 and §3.1.4;
SmartChain_Task_List.xlsx Task List rows 73–75 and SmartChain_Task_List_VN_TheoMa.xlsx
Danh Sach Cong Viec row 12 (story 1-3). Jira ticket mapping comes from the supplied screenshot.

SS-338 implements email/password login for platform and workspace users, HS256 access JWTs
(15 minutes), HttpOnly refresh cookies (7 days), session refresh/logout, current identity,
and server-side role/permission guards. SS-339 documents this API. SS-340 connects the SPA.
Registration, activation, password recovery and staff/role administration are separate stories.

Acceptance scenarios before implementation:

- Active platform/tenant identities log in; response exposes only safe profile fields.
- Missing/invalid email/password returns 400; unknown email/wrong password returns generic 401.
- Locked/deleted user or suspended/deleted workspace cannot establish or continue a session.
- Tenant users cannot acquire SUPER_ADMIN through workspace role assignments.
- Invalid signature, wrong token kind/audience/issuer, expiration and revocation return 401.
- Refresh is atomic: one of two concurrent rotations wins; old credentials cannot refresh again.
- Logout revokes the session immediately, including previously issued access tokens.
- Role and permission changes apply on the next protected request; missing grants return 403.
- Tenant context comes from the validated identity; request body/header cannot override it.
- Remember session controls persistent cookie lifetime; refresh never extends the original expiry.
- Public health remains public; protected routes deny anonymous users by default.
- Credentials and refresh cookies do not appear in JSON responses or request logs.

A pre-authentication RLS SELECT policy permits only exact normalized email lookup in users;
all subsequent user/role/session operations use transaction-local tenant identity. It does
not grant pre-authentication writes or access to other tenant tables. Runtime uses app_user.
The email is a login selector, never an authenticated tenant context. If credentials match
multiple accounts, login fails closed; an optional workspace slug disambiguates tenant login.
Platform accounts use a separate session owner and never enter a tenant context.

## Sales Channel System API Key Scope — SS-473

Machine-to-machine authentication for external systems (ERP/POS/e-commerce) that push data into
SmartChain, first used by FE-23 Sync SKU Catalog (`POST /api/v1/ingest/products`). Tenant Admins
issue, list and revoke keys through `/api/v1/iam/api-keys` (Settings → API Keys in the SPA).

Acceptance scenarios:

- Routes declared with `ApiKeyRoute(...)` accept only the `X-Api-Key` header; a Bearer JWT alone
  returns 401 and is never looked up.
- Missing, malformed, unknown, revoked, soft-deleted or expired keys and a wrong secret all return
  the same 401 `AUTH.UNAUTHENTICATED`, so the endpoint is not an oracle for valid prefixes.
- A key whose workspace is suspended or deleted returns 403 `AUTH.ACCOUNT_SUSPENDED` (SRS Suspend
  Tenant: subsequent API requests return 403).
- A key without the route's scope returns 403 `AUTH.FORBIDDEN`; unknown stored scopes are ignored.
- Tenant context comes only from the key; a `tenantId` in the body is rejected by validation.
- Only the key prefix and a SHA-256 hash are stored; the secret is compared in constant time and
  never logged.
- The pre-authentication lookup uses RLS policy `api_key_prefix_lookup` with transaction-local
  `app.api_key_prefix`; it grants no writes and no access to other keys.
- Only Tenant Admins manage keys; Dispatcher and Accountant receive 403 and the tenant always comes
  from the JWT.
- The raw key is returned once, in the issue response with `Cache-Control: no-store`; listings and
  audit records expose only the public prefix.
- A revoked or expired key is rejected with 401 on the next request; revoking twice returns 409
  `IAM.API_KEY_ALREADY_REVOKED` without a second audit record.
- Issuing and revoking produce immutable audit records through the outbox in the same transaction.
- FE-23 sync calls share one per-tenant quota across all of the tenant's keys (default 120 calls per
  60 seconds, `CATALOG_SYNC_RATE_LIMIT_*`); exceeding it returns 429 `CATALOG.SYNC_RATE_LIMITED`
  with `Retry-After` before any write, and a Redis outage fails closed with 503.

## Password Reset Request Scope — SS-346

SS-346 implements the password reset request endpoint (`POST /api/v1/auth/password-reset-requests`)
for tenant accounts. Token consumption / confirmation, password changes, and platform account password
recovery are separate stories.

Acceptance scenarios:

- Request accepts `{ "email": string }` and returns generic 200 with `auth.passwordResetRequested` and `Cache-Control: no-store`.
- Origin verification: requests validate `Origin` header against `AUTH_WEB_ORIGIN` using `verifyAuthOrigin`.
- Trusted proxy: `TRUST_PROXY_HOPS` (default 0; set to 1 behind reverse proxy such as Traefik) ensures accurate client IP detection for rate limiting.
- Pre-auth user lookup uses `set_config('app.login_email', ...)` in a dedicated transaction.
- If email matches an eligible active tenant user, a BullMQ command is enqueued (`password-reset` queue, job `send-password-reset-link`, `jobId = deliveryId`).
  - Architectural exception: BullMQ is the single source of truth for reset delivery commands; zero `OutboxEvent` records are written.
- Worker processor (`packages/iam/src/lib/processors/password-reset.processor.ts`):
  - Validates the job shape; a malformed job is dropped as unrecoverable.
  - Recomputes `expiresAt` from `requestedAt + 900s`; if already past, nothing is sent.
  - In one `withTenant` transaction re-checks the account is still active and the email digest still matches, then writes a hashed `UserToken` (`PASSWORD_RESET`, HMAC-SHA256, 900s TTL). Re-running the same `deliveryId` is idempotent.
  - Sends the email via `SmtpEmailTransport`.
  - Delivery reliability (retry, exponential backoff, dedup) is provided by BullMQ (`attempts: 3`); there is no `PasswordResetDelivery` table or per-delivery status tracking.
- If the account is unknown, deleted, locked, platform-only, belongs to a suspended tenant, or stops being eligible before the job runs, generic 200 is still returned and no email is sent.
- Rate limiting: 20 req/15 min per IP (429), 1 req/60s cooldown per email, 5 req/1 hour per email (suppressed silently).
- No plaintext token or email/IP digests stored in database or logs. Link passes deterministic token (`<deliveryId>.<mac>`) in URL fragment (`#token=...`). Token secret is configured via `PASSWORD_RESET_SECRET`.

## Password Reset Confirmation Scope

Implements two endpoints that consume the one-time link issued by SS-346 and set a new password
for tenant accounts:

- `GET /api/v1/auth/verify-reset-token?token=...` — read-only pre-flight check.
- `POST /api/v1/auth/reset-password` — consumes the token and sets the new password.

Acceptance scenarios:

- The POST body is `{ "token": string, "newPassword": string, "confirmNewPassword": string }`.
  `newPassword` must satisfy the same 8–128 character, upper/lower/digit/special-character
  complexity rule as registration; the server rejects (400
  `AUTH.PASSWORD_RESET_CONFIRMATION_MISMATCH`) when `confirmNewPassword` does not equal
  `newPassword`, and rejects (400 `AUTH.PASSWORD_RESET_SAME_AS_CURRENT`) when the new password
  equals the account's current password — a legitimate token can be retried immediately with a
  different password in that case, since it is not consumed.
- The GET query is `{ "token": string }` and always returns generic 200 `{ "valid": boolean }` —
  never a 404/400 for an unknown token — so a client can show an "invalid link" state before the
  user fills in a new password, without the endpoint itself becoming an oracle.
- Origin verification and `Cache-Control: no-store` are applied to both endpoints; the GET uses a
  origin-only check (no JSON content-type requirement, since browsers send no `Content-Type` for a
  bodyless GET).
- Rate limiting: both endpoints share a dedicated IP bucket (20 req/15 min), independent of the
  request-flow limiters.
- Token lookup is pre-authentication: `set_config('app.reset_token_hash', ...)` in a dedicated
  transaction, matched against `user_tokens` by exact `token_hash` via the `password_reset_token_lookup`
  RLS policy (migration `20260916000000_password_reset_token_lookup`). An already-used, expired, or
  unknown token is indistinguishable at this stage — the row is simply not visible.
- Once the owning tenant is known, an atomic conditional update (`usedAt: null` guard) claims the
  token inside `withTenant`. A losing concurrent claim, or an account/tenant that is no longer
  `ACTIVE`, both return the single generic `AUTH.PASSWORD_RESET_TOKEN_INVALID` (400) error — the
  reason is never disclosed to the client. The GET endpoint runs the same eligibility check without
  ever claiming the token.
- On success: the user's `password_hash` is updated (Argon2id), every other outstanding
  `PASSWORD_RESET` token for that user is marked used, and **all active `refresh_tokens` for the
  user are revoked** (every other session/device is signed out). The response returns only
  `{ "messageKey": "auth.passwordResetConfirmed" }` — the client is not auto-logged in and must
  sign in again with the new password.
- Platform accounts (Super Admin) are supported using the same dual-owner pattern `refresh_tokens`
  already uses (SS-338): `user_tokens` has a nullable `platform_user_id` column, a
  `user_tokens_owner_check` CHECK constraint enforcing exactly one owner kind, and a
  `platform_password_reset_owner` RLS policy mirroring `platform_session_owner`. SRS §3.2.2/§3.2.3
  list Super Admin as an actor of this flow; this was flagged in PR #61 review and implemented in
  the same PR (migration `20260917000000_password_reset_platform_owner`).
