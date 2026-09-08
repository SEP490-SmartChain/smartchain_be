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
- Pre-auth user lookup uses `set_config('app.login_email', ...)` in a dedicated transaction.
- If email matches an eligible active tenant user, BullMQ command is enqueued; worker issues HMAC-SHA256 token, records tokenHash and outbox event atomically with advisory lock in `withTenant`, and sends email via SMTP.
- If email is unknown, deleted, locked, platform-only, or belongs to a suspended tenant, generic 200 is still returned; no email is sent.
- Rate limiting: 20 req/15 min per IP (429), 1 req/60s cooldown per email, 5 req/1 hour per email (suppressed silently).
- No plaintext token or email/IP digests stored in database or logs. Link passes token in URL fragment (`#token=...`).
