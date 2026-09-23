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
- Migration user profile fields: `packages/db/prisma/migrations/20260916000000_user_profile_fields`
- Migration API key prefix lookup (SS-473): `packages/db/prisma/migrations/20260924000000_api_key_prefix_lookup` — RLS policy `api_key_prefix_lookup` cho lần đọc `tenant_api_keys` trước xác thực.
- Password reset request: chỉ dùng bảng `user_tokens` (type `PASSWORD_RESET`, lưu `token_hash`); độ tin cậy khi gửi mail do queue BullMQ `password-reset` đảm nhiệm (`attempts: 3`, `jobId = deliveryId`), không có bảng `password_reset_deliveries` và không ghi `outbox_events`.
- MongoDB schemas: `packages/db/src/lib/mongo`
- Kiểm tra schema: `npm run db:validate`
- Sinh Prisma Client: `npm run db:generate`
- Kiểm tra native engine từ bundle API/worker: `npm exec nx -- run-many -t runtime-check`

API và worker phải khai báo `@prisma/client` trong runtime dependencies và giữ Prisma external
trong tsdown. Engine được generate cho hệ điều hành hiện tại trong `node_modules/.prisma/client`;
không bundle generated client vào `main.cjs`, không chia sẻ `node_modules` giữa các hệ điều hành.

Sau khi chạy Prisma migration, chạy `scripts/sql/00-rls-bootstrap.sql` bằng database owner để
tạo application role và bật Row-Level Security cho các bảng có `tenant_id`.
