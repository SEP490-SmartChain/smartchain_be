# @smartchain/db

Nx tags: `type:infra`, `scope:db`

Toàn bộ hạ tầng lưu trữ. PostgreSQL: Prisma client, schema, migration, Row-Level Security, transaction helper, transactional outbox. MongoDB: Mongoose connection và collection cho audit trail và log JSON của mọi lời gọi 3PL. Không chứa quyết định nghiệp vụ.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Schema và migration

- Prisma schema: `packages/db/prisma/schema.prisma`
- Migration khởi tạo: `packages/db/prisma/migrations/20260829000000_initial_schema`
- Migration auth sessions: `packages/db/prisma/migrations/20260906000000_auth_sessions`
- Migration unique active email: `packages/db/prisma/migrations/20260908000000_unique_active_user_email`
- Password reset deliveries: dùng bảng `user_tokens` (type `PASSWORD_RESET`, lưu `token_hash`) và `password_reset_deliveries` (quan hệ 1-1, status `PENDING`/`SENDING`/`SENT`/`SUPPRESSED`/`FAILED`, lease-based claim timeout 120s) với tenant RLS (`tenant_isolation`) và cấp quyền cho `app_user`. Flow request link này dùng BullMQ làm nguồn sự thật của lệnh gửi, không ghi bản ghi `outbox_events`.
- MongoDB schemas: `packages/db/src/lib/mongo`
- Kiểm tra schema: `npm run db:validate`
- Sinh Prisma Client: `npm run db:generate`
- Kiểm tra native engine từ bundle API/worker: `npm exec nx -- run-many -t runtime-check`

API và worker phải khai báo `@prisma/client` trong runtime dependencies và giữ Prisma external
trong tsdown. Engine được generate cho hệ điều hành hiện tại trong `node_modules/.prisma/client`;
không bundle generated client vào `main.cjs`, không chia sẻ `node_modules` giữa các hệ điều hành.

Sau khi chạy Prisma migration, chạy `scripts/sql/00-rls-bootstrap.sql` bằng database owner để
tạo application role và bật Row-Level Security cho các bảng có `tenant_id`.
