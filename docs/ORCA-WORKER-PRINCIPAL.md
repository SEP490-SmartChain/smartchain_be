# Worker Principal & System Scope cho ORCA

> **Sprint 3 (08/10/2026):** migration `20261007010000_fanout_webhook_delivery` bổ sung job
> `fanout_webhook` bên cạnh `iam_outbox_audit`. Phần grant baseline dưới đây được mở rộng bằng
> quyền ở mục 2A; các tác vụ SYSTEM khác vẫn deny. Đã test PostgreSQL/Redis/HTTPS disposable,
> chưa apply DB dự án. Chi tiết bàn giao: `../packages/fanout/README.md`.

> **Trạng thái:** đã triển khai một phần (migration `20261005010000` và `20261006000000`). Tài liệu
> này mô tả contract đang có trong code và những gì **chưa** được xác minh; không còn là đề xuất chờ duyệt.
> **Tham chiếu:** `ORCA-DB-IMPLEMENTATION-HANDOFF.md` §4, `CODE-CONVENTIONS.md` §8 và §10.

---

## 0. Trạng thái triển khai

| Hạng mục                                                                               | Trạng thái                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role `orca_worker_app` (không superuser, không BYPASSRLS), tạo bởi migration NOLOGIN   | Đã có (`20261005010000`)                                                                                                                                                                                                                                                                                          |
| `orca_system_job_allowed` và nhánh `SYSTEM` của `orca_resource_allowed`                | Đã có (`20261005010000`)                                                                                                                                                                                                                                                                                          |
| Grant bảng/cột tối thiểu cho worker, bỏ blanket + default privileges                   | Đã có (`20261006000000`); trước đó role có quyền ghi mọi bảng không có RLS ORCA, ví dụ `platform_users`                                                                                                                                                                                                           |
| `PrismaService.withSystemJobContext` + tách `WORKER_DATABASE_URL`                      | Đã có; worker bắt buộc `WORKER_DATABASE_URL`, API không nạp biến này                                                                                                                                                                                                                                              |
| Consumer `tenant-outbox-consumer` / `user-outbox-consumer` dùng job `iam_outbox_audit` | Đã có                                                                                                                                                                                                                                                                                                             |
| Allowlist job                                                                          | `iam_outbox_audit` và `fanout_webhook` (mục 2A). Job khác (expiry, fee posting, tracking, scheduler) vẫn **deny** cho tới khi được thêm từng job kèm scope, grant, idempotency và negative test                                                                                                                   |
| Kiểm thử                                                                               | SQL disposable (`orca-invariants.sql` Part 4–5) và integration trên PostgreSQL thật (`tenant-management`, `worker-privileges`) — xem §4                                                                                                                                                                           |
| **Chưa xác minh**                                                                      | Chưa apply lên DB dự án; chưa chạy worker process đầy đủ (BullMQ + Redis + SMTP) dưới role này; `users`/`tenants` vẫn đọc được toàn bảng (kể cả `users.password_hash`) vì processor mời nhân viên đọc cả dòng `users`; `carriers`/`carrier_endpoints` không có RLS ORCA nên chỉ được giới hạn bằng GRANT `SELECT` |

---

## 1. Mục tiêu & Nguyên tắc

1. **Không blanket admin, không bypass RLS:**
   - Không dùng superuser, cờ `app.is_platform_admin = 'true'` hay `BYPASSRLS`.
   - Không tạo tài khoản giả trong `platform_users`.
2. **Zero-Trust & Defense-in-Depth — hai lớp độc lập:**
   - **Lớp RLS:** policy chỉ chấp nhận `SYSTEM` khi `current_user = 'orca_worker_app'`, hai actor id rỗng,
     action khớp `<resource>.<operation>` và `app.system_job` nằm trong allowlist. Lớp này **chỉ bảo vệ
     các bảng có policy gọi `orca_resource_allowed`**.
   - **Lớp GRANT:** worker chỉ có đúng quyền bảng/cột nó dùng (§2). Các bảng không có RLS ORCA
     (`platform_users`, `users`, grant/role...) chỉ được bảo vệ bởi lớp này — allowlist job không che chúng.
3. Tiến trình `api` (`app_user`) không thể mạo danh `SYSTEM`; `WORKER_DATABASE_URL` chỉ nạp ở `apps/worker`.
4. Mọi thao tác nền gắn một định danh job (`app.system_job`) và `app.job_id`.

---

## 2. Role & quyền của `orca_worker_app`

Quyền do migration `20261006000000_orca_worker_least_privilege` cấp; `scripts/sql/00-rls-bootstrap.sql`
chỉ bảo đảm role tồn tại, `CONNECT` và `USAGE` schema, **không** cấp quyền bảng.

| Bảng                            | Quyền                                                                                     | Dùng bởi                                                              |
| ------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `outbox_events`                 | `SELECT`; `UPDATE (status, attempts, available_at, published_at, last_error, updated_at)` | `tenant-outbox-consumer`, `user-outbox-consumer` (`iam_outbox_audit`) |
| `users`, `tenants`              | `SELECT`                                                                                  | `StaffInvitationProcessor`, `createResetToken` (trạng thái tenant)    |
| `platform_users`                | `SELECT (id, email, status, deleted_at)` — không đọc `password_hash`                      | `createResetToken` cho tài khoản platform                             |
| `user_tokens`                   | `SELECT`, `INSERT`; `UPDATE (raw_token, updated_at)`                                      | Phát token đặt lại mật khẩu; xoá `raw_token` sau khi gửi lời mời      |
| `carriers`, `carrier_endpoints` | `SELECT`                                                                                  | `CarrierHealthProbeService`                                           |

