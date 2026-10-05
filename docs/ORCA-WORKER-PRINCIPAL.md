# Thiết Kế Chi Tiết: Worker Principal & System Scope cho ORCA (Bản sửa đổi v2)

> **Tài liệu phục vụ phê duyệt (Check-point ⛔ CẦN DUYỆT - Task BE-01)**
> **Tham chiếu:** `A1-ORCA-RLS-CONTEXT.md` §2 Phần 4, `ORCA-DB-IMPLEMENTATION-HANDOFF.md` §4, `CODE-CONVENTIONS.md` §8.

---

## 1. Mục tiêu & Nguyên tắc

1. **Không blanket admin, không bypass RLS:**
   - Tuyệt đối không dùng superuser, cờ `app.is_platform_admin = 'true'`, hay `BYPASSRLS`.
   - Không tạo tài khoản giả mạo (fake user) trong bảng `platform_users`.
2. **Nguyên tắc Zero-Trust & Defense-in-Depth:**
   - Tách biệt hoàn toàn tầng kết nối database của tiến trình Worker (`WORKER_DATABASE_URL`) sử dụng role PostgreSQL riêng: `orca_worker_app`.
   - Tiến trình `api` (kết nối qua `app_user`) không thể mạo danh scope `SYSTEM`.
   - RLS policy chỉ chấp nhận scope `SYSTEM` khi và chỉ khi `current_user = 'orca_worker_app'`.
   - Mọi thao tác nền phải được gắn với một định danh công việc cụ thể (`app.system_job`) và được kiểm tra qua bảng kiểm duyệt quyền nghiêm ngặt (job-level allowlist).

---

## 2. Kiến trúc Hạ Tầng & Database Role

### A. Role PostgreSQL `orca_worker_app`

Trong `scripts/sql/00-rls-bootstrap.sql`:

```sql
-- Role riêng cho Worker background jobs, không có superuser, không có BYPASSRLS
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'orca_worker_app') THEN
    CREATE ROLE orca_worker_app LOGIN PASSWORD 'change_me_local_only';
  END IF;
END
$$;

GRANT CONNECT ON DATABASE current_database() TO orca_worker_app;
GRANT USAGE ON SCHEMA public TO orca_worker_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO orca_worker_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO orca_worker_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO orca_worker_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO orca_worker_app;
```

### B. Biến môi trường & Phân tách tiến trình (Process Isolation)

Cập nhật `.env.example`:

```env
# URL kết nối cho API server (app_user)
DATABASE_URL="postgresql://app_user:change_me_local_only@localhost:5432/smartchain?schema=public"

# URL kết nối riêng cho Worker background processors (orca_worker_app)
WORKER_DATABASE_URL="postgresql://orca_worker_app:change_me_local_only@localhost:5432/smartchain?schema=public"
```

- **Ràng buộc tiến trình:** Biến `WORKER_DATABASE_URL` chỉ được phép đọc/nạp trong tiến trình `worker` (hoặc `apps/worker`). Tiến trình `api` (`apps/api`) bị chặn không được nạp `WORKER_DATABASE_URL` vào ConfigService (schema validation loại bỏ hoặc cấm kết nối).

---

## 3. RLS Contract & System Scope

### A. Context Transaction cho Worker

Khi worker processor bắt đầu một job, worker thiết lập transaction context:

- `app.actor_scope = 'SYSTEM'`
- `app.seller_user = ''` (bắt buộc rỗng)
- `app.platform_user = ''` (bắt buộc rỗng)
- `app.system_job = '<job_name>'` (ví dụ: `'iam_outbox_audit'`)
- `app.job_id = '<correlation_or_job_uuid>'`
- `app.orca_action = '<resource>.<operation>'` (ví dụ: `'outbox.read'`, `'outbox.update'`)
- `app.current_tenant = '<tenant_id>'` (nếu job chạy trong phạm vi tenant cụ thể)

