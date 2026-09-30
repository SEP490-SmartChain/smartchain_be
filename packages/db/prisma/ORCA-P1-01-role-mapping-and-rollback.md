# AUTH-P1-01 — Mapping role legacy → ORCA, báo cáo bản ghi chưa map, và rollback

> Packet: **AUTH-P1-01** (Schema/RLS owner) · Migration: `20260918120000_seed_orca_roles_and_platform_user_warehouses`
> Nguồn đã duyệt: `auth-refactor/CONTRACT-v0.2.md` §2, §3, §7, §9; `auth-refactor/proposed-permission-matrix.md` v2 §1–§2.
> Tài liệu này **không thực thi** mapping. Nó là kế hoạch + truy vấn báo cáo; cutover do người có thẩm quyền chạy.

## 1. Bảy role ORCA được seed (additive)

| code                | Phạm vi  | Warehouse scope                                                |
| ------------------- | -------- | -------------------------------------------------------------- |
| `ORCA_ADMIN`        | PLATFORM | mọi kho **theo role**, vẫn qua RLS + permission từng hành động |
| `OPS_DISPATCHER`    | PLATFORM | **bắt buộc** có dòng active trong `platform_user_warehouses`   |
| `WAREHOUSE_MANAGER` | PLATFORM | **bắt buộc** có dòng active trong `platform_user_warehouses`   |
| `WAREHOUSE_STAFF`   | PLATFORM | **bắt buộc** có dòng active trong `platform_user_warehouses`   |
| `ORCA_ACCOUNTANT`   | PLATFORM | mọi kho **theo role**, vẫn qua RLS + permission từng hành động |
| `SELLER_OWNER`      | TENANT   | dữ liệu tenant mình                                            |
| `SELLER_STAFF`      | TENANT   | dữ liệu tenant mình                                            |

Migration chỉ `INSERT … ON CONFLICT ("code") DO NOTHING`. Không xoá, không đổi tên, không sửa role legacy; role đang soft-deleted không bị hồi sinh.

## 2. Mapping 4 role legacy → ORCA

Bốn role legacy lấy từ `packages/iam/src/lib/domain/auth.types.ts:3-8`:
`SUPER_ADMIN`, `TENANT_ADMIN`, `DISPATCHER`, `ACCOUNTANT`.

| Legacy         | Phạm vi legacy (bằng chứng)                                                                                                                                             | ORCA đích                             | Tự động?                                                 | Lý do                                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `SUPER_ADMIN`  | PLATFORM — là default trong code `prisma-auth.repository.ts:199` (`roles: ['SUPER_ADMIN']`), **không có** row trong bảng `roles` và `platform_users` không có bảng role | `ORCA_ADMIN`                          | **KHÔNG** — cần người duyệt                              | role cao nhất, đang là fail-open default sẽ bị gỡ (contract §7); gán tự động = nâng quyền âm thầm                            |
| `TENANT_ADMIN` | TENANT — seed `scripts/sql/10-demo-account.sql:29-55` ghi qua `user_roles.tenant_id`                                                                                    | `SELLER_OWNER`                        | **CÓ** (cùng phạm vi TENANT, cùng cấp bậc chủ workspace) | TENANT→TENANT, không đổi scope                                                                                               |
| `DISPATCHER`   | TENANT — seed `scripts/sql/11-demo-rbac-accounts.sql:102-106` ghi `user_roles` kèm `tenant_id`                                                                          | ứng viên `OPS_DISPATCHER` (PLATFORM)  | **KHÔNG** — đổi scope                                    | contract §2 cấm trộn TENANT+PLATFORM trong một principal; muốn map phải chuyển người dùng sang `platform_users` có kiểm soát |
| `ACCOUNTANT`   | TENANT — như trên, `scripts/sql/11-demo-rbac-accounts.sql:102-106`                                                                                                      | ứng viên `ORCA_ACCOUNTANT` (PLATFORM) | **KHÔNG** — đổi scope                                    | như trên                                                                                                                     |

Ràng buộc kỹ thuật chứng minh DISPATCHER/ACCOUNTANT legacy không thể là PLATFORM: `UserRole.tenantId` là `NOT NULL` FK tới `tenants` (`packages/db/prisma/schema.prisma`, model `UserRole`), còn `PlatformUser` không có quan hệ role nào.