Không có quyền nào khác, không có quyền trên sequence và không có default privileges cho bảng tương lai.
Thêm job/tác vụ nền cần bảng mới **phải** thêm `GRANT` riêng trong migration của chính job đó, kèm mục
`orca_system_job_allowed` và test từ chối (SQL + integration).

Sửa sai lệch đã gặp: bản đầu cấp `SELECT, INSERT, UPDATE, DELETE ON ALL TABLES` và default privileges, nên một
transaction `SYSTEM`/`iam_outbox_audit`/`outbox.update` hợp lệ vẫn `UPDATE platform_users` thành công
(không cần superuser hay BYPASSRLS).

### Biến môi trường

### 2A. Quyền bổ sung cho fanout shipment

- `outbox_events`: dùng grant SELECT/UPDATE cột đã có; restrictive policy chỉ hai topic
  `shipment.status_changed`/`shipment.returned`, TENANT, seller khớp context khi được chọn.
- `webhook_endpoints`: SELECT, UPDATE(status); không UPDATE secret/URL/subscription.
- `webhook_deliveries`: SELECT, INSERT, UPDATE(status, attempts, response_code, last_error,
  next_attempt_at, updated_at); không sửa event_id/tenant_id/endpoint_id.
- SYSTEM fanout bắt buộc worker role, actor ID rỗng, tenant/action đúng policy.
  Không cấp quyền mutation shipment, credential hoặc bảng nghiệp vụ khác.
- Queue `q.webhook.delivery`; payload chỉ ba ID/correlation; không có secret.

### Biến môi trường worker

`.env.example`:

```env
# API server (app_user)
DATABASE_URL="postgresql://app_user:change_me_local_only@localhost:5432/smartchain?schema=public"

# Worker background processors (orca_worker_app)
WORKER_DATABASE_URL="postgresql://orca_worker_app:change_me_local_only@localhost:5432/smartchain?schema=public"
```

Role được migration tạo ở dạng `NOLOGIN`; người vận hành đặt mật khẩu bằng
`ALTER ROLE orca_worker_app WITH LOGIN PASSWORD '...'` (xem `SETUP-PRODUCTION-VPS.md`).

---

## 3. RLS Contract & System Scope

### A. Context transaction cho worker

`PrismaService.withSystemJobContext(job, action, operation, { jobId, tenantId })` đặt (transaction-local):

- `app.actor_scope = 'SYSTEM'`; `app.seller_user = ''`; `app.platform_user = ''`
- `app.system_job = '<job_name>'`, `app.job_id = '<correlation_or_job_uuid>'`
- `app.orca_action = '<resource>.<operation>'`
- `app.current_tenant = '<tenant_id>'` khi job chạy trong phạm vi một tenant

### B. Allowlist `orca_system_job_allowed`

```sql
SELECT CASE job
  WHEN 'iam_outbox_audit' THEN resource = 'outbox' AND operation IN ('read', 'update')
  ELSE false
END;
```

### C. Nhánh `SYSTEM` của `orca_resource_allowed`

Với ghi: sai role/context/job ném `42501`; với đọc: trả `false`. Điều kiện đồng thời: `current_user =
'orca_worker_app'`, `seller_user` và `platform_user` rỗng, action khớp resource/operation (cho phép đọc khi
đang `update`), và job nằm trong allowlist. Chi tiết SQL: migration `20261005010000`.

### D. Audit

Audit record ghi `actor_type = 'SYSTEM'`, `system_job`, `job_id`; không giả mạo `user_id`/`platform_user_id`.
Consumer IAM ghi audit qua `AuditLogPort` (MongoDB, idempotent theo `outboxEventId`).

---

## 4. Kiểm thử

SQL disposable (`packages/db/prisma/tests/orca-invariants.sql`, chạy bằng `run-postgres.sh`):

1. `app_user` đặt `SYSTEM` bị chặn (không thấy dữ liệu, ghi bị `42501`).
2. Job lạ bị chặn.
3. `iam_outbox_audit` đọc/cập nhật được outbox; không ghi được `inventory_stocks`, không INSERT outbox.
4. Context nhiễm bẩn (`seller_user`/`platform_user` khác rỗng) bị chặn.
5. **Least privilege:** với context `SYSTEM` hợp lệ, worker bị `42501` khi `UPDATE`/`INSERT`/`DELETE` `platform_users`,
   chèn `platform_user_roles`, `UPDATE users`/`user_roles`, `DELETE`/`UPDATE token_hash` của `user_tokens`,
   ghi `payload` hoặc `DELETE` `outbox_events`, đọc `platform_users.password_hash`; đọc được các cột reset
   processor cần; bảng tạo sau không kế thừa quyền.

Integration trên PostgreSQL thật, app role không superuser (chạy ở CI bước "RLS integration tests"):

- `tenant-management.repository.integration.spec.ts`: consumer chạy bằng `orca_worker_app` xử lý event,
  để nguyên event chưa hỗ trợ; role API **không** claim được event (`SYSTEM` chỉ dành cho worker).
- `worker-privileges.integration.spec.ts`: `createResetToken` (seller và platform), `StaffInvitationProcessor` chạy dưới
  role worker; worker không UPDATE `platform_users`/`users`, không INSERT `platform_user_roles`, không đọc `password_hash`.

---

## 5. Việc còn lại

1. Thu hẹp đọc `users` (`select` tường minh trong `StaffInvitationProcessor` rồi grant theo cột) để worker không đọc `password_hash`.
2. Job SYSTEM cho các tác vụ nền khác (expiry reservation 30 phút, fee posting, tracking, scheduler) — từng job một.
3. Chạy worker process đầy đủ dưới `WORKER_DATABASE_URL` trên DB staging; apply migration lên DB dự án theo quy trình, không từ đợt này.
