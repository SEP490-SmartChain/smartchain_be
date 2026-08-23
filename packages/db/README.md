# @smartchain/db

Nx tags: `type:infra`, `scope:db`

Toàn bộ hạ tầng lưu trữ. PostgreSQL: Prisma client, schema, migration, Row-Level Security, transaction helper, transactional outbox. MongoDB: Mongoose connection và collection cho audit trail và log JSON của mọi lời gọi 3PL. Không chứa quyết định nghiệp vụ.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
