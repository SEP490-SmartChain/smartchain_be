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
