# @smartchain/db

Nx tags: `type:infra`, `scope:db`

Toàn bộ hạ tầng lưu trữ. PostgreSQL: Prisma client, schema, migration, Row-Level Security, transaction helper, transactional outbox. MongoDB: Mongoose connection và collection cho audit trail và log JSON của mọi lời gọi 3PL. Không chứa quyết định nghiệp vụ.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

## Schema và migration

- Prisma schema: `packages/db/prisma/schema.prisma`
- Migration khởi tạo: `packages/db/prisma/migrations/20260829000000_initial_schema`
- MongoDB schemas: `packages/db/src/lib/mongo`
- Kiểm tra schema: `npm run db:validate`
- Sinh Prisma Client: `npm run db:generate`

Sau khi chạy Prisma migration, chạy `scripts/sql/00-rls-bootstrap.sql` bằng database owner để
tạo application role và bật Row-Level Security cho các bảng có `tenant_id`.
