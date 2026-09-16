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

Implements the password reset confirmation endpoint (`POST /api/v1/auth/password-reset-confirmations`)
that consumes the one-time link issued by SS-346 and sets a new password for tenant accounts.

Acceptance scenarios:

- Request accepts `{ "token": string, "newPassword": string }`. `newPassword` must satisfy the same
  8–128 character, upper/lower/digit/special-character complexity rule as registration.
- Origin verification and `Cache-Control: no-store` are applied identically to the request endpoint.
- Rate limiting: a dedicated IP bucket (20 req/15 min) throttles confirmation attempts independently
  of the request-flow limiters.
- Token lookup is pre-authentication: `set_config('app.reset_token_hash', ...)` in a dedicated
  transaction, matched against `user_tokens` by exact `token_hash` via the `password_reset_token_lookup`
  RLS policy (migration `20260916000000_password_reset_token_lookup`). An already-used, expired, or
  unknown token is indistinguishable at this stage — the row is simply not visible.
- Once the owning tenant is known, an atomic conditional update (`usedAt: null` guard) claims the
  token inside `withTenant`. A losing concurrent claim, or an account/tenant that is no longer
  `ACTIVE`, both return the single generic `AUTH.PASSWORD_RESET_TOKEN_INVALID` (400) error — the
  reason is never disclosed to the client.
- On success: the user's `password_hash` is updated (Argon2id), every other outstanding
  `PASSWORD_RESET` token for that user is marked used, and **all active `refresh_tokens` for the
  user are revoked** (every other session/device is signed out). The response returns only
  `{ "messageKey": "auth.passwordResetConfirmed" }` — the client is not auto-logged in and must
  sign in again with the new password.
- Platform account password recovery remains a separate story; this endpoint only resolves tenant
  `users` (never `platform_users`).