### B. Allowlist Hàm `orca_system_job_allowed`

Tạo một hàm kiểm duyệt allowlist trong PostgreSQL:

```sql
CREATE OR REPLACE FUNCTION orca_system_job_allowed(job text, resource text, operation text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE job
    -- Job 1: Quét và cập nhật audit log từ outbox IAM
    WHEN 'iam_outbox_audit' THEN
      resource = 'outbox' AND operation IN ('read', 'update')
    -- Các job sau này bổ sung tại đây (ví dụ: inventory_expiry_sweep, fee_posting_scheduler)
    ELSE false
  END;
$$;
```

### C. Mở rộng `orca_resource_allowed` cho Scope `SYSTEM`

Trong hàm `orca_resource_allowed`:

```sql
  IF actor_scope='TENANT' THEN
    IF nullif(current_setting('app.seller_user',true),'') IS NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSIF actor_scope='PLATFORM' THEN
    IF nullif(current_setting('app.platform_user',true),'') IS NULL OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSIF actor_scope='SYSTEM' THEN
    -- RÀNG BUỘC SỐNG CÒN 1: Chỉ chấp nhận khi kết nối từ database role orca_worker_app
    IF current_user <> 'orca_worker_app' THEN RETURN false; END IF;
    -- RÀNG BUỘC SỐNG CÒN 2: Bắt buộc cả seller_user và platform_user đều phải rỗng
    IF nullif(current_setting('app.seller_user',true),'') IS NOT NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN RETURN false; END IF;
    -- Kiểm tra allowlist của job
    RETURN public.orca_system_job_allowed(
      current_setting('app.system_job', true),
      resource,
      operation
    );
  ELSE RETURN false;
  END IF;
```

### D. Audit Logging

Mỗi khi worker hoàn thành hoặc ghi nhận sự kiện, audit record / log collection (MongoDB) ghi nhận:

- `actor_type = 'SYSTEM'`
- `system_job = current_setting('app.system_job')`
- `job_id = current_setting('app.job_id')`
- Không giả mạo bất kỳ `user_id` hay `platform_user_id` nào.

---

## 4. Bộ Test SQL Invariants (Bổ sung vào `orca-invariants.sql`)

1. **Kiểm tra chống mạo danh (Spoofing Prevention):**
   `app_user` kết nối và cố tình đặt `app.actor_scope = 'SYSTEM'` -> bị chặn (`42501` / deny).
2. **Kiểm tra job lạ (Unknown Job Rejection):**
   `orca_worker_app` kết nối với `app.system_job = 'unknown_malicious_job'` -> bị chặn (`42501` / deny).
3. **Kiểm tra giới hạn thao tác của `iam_outbox_audit` (Least Privilege):**
   `orca_worker_app` với `iam_outbox_audit` được phép `SELECT` và `UPDATE status` trên `outbox_events`, nhưng bị chặn khi cố ghi vào bất kỳ bảng nào khác (ví dụ: `inventory_stocks`, `orders`, `platform_users`).
4. **Kiểm tra nhiễm bẩn context (No Cross-Identity):**
   `orca_worker_app` đặt `app.actor_scope = 'SYSTEM'` kèm `app.seller_user` hoặc `app.platform_user` khác rỗng -> bị chặn ngay lập tức.

---

## 5. Kế hoạch Hiện thực Khi Được Duyệt

1. Migration thêm role `orca_worker_app` vào bootstrap script và thêm hàm `orca_system_job_allowed` + sửa `orca_resource_allowed` hỗ trợ scope `SYSTEM`.
2. Bổ sung `withSystemJobContext` trong `PrismaService` (chỉ kích hoạt với `WORKER_DATABASE_URL`).
3. Chuyển đổi `tenant-outbox-consumer.service.ts` và `user-outbox-consumer.service.ts` sử dụng job `iam_outbox_audit`.
4. Bổ sung 4 test case SQL vào `orca-invariants.sql`.