## 3. Bản ghi không map được → không có role hiệu lực

- `SUPER_ADMIN` không có row DB ⇒ không có gì để backfill; việc gán `ORCA_ADMIN` chỉ được làm bằng quyết định thủ công có ghi nhận.
- `DISPATCHER` / `ACCOUNTANT` là TENANT ⇒ **không** được tự gán role PLATFORM. Bản ghi giữ nguyên role legacy; sau cutover IAM không còn nhận code legacy nên **role hiệu lực = rỗng (deny)**, và phải xuất hiện trong báo cáo dưới đây.
- `TENANT_ADMIN → SELLER_OWNER` là mapping duy nhất được phép tự động, và vẫn phải chạy qua script backfill có kiểm soát (không nằm trong packet này).

Truy vấn báo cáo (read-only, không sửa dữ liệu):

```sql
-- (a) Tenant users đang giữ role legacy chưa map tự động: KHÔNG nâng quyền, chỉ báo cáo.
SELECT ur.tenant_id, u.email, r.code AS legacy_role, ur.created_at
FROM public.user_roles ur
JOIN public.users u  ON u.id = ur.user_id
JOIN public.roles r  ON r.id = ur.role_id
WHERE r.deleted_at IS NULL
  AND r.code IN ('SUPER_ADMIN', 'DISPATCHER', 'ACCOUNTANT')
ORDER BY r.code, u.email;

-- (b) Tenant users có thể map tự động sang SELLER_OWNER.
SELECT ur.tenant_id, u.email, r.code AS legacy_role
FROM public.user_roles ur
JOIN public.users u ON u.id = ur.user_id
JOIN public.roles r ON r.id = ur.role_id
WHERE r.deleted_at IS NULL AND r.code = 'TENANT_ADMIN'
ORDER BY u.email;

-- (c) Mọi platform user phải được map thủ công sang một role ORCA.
SELECT id, email, status FROM public.platform_users WHERE deleted_at IS NULL ORDER BY email;
```

## 4. Rollback (manual)

Prisma là forward-only. Câu lệnh down nằm ở cuối `migration.sql` (khối comment `ROLLBACK (DOWN)`) và không bao giờ tự chạy. Tóm tắt:

1. `BEGIN;`
2. `SELECT set_config('app.is_platform_admin', 'true', true);` — bắt buộc vì `FORCE ROW LEVEL SECURITY` cũng chặn owner.
3. `DROP POLICY IF EXISTS platform_user_warehouse_admin ON "platform_user_warehouses";`
4. `DROP POLICY IF EXISTS platform_user_warehouse_owner ON "platform_user_warehouses";`
5. `DROP TABLE IF EXISTS "platform_user_warehouses";` — xoá dữ liệu assignment (bảng mới, hiện rỗng).
6. `DELETE FROM "roles" WHERE "code" IN (7 code ORCA) AND NOT EXISTS (role_permissions) AND NOT EXISTS (user_roles);` — chỉ xoá code ORCA còn chưa dùng; role legacy không bị chạm.
7. `COMMIT;`

## 5. Rủi ro còn lại / phụ thuộc

1. `platform_user_warehouses_active_assignment_key` là **partial unique index**, Prisma schema không biểu diễn được (giống `users_email_active_unique`, `tenant_carrier_active_env_unique`). `prisma migrate dev` sau này có thể coi là drift và đề xuất `DROP INDEX`; **không** chấp nhận đề xuất đó.
2. RLS của bảng dựa trên `app.platform_user` (đã có, `PrismaService.withPlatformUser`) và `app.is_platform_admin` (đã có, `PrismaService.withPlatformAdmin`). `app.actor_scope` / `app.warehouse_ids` của thiết kế đích **chưa tồn tại** trong repo, nên packet này không dùng.
3. IAM phải thêm 7 code ORCA vào `AUTH_ROLES` (`auth.types.ts`) trước khi role ORCA có hiệu lực: hiện `prisma-auth.repository.ts:229-235` lọc bỏ mọi code không nằm trong `AUTH_ROLES`, nên user mang `SELLER_OWNER`/`SELLER_STAFF` sẽ bị `forbidden()` cho tới khi IAM cập nhật. Đây là việc của owner `packages/iam`, không thuộc packet này.
