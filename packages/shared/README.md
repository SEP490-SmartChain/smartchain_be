# @smartchain/shared

Nx tags: `type:infra`, `scope:shared`

Tầng đáy của DAG: DTO, enum, hợp đồng domain event, kiểu lỗi và định nghĩa port dùng chung cho mọi app và feature library.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
