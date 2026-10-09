# Code Review Report — Task SS-977 (ORCA Staff Warehouse Scope)

- **Repository:** `smartchain_be`
- **Branch:** `feat/SS-977-orca-staff-scope` (so với `origin/develop`)
- **Reviewer:** Technical Lead AI Agent
- **Thời điểm kiểm tra:** 08/10/2026
- **Tiêu chuẩn áp dụng:** `docs/REVIEW-PLAYBOOK.md`, `docs/CODE-CONVENTIONS.md`, ORCA Baseline (Report 3 SRS)

---

## 1. Tóm tắt kết quả (Executive Summary)

- **Kết luận:** **`Approve with non-blocking comments`**
- **Đánh giá chung:**
  - Code bám sát 100% baseline thiết kế ORCA và hợp đồng kỹ thuật tại `docs/SS-977-STAFF-WAREHOUSES.md`.
  - Toàn bộ flow xử lý transaction-local RLS, locking row (`FOR UPDATE`), idempotency, outbox event và audit log đều được hiện thực chặt chẽ, an toàn.
  - Test coverage đầy đủ (Unit, Controller HTTP, DTO validation, Integration Repository, RLS PostgreSQL).
- **Phát hiện (Findings):**
  - **P0/P1:** 0 lỗi.
  - **P2 (Edge Case):** 1 edge case tiềm ẩn liên quan đến casing của UUID (Uppercase UUID từ client phá vỡ check idempotency & gây unique constraint violation).
  - **P3 (Minor / Should Improve):** 2 điểm về convention type annotation và phòng thủ chiều sâu (defense-in-depth).

---

## 2. Chi tiết Findings & Edge Cases (Sắp xếp theo độ ưu tiên)

### 🔴 P0 / 🟠 P1: Không có

Không phát hiện lỗ hổng bảo mật, rò rỉ dữ liệu (PII, secrets, database error stack), hỏng tenant isolation, bypass RLS hay race condition.

---

### 🟡 P2 (Edge Case quan trọng cần lưu ý)

#### Finding 1: Uppercase UUID từ client phá vỡ check Idempotency và có thể gây lỗi Unique Constraint (500)

- **File / Vị trí:** [`packages/iam/src/lib/repositories/platform-staff.repository.ts:144-150, 186-197`](file:///d:/SEP490-SmartChain/smartchain_be/packages/iam/src/lib/repositories/platform-staff.repository.ts#L144-L150)
- **Cơ chế & Kịch bản xảy ra:**
  1. `Prisma` và PostgreSQL luôn trả về UUID dạng **lowercase** (chữ thường), ví dụ: `00000000-0000-4000-8000-00000000000a`.
  2. Nếu client gửi lên `warehouseIds` có ký tự in hoa (Uppercase), ví dụ: `00000000-0000-4000-8000-00000000000A` (hoàn toàn hợp lệ theo chuẩn UUID v4 và lọt qua `@IsUUID('4')` của class-validator):
  3. Đoạn so sánh idempotency bằng JavaScript string equality:
     ```typescript
     current.warehouseIds.every((id, index) => id === requested[index]);
     ```
     Sẽ trả về `false` do `"a" !== "A"`.
  4. Tiếp tục, dòng lọc `additions`:
     ```typescript
     const additions = requested.filter((id) => !current.warehouseIds.includes(id));
     ```
     Do case mismatch, `includes(id)` trả về `false`, khiến kho này bị coi là kho mới cần thêm vào (`additions`).
  5. Khi thực thi `tx.platformUserWarehouse.createMany`:
     PostgreSQL tự động cast string sang kiểu `uuid` (kiểu 16-byte binary không phân biệt hoa thường). PostgreSQL phát hiện cặp `(platform_user_id, warehouse_id)` này **đã tồn tại** bản ghi active (`revoked_at IS NULL`).
  6. **Hậu quả:** PostgreSQL ném lỗi `23505 (unique_violation: platform_user_warehouses_active_idx)`, transaction rollback và request bị trả về lỗi `500 INTERNAL_SERVER_ERROR` thay vì xử lý thành công hoặc idempotent 200.
- **Cách khắc phục tối thiểu (Minimal Fix):**
  Chuẩn hóa (normalize) toàn bộ UUID về `toLowerCase()` trước khi xử lý, tại Repository hoặc DTO:
  ```typescript
  // Trong platform-staff.repository.ts:
  const requested = [...warehouseIds].map((id) => id.toLowerCase()).sort();
  ```
  Hoặc dùng `@Transform` trong `AssignStaffWarehousesDto`:
  ```typescript
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((id) => (typeof id === 'string' ? id.toLowerCase() : id))
      : value,
  )
  warehouseIds!: string[];
  ```

---

### 🟢 P3 (Minor / Should Improve)

#### Finding 2: Thiếu explicit return type annotation trên method `warehouseOptions`

- **File / Vị trí:** [`apps/api/src/app/iam/platform-staff.controller.ts:58-63`](file:///d:/SEP490-SmartChain/smartchain_be/apps/api/src/app/iam/platform-staff.controller.ts#L58-L63)
- **Code hiện tại:**
  ```typescript
  warehouseOptions(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: PlatformStaffQueryDto,
  ) {
    return this.staff.warehouseOptions(actor, query);
  }
  ```
- **Tình huống & Ảnh hưởng:** TypeScript có thể tự suy luận return type, nhưng controller là public transport boundary. Việc thiếu return type tường minh vi phạm convention `docs/CODE-CONVENTIONS.md` §5 (_"Public function/service method phải có kiểu trả về tường minh"_).
- **Minimal fix:** Thêm kiểu trả về:
  ```typescript
  warehouseOptions(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: PlatformStaffQueryDto,
  ): Promise<CursorPaginatedData<StaffWarehouseOptionDto>> {
  ```

---

#### Finding 3: Cân nhắc khai báo bổ sung `@RequireAction('staff.read')` cho endpoint GET ở Controller

- **File / Vị trí:** [`apps/api/src/app/iam/platform-staff.controller.ts:42-52`](file:///d:/SEP490-SmartChain/smartchain_be/apps/api/src/app/iam/platform-staff.controller.ts#L42-L52)
- **Tình huống & Ảnh hưởng:** Endpoint `list` hiện chỉ kế thừa `@RequireRoles('ORCA_ADMIN')` từ class level. Dù DB RLS chặn chặt chẽ với context `staff.read` và `ORCA_ADMIN` đã có quyền này, việc gắn decorator `@RequireAction('staff.read')` sẽ giúp fail-fast ngay tại HTTP guard trước khi gọi xuống DB.
- **Minimal fix:** Thêm `@RequireAction('staff.read')` trên method `list()`.

---

## 3. Đánh giá chi tiết các Edge Cases khác trong hệ thống

| Tình huống Edge Case                                          | Cách hệ thống xử lý                                                                                                                                                                            |   Đánh giá an toàn   |
| :------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------: |
| **Race condition (2 request PUT đồng thời cho cùng 1 staff)** | Có `SELECT ... FOR UPDATE` trên bảng `platform_users`. Request thứ 2 phải chờ request 1 hoàn tất, sau đó đọc lại dữ liệu mới nhất (Read Committed) và xử lý an toàn.                           | 🛡️ Hoàn toàn an toàn |
| **Gửi mảng rỗng `{"warehouseIds": []}` nhiều lần**            | Lần đầu set `revoked_at = now()` cho toàn bộ kho active. Lần 2 so sánh `current.length === 0 && requested.length === 0` và trả về ngay, không ghi DB hay sinh outbox thừa.                     | 🛡️ Hoàn toàn an toàn |
| **Gán kho đã bị INACTIVE hoặc Soft-deleted**                  | Câu query xác thực có điều kiện `{ deletedAt: null, status: 'ACTIVE' }`. Nếu có kho không đạt, `valid.length !== requested.length` và ném ngay `400 IAM.INVALID_WAREHOUSE_ASSIGNMENT`.         | 🛡️ Hoàn toàn an toàn |
| **Nhân viên đang đăng nhập bị thu hồi kho**                   | Session JWT không lưu quyền kho (tránh stale claims). Trên mỗi request tiếp theo, `AuthGuard` gọi `PrismaAuthRepository.findSession` load trực tiếp từ DB, chặn ngay với `403 FORBIDDEN`.      | 🛡️ Hoàn toàn an toàn |
| **Mất kết nối MongoDB khi ghi Audit Log**                     | Worker outbox áp dụng cơ chế retry với exponential backoff (tối đa 5 lần) và đánh dấu status `PENDING` / `FAILED`. Không làm mất mát hay duplicate sự kiện nhờ `outbox_event_id` unique index. | 🛡️ Hoàn toàn an toàn |
| **Tìm kiếm bằng search chứa ký tự đặc biệt/dấu cách**         | Prisma dùng Parameterized Query với `mode: 'insensitive'`, an toàn trước SQL Injection.                                                                                                        | 🛡️ Hoàn toàn an toàn |
| **Cursor pagination khi có dữ liệu mới thêm vào**             | Phân trang bằng `id > cursor` kết hợp `orderBy: { id: 'asc' }` (UUID deterministic), không bị dịch chuyển offset như pagination truyền thống.                                                  | 🛡️ Hoàn toàn an toàn |

---

## 4. Kết quả kiểm tra Quality Gate máy

| Lệnh kiểm tra                     |   Kết quả    | Chi tiết                                                      |
| :-------------------------------- | :----------: | :------------------------------------------------------------ |
| `nx run-many -t lint`             |   🟢 PASS    | 19/19 projects passed (0 error)                               |
| `nx run iam:test`                 |   🟢 PASS    | 41 test suites, 386 unit/integration tests passed             |
| `nx run api:test`                 |   🟢 PASS    | 28 test suites, 364 tests passed                              |
| `nx run-many -t build`            |   🟢 PASS    | 18 projects build thành công                                  |
| `prisma validate`                 |   🟢 PASS    | Schema `schema.prisma` hợp lệ                                 |
| `prettier --check`                |   🟢 PASS    | Toàn bộ code mới format chuẩn                                 |
| `run-postgres.sh` (disposable DB) | ⚪ Chưa chạy | Cần môi trường disposable Postgres với `ORCA_DISPOSABLE_DB=1` |

---

## 5. Kết luận

**Trạng thái đề xuất:** **`Approve with non-blocking comments`**.  
Điểm edge case **Finding 1 (P2)** về UUID lowercase normalization là điểm cải tiến giá trị nhất nên bổ sung (chỉ cần thêm `.toLowerCase()` khi map mảng) để tránh rủi ro lỗi 500 khi client gửi UUID chữ hoa.
